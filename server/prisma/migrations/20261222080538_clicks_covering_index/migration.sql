-- Add referrer and user_agent to the (link_id, clicked_at) index so the analytics
-- breakdowns are index-only scans. Same index name; the leading columns are unchanged.
-- shortcut: a plain CREATE INDEX blocks click inserts while it builds (about 6 s per
-- 2M clicks), use CREATE INDEX CONCURRENTLY outside a migration once the table is large.

-- One transaction, so a failed CREATE also rolls back the DROP.
BEGIN;

-- DropIndex
DROP INDEX "clicks_link_id_clicked_at_idx";

-- CreateIndex
CREATE INDEX "clicks_link_id_clicked_at_idx" ON "clicks"("link_id", "clicked_at", "referrer", "user_agent");

COMMIT;
