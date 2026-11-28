// Tranquil Pay — multi-user demo wallet server
// Node.js server. DEMO MONEY ONLY. Not for real funds.
// Storage: if DATABASE_URL is set, data lives in Postgres (e.g. free Neon).
// Otherwise it falls back to data.json next to this file (created on first
// run) — handy for local development, but the file resets on free hosting.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- File storage (fallback, no DATABASE_URL) ----------
function loadData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { users: [], transactions: [] }; }
}
function saveData(d) { fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2)); }

function createFileStore() {
  return {
    async init() {},
    async userByPhone(phone) {
      return loadData().users.find((u) => u.phone === phone) || null;
    },
    async userByEmail(email) {
      return loadData().users.find((u) => u.email === email) || null;
    },
    async userById(id) {
      if (!id) return null;
      return loadData().users.find((u) => u.id === id) || null;
    },
    async userByAccount(accountNumber) {
      return loadData().users.find((u) => u.accountNumber === accountNumber) || null;
    },
    async insertUser(user) {
      const db = loadData();
      db.users.push(user);
      saveData(db);
      return user;
    },
    async updatePassword(userId, salt, passwordHash) {
      const db = loadData();
      const u = db.users.find((x) => x.id === userId);
      if (!u) return null;
      u.salt = salt;
      u.passwordHash = passwordHash;
      saveData(db);
      return u;
    },
    // Returns the updated user, or null if the user no longer exists.
    async credit(userId, amount, tx) {
      const db = loadData();
      const u = db.users.find((x) => x.id === userId);
      if (!u) return null;
      u.balance += amount;
      if (tx) db.transactions.push(tx);
      saveData(db);
      return u;
    },
    // Returns the updated user, or null if balance is insufficient.
    async debit(userId, amount, tx) {
      const db = loadData();
      const u = db.users.find((x) => x.id === userId);
      if (!u || u.balance < amount) return null;
      u.balance -= amount;
      if (tx) db.transactions.push(tx);
      saveData(db);
      return u;
    },
    // Returns the updated sender, or null if balance is insufficient.
    async transfer(fromId, toId, amount, debitTx, creditTx) {
      const db = loadData();
      const from = db.users.find((x) => x.id === fromId);
      const to = db.users.find((x) => x.id === toId);
      if (!from || !to || from.balance < amount) return null;
      from.balance -= amount;
      to.balance += amount;
      if (debitTx) db.transactions.push(debitTx);
      if (creditTx) db.transactions.push(creditTx);
      saveData(db);
      return from;
    },
    async history(userId) {
      return loadData().transactions.filter((t) => t.userId === userId).slice(-50).reverse();
    },
  };
}

