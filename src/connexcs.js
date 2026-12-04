import http from 'node:http';
import https from 'node:https';

/**
 * Formats a Date as UTC "YYYY-MM-DD HH:mm:ss", matching ConnexCS ClickHouse queries.
 */
export function formatUtcDateTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

/**
 * Low-level HTTP/HTTPS JSON requester that supports custom methods such as QUERY.
 */
function requestJson(urlString, { method = 'GET', headers = {}, body = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const transport = url.protocol === 'http:' ? http : https;
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;

    const reqHeaders = {
      Accept: 'application/json, text/plain, */*',
      ...headers,
    };

    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = transport.request(
      url,
      {
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;

          if (status === 401 || status === 403) {
            return reject(
              new Error(
                `ConnexCS auth failed (HTTP ${status}). Check your CONNEXCS_OPAQUE_TOKEN and its permissions.`
              )
            );
          }

          if (status < 200 || status >= 300) {
            return reject(
              new Error(`ConnexCS ${method} ${url.pathname} failed (HTTP ${status}): ${raw.slice(0, 300)}`)
            );
          }

          if (!raw.trim()) {
            return resolve(null);
          }

          try {
            return resolve(JSON.parse(raw));
          } catch {
            return reject(
              new Error(`Expected JSON from ${url.pathname}, got: ${raw.slice(0, 200)}`)
            );
          }
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`ConnexCS request timed out after ${timeoutMs}ms: ${method} ${url.pathname}`));
    });

    req.on('error', reject);

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function authHeaders(config) {
  return {
    Authorization: `Bearer ${config.opaqueToken}`,
  };
}

function extractRows(response) {
  if (Array.isArray(response)) return response;
  if (response && Array.isArray(response.data)) return response.data;
  if (response && Array.isArray(response.rows)) return response.rows;
  return [];
}

/**
 * Fetches customers from ConnexCS so we can map customer_id -> customer name.
 */
export async function fetchCustomers(config) {
  const customers = [];
  const limit = 500;
  let offset = 0;

  while (true) {
    const url = `${config.baseUrl}/api/cp/customer?_limit=${limit}&_offset=${offset}`;
    const res = await requestJson(url, {
      method: 'GET',
      headers: authHeaders(config),
    });

    const batch = extractRows(res);
    if (batch.length === 0) break;

    customers.push(...batch);
    if (batch.length < limit) break;
    offset += limit;
  }

  return customers.map((c) => ({
    id: String(c.id),
    name: c.name || c.company || `Customer #${c.id}`,
    status: c.status || 'Unknown',
  }));
}

function normalizeStatRow(row, customerNameLookup) {
  const customerId = String(row.customer_id ?? row.entityId ?? '');
  const attempts = Number(row.attempts || 0);
  const connected = Number(row.connected || 0);
  const rawAsr = row.asr !== null && row.asr !== undefined ? Number(row.asr) : 0;
  const asrPercent = Number.isFinite(rawAsr) ? rawAsr * 100 : 0;
  const acdSeconds = row.acd !== null && row.acd !== undefined && Number.isFinite(Number(row.acd))
    ? Number(row.acd)
    : 0;
  const avgPddMs = row.avg_pdd_in !== null && row.avg_pdd_in !== undefined && Number.isFinite(Number(row.avg_pdd_in))
    ? Number(row.avg_pdd_in)
    : 0;

  return {
    customerId,
    customerName: customerNameLookup.get(customerId) || `Customer #${customerId}`,
    attempts,
    connected,
    asrPercent,
    acdSeconds,
    avgPddMs,
  };
}

function shouldIncludeCustomer(customerId, config) {
  if (config.onlyCustomerIds.size > 0 && !config.onlyCustomerIds.has(customerId)) {
    return false;
  }
  if (config.ignoreCustomerIds.has(customerId)) {
    return false;
  }
  return true;
}

/**
 * Fetches ASR/ACD/Attempts for all customers over the configured lookback window.
 * Tries a single bulk GROUP BY query first, and falls back to per-customer queries if required.
 */
