-- R4 X-style translation (expand only):
-- 1. user_prefs.auto_translate: opt-in per-user automatic translation for
--    foreign-language posts, comments, order chats, and private requests
--    (default 0 = manual click-to-translate like X).
-- 2. text_translations: content-hash cache for all local-AI translations
--    across comments, order chat messages, private requests, order notes,
--    and reviews (deduplicates common phrases and avoids repeat LLM calls).

ALTER TABLE user_prefs ADD COLUMN auto_translate INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS text_translations (
  content_hash TEXT NOT NULL,
  target_lang TEXT NOT NULL CHECK (target_lang IN ('zh-TW', 'en')),
  source_lang TEXT,
  translated TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (content_hash, target_lang)
);
