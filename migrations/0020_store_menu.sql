-- R3 AI enhancement: shared store menu. Any signed-in user may update the
-- menu of a known store (compose sync checkbox / OCR flow), provenance is
-- kept for transparency. Items are user-provided JSON only (never Google
-- response data, per the places.ts storage rules). No semicolons inside
-- comments because the test harness splits statements on them.
CREATE TABLE IF NOT EXISTS store_menu (
  store_id TEXT PRIMARY KEY REFERENCES stores (id),
  items TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT REFERENCES user (id)
);