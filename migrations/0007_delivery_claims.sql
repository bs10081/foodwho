-- Correction round 2 (delivery reliability): bounded outbox retries plus an
-- email claim lease. Non-destructive ALTERs only.
--
-- notify_outbox gains:
--   next_attempt_at - outbox-side backoff gate (base * 2^n, capped), so a
--     broken dependency is retried with growing delays, not every 5 minutes
--   dead_at - terminal state once OUTBOX_MAX_ATTEMPTS enqueue attempts are
--     exhausted, with last_error as the observable reason. The attempt
--     counter IS the total retry budget: an alarm drain never re-sends dead
--     rows, and resubmission can never silently reset the Queue's own
--     retry budget without limit.
--
-- notifications gains an email claim (token + stamp): a worker must win a
-- conditional UPDATE before dialing SMTP, so two consumers (a Queue retry
-- and an outbox resubmit overlapping) never send the same email at the same
-- time. Completion and failure update conditionally on the token. Expired
-- leases (crash windows) become claimable again. Exactly-once mail cannot
-- be promised - SMTP has no provider idempotency - the guarantee is
-- concurrent duplicate-free with at-least-once delivery.
ALTER TABLE notify_outbox ADD COLUMN next_attempt_at INTEGER;
ALTER TABLE notify_outbox ADD COLUMN dead_at INTEGER;
ALTER TABLE notifications ADD COLUMN email_claim_token TEXT;
ALTER TABLE notifications ADD COLUMN email_claimed_at INTEGER;
