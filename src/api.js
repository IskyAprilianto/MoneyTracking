const fs = require('node:fs');
const path = require('node:path');
const { getDatabase, dataDirectory, replaceDatabase } = require('./database');

const backupDirectory = path.join(dataDirectory, 'backups');
fs.mkdirSync(backupDirectory, { recursive: true });

function badRequest(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function requiredText(value, label, maxLength = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    badRequest(`${label} wajib diisi (maksimal ${maxLength} karakter).`);
  }
  return value.trim();
}

function positiveAmount(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) badRequest('Nominal harus berupa bilangan Rupiah positif.');
  return amount;
}

function validDate(value) {
  const parsed = typeof value === 'string' ? new Date(`${value}T00:00:00.000Z`) : null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed?.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    badRequest('Tanggal transaksi tidak valid.');
  }
  return value;
}

function accountRows() {
  return getDatabase().prepare(`
    SELECT a.id, a.name, a.kind, a.opening_balance,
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
    GROUP BY a.id ORDER BY a.id
  `).all();
}

function ensureAccount(id) {
  const account = getDatabase().prepare('SELECT id FROM accounts WHERE id = ?').get(Number(id));
  if (!account) badRequest('Rekening tidak ditemukan.');
  return account.id;
}

function transactionInput(body, existing = null) {
  const type = body.type ?? existing?.type;
  if (!['income', 'expense', 'transfer'].includes(type)) badRequest('Jenis transaksi tidak valid.');
  const accountId = ensureAccount(body.accountId ?? existing?.account_id);
  const destinationAccountId = type === 'transfer'
    ? ensureAccount(body.destinationAccountId ?? existing?.destination_account_id)
    : null;
  if (destinationAccountId === accountId) badRequest('Rekening asal dan tujuan harus berbeda.');
  return {
    type,
    amount: positiveAmount(body.amount ?? existing?.amount),
    category: requiredText(body.category ?? existing?.category, 'Kategori', 80),
    description: String(body.description ?? existing?.description ?? '').trim().slice(0, 160),
    transactionDate: validDate(body.transactionDate ?? existing?.transaction_date),
    accountId,
    destinationAccountId,
    note: String(body.note ?? existing?.note ?? '').trim().slice(0, 500),
    paymentMethod: String(body.paymentMethod ?? existing?.payment_method ?? '').trim().slice(0, 50)
  };
}

function transactionList(url) {
  const conditions = [];
  const params = [];
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const type = url.searchParams.get('type');
  const category = url.searchParams.get('category');
  const search = url.searchParams.get('search');
  if (from) { conditions.push('t.transaction_date >= ?'); params.push(validDate(from)); }
  if (to) { conditions.push('t.transaction_date <= ?'); params.push(validDate(to)); }
  if (['income', 'expense', 'transfer'].includes(type)) { conditions.push('t.type = ?'); params.push(type); }
  if (category) { conditions.push('t.category = ?'); params.push(category); }
  if (search) {
    conditions.push('(t.description LIKE ? OR t.category LIKE ? OR t.note LIKE ?)');
    params.push(`%${search.slice(0, 80)}%`, `%${search.slice(0, 80)}%`, `%${search.slice(0, 80)}%`);
  }
  const order = url.searchParams.get('sort') === 'amount' ? 't.amount DESC, t.id DESC' : 't.transaction_date DESC, t.id DESC';
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return getDatabase().prepare(`
    SELECT t.*, a.name AS account_name, d.name AS destination_account_name
    FROM transactions t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN accounts d ON d.id = t.destination_account_id
    ${where} ORDER BY ${order}
  `).all(...params);
}

