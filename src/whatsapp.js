import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

const AUTH_DIR = path.resolve(process.cwd(), 'auth_info_baileys');

export class WhatsAppClient {
  constructor(config) {
    this.config = config;
    this.sock = null;
    this.isReady = false;
    this.isConnecting = false;
    this.stopped = false;
    this.readyResolvers = [];
  }

  async connect() {
    if (this.isConnecting || this.stopped) return;
    this.isConnecting = true;

    try {
      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = undefined;
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['ConnexCS ASR Bot', 'Chrome', '1.0.0'],
      });

      this.sock = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          console.log('\n[WhatsApp] Scan this QR code with your bot WhatsApp app (Linked Devices -> Link a Device):');
          qrcode.generate(qr, { small: true });
        }

        if (connection === 'open') {
          this.isReady = true;
          this.isConnecting = false;
          console.log('[WhatsApp] Connected and ready to send alerts!');
          while (this.readyResolvers.length > 0) {
            const resolve = this.readyResolvers.shift();
            resolve();
          }
        }

        if (connection === 'close') {
          this.isReady = false;
          this.isConnecting = false;

          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;

          if (loggedOut) {
            console.error(
              '[WhatsApp] Session logged out. Delete the "auth_info_baileys" folder and restart to scan a new QR code.'
            );
            process.exit(1);
          }

          if (!this.stopped) {
            const reason = lastDisconnect?.error?.message || `code ${statusCode || 'unknown'}`;
            console.warn(`[WhatsApp] Disconnected (${reason}). Reconnecting in 5s...`);
            setTimeout(() => {
              this.connect().catch((err) => {
                console.error('[WhatsApp] Reconnect error:', err.message);
              });
            }, 5000);
          }
        }
      });
    } catch (err) {
      this.isConnecting = false;
      throw err;
    }
  }

  waitUntilReady(timeoutMs = 120000) {
    if (this.isReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyResolvers.indexOf(onReady);
        if (idx !== -1) this.readyResolvers.splice(idx, 1);
        reject(new Error('Timed out waiting for WhatsApp connection (scan QR code if shown).'));
      }, timeoutMs);

      const onReady = () => {
        clearTimeout(timer);
        resolve();
      };

      this.readyResolvers.push(onReady);
    });
  }

  async resolveRecipients() {
    const jids = [];

    if (this.config.targetNumber) {
      let jid = `${this.config.targetNumber}@s.whatsapp.net`;
      try {
        const lookup = await this.sock.onWhatsApp(this.config.targetNumber);
        if (Array.isArray(lookup) && lookup[0]?.exists && lookup[0]?.jid) {
          jid = lookup[0].jid;
        }
      } catch {
        // Fallback to standard JID format
      }
      jids.push({ label: `+${this.config.targetNumber}`, jid });
    }

    if (this.config.targetGroupName) {
      const groups = await this.sock.groupFetchAllParticipating();
      const targetLower = this.config.targetGroupName.toLowerCase();
      const match = Object.values(groups).find(
        (g) => (g.subject || '').trim().toLowerCase() === targetLower
      );
      if (!match) {
        const available = Object.values(groups)
          .map((g) => g.subject)
          .filter(Boolean)
          .join(', ');
        throw new Error(
          `WhatsApp group "${this.config.targetGroupName}" not found. Available groups: ${available || 'none'}`
        );
      }
      jids.push({ label: `Group "${match.subject}"`, jid: match.id });
    }

    return jids;
  }

  async sendAlert(text) {
    await this.waitUntilReady();
    const recipients = await this.resolveRecipients();

    for (const target of recipients) {
      await this.sock.sendMessage(target.jid, { text });
      console.log(`[WhatsApp] Sent message to ${target.label}`);
    }
  }

  async close() {
    this.stopped = true;
    this.isReady = false;
    try {
      this.sock?.end?.();
    } catch {
      // Ignore close errors on exit
    }
  }
}
