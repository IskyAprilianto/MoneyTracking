const json = (body, status = 200) => Response.json(body, { status });
const error = (message, status = 400) => Object.assign(new Error(message), { status });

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

async function accountRows(db) {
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
    FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id OR t.destination_account_id = a.id
    GROUP BY a.id ORDER BY a.id`);
}

async function ensureAccount(db, id) {
  const account = await first(db, 'SELECT id FROM accounts WHERE id = ?', Number(id));
  if (!account) throw error('Rekening tidak ditemukan.');
  return account.id;
}

async function transactionInput(db, body, existing = {}) {
  const type = body.type ?? existing.type;
  if (!['income', 'expense', 'transfer'].includes(type)) throw error('Jenis transaksi tidak valid.');
  const accountId = await ensureAccount(db, body.accountId ?? existing.account_id);
  const destinationAccountId = type === 'transfer'
    ? await ensureAccount(db, body.destinationAccountId ?? existing.destination_account_id)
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

async function transactionList(db, url) {
  const conditions = [];
  const values = [];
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
    FROM transactions t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN accounts d ON d.id = t.destination_account_id
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY ${order}`, ...values);
}

async function summary(db, url) {
  const today = new Date().toISOString().slice(0, 10);
  const from = date(url.searchParams.get('from') || `${today.slice(0, 7)}-01`);
  const to = date(url.searchParams.get('to') || today);
  const rows = await all(db, `SELECT type, category, amount, description, transaction_date
    FROM transactions WHERE transaction_date BETWEEN ? AND ? ORDER BY amount DESC`, from, to);
  const accounts = await accountRows(db);
  const incomes = rows.filter(row => row.type === 'income').reduce((sum, row) => sum + row.amount, 0);
  const expenses = rows.filter(row => row.type === 'expense').reduce((sum, row) => sum + row.amount, 0);
  const expensesByCategory = new Map();
  for (const row of rows.filter(item => item.type === 'expense')) {
    expensesByCategory.set(row.category, (expensesByCategory.get(row.category) || 0) + row.amount);
  }
  const categories = [...expensesByCategory].map(([category, value]) => ({ category, amount: value }))
    .sort((a, b) => b.amount - a.amount);
  const currentMonth = to.slice(0, 7);
  const budgets = await all(db, 'SELECT category, amount FROM budgets WHERE month = ?', currentMonth);
  const monthlySpentRows = await all(db, `SELECT category, SUM(amount) AS amount FROM transactions
    WHERE type = 'expense' AND transaction_date LIKE ? GROUP BY category`, `${currentMonth}%`);
  const spent = Object.fromEntries(monthlySpentRows.map(item => [item.category, item.amount]));
  const monthlySpent = monthlySpentRows.reduce((sum, item) => sum + item.amount, 0);
  const goals = await all(db, `SELECT g.id, g.name, g.target_amount, g.target_date,
    COALESCE(SUM(m.amount), 0) AS saved FROM goals g LEFT JOIN goal_movements m ON m.goal_id = g.id
    GROUP BY g.id ORDER BY g.id DESC`);
  const monthly = await all(db, `SELECT strftime('%Y-%m', transaction_date) AS month,
    SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS income,
    SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS expense
    FROM transactions WHERE transaction_date >= date(?, '-5 months') AND transaction_date <= ?
    GROUP BY month ORDER BY month`, `${to.slice(0, 7)}-01`, to);
  return {
    from, to, accounts, totalBalance: accounts.reduce((sum, account) => sum + account.balance, 0),
    incomes, expenses, savingsRate: incomes ? Math.max(0, Math.round((incomes - expenses) / incomes * 100)) : 0,
    budgetTotal: budgets.reduce((sum, budget) => sum + budget.amount, 0),
    budgetRemaining: budgets.reduce((sum, budget) => sum + budget.amount, 0) - monthlySpent,
    categories, largestExpense: rows.find(row => row.type === 'expense') || null,
    goals: goals.map(goal => ({ ...goal, progress: Math.min(100, Math.round(goal.saved / goal.target_amount * 100)) })),
    transactions: (await transactionList(db, new URL(`/api/transactions?from=${from}&to=${to}`, url))).slice(0, 8),
    monthly,
    budgetAlerts: budgets.map(budget => ({
      ...budget, spent: spent[budget.category] || 0,
      ratio: (spent[budget.category] || 0) / budget.amount
    })).filter(budget => budget.ratio >= 0.8)
  };
}

