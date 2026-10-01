ALTER TABLE purchases ADD COLUMN terminal_status TEXT NOT NULL DEFAULT 'none' CHECK(terminal_status IN ('none','refunded','cancelled','invalid'));
CREATE INDEX reconciliation_live_due ON purchases(terminal_status,next_check,token_hash);
