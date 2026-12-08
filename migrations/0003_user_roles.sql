ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('superadmin', 'user'));
ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));

CREATE UNIQUE INDEX users_single_superadmin_idx ON users(role) WHERE role = 'superadmin';
CREATE INDEX users_active_idx ON users(active, username);