function summary(url) {
  const today = new Date().toISOString().slice(0, 10);
  const from = validDate(url.searchParams.get('from') || `${today.slice(0, 7)}-01`);
  const to = validDate(url.searchParams.get('to') || today);
  const rows = getDatabase().prepare(`
    SELECT type, category, amount, description, transaction_date
    FROM transactions WHERE transaction_date BETWEEN ? AND ? ORDER BY amount DESC
  `).all(from, to);
  const allAccounts = accountRows();
  const incomes = rows.filter(row => row.type === 'income').reduce((sum, row) => sum + row.amount, 0);
  const expenses = rows.filter(row => row.type === 'expense').reduce((sum, row) => sum + row.amount, 0);
  const totalBalance = allAccounts.reduce((sum, account) => sum + account.balance, 0);
  const expensesByCategory = Object.groupBy(rows.filter(row => row.type === 'expense'), row => row.category);
  const categories = Object.entries(expensesByCategory).map(([category, items]) => ({
    category,
    amount: items.reduce((sum, item) => sum + item.amount, 0)
  })).sort((a, b) => b.amount - a.amount);
  const currentMonth = to.slice(0, 7);
  const budgetRows = getDatabase().prepare('SELECT category, amount FROM budgets WHERE month = ?').all(currentMonth);
  const budgetTotal = budgetRows.reduce((sum, budget) => sum + budget.amount, 0);
  const monthExpenses = getDatabase().prepare(`
    SELECT category, SUM(amount) AS amount FROM transactions
    WHERE type = 'expense' AND transaction_date LIKE ? GROUP BY category
  `).all(`${currentMonth}%`);
  const spentByCategory = Object.fromEntries(monthExpenses.map(item => [item.category, item.amount]));
  const monthlySpent = monthExpenses.reduce((sum, item) => sum + item.amount, 0);
  const goals = getDatabase().prepare(`
    SELECT g.id, g.name, g.target_amount, g.target_date, COALESCE(SUM(m.amount), 0) AS saved
    FROM goals g LEFT JOIN goal_movements m ON m.goal_id = g.id GROUP BY g.id ORDER BY g.id DESC
  `).all();
  return {
    from, to, accounts: allAccounts, totalBalance, incomes, expenses,
    savingsRate: incomes ? Math.max(0, Math.round((incomes - expenses) / incomes * 100)) : 0,
    budgetTotal, budgetRemaining: budgetTotal - monthlySpent,
    categories, largestExpense: rows.find(row => row.type === 'expense') || null,
    goals: goals.map(goal => ({ ...goal, progress: Math.min(100, Math.round(goal.saved / goal.target_amount * 100)) })),
    transactions: transactionList(new URL(`http://local/api/transactions?from=${from}&to=${to}`)).slice(0, 8),
    monthly: getDatabase().prepare(`
      SELECT strftime('%Y-%m', transaction_date) AS month,
        SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS income,
        SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS expense
      FROM transactions WHERE transaction_date >= date(?, '-5 months') AND transaction_date <= ?
      GROUP BY month ORDER BY month
    `).all(`${to.slice(0, 7)}-01`, to),
    budgetAlerts: budgetRows.map(budget => ({
      ...budget,
      spent: spentByCategory[budget.category] || 0,
      ratio: (spentByCategory[budget.category] || 0) / budget.amount
    })).filter(budget => budget.ratio >= 0.8)
  };
}

