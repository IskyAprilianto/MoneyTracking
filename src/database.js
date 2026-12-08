const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDirectory = process.env.RUANG_FINANSIAL_DATA_DIR
  ? path.resolve(process.env.RUANG_FINANSIAL_DATA_DIR)
  : path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDirectory, { recursive: true });

let database = new DatabaseSync(path.join(dataDirectory, 'ruang-finansial.sqlite'));
database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');

database.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    opening_balance INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    transaction_date TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    destination_account_id INTEGER REFERENCES accounts(id),
    note TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS transactions_date_idx ON transactions(transaction_date DESC, id DESC);
  CREATE INDEX IF NOT EXISTS transactions_type_date_idx ON transactions(type, transaction_date);

  CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL,
    category TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    UNIQUE(month, category)
  );

  CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    target_amount INTEGER NOT NULL CHECK (target_amount > 0),
    target_date TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS goal_movements (
    id INTEGER PRIMARY KEY,
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    amount INTEGER NOT NULL CHECK (amount != 0),
    movement_date TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    transaction_id INTEGER REFERENCES transactions(id)
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

try {
  database.exec('ALTER TABLE goal_movements ADD COLUMN transaction_id INTEGER REFERENCES transactions(id)');
} catch (error) {
  if (!String(error.message).includes('duplicate column name')) throw error;
}

function getDatabase() {
  return database;
}

function replaceDatabase(sourcePath) {
  database.close();
  const databasePath = path.join(dataDirectory, 'ruang-finansial.sqlite');
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${databasePath}${suffix}`, { force: true });
  }
  fs.copyFileSync(sourcePath, databasePath);
  database = new DatabaseSync(databasePath);
  database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
}

module.exports = { dataDirectory, getDatabase, replaceDatabase };