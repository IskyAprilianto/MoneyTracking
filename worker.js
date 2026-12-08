const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const encoder = new TextEncoder();
const sessionLifetime = 8 * 60 * 60;
const passwordIterations = 100000;

function validSecrets(env) {
  return typeof env.SESSION_SECRET === 'string' && encoder.encode(env.SESSION_SECRET).length >= 32 &&
    typeof env.SUPERADMIN_USERNAME === 'string' && /^[a-zA-Z0-9._-]{3,32}$/.test(env.SUPERADMIN_USERNAME) &&
    typeof env.SUPERADMIN_PASSWORD === 'string' && env.SUPERADMIN_PASSWORD.length >= 12;
}

function constantTimeEqual(left, right) {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

function encodeBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0));
}

async function signSession(userId, expiry, secret) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${userId}.${expiry}`)));
  return `${userId}.${expiry}.${encodeBase64Url(signature)}`;
}

async function validSession(request, secret) {
  const cookie = request.headers.get('Cookie') || '';
  const token = cookie.split(';').map(part => part.trim()).find(part => part.startsWith('rf_session='))?.slice('rf_session='.length);
  if (!token) return false;
  const [userIdText, expiry, signature] = token.split('.');
  const now = Math.floor(Date.now() / 1000);
  const userId = Number(userIdText);
  const timestamp = Number(expiry);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(timestamp) || timestamp <= now ||
      timestamp > now + sessionLifetime + 60 || !signature) return false;
  return constantTimeEqual(await signSession(userId, expiry, secret), token) ? userId : false;
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const hash = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: decodeBase64Url(salt),
    iterations: passwordIterations,
    hash: 'SHA-256'
  }, key, 256);
  return encodeBase64Url(new Uint8Array(hash));
}

function validUsername(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{3,32}$/.test(value)) {
    throw error('Username harus 3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.');
  }
  return value;
}

async function sessionResponse(user, env, request) {
  const expiry = String(Math.floor(Date.now() / 1000) + sessionLifetime);
  const token = await signSession(user.id, expiry, env.SESSION_SECRET);
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return json({ authenticated: true, username: user.username }, 200, {
    'Set-Cookie': `rf_session=${token}; HttpOnly${secure}; SameSite=Strict; Path=/; Max-Age=${sessionLifetime}`,
    'Cache-Control': 'no-store'
  });
}

async function ensureSuperAdmin(env) {
  let admin = await first(env.DB, "SELECT id, username FROM users WHERE role = 'superadmin'");
  if (admin) return admin;
  const username = validUsername(env.SUPERADMIN_USERNAME);
  if (await first(env.DB, 'SELECT id FROM users WHERE username = ?', username)) {
    throw error('Username superadmin sudah dipakai akun lain. Atur SUPERADMIN_USERNAME yang berbeda.', 500);
  }
  const salt = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(env.SUPERADMIN_PASSWORD, salt);
  await run(env.DB, `INSERT INTO users (username, password_hash, password_salt, role, active)
    VALUES (?, ?, ?, 'superadmin', 1)`, username, hash, salt);
  admin = await first(env.DB, "SELECT id, username FROM users WHERE role = 'superadmin'");
  return admin;
}

async function login(request, env) {
  if (!validSecrets(env)) return json({ error: 'Autentikasi belum dikonfigurasi.' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Permintaan login tidak valid.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Permintaan login tidak valid.' }, 400);
  await ensureSuperAdmin(env);
  let username;
  try { username = validUsername(body.username); } catch { return json({ error: 'Username atau password salah.' }, 401); }
  const user = await first(env.DB, 'SELECT id, username, password_hash, password_salt FROM users WHERE username = ? AND active = 1', username);
  const hash = user && typeof body.password === 'string'
    ? await passwordHash(body.password, user.password_salt)
    : '';
  if (!user || !constantTimeEqual(hash, user.password_hash)) return json({ error: 'Username atau password salah.' }, 401);
  return sessionResponse(user, env, request);
}

function text(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw error(`${label} wajib diisi (maksimal ${max} karakter).`);
  }
  return value.trim();
}

function amount(value) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw error('Nominal harus berupa bilangan Rupiah positif.');
  return parsed;
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw error('Tanggal transaksi tidak valid.');
  }
  return value;
}

const first = async (db, sql, ...values) => db.prepare(sql).bind(...values).first();
const all = async (db, sql, ...values) => (await db.prepare(sql).bind(...values).all()).results;
const run = async (db, sql, ...values) => db.prepare(sql).bind(...values).run();

async function accountRows(db, userId) {
  return all(db, `SELECT a.id, a.name, a.kind, a.opening_balance,
    a.opening_balance + COALESCE(SUM(
      CASE
        WHEN t.type = 'income' AND t.account_id = a.id THEN t.amount
        WHEN t.type = 'expense' AND t.account_id = a.id THEN -t.amount
        WHEN t.type = 'transfer' AND t.account_id = a.id THEN -t.amount
        WHEN t.type = 'transfer' AND t.destination_account_id = a.id THEN t.amount
        ELSE 0
      END
    ), 0) AS balance
    FROM accounts a LEFT JOIN transactions t
      ON (t.account_id = a.id OR t.destination_account_id = a.id) AND t.user_id = a.user_id
    WHERE a.user_id = ? GROUP BY a.id ORDER BY a.id`, userId);
}

async function ensureAccount(db, id, userId) {
  const account = await first(db, 'SELECT id FROM accounts WHERE id = ? AND user_id = ?', Number(id), userId);
  if (!account) throw error('Rekening tidak ditemukan.');
  return account.id;
}

async function transactionInput(db, body, userId, existing = {}) {
  const type = body.type ?? existing.type;
  if (!['income', 'expense', 'transfer'].includes(type)) throw error('Jenis transaksi tidak valid.');
  const accountId = await ensureAccount(db, body.accountId ?? existing.account_id, userId);
  const destinationAccountId = type === 'transfer'
    ? await ensureAccount(db, body.destinationAccountId ?? existing.destination_account_id, userId)
    : null;
  if (destinationAccountId === accountId) throw error('Rekening asal dan tujuan harus berbeda.');
  return {
    type,
    amount: amount(body.amount ?? existing.amount),
    category: text(body.category ?? existing.category, 'Kategori', 80),
    description: String(body.description ?? existing.description ?? '').trim().slice(0, 160),
    transactionDate: date(body.transactionDate ?? existing.transaction_date),
    accountId,
    destinationAccountId,
    note: String(body.note ?? existing.note ?? '').trim().slice(0, 500),
    paymentMethod: String(body.paymentMethod ?? existing.payment_method ?? '').trim().slice(0, 50)
  };
}

async function transactionList(db, url, userId) {
  const conditions = ['t.user_id = ?'];
  const values = [userId];
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const type = url.searchParams.get('type');
  const category = url.searchParams.get('category');
  const search = url.searchParams.get('search');
  if (from) { conditions.push('t.transaction_date >= ?'); values.push(date(from)); }
  if (to) { conditions.push('t.transaction_date <= ?'); values.push(date(to)); }
  if (['income', 'expense', 'transfer'].includes(type)) { conditions.push('t.type = ?'); values.push(type); }
  if (category) { conditions.push('t.category = ?'); values.push(category); }
  if (search) {
    conditions.push('(t.description LIKE ? OR t.category LIKE ? OR t.note LIKE ?)');
    const term = `%${search.slice(0, 80)}%`;
    values.push(term, term, term);
  }
  const order = url.searchParams.get('sort') === 'amount' ? 't.amount DESC, t.id DESC' : 't.transaction_date DESC, t.id DESC';
  return all(db, `SELECT t.*, a.name AS account_name, d.name AS destination_account_name
    FROM transactions t JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
    LEFT JOIN accounts d ON d.id = t.destination_account_id AND d.user_id = t.user_id
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY ${order}`, ...values);
}

async function summary(db, url, userId) {
  const today = new Date().toISOString().slice(0, 10);
  const from = date(url.searchParams.get('from') || `${today.slice(0, 7)}-01`);
  const to = date(url.searchParams.get('to') || today);
  const rows = await all(db, `SELECT type, category, amount, description, transaction_date
    FROM transactions WHERE user_id = ? AND transaction_date BETWEEN ? AND ? ORDER BY amount DESC`, userId, from, to);
  const accounts = await accountRows(db, userId);
  const incomes = rows.filter(row => row.type === 'income').reduce((sum, row) => sum + row.amount, 0);
  const expenses = rows.filter(row => row.type === 'expense').reduce((sum, row) => sum + row.amount, 0);
  const expensesByCategory = new Map();
  for (const row of rows.filter(item => item.type === 'expense')) {
    expensesByCategory.set(row.category, (expensesByCategory.get(row.category) || 0) + row.amount);
  }
  const categories = [...expensesByCategory].map(([category, value]) => ({ category, amount: value }))
    .sort((a, b) => b.amount - a.amount);
  const currentMonth = to.slice(0, 7);
  const budgets = await all(db, 'SELECT category, amount FROM budgets WHERE user_id = ? AND month = ?', userId, currentMonth);
  const monthlySpentRows = await all(db, `SELECT category, SUM(amount) AS amount FROM transactions
    WHERE user_id = ? AND type = 'expense' AND transaction_date LIKE ? GROUP BY category`, userId, `${currentMonth}%`);
  const spent = Object.fromEntries(monthlySpentRows.map(item => [item.category, item.amount]));
  const monthlySpent = monthlySpentRows.reduce((sum, item) => sum + item.amount, 0);
  const goals = await all(db, `SELECT g.id, g.name, g.target_amount, g.target_date,
    COALESCE(SUM(m.amount), 0) AS saved FROM goals g LEFT JOIN goal_movements m
      ON m.goal_id = g.id AND m.user_id = g.user_id
    WHERE g.user_id = ? GROUP BY g.id ORDER BY g.id DESC`, userId);
  const monthly = await all(db, `SELECT strftime('%Y-%m', transaction_date) AS month,
    SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS income,
    SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS expense
    FROM transactions WHERE user_id = ? AND transaction_date >= date(?, '-5 months') AND transaction_date <= ?
    GROUP BY month ORDER BY month`, userId, `${to.slice(0, 7)}-01`, to);
  return {
    from, to, accounts, totalBalance: accounts.reduce((sum, account) => sum + account.balance, 0),
    incomes, expenses, savingsRate: incomes ? Math.max(0, Math.round((incomes - expenses) / incomes * 100)) : 0,
    budgetTotal: budgets.reduce((sum, budget) => sum + budget.amount, 0),
    budgetRemaining: budgets.reduce((sum, budget) => sum + budget.amount, 0) - monthlySpent,
    categories, largestExpense: rows.find(row => row.type === 'expense') || null,
    goals: goals.map(goal => ({ ...goal, progress: Math.min(100, Math.round(goal.saved / goal.target_amount * 100)) })),
    transactions: (await transactionList(db, new URL(`/api/transactions?from=${from}&to=${to}`, url), userId)).slice(0, 8),
    monthly,
    budgetAlerts: budgets.map(budget => ({
      ...budget, spent: spent[budget.category] || 0,
      ratio: (spent[budget.category] || 0) / budget.amount
    })).filter(budget => budget.ratio >= 0.8)
  };
}

async function createTransaction(db, body, userId) {
  const input = await transactionInput(db, body, userId);
  const key = `${userId}:${text(body.idempotencyKey, 'Kunci transaksi', 100)}`;
  const existing = await first(db, 'SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', userId, key);
  if (existing) return { ...existing, duplicate: true };
  await run(db, `INSERT INTO transactions
    (user_id, idempotency_key, type, amount, category, description, transaction_date, account_id,
     destination_account_id, note, payment_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  userId, key, input.type, input.amount, input.category, input.description, input.transactionDate,
  input.accountId, input.destinationAccountId, input.note, input.paymentMethod);
  return first(db, 'SELECT * FROM transactions WHERE user_id = ? AND idempotency_key = ?', userId, key);
}

