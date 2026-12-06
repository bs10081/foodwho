-- R3 student verification (inbound email): the user proves school-email
-- ownership by sending a one-time code FROM their school mailbox TO an
-- inbound address (verify@shareby.cc via Cloudflare Email Routing). The
-- Email Worker matches code + sender and flips school_members automatically.
-- This avoids relying on outbound magic-link delivery to school domains.
--
-- One pending row per (user, school); a new request supersedes the old one.
-- code is a unique random token searched for in the inbound email body.

CREATE TABLE IF NOT EXISTS student_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user (id),
  school_id TEXT NOT NULL REFERENCES schools (id),
  email TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sv_user ON student_verifications (user_id, status);
CREATE INDEX IF NOT EXISTS idx_sv_code ON student_verifications (code);
