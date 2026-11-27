# Tranquil Pay — multi-user demo (Option 2)

A real shared wallet app: friends create their own accounts and can send
**demo money to each other** inside the app. Tested locally: two accounts,
add money, transfer, balances updated correctly on both sides.

**DEMO ONLY.** No real money moves. Passwords are hashed, but this is a
prototype — friends must NOT reuse a real banking password, and it must not
be used for real funds. Real money requires the CAC registration and a
CBN-licensed partner (Paystack / Flutterwave / Monnify) integration.

## How it works
- Register with name + phone + password. Your account number is the last
  10 digits of your phone number.
- Add demo money, send to any other registered user by account number,
  see full history. Everyone shares one server, so transfers land instantly
  in the other person's wallet.

## Run it on your HP laptop (same Wi-Fi test)
1. Install Node.js from nodejs.org (LTS version).
2. Copy this `tranquil-pay` folder to the laptop.
3. Open a terminal in the folder and run: `node server.js`
4. On your phone browser go to `http://<laptop-IP>:3000` (find the IP with
   `ipconfig` on Windows). Friends on the same Wi-Fi can open it too.

## Put it online so friends anywhere can use it (free tier)
Easiest: **Render** (render.com) or **Railway** (railway.app)
1. Create a free account and a free GitHub account if you don't have one.
2. Push this folder to a GitHub repo (or use Render's manual deploy).
3. Create a "Web Service", build command: none, start command: `node server.js`
4. Render gives you a public link like `https://tranquil-pay.onrender.com` —
   WhatsApp that link to friends; they register and you're all connected.

Note: on free tiers the data file resets if the service is redeployed or
sleeps and wipes storage. For a lasting version, the next upgrade is a real
database (e.g. free Postgres on Render/Neon) — ask Scout when you're ready.

## Files
- `server.js` — the whole backend (accounts, wallets, transfers), no dependencies
- `public/index.html` — the app front-end (deep blue & black, Tranquil Pay logo)
- `data.json` — created automatically; holds demo accounts and transactions
