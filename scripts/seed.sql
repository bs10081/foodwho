INSERT OR IGNORE INTO labs (id, name, created_at) VALUES
  ('lab-104', 'Lab 104', unixepoch('now') * 1000),
  ('lab-106', 'Lab 106', unixepoch('now') * 1000),
  ('lab-107', 'Lab 107', unixepoch('now') * 1000),
  ('lab-moli', 'MOLi', unixepoch('now') * 1000);

-- R3: school directory (v1 seeds National Chi Nan University only).
-- domains is matched case-insensitively at sign-up/sign-in time.
INSERT OR IGNORE INTO schools (id, name, domains, is_active, created_at) VALUES
  ('ncnu', '國立暨南國際大學', '["ncnu.edu.tw","mail.ncnu.edu.tw","mail1.ncnu.edu.tw"]', 1, unixepoch('now') * 1000);
