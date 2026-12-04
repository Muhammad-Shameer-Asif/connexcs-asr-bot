
# ConnexCS 24/7 ASR WhatsApp Alert Bot (100% Free)

Monitors **all active customers** in ConnexCS and automatically sends a WhatsApp message to **`+92 347 0106117`** whenever any customer's **ASR drops below 10%** (with smart anti-spam filters).

## Recommended Rules Included
- **Customers:** All customers (`ONLY_CUSTOMER_IDS` blank = all)
- **ASR Threshold:** `< 10%`
- **Time Window:** Last **15 minutes**
- **Minimum Attempts:** `50` calls (avoids false alarms during low-traffic night hours)
- **Check Interval:** Every **5 minutes**
- **Alert Cooldown:** **30 minutes** before repeating an alert for the same customer
- **Recovery Alert:** Sends `✅ ASR RECOVERED` when ASR returns to `>= 10%`

---

## Step 1: Install Node.js on Your Windows VPS (2 minutes)
1. Log into your Windows VPS via Remote Desktop (RDP).
2. Download and install **Node.js LTS (v20 or v22)** from: https://nodejs.org
   *(Click **Next → Next → Install** with default options.)*
3. Copy this `connexcs-asr-bot` folder onto your VPS (for example `C:\connexcs-asr-bot`).

---

## Step 2: Create a Free Opaque Token in ConnexCS
1. Log into `https://app.connexcs.com`
2. In the left sidebar, go to **Setup → Integrations → Opaque Tokens**.
3. Create a new token (give it read access to Customers & CDRs).
4. Copy the token — it looks like `cxo.xxxxxxxx.yyyyyyyy`.

---

## Step 3: Configure `.env`
1. Inside `C:\connexcs-asr-bot`, copy `.env.example` and rename the copy to `.env`.
2. Open `.env` in Notepad and paste your token:
   ```env
   CONNEXCS_OPAQUE_TOKEN=cxo.your_actual_token_here
   TARGET_WHATSAPP_NUMBER=923470106117
   ASR_THRESHOLD_PERCENT=10
   ```
3. Save and close Notepad.

---

## Step 4: Install & Test on Your VPS
Open **Command Prompt** or **PowerShell** inside `C:\connexcs-asr-bot`:

1. Install packages (one-time):
   ```cmd
   npm install
   ```
2. Test ConnexCS API connection (verifies your token and shows live ASR):
   ```cmd
   npm run test-api
   ```
3. Test WhatsApp & scan the QR code (one-time):
   ```cmd
   npm run test-wa
   ```
   - A **QR code** will print in the terminal.
   - Open WhatsApp on a **secondary/bot phone** → **Linked Devices → Link a Device** → scan it.
   - `+92 347 0106117` should receive a test message!

---

## Step 5: Run 24/7 on Windows VPS
**Easiest way:** Double-click `start-bot.bat` (or run it in PowerShell). It runs forever and automatically restarts if it ever crashes.

**Even better (auto-starts if the VPS reboots):**
1. Install PM2 once:
   ```cmd
   npm install -g pm2
   ```
2. Start the bot in the background:
   ```cmd
   pm2 start src/index.js --name connexcs-asr-bot
   pm2 save
   ```
   To view live logs anytime: `pm2 logs connexcs-asr-bot`
=======
# connexcs-asr-bot
Free ConnexCS ASR monitor with WhatsApp alerts for VoIP carriers, built with Node.js.
