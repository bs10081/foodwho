-- R3: community tag units become NCNU colleges. Add the six colleges to the
-- labs (community tag) table. Legacy lab rows are kept for backwards
-- compatibility (existing posts / tests) but the UI shows only colleges.

INSERT OR IGNORE INTO labs (id, name, created_at) VALUES
  ('college-humanities', '人文學院', unixepoch('now') * 1000),
  ('college-management', '管理學院', unixepoch('now') * 1000),
  ('college-technology', '科技學院', unixepoch('now') * 1000),
  ('college-education', '教育學院', unixepoch('now') * 1000),
  ('college-shuilian', '水沙連學院', unixepoch('now') * 1000),
  ('college-nursing', '護理暨健康福祉學院', unixepoch('now') * 1000);