async function createGoalMovement(db, goalId, body, userId) {
  const id = Number(goalId);
  if (!await first(db, 'SELECT id FROM goals WHERE id = ? AND user_id = ?', id, userId)) throw error('Target tabungan tidak ditemukan.', 404);
  const key = `${userId}:${body.idempotencyKey ? text(body.idempotencyKey, 'Kunci mutasi', 100) : `goal-${id}-${crypto.randomUUID()}`}`;
  const duplicate = await first(db, `SELECT gm.goal_id FROM transactions t JOIN goal_movements gm
    ON gm.transaction_id = t.id WHERE t.idempotency_key = ? AND gm.user_id = ?`, key, userId);
  if (duplicate) {
    if (duplicate.goal_id !== id) throw error('Kunci mutasi sudah digunakan oleh tujuan lain.');
    return first(db, 'SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ? AND user_id = ?', id, userId);
  }
  if (await first(db, 'SELECT id FROM transactions WHERE user_id = ? AND idempotency_key = ?', userId, key)) throw error('Kunci mutasi sudah digunakan oleh transaksi lain.');
  const accountId = await ensureAccount(db, body.accountId, userId);
  const savingsAccountId = await ensureAccount(db, body.savingsAccountId, userId);
  if (savingsAccountId === accountId) throw error('Rekening tabungan harus berbeda dengan rekening sumber atau tujuan.');
  const value = amount(body.amount);
  const direction = body.direction === 'withdraw' ? -1 : body.direction === 'deposit' ? 1 : 0;
  if (!direction) throw error('Jenis mutasi tidak valid.');
  if (direction < 0) {
    const saved = await first(db, 'SELECT COALESCE(SUM(amount), 0) AS amount FROM goal_movements WHERE goal_id = ? AND user_id = ?', id, userId);
    if (value > saved.amount) throw error('Penarikan melebihi saldo pada tujuan tabungan.');
  }
  const movementDate = date(body.movementDate);
  const note = String(body.note || '').slice(0, 500);
  await db.batch([
    db.prepare(`INSERT INTO transactions
      (user_id, idempotency_key, type, amount, category, description, transaction_date, account_id, destination_account_id, note)
      VALUES (?, ?, 'transfer', ?, 'Tabungan', ?, ?, ?, ?, ?)`)
      .bind(userId, key, value, direction > 0 ? 'Setoran tabungan' : 'Penarikan tabungan', movementDate,
        direction > 0 ? accountId : savingsAccountId, direction > 0 ? savingsAccountId : accountId, note),
    db.prepare(`INSERT INTO goal_movements (user_id, goal_id, account_id, amount, movement_date, note, transaction_id)
      VALUES (?, ?, ?, ?, ?, ?, (SELECT id FROM transactions WHERE idempotency_key = ? AND user_id = ?))`)
      .bind(userId, id, accountId, value * direction, movementDate, note, key, userId)
  ]);
  return first(db, 'SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ? AND user_id = ?', id, userId);
}

