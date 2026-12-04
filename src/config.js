import 'dotenv/config';

function parseCsvSet(value) {
  if (!value || !value.trim()) return new Set();
  return new Set(
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

function parsePositiveNumber(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid number for ${name}: "${value}"`);
  }
  return num;
}

export function normalizePhoneNumber(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

export function loadConfig({ requireConnexcs = true, requireWhatsApp = true } = {}) {
  const baseUrl = (process.env.CONNEXCS_BASE_URL || 'https://app.connexcs.com').replace(/\/+$/, '');
  const opaqueToken = (process.env.CONNEXCS_OPAQUE_TOKEN || '').trim();
  const targetNumber = normalizePhoneNumber(process.env.TARGET_WHATSAPP_NUMBER || '');
  const targetGroupName = (process.env.TARGET_WHATSAPP_GROUP_NAME || '').trim();

  if (requireConnexcs && (!opaqueToken || opaqueToken.includes('REPLACE_WITH'))) {
    throw new Error(
      'Missing CONNEXCS_OPAQUE_TOKEN in .env. Generate one in ConnexCS -> Setup -> Integrations -> Opaque Tokens.'
    );
  }

  if (requireWhatsApp && !targetNumber && !targetGroupName) {
    throw new Error(
      'Set TARGET_WHATSAPP_NUMBER (or TARGET_WHATSAPP_GROUP_NAME) in .env.'
    );
  }

  return {
    baseUrl,
    opaqueToken,
    asrThresholdPercent: parsePositiveNumber(process.env.ASR_THRESHOLD_PERCENT, 10, 'ASR_THRESHOLD_PERCENT'),
    windowMinutes: parsePositiveNumber(process.env.WINDOW_MINUTES, 15, 'WINDOW_MINUTES'),
    minAttempts: parsePositiveNumber(process.env.MIN_ATTEMPTS, 50, 'MIN_ATTEMPTS'),
    checkIntervalMinutes: parsePositiveNumber(process.env.CHECK_INTERVAL_MINUTES, 5, 'CHECK_INTERVAL_MINUTES'),
    alertCooldownMinutes: parsePositiveNumber(process.env.ALERT_COOLDOWN_MINUTES, 30, 'ALERT_COOLDOWN_MINUTES'),
    sendRecoveryAlert: String(process.env.SEND_RECOVERY_ALERT || 'true').toLowerCase() !== 'false',
    onlyCustomerIds: parseCsvSet(process.env.ONLY_CUSTOMER_IDS),
    ignoreCustomerIds: parseCsvSet(process.env.IGNORE_CUSTOMER_IDS),
    targetNumber,
    targetGroupName,
  };
}
