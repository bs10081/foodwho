-- R4 dedicated post reference menu (expand only):
-- Separates browsable restaurant menu items (from OCR, store_menu, or host
-- entry) from `structured` (the author's own personal order items), so
-- OCR menu scans are displayed in a dedicated Menu section instead of
-- polluting the post's shopping list (order-sheet).

CREATE TABLE IF NOT EXISTS post_menu (
  post_id TEXT PRIMARY KEY REFERENCES posts (id),
  items TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
