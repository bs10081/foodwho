INSERT OR IGNORE INTO labs (id, name, created_at) VALUES
  ('lab-104', 'Lab 104', unixepoch('now') * 1000),
  ('lab-106', 'Lab 106', unixepoch('now') * 1000),
  ('lab-107', 'Lab 107', unixepoch('now') * 1000),
  ('lab-moli', 'MOLi', unixepoch('now') * 1000);

-- R3: school directory (v1 seeds National Chi Nan University only).
-- domains is matched case-insensitively at sign-up/sign-in time.
INSERT OR IGNORE INTO schools (id, name, domains, is_active, created_at) VALUES
  ('ncnu', '國立暨南國際大學', '["ncnu.edu.tw","mail.ncnu.edu.tw","mail1.ncnu.edu.tw"]', 1, unixepoch('now') * 1000);

-- R3: community tag units = NCNU colleges (labs table doubles as community tags).
INSERT OR IGNORE INTO labs (id, name, created_at) VALUES
  ('college-humanities', '人文學院', unixepoch('now') * 1000),
  ('college-management', '管理學院', unixepoch('now') * 1000),
  ('college-technology', '科技學院', unixepoch('now') * 1000),
  ('college-education', '教育學院', unixepoch('now') * 1000),
  ('college-shuilian', '水沙連學院', unixepoch('now') * 1000),
  ('college-nursing', '護理暨健康福祉學院', unixepoch('now') * 1000);