function createTransaction(body) {
  const db = getDatabase();
  const input = transactionInput(body);
  const key = requiredText(body.idempotencyKey, 'Kunci transaksi', 100);
  const existing = db.prepare('SELECT id FROM transactions WHERE idempotency_key = ?').get(key);
  if (existing) return { ...db.prepare('SELECT * FROM transactions WHERE id = ?').get(existing.id), duplicate: true };
  db.prepare(`INSERT INTO transactions
    (idempotency_key, type, amount, category, description, transaction_date, account_id, destination_account_id, note, payment_method)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(key, input.type, input.amount, input.category, input.description, input.transactionDate,
      input.accountId, input.destinationAccountId, input.note, input.paymentMethod);
  return db.prepare('SELECT * FROM transactions WHERE id = last_insert_rowid()').get();
}

function createGoalMovement(goalId, body) {
  const db = getDatabase();
  const goal = db.prepare('SELECT id FROM goals WHERE id = ?').get(Number(goalId));
  if (!goal) badRequest('Target tabungan tidak ditemukan.', 404);
  const key = body.idempotencyKey
    ? requiredText(body.idempotencyKey, 'Kunci mutasi', 100)
    : `goal-${goalId}-${crypto.randomUUID()}`;
  const duplicate = db.prepare(`SELECT gm.goal_id FROM transactions t
    JOIN goal_movements gm ON gm.transaction_id = t.id WHERE t.idempotency_key = ?`).get(key);
  if (duplicate) {
    if (duplicate.goal_id !== Number(goalId)) badRequest('Kunci mutasi sudah digunakan oleh tujuan lain.');
    return db.prepare('SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ?').get(Number(goalId));
  }
  if (db.prepare('SELECT id FROM transactions WHERE idempotency_key = ?').get(key)) badRequest('Kunci mutasi sudah digunakan oleh transaksi lain.');
  const accountId = ensureAccount(body.accountId);
  const amount = positiveAmount(body.amount);
  const direction = body.direction === 'withdraw' ? -1 : body.direction === 'deposit' ? 1 : badRequest('Jenis mutasi tidak valid.');
  const savingsAccountId = ensureAccount(body.savingsAccountId);
  if (savingsAccountId === accountId) badRequest('Rekening tabungan harus berbeda dengan rekening sumber atau tujuan.');
  if (direction < 0) {
    const saved = db.prepare('SELECT COALESCE(SUM(amount), 0) AS amount FROM goal_movements WHERE goal_id = ?').get(Number(goalId)).amount;
    if (amount > saved) badRequest('Penarikan melebihi saldo pada tujuan tabungan.');
  }
  const movementDate = validDate(body.movementDate);
  const transactionId = db.prepare(`INSERT INTO transactions
    (idempotency_key, type, amount, category, description, transaction_date, account_id, destination_account_id, note)
    VALUES (?, 'transfer', ?, 'Tabungan', ?, ?, ?, ?, ?)`)
    .run(key, amount, direction > 0 ? 'Setoran tabungan' : 'Penarikan tabungan',
      movementDate, direction > 0 ? accountId : savingsAccountId,
      direction > 0 ? savingsAccountId : accountId, String(body.note || '').slice(0, 500)).lastInsertRowid;
  db.prepare(`INSERT INTO goal_movements (goal_id, account_id, amount, movement_date, note, transaction_id)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(Number(goalId), accountId, amount * direction, movementDate, String(body.note || '').slice(0, 500), transactionId);
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS saved FROM goal_movements WHERE goal_id = ?').get(Number(goalId));
}

function handle(request, url, body) {
  const db = getDatabase();
  const method = request.method;
  const route = url.pathname;
  if (route === '/api/config' && method === 'GET') return { status: 200, body: { storage: 'local-sqlite', backups: true } };
  if (route === '/api/summary' && method === 'GET') return { status: 200, body: summary(url) };
  if (route === '/api/accounts' && method === 'GET') return { status: 200, body: accountRows() };
  if (route === '/api/accounts' && method === 'POST') {
    const name = requiredText(body.name, 'Nama rekening', 60);
    const kind = requiredText(body.kind, 'Jenis rekening', 40);
    const openingBalance = Number(body.openingBalance || 0);
    if (!Number.isSafeInteger(openingBalance) || openingBalance < 0) badRequest('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    const result = db.prepare('INSERT INTO accounts (name, kind, opening_balance) VALUES (?, ?, ?)').run(name, kind, openingBalance);
    return { status: 201, body: db.prepare('SELECT * FROM accounts WHERE id = ?').get(result.lastInsertRowid) };
  }
  const accountMatch = route.match(/^\/api\/accounts\/(\d+)$/);
  if (accountMatch && method === 'PUT') {
    const accountId = Number(accountMatch[1]);
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!account) badRequest('Rekening tidak ditemukan.', 404);
    const name = requiredText(body.name ?? account.name, 'Nama rekening', 60);
    const kind = requiredText(body.kind ?? account.kind, 'Jenis rekening', 40);
    const openingBalance = Number(body.openingBalance ?? account.opening_balance);
    if (!Number.isSafeInteger(openingBalance) || openingBalance < 0) badRequest('Saldo awal harus berupa bilangan Rupiah nol atau lebih.');
    db.prepare('UPDATE accounts SET name = ?, kind = ?, opening_balance = ? WHERE id = ?')
      .run(name, kind, openingBalance, accountId);
    return { status: 200, body: accountRows().find(item => item.id === accountId) };
  }
  if (accountMatch && method === 'DELETE') {
    const accountId = Number(accountMatch[1]);
    const account = db.prepare('SELECT id FROM accounts WHERE id = ?').get(accountId);
    if (!account) badRequest('Rekening tidak ditemukan.', 404);
    const transaction = db.prepare(`SELECT 1 FROM transactions
      WHERE account_id = ? OR destination_account_id = ? LIMIT 1`).get(accountId, accountId);
    const movement = db.prepare('SELECT 1 FROM goal_movements WHERE account_id = ? LIMIT 1').get(accountId);
    if (transaction || movement) badRequest('Rekening memiliki riwayat transaksi atau tabungan dan tidak dapat dihapus. Edit nama rekening atau hapus riwayat terkait terlebih dahulu.');
    db.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
    return { status: 200, body: { deleted: true } };
  }
  if (route === '/api/transactions' && method === 'GET') return { status: 200, body: transactionList(url) };
  if (route === '/api/transactions' && method === 'POST') return { status: 201, body: createTransaction(body) };
  const transactionMatch = route.match(/^\/api\/transactions\/(\d+)$/);
  if (transactionMatch && method === 'PUT') {
    const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(transactionMatch[1]));
    if (!existing) badRequest('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer') badRequest('Transfer tidak dapat diedit dari riwayat transaksi.');
    const item = transactionInput(body, existing);
    db.prepare(`UPDATE transactions SET type = ?, amount = ?, category = ?, description = ?, transaction_date = ?,
      account_id = ?, note = ?, payment_method = ? WHERE id = ?`)
      .run(item.type, item.amount, item.category, item.description, item.transactionDate, item.accountId,
        item.note, item.paymentMethod, existing.id);
    return { status: 200, body: db.prepare('SELECT * FROM transactions WHERE id = ?').get(existing.id) };
  }
  if (transactionMatch && method === 'DELETE') {
    const existing = db.prepare('SELECT id, type FROM transactions WHERE id = ?').get(Number(transactionMatch[1]));
    if (!existing) badRequest('Transaksi tidak ditemukan.', 404);
    if (existing.type === 'transfer' && db.prepare('SELECT 1 FROM goal_movements WHERE transaction_id = ?').get(existing.id)) {
      badRequest('Transfer yang terkait tujuan tabungan hanya dapat diubah dari riwayat tujuan.');
    }
    db.prepare('DELETE FROM transactions WHERE id = ?').run(existing.id);
    return { status: 200, body: { deleted: true } };
  }
  if (route === '/api/budgets' && method === 'GET') {
    const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) badRequest('Bulan tidak valid.');
    return { status: 200, body: db.prepare('SELECT * FROM budgets WHERE month = ? ORDER BY category').all(month) };
  }
  if (route === '/api/budgets' && method === 'PUT') {
    const month = requiredText(body.month, 'Bulan', 7);
    if (!/^\d{4}-\d{2}$/.test(month)) badRequest('Bulan tidak valid.');
    const amount = positiveAmount(body.amount);
    const category = requiredText(body.category, 'Kategori', 80);
    db.prepare(`INSERT INTO budgets (month, category, amount) VALUES (?, ?, ?)
      ON CONFLICT(month, category) DO UPDATE SET amount = excluded.amount`).run(month, category, amount);
    return { status: 200, body: db.prepare('SELECT * FROM budgets WHERE month = ? AND category = ?').get(month, category) };
  }
  if (route === '/api/goals' && method === 'GET') return { status: 200, body: summary(url).goals };
  if (route === '/api/goals' && method === 'POST') {
    const name = requiredText(body.name, 'Nama target', 80);
    const targetAmount = positiveAmount(body.targetAmount);
    const targetDate = body.targetDate ? validDate(body.targetDate) : null;
    const result = db.prepare('INSERT INTO goals (name, target_amount, target_date) VALUES (?, ?, ?)')
      .run(name, targetAmount, targetDate);
    return { status: 201, body: db.prepare('SELECT * FROM goals WHERE id = ?').get(result.lastInsertRowid) };
  }
  const goalHistoryMatch = route.match(/^\/api\/goals\/(\d+)\/movements$/);
  if (goalHistoryMatch && method === 'GET') {
    const goalId = Number(goalHistoryMatch[1]);
    if (!db.prepare('SELECT id FROM goals WHERE id = ?').get(goalId)) badRequest('Target tabungan tidak ditemukan.', 404);
    return { status: 200, body: db.prepare(`
      SELECT m.*, a.name AS account_name FROM goal_movements m
      JOIN accounts a ON a.id = m.account_id WHERE m.goal_id = ?
      ORDER BY m.movement_date DESC, m.id DESC
    `).all(goalId) };
  }
  const movementMatch = route.match(/^\/api\/goals\/(\d+)\/movements$/);
  if (movementMatch && method === 'POST') {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = createGoalMovement(movementMatch[1], body);
      db.exec('COMMIT');
      return { status: 201, body: result };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  if (route === '/api/backups' && method === 'GET') {
    return { status: 200, body: fs.readdirSync(backupDirectory).filter(name => /^backup-\d{4}-\d{2}-\d{2}T\d{6}Z\.sqlite$/.test(name))
      .map(name => ({ name, size: fs.statSync(path.join(backupDirectory, name)).size })) };
  }
  if (route === '/api/backups' && method === 'POST') {
    let timestamp = new Date();
    let name;
    let destination;
    do {
      name = `backup-${timestamp.toISOString().replace(/:/g, '').replace(/\.\d{3}Z$/, 'Z')}.sqlite`;
      destination = path.join(backupDirectory, name);
      timestamp = new Date(timestamp.getTime() + 1000);
    } while (fs.existsSync(destination));
    db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
    const check = new (require('node:sqlite').DatabaseSync)(destination, { readOnly: true });
    const integrity = check.prepare('PRAGMA integrity_check').get().integrity_check;
    check.close();
    if (integrity !== 'ok') { fs.rmSync(destination, { force: true }); badRequest('Verifikasi backup gagal.', 500); }
    return { status: 201, body: { name, integrity } };
  }
  if (route === '/api/restore' && method === 'POST') {
    const name = requiredText(body.name, 'Nama file backup', 100);
    if (!/^backup-\d{4}-\d{2}-\d{2}T\d{6}Z\.sqlite$/.test(name)) badRequest('Nama file backup tidak valid.');
    const backupPath = path.join(backupDirectory, name);
    if (!fs.existsSync(backupPath)) badRequest('File backup tidak ditemukan.', 404);
    const check = new (require('node:sqlite').DatabaseSync)(backupPath, { readOnly: true });
    const integrity = check.prepare('PRAGMA integrity_check').get().integrity_check;
    check.close();
    if (integrity !== 'ok') badRequest('Backup rusak dan tidak dapat dipulihkan.');
    replaceDatabase(backupPath);
    return { status: 200, body: { restored: true } };
  }
  const downloadMatch = route.match(/^\/api\/backups\/(backup-\d{4}-\d{2}-\d{2}T\d{6}Z\.sqlite)$/);
  if (downloadMatch && method === 'GET') {
    const file = path.join(backupDirectory, downloadMatch[1]);
    if (!fs.existsSync(file)) badRequest('File backup tidak ditemukan.', 404);
    return { status: 200, file };
  }
  badRequest('Endpoint tidak ditemukan.', 404);
}

module.exports = { handle };