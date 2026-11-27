// Tranquil Pay — multi-user demo wallet server
// Pure Node.js (no dependencies). DEMO MONEY ONLY. Not for real funds.
// Data is stored in data.json next to this file (created on first run).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

function loadData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { users: [], transactions: [] }; }
}
function saveData(d) { fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2)); }

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function newToken() { return crypto.randomBytes(24).toString('hex'); }

const sessions = new Map(); // token -> userId
const pendings = new Map(); // email -> { name, phone, email, salt, passwordHash, codeHash, expires, attempts }

// ---------- Email sending (Resend) ----------
// Set RESEND_API_KEY in the environment (Render dashboard) to send real emails.
// MAIL_FROM defaults to Resend's test sender, which can only deliver to the
// Resend account owner's own email. Verify the tranquilpay.app domain in
// Resend and set MAIL_FROM=verify@tranquilpay.app to send to anyone.
async function sendVerificationEmail(to, code) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.log(`[DEV] Verification code for ${to}: ${code}`); return { sent: false, dev: true }; }
  const from = process.env.MAIL_FROM || 'Tranquil Pay <onboarding@resend.dev>';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [to],
      subject: 'Your Tranquil Pay verification code',
      text: `Welcome to Tranquil Pay.\n\nYour verification code is: ${code}\n\nIt expires in 10 minutes. If you did not sign up, ignore this email.`,
      html: `<div style="font-family:system-ui,sans-serif;background:#070B16;color:#EAF0FA;padding:24px"><h2 style="margin:0 0 8px">Tranquil Pay</h2><p>Your verification code is:</p><p style="font-size:32px;font-weight:800;letter-spacing:6px;color:#7FB0FF">${code}</p><p style="color:#93A5C4">It expires in 10 minutes. If you did not sign up, ignore this email.</p></div>`,
    }),
  });
  if (!r.ok) { console.error('Resend error:', r.status, await r.text()); return { sent: false, dev: false }; }
  return { sent: true, dev: false };
}
function hashCode(code, salt) { return crypto.scryptSync(String(code), salt, 32).toString('hex'); }

