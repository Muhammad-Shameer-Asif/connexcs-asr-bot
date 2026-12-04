import { loadConfig } from './config.js';
import { fetchAllCustomerStats } from './connexcs.js';
import {
  commitAlerts,
  commitRecoveries,
  evaluateStats,
  formatAlertMessage,
  formatDuration,
  formatRecoveryMessage,
} from './monitor.js';
import { WhatsAppClient } from './whatsapp.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function printStatsSummary(result, config) {
  console.log(
    `\n[Monitor] Checked ${result.stats.length} customers (${result.mode} mode) | Window: ${result.startDt} -> ${result.endDt} UTC`
  );

  const active = result.stats
    .filter((s) => s.attempts > 0)
    .sort((a, b) => a.asrPercent - b.asrPercent);

  if (active.length === 0) {
    console.log('[Monitor] No call traffic found in this time window.');
    return;
  }

  for (const s of active) {
    const flag =
      s.attempts >= config.minAttempts && s.asrPercent < config.asrThresholdPercent
        ? ' [LOW ASR!]'
        : s.attempts < config.minAttempts
          ? ` [attempts < ${config.minAttempts}, skipped]`
          : '';
    console.log(
      `  - ${s.customerName} (${s.customerId}): ASR=${s.asrPercent.toFixed(1)}% | Attempts=${s.attempts} | Connected=${s.connected} | ACD=${formatDuration(s.acdSeconds)}${flag}`
    );
  }
}

async function runCheckCycle(config, whatsapp) {
  const result = await fetchAllCustomerStats(config);
  printStatsSummary(result, config);

  const { alertsToSend, recoveriesToSend } = await evaluateStats(result, config);

  // State is saved ONLY after the message was sent successfully.
  // If sending fails, it throws, nothing is saved, and the next check retries.
  if (alertsToSend.length > 0) {
    const msg = formatAlertMessage(alertsToSend, config, result);
    await whatsapp.sendAlert(msg);
    await commitAlerts(alertsToSend);
  }

  if (recoveriesToSend.length > 0) {
    if (config.sendRecoveryAlert) {
      const msg = formatRecoveryMessage(recoveriesToSend, config);
      await whatsapp.sendAlert(msg);
    }
    await commitRecoveries(recoveriesToSend);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const isTestApi = args.has('--test-api');
  const isTestWa = args.has('--test-wa');
  const isOnce = args.has('--once');

  if (isTestApi) {
    const config = loadConfig({ requireConnexcs: true, requireWhatsApp: false });
    const result = await fetchAllCustomerStats(config);
    printStatsSummary(result, config);
    console.log('\n✅ ConnexCS API test passed!');
    return;
  }

  if (isTestWa) {
    const config = loadConfig({ requireConnexcs: false, requireWhatsApp: true });
    const whatsapp = new WhatsAppClient(config);
    await whatsapp.connect();
    await whatsapp.sendAlert(
      '✅ *ConnexCS ASR Bot Test*\nWhatsApp alert connection is working! You will receive alerts here whenever any customer ASR drops below ' +
        `${config.asrThresholdPercent}%.`
    );
    console.log('✅ Test WhatsApp message sent! Closing...');
    await sleep(5000);
    await whatsapp.close();
    process.exit(0);
  }

  const config = loadConfig({ requireConnexcs: true, requireWhatsApp: true });
  const whatsapp = new WhatsAppClient(config);

  console.log('==============================================');
  console.log(' ConnexCS 24/7 ASR WhatsApp Alert Bot');
  console.log('==============================================');
  console.log(` ASR Threshold : < ${config.asrThresholdPercent}%`);
  console.log(` Time Window   : Last ${config.windowMinutes} minutes`);
  console.log(` Min Attempts  : ${config.minAttempts}`);
  console.log(` Check Every   : ${config.checkIntervalMinutes} minutes`);
  console.log(` Cooldown      : ${config.alertCooldownMinutes} minutes`);
  console.log(` Target Number : +${config.targetNumber || 'not set'}`);
  if (config.targetGroupName) {
    console.log(` Target Group  : ${config.targetGroupName}`);
  }
  console.log('==============================================\n');

  await whatsapp.connect();
  await whatsapp.waitUntilReady();

  if (isOnce) {
    await runCheckCycle(config, whatsapp);
    await sleep(5000);
    await whatsapp.close();
    process.exit(0);
  }

  let running = false;
  const executeSafely = async () => {
    if (running) {
      console.warn('[Monitor] Previous check is still running; skipping this tick.');
      return;
    }
    running = true;
    try {
      await runCheckCycle(config, whatsapp);
    } catch (err) {
      console.error(`[Monitor] Check failed: ${err.message} (will retry on the next check)`);
    } finally {
      running = false;
    }
  };

  await executeSafely();

  const intervalMs = config.checkIntervalMinutes * 60 * 1000;
  const timer = setInterval(executeSafely, intervalMs);

  const shutdown = async () => {
    console.log('\n[Bot] Shutting down...');
    clearInterval(timer);
    await whatsapp.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`\n❌ Fatal error: ${err.message}`);
  process.exit(1);
});