// ---------- Postgres storage (DATABASE_URL set) ----------
// `pg` is required lazily here only, so file mode never needs it installed.
function createPgStore(connectionString) {
  const { Pool, types } = require('pg');
  types.setTypeParser(1700, (v) => parseFloat(v)); // numeric -> number
  const needsSsl = /neon\.tech|sslmode=require/i.test(connectionString);
  const pool = new Pool({
    connectionString,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 20000,
    keepAlive: true,
    statement_timeout: 20000,
    query_timeout: 25000,
  });
  pool.on('error', (err) => { console.error('PG pool error (ignored):', err.message); });

  const mapUser = (r) => r && ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email || '',
    salt: r.salt,
    passwordHash: r.password_hash,
    accountNumber: r.account_number,
    balance: Number(r.balance),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  });
  const mapTx = (r) => ({
    id: String(r.id),
    type: r.type,
    from: r.from_acct,
    fromName: r.from_name,
    to: r.to_acct,
    toName: r.to_name,
    amount: Number(r.amount),
    note: r.note,
    at: r.at instanceof Date ? r.at.toISOString() : r.at,
    userId: r.user_id,
  });
  const insertTx = (client, tx) => client.query(
    `INSERT INTO transactions (user_id, type, from_acct, from_name, to_acct, to_name, amount, note, at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [tx.userId, tx.type, tx.from ?? null, tx.fromName ?? null, tx.to ?? null, tx.toName ?? null, tx.amount, tx.note ?? '', tx.at]
  );

  return {
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id text PRIMARY KEY,
          name text NOT NULL,
          phone text UNIQUE NOT NULL,
          email text UNIQUE,
          password_hash text NOT NULL,
          salt text NOT NULL,
          account_number text NOT NULL,
          balance numeric NOT NULL DEFAULT 0,
          created_at timestamptz NOT NULL DEFAULT now()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS transactions (
          id serial PRIMARY KEY,
          user_id text NOT NULL REFERENCES users(id),
          type text NOT NULL,
          from_acct text,
          from_name text,
          to_acct text,
          to_name text,
          amount numeric NOT NULL,
          note text DEFAULT '',
          at timestamptz NOT NULL DEFAULT now()
        )`);
      await pool.query('CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id, id DESC)');
    },
    async userByPhone(phone) {
      const r = await pool.query('SELECT * FROM users WHERE phone = $1', [phone]);
      return mapUser(r.rows[0]);
    },
    async userByEmail(email) {
      const r = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
      return mapUser(r.rows[0]);
    },
    async userById(id) {
      if (!id) return null;
      const r = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
      return mapUser(r.rows[0]);
    },
    async userByAccount(accountNumber) {
      const r = await pool.query('SELECT * FROM users WHERE account_number = $1', [accountNumber]);
      return mapUser(r.rows[0]);
    },
    async insertUser(user) {
      const r = await pool.query(
        `INSERT INTO users (id, name, phone, email, password_hash, salt, account_number, balance, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [user.id, user.name, user.phone, user.email, user.passwordHash, user.salt, user.accountNumber, user.balance || 0, user.createdAt]
      );
      return mapUser(r.rows[0]);
    },
    async updatePassword(userId, salt, passwordHash) {
      const r = await pool.query(
        'UPDATE users SET salt = $2, password_hash = $3 WHERE id = $1 RETURNING *', [userId, salt, passwordHash]);
      return mapUser(r.rows[0]);
    },
    async credit(userId, amount, tx) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await client.query('UPDATE users SET balance = balance + $2 WHERE id = $1 RETURNING *', [userId, amount]);
        if (!r.rows[0]) { await client.query('ROLLBACK'); return null; }
        if (tx) await insertTx(client, tx);
        await client.query('COMMIT');
        return mapUser(r.rows[0]);
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
    },
    async debit(userId, amount, tx) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await client.query(
          'UPDATE users SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING *', [userId, amount]);
        if (!r.rows[0]) { await client.query('ROLLBACK'); return null; }
        if (tx) await insertTx(client, tx);
        await client.query('COMMIT');
        return mapUser(r.rows[0]);
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
    },
    async transfer(fromId, toId, amount, debitTx, creditTx) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ids = [fromId, toId].sort();
        const locked = await client.query('SELECT id FROM users WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
        if (locked.rows.length < 2) { await client.query('ROLLBACK'); return null; }
        const d = await client.query(
          'UPDATE users SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING *', [fromId, amount]);
        if (!d.rows[0]) { await client.query('ROLLBACK'); return null; }
        await client.query('UPDATE users SET balance = balance + $2 WHERE id = $1', [toId, amount]);
        if (debitTx) await insertTx(client, debitTx);
        if (creditTx) await insertTx(client, creditTx);
        await client.query('COMMIT');
        return mapUser(d.rows[0]);
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
    },
    async history(userId) {
      const r = await pool.query('SELECT * FROM transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [userId]);
      return r.rows.map(mapTx);
    },
  };
}

const store = process.env.DATABASE_URL ? createPgStore(process.env.DATABASE_URL) : createFileStore();

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function newToken() { return crypto.randomBytes(24).toString('hex'); }

const sessions = new Map(); // token -> userId
const pendings = new Map(); // email -> { name, phone, email, salt, passwordHash, codeHash, expires, attempts }
const resets = new Map(); // email -> { userId, email, salt, codeHash, expires, attempts }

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
async function sendPasswordResetEmail(to, code) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.log(`[DEV] Password reset code for ${to}: ${code}`); return { sent: false, dev: true }; }
  const from = process.env.MAIL_FROM || 'Tranquil Pay <onboarding@resend.dev>';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [to],
      subject: 'Reset your Tranquil Pay password',
      text: `You asked to reset your Tranquil Pay password.\n\nYour password reset code is: ${code}\n\nIt expires in 10 minutes. If you did not ask for this, ignore this email and your password will stay the same.`,
      html: `<div style="font-family:system-ui,sans-serif;background:#070B16;color:#EAF0FA;padding:24px"><h2 style="margin:0 0 8px">Tranquil Pay</h2><p>Your password reset code is:</p><p style="font-size:32px;font-weight:800;letter-spacing:6px;color:#7FB0FF">${code}</p><p style="color:#93A5C4">It expires in 10 minutes. If you did not ask for this, ignore this email and your password will stay the same.</p></div>`,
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
async function authUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  return store.userById(sessions.get(token));
}
function publicUser(u) {
  return { id: u.id, name: u.name, phone: u.phone, email: u.email || '', accountNumber: u.accountNumber, balance: u.balance };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {

  // ---------- API ----------
  if (url.pathname === '/api/register' && req.method === 'POST') {
    const { name, phone, email, password } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!name || !phone || !password || String(password).length < 4)
      return send(res, 400, { error: 'Name, phone and a password of 4+ characters are required.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
      return send(res, 400, { error: 'Enter a valid email address.' });
    if (await store.userByPhone(String(phone)))
      return send(res, 400, { error: 'That phone number is already registered.' });
    if (await store.userByEmail(cleanEmail))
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
    if (await store.userByPhone(p.phone))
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
    await store.insertUser(user);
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
    const user = await store.userByPhone(String(phone || ''));
    if (!user || hashPassword(String(password || ''), user.salt) !== user.passwordHash)
      return send(res, 401, { error: 'Wrong phone number or password.' });
    const token = newToken(); sessions.set(token, user.id);
    return send(res, 200, { token, user: publicUser(user) });
  }

  if (url.pathname === '/api/password/forgot' && req.method === 'POST') {
    const { email } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
      return send(res, 400, { error: 'Enter a valid email address.' });
    const user = await store.userByEmail(cleanEmail);
    if (!user)
      return send(res, 404, { error: 'No Tranquil Pay account uses that email. Check the email you signed up with.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const code = String(crypto.randomInt(100000, 1000000));
    resets.set(cleanEmail, {
      userId: user.id,
      email: cleanEmail,
      salt, codeHash: hashCode(code, salt),
      expires: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    });
    const mail = await sendPasswordResetEmail(cleanEmail, code);
    const out = { needsCode: true, email: cleanEmail, emailSent: mail.sent };
    if (mail.dev) out.devCode = code; // only when no email provider is configured yet
    return send(res, 200, out);
  }

  if (url.pathname === '/api/password/resend' && req.method === 'POST') {
    const { email } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    const p = resets.get(cleanEmail);
    if (!p) return send(res, 400, { error: 'No password reset in progress for that email. Start again.' });
    const code = String(crypto.randomInt(100000, 1000000));
    p.codeHash = hashCode(code, p.salt);
    p.expires = Date.now() + 10 * 60 * 1000;
    p.attempts = 0;
    const mail = await sendPasswordResetEmail(cleanEmail, code);
    const out = { needsCode: true, email: cleanEmail, emailSent: mail.sent };
    if (mail.dev) out.devCode = code;
    return send(res, 200, out);
  }

  if (url.pathname === '/api/password/reset' && req.method === 'POST') {
    const { email, code, newPassword } = await readBody(req);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!newPassword || String(newPassword).length < 4)
      return send(res, 400, { error: 'Choose a new password of 4+ characters.' });
    const p = resets.get(cleanEmail);
    if (!p) return send(res, 400, { error: 'No password reset in progress for that email. Start again.' });
    if (Date.now() > p.expires) { resets.delete(cleanEmail); return send(res, 400, { error: 'Code expired. Start again to get a new one.' }); }
    p.attempts += 1;
    if (p.attempts > 5) { resets.delete(cleanEmail); return send(res, 400, { error: 'Too many wrong attempts. Start again.' }); }
    if (hashCode(String(code || '').trim(), p.salt) !== p.codeHash)
      return send(res, 400, { error: 'Wrong code. Check your email and try again.' });
    resets.delete(cleanEmail);
    const salt = crypto.randomBytes(16).toString('hex');
    const updated = await store.updatePassword(p.userId, salt, hashPassword(String(newPassword), salt));
    if (!updated) return send(res, 404, { error: 'Account no longer exists.' });
    // Log out every existing session for this user, so the old login stops working.
    for (const [token, uid] of sessions) { if (uid === p.userId) sessions.delete(token); }
    return send(res, 200, { ok: true, message: 'Password reset. Log in with your new password.' });
  }

  if (url.pathname === '/api/me' && req.method === 'GET') {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    return send(res, 200, { user: publicUser(user) });
  }

  if (url.pathname === '/api/add-money' && req.method === 'POST') {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const { amount } = await readBody(req);
    const amt = Math.round(Number(amount));
    if (!amt || amt <= 0 || amt > 1000000) return send(res, 400, { error: 'Enter a valid amount.' });
    const updated = await store.credit(user.id, amt, { id: crypto.randomUUID(), type: 'credit', from: 'Demo funding', to: user.accountNumber, toName: user.name, amount: amt, note: 'Added demo money', at: new Date().toISOString(), userId: user.id });
    if (!updated) return send(res, 401, { error: 'Not logged in.' });
    return send(res, 200, { user: publicUser(updated) });
  }

  if (url.pathname === '/api/transfer' && req.method === 'POST') {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const { accountNumber, amount, note } = await readBody(req);
    const amt = Math.round(Number(amount));
    if (!amt || amt <= 0) return send(res, 400, { error: 'Enter a valid amount.' });
    if (user.balance < amt) return send(res, 400, { error: 'Insufficient demo balance.' });
    const recipient = await store.userByAccount(String(accountNumber || '').trim());
    if (!recipient) return send(res, 404, { error: 'No Tranquil Pay user with that account number.' });
    if (recipient.id === user.id) return send(res, 400, { error: 'You cannot send to yourself.' });
    const at = new Date().toISOString();
    const debitTx = { id: crypto.randomUUID(), type: 'debit', from: user.accountNumber, fromName: user.name, to: recipient.accountNumber, toName: recipient.name, amount: amt, note: note || '', at, userId: user.id };
    const creditTx = { id: crypto.randomUUID(), type: 'credit', from: user.accountNumber, fromName: user.name, to: recipient.accountNumber, toName: recipient.name, amount: amt, note: note || '', at, userId: recipient.id };
    const updated = await store.transfer(user.id, recipient.id, amt, debitTx, creditTx);
    if (!updated) return send(res, 400, { error: 'Insufficient demo balance.' });
    return send(res, 200, { user: publicUser(updated), recipientName: recipient.name });
  }

  if (url.pathname === '/api/spend' && req.method === 'POST') {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const b = await readBody(req);
    const amount = Math.round(Number(b.amount));
    const label = String(b.label || 'Purchase').slice(0, 80);
    if (!amount || amount <= 0) return send(res, 400, { error: 'Enter a valid amount.' });
    if (user.balance < amount) return send(res, 400, { error: 'Insufficient demo balance.' });
    const updated = await store.debit(user.id, amount, { id: crypto.randomUUID(), type: 'debit', from: user.accountNumber, fromName: user.name, to: '', toName: label, amount, note: label, at: new Date().toISOString(), userId: user.id });
    if (!updated) return send(res, 400, { error: 'Insufficient demo balance.' });
    return send(res, 200, { user: publicUser(updated) });
  }

  if (url.pathname === '/api/history' && req.method === 'GET') {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: 'Not logged in.' });
    const mine = await store.history(user.id);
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
  } catch (err) {
    console.error('Request error:', err);
    if (!res.headersSent) return send(res, 500, { error: 'Something went wrong. Try again.' });
    res.end();
  }
});

store.init()
  .then(() => console.log(process.env.DATABASE_URL ? 'Storage: Postgres (DATABASE_URL set)' : 'Storage: data.json file (no DATABASE_URL)'))
  .catch((err) => console.error('Storage init failed (continuing):', err.message))
  .finally(() => server.listen(PORT, () => console.log(`Tranquil Pay demo running on http://localhost:${PORT}`)));
