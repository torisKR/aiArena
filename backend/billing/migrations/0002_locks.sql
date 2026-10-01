CREATE TABLE purchase_locks (token_hash TEXT PRIMARY KEY, lease TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX lock_expiry ON purchase_locks(expires_at);
