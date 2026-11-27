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
  return { id: u.id, name: u.name, phone: u.phone, accountNumber: u.accountNumber, balance: u.balance };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const db = loadData();

  // ---------- API ----------
  if (url.pathname === '/api/register' && req.method === 'POST') {
    const { name, phone, password } = await readBody(req);
    if (!name || !phone || !password || String(password).length < 4)
      return send(res, 400, { error: 'Name, phone and a password of 4+ characters are required.' });
    if (db.users.some((u) => u.phone === phone))
      return send(res, 400, { error: 'That phone number is already registered.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: crypto.randomUUID(),
      name: String(name).trim(),
      phone: String(phone).trim(),
      accountNumber: String(phone).replace(/\D/g, '').slice(-10).padStart(10, '0'),
      salt, passwordHash: hashPassword(String(password), salt),
      balance: 0,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user); saveData(db);
    const token = newToken(); sessions.set(token, user.id);
    return send(res, 200, { token, user: publicUser(user) });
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
