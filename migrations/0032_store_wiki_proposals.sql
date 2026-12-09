-- 0032: Shared Campus Store Wiki — community proposals & weighted consensus voting

CREATE TABLE IF NOT EXISTS store_proposals (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  proposer_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('identity', 'menu')),
  payload TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'applied', 'superseded', 'rejected')),
  applied_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_proposals_store
  ON store_proposals (store_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS store_proposal_votes (
  proposal_id TEXT NOT NULL REFERENCES store_proposals (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  vote INTEGER NOT NULL CHECK (vote IN (1, -1)),
  weight INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (proposal_id, user_id)
);