function send(res, code, obj, type = 'application/json') {
  const body = type === 'application/json' ? JSON.stringify(obj) : obj;
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
function authUser(req, db) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const uid = sessions.get(token);
  return db.users.find((u) => u.id === uid) || null;
}
function publicUser(u) {
  return { id: u.id, name: u.name, phone: u.phone, email: u.email || '', accountNumber: u.accountNumber, balance: u.balance };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const db = loadData();

  // ---------- API ----------
  if (url.pathname === '/api/register' && req.method === 'POST') {
    const { name, phone, email, password } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!name || !phone || !password || String(password).length < 4)
      return send(res, 400, { error: 'Name, phone and a password of 4+ characters are required.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
      return send(res, 400, { error: 'Enter a valid email address.' });
    if (db.users.some((u) => u.phone === phone))
      return send(res, 400, { error: 'That phone number is already registered.' });
    if (db.users.some((u) => u.email === cleanEmail))
      return send(res, 400, { error: 'That email is already registered. Log in instead.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const code = String(crypto.randomInt(100000, 1000000));
    pendings.set(cleanEmail, {
      name: String(name).trim(),
      phone: String(phone).trim(),
      email: cleanEmail,
      salt, passwordHash: hashPassword(String(password), salt),
      codeHash: hashCode(code, salt),
      expires: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    });
    const mail = await sendVerificationEmail(cleanEmail, code);
    const out = { needsCode: true, email: cleanEmail, emailSent: mail.sent };
    if (mail.dev) out.devCode = code; // only when no email provider is configured yet
    return send(res, 200, out);
  }

  if (url.pathname === '/api/register/verify' && req.method === 'POST') {
    const { email, code } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    const p = pendings.get(cleanEmail);
    if (!p) return send(res, 400, { error: 'No pending sign-up for that email. Start again.' });
    if (Date.now() > p.expires) { pendings.delete(cleanEmail); return send(res, 400, { error: 'Code expired. Start again to get a new one.' }); }
    p.attempts += 1;
    if (p.attempts > 5) { pendings.delete(cleanEmail); return send(res, 400, { error: 'Too many wrong attempts. Start again.' }); }
    if (hashCode(String(code || '').trim(), p.salt) !== p.codeHash)
      return send(res, 400, { error: 'Wrong code. Check your email and try again.' });
    pendings.delete(cleanEmail);
    if (db.users.some((u) => u.phone === p.phone))
      return send(res, 400, { error: 'That phone number is already registered.' });
    const user = {
      id: crypto.randomUUID(),
      name: p.name,
      phone: p.phone,
      email: p.email,
      accountNumber: String(p.phone).replace(/\D/g, '').slice(-10).padStart(10, '0'),
      salt: p.salt, passwordHash: p.passwordHash,
      balance: 0,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user); saveData(db);
    const token = newToken(); sessions.set(token, user.id);
    return send(res, 200, { token, user: publicUser(user) });
  }

  if (url.pathname === '/api/register/resend' && req.method === 'POST') {
    const { email } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    const p = pendings.get(cleanEmail);
    if (!p) return send(res, 400, { error: 'No pending sign-up for that email. Start again.' });
    const code = String(crypto.randomInt(100000, 1000000));
    p.codeHash = hashCode(code, p.salt);
    p.expires = Date.now() + 10 * 60 * 1000;
    p.attempts = 0;
    const mail = await sendVerificationEmail(cleanEmail, code);
    const out = { needsCode: true, email: cleanEmail, emailSent: mail.sent };
    if (mail.dev) out.devCode = code;
    return send(res, 200, out);
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    const { phone, password } = await readBody(req);
    const user = db.users.find((u) => u.phone === phone);
    if (!user || hashPassword(String(password || ''), user.salt) !== user.passwordHash)
      return send(res, 401, { error: 'Wrong phone number or password.' });
    const token = newToken(); sessions.set(token, user.id);
    return send(res, 200, { token, user: publicUser(user) });
  }

  if (url.pathname === '/api/me' && req.method === 'GET') {
    const user = authUser(req, db);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    return send(res, 200, { user: publicUser(user) });
  }

  if (url.pathname === '/api/add-money' && req.method === 'POST') {
    const user = authUser(req, db);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const { amount } = await readBody(req);
    const amt = Math.round(Number(amount));
    if (!amt || amt <= 0 || amt > 1000000) return send(res, 400, { error: 'Enter a valid amount.' });
    user.balance += amt;
    db.transactions.push({ id: crypto.randomUUID(), type: 'credit', from: 'Demo funding', to: user.accountNumber, toName: user.name, amount: amt, note: 'Added demo money', at: new Date().toISOString(), userId: user.id });
    saveData(db);
    return send(res, 200, { user: publicUser(user) });
  }

  if (url.pathname === '/api/transfer' && req.method === 'POST') {
    const user = authUser(req, db);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const { accountNumber, amount, note } = await readBody(req);
    const amt = Math.round(Number(amount));
    if (!amt || amt <= 0) return send(res, 400, { error: 'Enter a valid amount.' });
    if (user.balance < amt) return send(res, 400, { error: 'Insufficient demo balance.' });
    const recipient = db.users.find((u) => u.accountNumber === String(accountNumber).trim());
    if (!recipient) return send(res, 404, { error: 'No Tranquil Pay user with that account number.' });
    if (recipient.id === user.id) return send(res, 400, { error: 'You cannot send to yourself.' });
    user.balance -= amt; recipient.balance += amt;
    const at = new Date().toISOString();
    db.transactions.push({ id: crypto.randomUUID(), type: 'debit', from: user.accountNumber, fromName: user.name, to: recipient.accountNumber, toName: recipient.name, amount: amt, note: note || '', at, userId: user.id });
    db.transactions.push({ id: crypto.randomUUID(), type: 'credit', from: user.accountNumber, fromName: user.name, to: recipient.accountNumber, toName: recipient.name, amount: amt, note: note || '', at, userId: recipient.id });
    saveData(db);
    return send(res, 200, { user: publicUser(user), recipientName: recipient.name });
  }

  if (url.pathname === '/api/spend' && req.method === 'POST') {
    const user = authUser(req, db);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const b = await readBody(req);
    const amount = Math.round(Number(b.amount));
    const label = String(b.label || 'Purchase').slice(0, 80);
    if (!amount || amount <= 0) return send(res, 400, { error: 'Enter a valid amount.' });
    if (user.balance < amount) return send(res, 400, { error: 'Insufficient demo balance.' });
    user.balance -= amount;
    db.transactions.push({ id: crypto.randomUUID(), type: 'debit', from: user.accountNumber, fromName: user.name, to: '', toName: label, amount, note: label, at: new Date().toISOString(), userId: user.id });
    saveData(db);
    return send(res, 200, { user: publicUser(user) });
  }

  if (url.pathname === '/api/history' && req.method === 'GET') {
    const user = authUser(req, db);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const mine = db.transactions.filter((t) => t.userId === user.id).slice(-50).reverse();
    return send(res, 200, { transactions: mine });
  }

  if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found.' });

  // ---------- Static front-end ----------
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  let filePath = path.join(PUBLIC_DIR, file);
  if (!fs.existsSync(filePath)) filePath = path.join(__dirname, file);
  if ((!filePath.startsWith(PUBLIC_DIR) && !filePath.startsWith(__dirname)) || !fs.existsSync(filePath)) return send(res, 404, 'Not found', 'text/plain');
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
  return send(res, 200, fs.readFileSync(filePath), types[path.extname(filePath)] || 'text/plain');
});

server.listen(PORT, () => console.log(`Tranquil Pay demo running on http://localhost:${PORT}`));
