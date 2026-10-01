CREATE TABLE principals (
  id TEXT PRIMARY KEY,
  binding TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
);
CREATE TABLE bootstrap_nonces (jti TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE INDEX bootstrap_expiry ON bootstrap_nonces(expires_at);
CREATE TABLE purchases (
  token_hash TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(id),
  product_id TEXT NOT NULL,
  token_cipher TEXT NOT NULL,
  order_id TEXT UNIQUE,
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  verified_at INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX principal_entitlements ON purchases(principal_id, active, verified_at);
CREATE INDEX reconciliation_due ON purchases(next_check);
CREATE TABLE rate_buckets (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX rate_expiry ON rate_buckets(expires_at);