async function createTransaction(db, body) {
  const input = await transactionInput(db, body);
  const key = text(body.idempotencyKey, 'Kunci transaksi', 100);
  const existing = await first(db, 'SELECT * FROM transactions WHERE idempotency_key = ?', key);
  if (existing) return { ...existing, duplicate: true };
  await run(db, `INSERT INTO transactions
    (idempotency_key, type, amount, category, description, transaction_date, account_id,
     destination_account_id, note, payment_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  key, input.type, input.amount, input.category, input.description, input.transactionDate,
  input.accountId, input.destinationAccountId, input.note, input.paymentMethod);
  return first(db, 'SELECT * FROM transactions WHERE idempotency_key = ?', key);
}

async function createGoalMovement(db, goalId, body) {
  const id = Number(goalId);
  if (!await first(db, 'SELECT id FROM goals WHERE id = ?', id)) throw error('Target tabungan tidak ditemukan.', 404);
  const key = body.idempotencyKey ? text(body.idempotencyKey, 'Kunci mutasi', 100) : `goal-${id}-${crypto.randomUUID()}`;
  const duplicate = await first(db, `SELECT gm.goal_id FROM transactions t JOIN goal_movements gm
    ON gm.transaction_id = t.id WHERE t.idempotency_key = ?`, key);
  if (duplicate) {
    if (duplicate.goal_id !== id) throw error('Kunci mutasi sudah digunakan oleh tujuan lain.');
    return first(db, 'SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ?', id);
  }
  if (await first(db, 'SELECT id FROM transactions WHERE idempotency_key = ?', key)) throw error('Kunci mutasi sudah digunakan oleh transaksi lain.');
  const accountId = await ensureAccount(db, body.accountId);
  const savingsAccountId = await ensureAccount(db, body.savingsAccountId);
  if (savingsAccountId === accountId) throw error('Rekening tabungan harus berbeda dengan rekening sumber atau tujuan.');
  const value = amount(body.amount);
  const direction = body.direction === 'withdraw' ? -1 : body.direction === 'deposit' ? 1 : 0;
  if (!direction) throw error('Jenis mutasi tidak valid.');
  if (direction < 0) {
    const saved = await first(db, 'SELECT COALESCE(SUM(amount), 0) AS amount FROM goal_movements WHERE goal_id = ?', id);
    if (value > saved.amount) throw error('Penarikan melebihi saldo pada tujuan tabungan.');
  }
  const movementDate = date(body.movementDate);
  const note = String(body.note || '').slice(0, 500);
  await db.batch([
    db.prepare(`INSERT INTO transactions
      (idempotency_key, type, amount, category, description, transaction_date, account_id, destination_account_id, note)
      VALUES (?, 'transfer', ?, 'Tabungan', ?, ?, ?, ?, ?)`)
      .bind(key, value, direction > 0 ? 'Setoran tabungan' : 'Penarikan tabungan', movementDate,
        direction > 0 ? accountId : savingsAccountId, direction > 0 ? savingsAccountId : accountId, note),
    db.prepare(`INSERT INTO goal_movements (goal_id, account_id, amount, movement_date, note, transaction_id)
      VALUES (?, ?, ?, ?, ?, (SELECT id FROM transactions WHERE idempotency_key = ?))`)
      .bind(id, accountId, value * direction, movementDate, note, key)
  ]);
  return first(db, 'SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ?', id);
}

async function handleApi(request, env, url) {
  const db = env.DB;
  const method = request.method;
  const route = url.pathname;
  const body = method === 'GET' || method === 'HEAD' ? {} : await request.json().catch(() => { throw error('Isi permintaan JSON tidak valid.'); });

  if (route === '/api/config' && method === 'GET') return json({ storage: 'cloudflare-d1', backups: false });
  if (route === '/api/summary' && method === 'GET') return json(await summary(db, url));
  if (route === '/api/accounts' && method === 'GET') return json(await accountRows(db));
  if (route === '/api/accounts' && method === 'POST') {
    const name = text(body.name, 'Nama rekening', 60);
    const kind = text(body.kind, 'Jenis rekening', 40);
    const openingBalance = Number(body.openingBalance || 0);
    if (!Number.isSafeInteger(openingBalance) || openingBalance < 0) throw error('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    const result = await run(db, 'INSERT INTO accounts (name, kind, opening_balance) VALUES (?, ?, ?)', name, kind, openingBalance);
    return json(await first(db, 'SELECT * FROM accounts WHERE id = ?', result.meta.last_row_id), 201);
  }
  const accountMatch = route.match(/^\/api\/accounts\/(\d+)$/);
  if (accountMatch && method === 'PUT') {
    const id = Number(accountMatch[1]);
    const current = await first(db, 'SELECT * FROM accounts WHERE id = ?', id);
    if (!current) throw error('Rekening tidak ditemukan.', 404);
    const name = text(body.name ?? current.name, 'Nama rekening', 60);
    const kind = text(body.kind ?? current.kind, 'Jenis rekening', 40);
    const opening = Number(body.openingBalance ?? current.opening_balance);
    if (!Number.isSafeInteger(opening) || opening < 0) throw error('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    await run(db, 'UPDATE accounts SET name = ?, kind = ?, opening_balance = ? WHERE id = ?', name, kind, opening, id);
    return json((await accountRows(db)).find(item => item.id === id));
  }
  if (accountMatch && method === 'DELETE') {
    const id = Number(accountMatch[1]);
    if (!await first(db, 'SELECT id FROM accounts WHERE id = ?', id)) throw error('Rekening tidak ditemukan.', 404);
    const history = await first(db, 'SELECT 1 FROM transactions WHERE account_id = ? OR destination_account_id = ? LIMIT 1', id, id);
    const movement = await first(db, 'SELECT 1 FROM goal_movements WHERE account_id = ? LIMIT 1', id);
    if (history || movement) throw error('Rekening memiliki riwayat transaksi atau tabungan dan tidak dapat dihapus. Edit nama rekening atau hapus riwayat terkait terlebih dahulu.');
    await run(db, 'DELETE FROM accounts WHERE id = ?', id);
    return json({ deleted: true });
  }
  if (route === '/api/transactions' && method === 'GET') return json(await transactionList(db, url));
  if (route === '/api/transactions' && method === 'POST') return json(await createTransaction(db, body), 201);
  const transactionMatch = route.match(/^\/api\/transactions\/(\d+)$/);
  if (transactionMatch && method === 'PUT') {
    const id = Number(transactionMatch[1]);
    const existing = await first(db, 'SELECT * FROM transactions WHERE id = ?', id);
    if (!existing) throw error('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer') throw error('Transfer tidak dapat diedit dari riwayat transaksi.');
    const item = await transactionInput(db, body, existing);
    await run(db, `UPDATE transactions SET type = ?, amount = ?, category = ?, description = ?, transaction_date = ?,
      account_id = ?, note = ?, payment_method = ? WHERE id = ?`, item.type, item.amount, item.category,
    item.description, item.transactionDate, item.accountId, item.note, item.paymentMethod, id);
    return json(await first(db, 'SELECT * FROM transactions WHERE id = ?', id));
  }
  if (transactionMatch && method === 'DELETE') {
    const id = Number(transactionMatch[1]);
    const existing = await first(db, 'SELECT id, type FROM transactions WHERE id = ?', id);
    if (!existing) throw error('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer' && await first(db, 'SELECT 1 FROM goal_movements WHERE transaction_id = ?', id)) {
      throw error('Transfer yang terkait tujuan tabungan hanya dapat diubah dari riwayat tujuan.');
    }
    await run(db, 'DELETE FROM transactions WHERE id = ?', id);
    return json({ deleted: true });
  }
  if (route === '/api/budgets' && method === 'GET') {
    const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw error('Bulan tidak valid.');
    return json(await all(db, 'SELECT * FROM budgets WHERE month = ? ORDER BY category', month));
  }
  if (route === '/api/budgets' && method === 'PUT') {
    const month = text(body.month, 'Bulan', 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw error('Bulan tidak valid.');
    const category = text(body.category, 'Kategori', 80);
    await run(db, `INSERT INTO budgets (month, category, amount) VALUES (?, ?, ?)
      ON CONFLICT(month, category) DO UPDATE SET amount = excluded.amount`, month, category, amount(body.amount));
    return json(await first(db, 'SELECT * FROM budgets WHERE month = ? AND category = ?', month, category));
  }
  if (route === '/api/goals' && method === 'GET') return json((await summary(db, url)).goals);
  if (route === '/api/goals' && method === 'POST') {
    const name = text(body.name, 'Nama target', 80);
    const target = amount(body.targetAmount);
    const targetDate = body.targetDate ? date(body.targetDate) : null;
    const result = await run(db, 'INSERT INTO goals (name, target_amount, target_date) VALUES (?, ?, ?)', name, target, targetDate);
    return json(await first(db, 'SELECT * FROM goals WHERE id = ?', result.meta.last_row_id), 201);
  }
  const movementsMatch = route.match(/^\/api\/goals\/(\d+)\/movements$/);
  if (movementsMatch && method === 'GET') {
    const id = Number(movementsMatch[1]);
    if (!await first(db, 'SELECT id FROM goals WHERE id = ?', id)) throw error('Target tabungan tidak ditemukan.', 404);
    return json(await all(db, `SELECT m.*, a.name AS account_name FROM goal_movements m
      JOIN accounts a ON a.id = m.account_id WHERE m.goal_id = ? ORDER BY m.movement_date DESC, m.id DESC`, id));
  }
  if (movementsMatch && method === 'POST') return json(await createGoalMovement(db, movementsMatch[1], body), 201);
  throw error('Endpoint tidak ditemukan.', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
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
