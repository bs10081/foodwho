-- M2: domain tables. Dates are numeric epoch ms.

CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  aliases TEXT,                  -- JSON array
  place_id TEXT,
  map_meta TEXT,                 -- JSON (Google Places fields)
  enriched_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'offer')),
  lab_id TEXT NOT NULL REFERENCES labs (id),
  author_id TEXT NOT NULL REFERENCES user (id),
  body TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'zh-TW',
  store_id TEXT REFERENCES stores (id),
  meet_at INTEGER,
  cutoff_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'closed', 'cancelled')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts (lab_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_cutoff ON posts (status, cutoff_at);

CREATE TABLE IF NOT EXISTS structured (
  post_id TEXT PRIMARY KEY REFERENCES posts (id),
  items TEXT NOT NULL,           -- JSON [{name, qty, note}]
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS responses (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id),
  user_id TEXT NOT NULL REFERENCES user (id),
  kind TEXT NOT NULL CHECK (kind IN ('help', 'join')),
  item_text TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (post_id, user_id, kind)
);

CREATE TABLE IF NOT EXISTS claims (
  post_id TEXT PRIMARY KEY REFERENCES posts (id),
  responder_id TEXT NOT NULL REFERENCES user (id),
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS post_translations (
  post_id TEXT NOT NULL REFERENCES posts (id),
  lang TEXT NOT NULL,
  body_translated TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, lang)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user (id),
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  post_id TEXT REFERENCES posts (id),
  payload TEXT,                  -- JSON template id + vars
  read_at INTEGER,
  email_sent_at INTEGER,
  created_at INTEGER NOT NULL
);