export async function fetchAllCustomerStats(config) {
  const endDate = new Date();
  const startDate = new Date(endDate.getTime() - config.windowMinutes * 60 * 1000);
  const startDt = formatUtcDateTime(startDate);
  const endDt = formatUtcDateTime(endDate);

  let customers = [];
  try {
    customers = await fetchCustomers(config);
  } catch (err) {
    console.warn(`[ConnexCS] Warning: Could not load customer names (${err.message}). Continuing with IDs.`);
  }

  const nameLookup = new Map(customers.map((c) => [c.id, c.name]));

  // Attempt 1: Single bulk ClickHouse query grouped by customer_id
  const bulkSql =
    'SELECT customer_id, ' +
    'SUM(duration)/countIf(duration>0) AS acd, ' +
    'countIf(DISTINCT callid,duration>0)/COUNT(DISTINCT callid) AS asr, ' +
    'COUNT(*) AS attempts, ' +
    'countIf(duration>0) AS connected, ' +
    'AVG(`pdd_in`) AS avg_pdd_in ' +
    'FROM `cdr`.`cdr` ' +
    'WHERE `cdr`.`dt`>=:startDt AND `cdr`.`dt`<=:endDt ' +
    'GROUP BY customer_id ' +
    'LIMIT 1000';

  try {
    const bulkRes = await requestJson(`${config.baseUrl}/api/cp/cdr`, {
      method: 'QUERY',
      headers: authHeaders(config),
      body: {
        startDt,
        endDt,
        limit: 1000,
        sql: bulkSql,
      },
    });

    const rows = extractRows(bulkRes);
    const hasCustomerIds = rows.length > 0 && rows.some((r) => r.customer_id !== undefined && r.customer_id !== null);

    if (hasCustomerIds || (Array.isArray(bulkRes) && bulkRes.length === 0)) {
      return {
        startDt,
        endDt,
        mode: 'bulk',
        stats: rows
          .map((row) => normalizeStatRow(row, nameLookup))
          .filter((stat) => stat.customerId && shouldIncludeCustomer(stat.customerId, config)),
      };
    }
  } catch (err) {
    if (customers.length === 0) {
      throw err;
    }
    console.warn(`[ConnexCS] Bulk query not supported (${err.message}); falling back to per-customer queries.`);
  }

  // Attempt 2: Per-customer query matching the exact dashboard payload format
  const targetCustomers = customers.filter((c) => shouldIncludeCustomer(c.id, config));
  const perCustomerSql =
    'SELECT SUM(duration)/countIf(duration>0) AS acd, ' +
    'countIf(DISTINCT callid,duration>0)/COUNT(DISTINCT callid) AS asr, ' +
    'COUNT(*) AS attempts, ' +
    'countIf(duration>0) AS connected, ' +
    'AVG(`pdd_in`) AS avg_pdd_in ' +
    'FROM `cdr`.`cdr` ' +
    'WHERE `cdr`.`dt`>=:startDt AND `cdr`.`dt`<=:endDt AND `customer_id`=:entityId ' +
    'LIMIT 10';

  const stats = [];
  const concurrency = 5;

  for (let i = 0; i < targetCustomers.length; i += concurrency) {
    const slice = targetCustomers.slice(i, i + concurrency);
    const results = await Promise.all(
      slice.map(async (cust) => {
        const res = await requestJson(`${config.baseUrl}/api/cp/cdr`, {
          method: 'QUERY',
          headers: authHeaders(config),
          body: {
            startDt,
            endDt,
            entityId: cust.id,
            limit: 10,
            sql: perCustomerSql,
          },
        });
        const row = extractRows(res)[0] || { attempts: 0, connected: 0, asr: 0, acd: 0, avg_pdd_in: 0 };
        return normalizeStatRow({ ...row, customer_id: cust.id }, nameLookup);
      })
    );
    stats.push(...results);
  }

  return {
    startDt,
    endDt,
    mode: 'per-customer',
    stats,
  };
}
