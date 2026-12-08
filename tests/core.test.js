const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { after, before, test } = require('node:test');

let serverProcess;
let origin;
let testDirectory;

async function jsonRequest(route, method = 'GET', body) {
  const response = await fetch(`${origin}${route}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { response, body: await response.json() };
}

before(async () => {
  testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ruang-finansial-'));
  const portProbe = net.createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), RUANG_FINANSIAL_DATA_DIR: testDirectory },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverError = '';
  serverProcess.stderr.on('data', chunk => { serverError += chunk.toString(); });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error(`Server berhenti saat startup: ${serverError}`);
    try {
      const response = await fetch(`${origin}/api/accounts`);
      if (response.ok) return;
    } catch { /* Server belum siap menerima koneksi. */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  serverProcess.kill();
  throw new Error(`Server tidak siap tepat waktu: ${serverError}`);
});

after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill();
    await once(serverProcess, 'exit');
  }
  if (testDirectory) fs.rmSync(testDirectory, { recursive: true, force: true });
});

test('ledger, deduplikasi, anggaran, tabungan, backup, dan restore berjalan konsisten', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const { body: primary } = await jsonRequest('/api/accounts', 'POST', {
    name: 'Rekening Utama', kind: 'Bank', openingBalance: 20_000
  });
  const { body: reserve } = await jsonRequest('/api/accounts', 'POST', {
    name: 'Rekening Simpanan', kind: 'Tabungan', openingBalance: 5_000
  });
  const { body: temporary } = await jsonRequest('/api/accounts', 'POST', {
    name: 'Rekening Sementara', kind: 'Lainnya', openingBalance: 0
  });
  const updatedTemporary = await jsonRequest(`/api/accounts/${temporary.id}`, 'PUT', {
    name: 'Dompet Harian', kind: 'Tunai', openingBalance: 1_500
  });
  assert.equal(updatedTemporary.body.name, 'Dompet Harian');
  assert.equal(updatedTemporary.body.balance, 1_500);
  const deletedTemporary = await jsonRequest(`/api/accounts/${temporary.id}`, 'DELETE');
  assert.equal(deletedTemporary.response.status, 200);
  assert.equal((await jsonRequest('/api/accounts')).body.length, 2);

  const incomeInput = {
    type: 'income', amount: 100_000, category: 'Gaji bulanan', description: 'Gaji',
    transactionDate: today, accountId: primary.id, idempotencyKey: 'salary-once'
  };
  await jsonRequest('/api/transactions', 'POST', incomeInput);
  const duplicate = await jsonRequest('/api/transactions', 'POST', incomeInput);
  assert.equal(duplicate.body.duplicate, true);

  await jsonRequest('/api/transactions', 'POST', {
    type: 'expense', amount: 800, category: 'Makanan', description: 'Makan siang',
    transactionDate: today, accountId: primary.id, idempotencyKey: 'lunch-once'
  });
  await jsonRequest('/api/transactions', 'POST', {
    type: 'transfer', amount: 10_000, category: 'Transfer', description: 'Pindah dana',
    transactionDate: today, accountId: primary.id, destinationAccountId: reserve.id,
    idempotencyKey: 'transfer-once'
  });
  const protectedAccount = await jsonRequest(`/api/accounts/${primary.id}`, 'DELETE');
  assert.equal(protectedAccount.response.status, 400);
  const renamedAccount = await jsonRequest(`/api/accounts/${primary.id}`, 'PUT', {
    name: 'Rekening Operasional', kind: 'Bank', openingBalance: 20_000
  });
  assert.equal(renamedAccount.body.name, 'Rekening Operasional');
  await jsonRequest('/api/budgets', 'PUT', { month, category: 'Makanan', amount: 1_000 });

  const { body: goal } = await jsonRequest('/api/goals', 'POST', {
    name: 'Dana darurat', targetAmount: 50_000, targetDate: today
  });
  const depositInput = {
    direction: 'deposit', amount: 5_000, accountId: primary.id,
    savingsAccountId: reserve.id, movementDate: today, idempotencyKey: 'emergency-deposit-once'
  };
  await jsonRequest(`/api/goals/${goal.id}/movements`, 'POST', depositInput);
  await jsonRequest(`/api/goals/${goal.id}/movements`, 'POST', depositInput);

  let summary = (await jsonRequest(`/api/summary?from=${month}-01&to=${today}`)).body;
  assert.equal(summary.incomes, 100_000);
  assert.equal(summary.expenses, 800);
  assert.equal(summary.totalBalance, 124_200);
  assert.equal(summary.budgetRemaining, 200);
  assert.equal(summary.budgetAlerts[0].ratio, 0.8);
  assert.equal(summary.goals[0].saved, 5_000);

  const transactions = (await jsonRequest('/api/transactions')).body;
  const lunch = transactions.find(item => item.description === 'Makan siang');
  const edited = await jsonRequest(`/api/transactions/${lunch.id}`, 'PUT', {
    amount: 900, category: 'Makanan', description: 'Makan siang', transactionDate: today, accountId: primary.id
  });
  assert.equal(edited.body.amount, 900);
  await jsonRequest(`/api/transactions/${lunch.id}`, 'PUT', {
    amount: 800, category: 'Makanan', description: 'Makan siang', transactionDate: today, accountId: primary.id
  });

  const rejectedWithdrawal = await jsonRequest(`/api/goals/${goal.id}/movements`, 'POST', {
    direction: 'withdraw', amount: 5_001, accountId: primary.id,
    savingsAccountId: reserve.id, movementDate: today
  });
  assert.equal(rejectedWithdrawal.response.status, 400);
  await jsonRequest(`/api/goals/${goal.id}/movements`, 'POST', {
    direction: 'withdraw', amount: 1_000, accountId: primary.id,
    savingsAccountId: reserve.id, movementDate: today
  });
  summary = (await jsonRequest(`/api/summary?from=${month}-01&to=${today}`)).body;
  assert.equal(summary.goals[0].saved, 4_000);
  assert.equal(summary.totalBalance, 124_200);

  const invalidDate = await jsonRequest('/api/transactions', 'POST', {
    type: 'expense', amount: 1, category: 'Uji', transactionDate: '2026-02-30',
    accountId: primary.id, idempotencyKey: 'invalid-date'
  });
  assert.equal(invalidDate.response.status, 400);

  const backup = await jsonRequest('/api/backups', 'POST', {});
  assert.equal(backup.body.integrity, 'ok');
  const backupResponse = await fetch(`${origin}/api/backups/${backup.body.name}`);
  assert.equal(backupResponse.status, 200);
  const backupBytes = Buffer.from(await backupResponse.arrayBuffer());

  const rejectedRestore = await fetch(`${origin}/api/restore-upload`, {
    method: 'POST', headers: { 'Content-Type': 'application/vnd.sqlite3' }, body: Buffer.from('not a database')
  });
  assert.equal(rejectedRestore.status, 400);

  await jsonRequest('/api/transactions', 'POST', {
    type: 'expense', amount: 200, category: 'Uji', transactionDate: today,
    accountId: primary.id, idempotencyKey: 'post-backup-change'
  });
  const restored = await fetch(`${origin}/api/restore-upload`, {
    method: 'POST', headers: { 'Content-Type': 'application/vnd.sqlite3' }, body: backupBytes
  });
  assert.equal(restored.status, 200, await restored.text());
  summary = (await jsonRequest(`/api/summary?from=${month}-01&to=${today}`)).body;
  assert.equal(summary.expenses, 800);
  assert.equal(summary.totalBalance, 124_200);
  assert.equal(summary.goals[0].saved, 4_000);
});