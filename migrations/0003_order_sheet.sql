-- M8: optional per-unit price estimate on join responses (order sheet totals).
ALTER TABLE responses ADD COLUMN price_est INTEGER;
