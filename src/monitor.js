import fs from 'node:fs/promises';
import path from 'node:path';

const STATE_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const state = parsed && typeof parsed === 'object' ? parsed : {};
    if (!state.customers) state.customers = {};
    return state;
  } catch {
    return { customers: {} };
  }
}

async function saveState(state) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function formatCustomerBlock(stat) {
  const acd = formatDuration(stat.acdSeconds);
  const pdd = `${(stat.avgPddMs / 1000).toFixed(1)}s`;
  return [
    `• *${stat.customerName}* (ID: ${stat.customerId})`,
    `  ASR: *${stat.asrPercent.toFixed(1)}%* | ACD: ${acd}`,
    `  Attempts: ${stat.attempts} | Connected: ${stat.connected} | Avg PDD: ${pdd}`,
  ].join('\n');
}

export function formatAlertMessage(alerts, config, windowInfo) {
  const header =
    alerts.length === 1
      ? `🚨 *LOW ASR ALERT (< ${config.asrThresholdPercent}%)*`
      : `🚨 *LOW ASR ALERT — ${alerts.length} Customers (< ${config.asrThresholdPercent}%)*`;

  const body = alerts.map(formatCustomerBlock).join('\n\n');
  const footer = `Window: Last ${config.windowMinutes} mins (${windowInfo.startDt} to ${windowInfo.endDt} UTC)`;

  return `${header}\n\n${body}\n\n_${footer}_`;
}

export function formatRecoveryMessage(recoveries, config) {
  const header =
    recoveries.length === 1
      ? `✅ *ASR RECOVERED (>= ${config.asrThresholdPercent}%)*`
      : `✅ *ASR RECOVERED — ${recoveries.length} Customers (>= ${config.asrThresholdPercent}%)*`;

  const body = recoveries.map(formatCustomerBlock).join('\n\n');
  return `${header}\n\n${body}`;
}

/**
 * Decides which customers need an alert or a recovery message.
 * It does NOT save anything. Call commitAlerts / commitRecoveries only
 * AFTER the WhatsApp message was sent successfully, so a failed send
 * is retried on the next check instead of being lost.
 */
export async function evaluateStats(statsResult, config) {
  const state = await loadState();

  const now = Date.now();
  const cooldownMs = config.alertCooldownMinutes * 60 * 1000;

  const alertsToSend = [];
  const recoveriesToSend = [];

  for (const stat of statsResult.stats) {
    const prev = state.customers[stat.customerId] || { inAlert: false, lastAlertAt: 0 };
    const hasEnoughTraffic = stat.attempts >= config.minAttempts;

    if (hasEnoughTraffic && stat.asrPercent < config.asrThresholdPercent) {
      const cooldownElapsed = now - (prev.lastAlertAt || 0) >= cooldownMs;
      if (!prev.inAlert || cooldownElapsed) {
        alertsToSend.push(stat);
      }
    } else if (prev.inAlert && hasEnoughTraffic && stat.asrPercent >= config.asrThresholdPercent) {
      recoveriesToSend.push(stat);
    }
  }

  return { alertsToSend, recoveriesToSend };
}

/** Save "alert sent" state. Call only after the alert message was sent. */
export async function commitAlerts(stats) {
  if (stats.length === 0) return;
  const state = await loadState();
  const now = Date.now();
  for (const stat of stats) {
    state.customers[stat.customerId] = {
      inAlert: true,
      lastAlertAt: now,
      lastAsrPercent: Number(stat.asrPercent.toFixed(2)),
      customerName: stat.customerName,
    };
  }
  await saveState(state);
}

/** Save "recovered" state. Call only after the recovery message was sent (or skipped by config). */
export async function commitRecoveries(stats) {
  if (stats.length === 0) return;
  const state = await loadState();
  const now = Date.now();
  for (const stat of stats) {
    const prev = state.customers[stat.customerId] || {};
    state.customers[stat.customerId] = {
      inAlert: false,
      lastAlertAt: prev.lastAlertAt || 0,
      recoveredAt: now,
      lastAsrPercent: Number(stat.asrPercent.toFixed(2)),
      customerName: stat.customerName,
    };
  }
  await saveState(state);
}
