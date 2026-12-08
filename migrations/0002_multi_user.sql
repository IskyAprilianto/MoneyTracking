CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE accounts ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE transactions ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE budgets ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE goals ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE goal_movements ADD COLUMN user_id INTEGER REFERENCES users(id);

CREATE INDEX IF NOT EXISTS accounts_user_idx ON accounts(user_id, id);
CREATE INDEX IF NOT EXISTS transactions_user_date_idx ON transactions(user_id, transaction_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS goals_user_idx ON goals(user_id, id DESC);
CREATE INDEX IF NOT EXISTS goal_movements_user_goal_idx ON goal_movements(user_id, goal_id);

CREATE TABLE budgets_multi_user (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  month TEXT NOT NULL,
  category TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  UNIQUE(user_id, month, category)
);

INSERT INTO budgets_multi_user (id, user_id, month, category, amount)
SELECT id, user_id, month, category, amount FROM budgets;

DROP TABLE budgets;
ALTER TABLE budgets_multi_user RENAME TO budgets;
CREATE INDEX IF NOT EXISTS budgets_user_month_idx ON budgets(user_id, month);