async function handleApi(request, env, url, user) {
  const db = env.DB;
  const userId = user.id;
  const method = request.method;
  const route = url.pathname;
  const body = ['POST', 'PUT', 'PATCH'].includes(method)
    ? await request.json().catch(() => { throw error('Isi permintaan JSON tidak valid.'); })
    : {};

  if (route === '/api/config' && method === 'GET') {
    return json({ storage: 'cloudflare-d1', backups: false, username: user.username, role: user.role });
  }
  if (route.startsWith('/api/admin/')) {
    if (user.role !== 'superadmin') throw error('Akses khusus superadmin.', 403);
    if (route === '/api/admin/users' && method === 'GET') {
      return json(await all(db, 'SELECT id, username, role, active, created_at FROM users ORDER BY role, username'));
    }
    if (route === '/api/admin/users' && method === 'POST') {
      const username = validUsername(body.username);
      if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) {
        throw error('Password harus 12–128 karakter.');
      }
      const salt = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await passwordHash(body.password, salt);
      const result = await run(db, `INSERT INTO users (username, password_hash, password_salt, role, active)
        VALUES (?, ?, ?, 'user', 1) ON CONFLICT(username) DO NOTHING`, username, hash, salt);
      if (result.meta.changes !== 1) throw error('Username sudah digunakan.', 409);
      return json(await first(db, "SELECT id, username, role, active, created_at FROM users WHERE username = ?", username), 201);
    }
    const adminUserMatch = route.match(/^\/api\/admin\/users\/(\d+)$/);
    if (adminUserMatch && method === 'PUT') {
      const id = Number(adminUserMatch[1]);
      const existing = await first(db, "SELECT id, username, password_hash, password_salt FROM users WHERE id = ? AND role = 'user'", id);
      if (!existing) throw error('Akun pengguna tidak ditemukan.', 404);
      const username = validUsername(body.username);
      if (await first(db, 'SELECT id FROM users WHERE username = ? AND id <> ?', username, id)) {
        throw error('Username sudah digunakan.', 409);
      }
      let hash = existing.password_hash;
      let salt = existing.password_salt;
      if (body.password !== undefined && body.password !== '') {
        if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) {
          throw error('Password baru harus 12–128 karakter.');
        }
        salt = encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
        hash = await passwordHash(body.password, salt);
      }
      const result = await run(db, `UPDATE OR IGNORE users SET username = ?, password_hash = ?, password_salt = ?
        WHERE id = ? AND role = 'user'`, username, hash, salt, id);
      if (result.meta.changes !== 1) {
        const stillExists = await first(db, "SELECT id FROM users WHERE id = ? AND role = 'user'", id);
        throw error(stillExists ? 'Username sudah digunakan.' : 'Akun pengguna tidak ditemukan.', stillExists ? 409 : 404);
      }
      return json(await first(db, "SELECT id, username, role, active, created_at FROM users WHERE id = ?", id));
    }
    if (adminUserMatch && method === 'DELETE') {
      const id = Number(adminUserMatch[1]);
      if (!await first(db, "SELECT id FROM users WHERE id = ? AND role = 'user'", id)) {
        throw error('Akun pengguna tidak ditemukan.', 404);
      }
      await db.batch([
        db.prepare('DELETE FROM goal_movements WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM transactions WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM goals WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM budgets WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM accounts WHERE user_id = ?').bind(id),
        db.prepare("DELETE FROM users WHERE id = ? AND role = 'user'").bind(id)
      ]);
      return json({ deleted: true });
    }
    throw error('Endpoint admin tidak ditemukan.', 404);
  }
  if (route === '/api/summary' && method === 'GET') return json(await summary(db, url, userId));
  if (route === '/api/accounts' && method === 'GET') return json(await accountRows(db, userId));
  if (route === '/api/accounts' && method === 'POST') {
    const name = text(body.name, 'Nama rekening', 60);
    const kind = text(body.kind, 'Jenis rekening', 40);
    const openingBalance = Number(body.openingBalance || 0);
    if (!Number.isSafeInteger(openingBalance) || openingBalance < 0) throw error('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    const result = await run(db, 'INSERT INTO accounts (user_id, name, kind, opening_balance) VALUES (?, ?, ?, ?)', userId, name, kind, openingBalance);
    return json(await first(db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', result.meta.last_row_id, userId), 201);
  }
  const accountMatch = route.match(/^\/api\/accounts\/(\d+)$/);
  if (accountMatch && method === 'PUT') {
    const id = Number(accountMatch[1]);
    const current = await first(db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', id, userId);
    if (!current) throw error('Rekening tidak ditemukan.', 404);
    const name = text(body.name ?? current.name, 'Nama rekening', 60);
    const kind = text(body.kind ?? current.kind, 'Jenis rekening', 40);
    const opening = Number(body.openingBalance ?? current.opening_balance);
    if (!Number.isSafeInteger(opening) || opening < 0) throw error('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    await run(db, 'UPDATE accounts SET name = ?, kind = ?, opening_balance = ? WHERE id = ? AND user_id = ?', name, kind, opening, id, userId);
    return json((await accountRows(db, userId)).find(item => item.id === id));
  }
  if (accountMatch && method === 'DELETE') {
    const id = Number(accountMatch[1]);
    if (!await first(db, 'SELECT id FROM accounts WHERE id = ? AND user_id = ?', id, userId)) throw error('Rekening tidak ditemukan.', 404);
    const history = await first(db, 'SELECT 1 FROM transactions WHERE user_id = ? AND (account_id = ? OR destination_account_id = ?) LIMIT 1', userId, id, id);
    const movement = await first(db, 'SELECT 1 FROM goal_movements WHERE user_id = ? AND account_id = ? LIMIT 1', userId, id);
    if (history || movement) throw error('Rekening memiliki riwayat transaksi atau tabungan dan tidak dapat dihapus. Edit nama rekening atau hapus riwayat terkait terlebih dahulu.');
    await run(db, 'DELETE FROM accounts WHERE id = ? AND user_id = ?', id, userId);
    return json({ deleted: true });
  }
  if (route === '/api/transactions' && method === 'GET') return json(await transactionList(db, url, userId));
  if (route === '/api/transactions' && method === 'POST') return json(await createTransaction(db, body, userId), 201);
  const transactionMatch = route.match(/^\/api\/transactions\/(\d+)$/);
  if (transactionMatch && method === 'PUT') {
    const id = Number(transactionMatch[1]);
    const existing = await first(db, 'SELECT * FROM transactions WHERE id = ? AND user_id = ?', id, userId);
    if (!existing) throw error('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer') throw error('Transfer tidak dapat diedit dari riwayat transaksi.');
    const item = await transactionInput(db, body, userId, existing);
    await run(db, `UPDATE transactions SET type = ?, amount = ?, category = ?, description = ?, transaction_date = ?,
      account_id = ?, note = ?, payment_method = ? WHERE id = ? AND user_id = ?`, item.type, item.amount, item.category,
    item.description, item.transactionDate, item.accountId, item.note, item.paymentMethod, id, userId);
    return json(await first(db, 'SELECT * FROM transactions WHERE id = ? AND user_id = ?', id, userId));
  }
  if (transactionMatch && method === 'DELETE') {
    const id = Number(transactionMatch[1]);
    const existing = await first(db, 'SELECT id, type FROM transactions WHERE id = ? AND user_id = ?', id, userId);
    if (!existing) throw error('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer' && await first(db, 'SELECT 1 FROM goal_movements WHERE transaction_id = ? AND user_id = ?', id, userId)) {
      throw error('Transfer yang terkait tujuan tabungan hanya dapat diubah dari riwayat tujuan.');
    }
    await run(db, 'DELETE FROM transactions WHERE id = ? AND user_id = ?', id, userId);
    return json({ deleted: true });
  }
  if (route === '/api/budgets' && method === 'GET') {
    const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw error('Bulan tidak valid.');
    return json(await all(db, 'SELECT * FROM budgets WHERE user_id = ? AND month = ? ORDER BY category', userId, month));
  }
  if (route === '/api/budgets' && method === 'PUT') {
    const month = text(body.month, 'Bulan', 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw error('Bulan tidak valid.');
    const category = text(body.category, 'Kategori', 80);
    await run(db, `INSERT INTO budgets (user_id, month, category, amount) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, month, category) DO UPDATE SET amount = excluded.amount`, userId, month, category, amount(body.amount));
    return json(await first(db, 'SELECT * FROM budgets WHERE user_id = ? AND month = ? AND category = ?', userId, month, category));
  }
  if (route === '/api/goals' && method === 'GET') return json((await summary(db, url, userId)).goals);
  if (route === '/api/goals' && method === 'POST') {
    const name = text(body.name, 'Nama target', 80);
    const target = amount(body.targetAmount);
    const targetDate = body.targetDate ? date(body.targetDate) : null;
    const result = await run(db, 'INSERT INTO goals (user_id, name, target_amount, target_date) VALUES (?, ?, ?, ?)', userId, name, target, targetDate);
    return json(await first(db, 'SELECT * FROM goals WHERE id = ? AND user_id = ?', result.meta.last_row_id, userId), 201);
  }
  const movementsMatch = route.match(/^\/api\/goals\/(\d+)\/movements$/);
  if (movementsMatch && method === 'GET') {
    const id = Number(movementsMatch[1]);
    if (!await first(db, 'SELECT id FROM goals WHERE id = ? AND user_id = ?', id, userId)) throw error('Target tabungan tidak ditemukan.', 404);
    return json(await all(db, `SELECT m.*, a.name AS account_name FROM goal_movements m
      JOIN accounts a ON a.id = m.account_id AND a.user_id = m.user_id
      WHERE m.goal_id = ? AND m.user_id = ? ORDER BY m.movement_date DESC, m.id DESC`, id, userId));
  }
  if (movementsMatch && method === 'POST') return json(await createGoalMovement(db, movementsMatch[1], body, userId), 201);
  throw error('Endpoint tidak ditemukan.', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/login' && request.method === 'GET') {
      return env.ASSETS.fetch(request);
    }
    if (path === '/login.js' && request.method === 'GET') {
      return env.ASSETS.fetch(request);
    }
    if (path === '/auth/login') {
      if (request.method !== 'POST') return json({ error: 'Metode tidak diizinkan.' }, 405);
      try { return await login(request, env); } catch (cause) {
        const status = cause.status || 500;
        if (status === 500) console.error('Authentication error:', cause);
        return json({ error: status === 500 ? 'Autentikasi gagal karena kesalahan server.' : cause.message }, status);
      }
    }
    if (path === '/auth/logout' && request.method === 'POST') {
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return json({ loggedOut: true }, 200, {
        'Set-Cookie': `rf_session=; HttpOnly${secure}; SameSite=Strict; Path=/; Max-Age=0`,
        'Cache-Control': 'no-store'
      });
    }
    if (!validSecrets(env)) {
      if (path.startsWith('/api/')) return json({ error: 'Login belum dikonfigurasi untuk aplikasi ini.' }, 503);
      return Response.redirect(new URL('/login', url), 302);
    }
    const userId = await validSession(request, env.SESSION_SECRET);
    if (!userId) {
      if (path.startsWith('/api/')) return json({ error: 'Sesi berakhir. Silakan masuk kembali.' }, 401);
      return Response.redirect(new URL('/login', url), 302);
    }
    const user = await first(env.DB, 'SELECT id, username, role FROM users WHERE id = ? AND active = 1', userId);
    if (!user) {
      if (path.startsWith('/api/')) return json({ error: 'Akun tidak aktif. Hubungi superadmin.' }, 403);
      return Response.redirect(new URL('/login', url), 302);
    }
    if (path.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url, user);
      } catch (cause) {
        const status = cause.status || 500;
        if (status === 500) console.error('Worker API error:', cause);
        return json({ error: status === 500 ? 'Terjadi kesalahan pada server.' : cause.message }, status);
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Aset frontend belum dikonfigurasi.', { status: 500 });
  }
};
