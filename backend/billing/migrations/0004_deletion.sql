ALTER TABLE bootstrap_nonces ADD COLUMN principal_id TEXT;
ALTER TABLE purchase_locks ADD COLUMN principal_id TEXT;
CREATE INDEX nonce_principal ON bootstrap_nonces(principal_id);
CREATE INDEX lock_principal ON purchase_locks(principal_id);
