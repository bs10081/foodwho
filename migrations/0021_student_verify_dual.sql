-- R3 student verification v2: add outbound OTP and one-click token columns
-- (never returned to the browser) plus inbound_email_logs for admin diagnostics

ALTER TABLE student_verifications ADD COLUMN outbound_code TEXT;
ALTER TABLE student_verifications ADD COLUMN outbound_token TEXT;
ALTER TABLE student_verifications ADD COLUMN outbound_sent_at INTEGER;
ALTER TABLE student_verifications ADD COLUMN outbound_error TEXT;

CREATE INDEX IF NOT EXISTS idx_sv_outbound_token ON student_verifications (outbound_token);

CREATE TABLE IF NOT EXISTS inbound_email_logs (
  id TEXT PRIMARY KEY,
  envelope_from TEXT NOT NULL,
  header_from TEXT,
  envelope_to TEXT NOT NULL,
  subject TEXT,
  outcome TEXT NOT NULL,
  detail TEXT,
  auth_results TEXT,
  matched_verification_id TEXT,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbound_email_logs_at ON inbound_email_logs (received_at DESC);
