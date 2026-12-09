-- 0033: Track early payment (prepaid in person / upfront transfer) on orders

ALTER TABLE orders ADD COLUMN paid_at INTEGER;
