-- CreateTable
CREATE TABLE "link_analyses" (
    "link_id" UUID NOT NULL,
    "requested_url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "run_after" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_token" UUID,
    "lease_until" TIMESTAMPTZ(6),
    "error_code" TEXT,
    "summary" TEXT,
    "category" TEXT,
    "topics" TEXT[],
    "result_url" TEXT,
    "analysed_at" TIMESTAMPTZ(6),
    "model" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,

    CONSTRAINT "link_analyses_pkey" PRIMARY KEY ("link_id")
);

-- CreateTable
CREATE TABLE "ai_usage_counters" (
    "day" DATE NOT NULL,
    "scope" TEXT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "ai_usage_counters_pkey" PRIMARY KEY ("day","scope")
);

-- CreateIndex
CREATE INDEX "link_analyses_status_run_after_idx" ON "link_analyses"("status", "run_after");

-- AddForeignKey
ALTER TABLE "link_analyses" ADD CONSTRAINT "link_analyses_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddCheckConstraint (hand-written: Prisma's schema language cannot express CHECK constraints)
ALTER TABLE "link_analyses"
ADD CONSTRAINT "link_analyses_status_chk"
CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed'));

-- AddCheckConstraint (hand-written)
-- A running job has both lease fields; any other job has neither.
ALTER TABLE "link_analyses"
ADD CONSTRAINT "link_analyses_lease_only_when_running_chk"
CHECK (
    ("status" = 'running') = ("lease_token" IS NOT NULL)
    AND ("status" = 'running') = ("lease_until" IS NOT NULL)
);

-- AddCheckConstraint (hand-written)
-- A failed job has an error code; any other job has none.
ALTER TABLE "link_analyses"
ADD CONSTRAINT "link_analyses_error_only_when_failed_chk"
CHECK (("status" = 'failed') = ("error_code" IS NOT NULL));

-- AddCheckConstraint (hand-written)
-- The six result fields are all set or all NULL, whatever the status: a new job
-- keeps the last good result. An empty topics array counts as set. Token counts
-- are not included, because Gemini may not report them.
ALTER TABLE "link_analyses"
ADD CONSTRAINT "link_analyses_result_complete_chk"
CHECK (num_nulls("summary", "category", "topics", "result_url", "analysed_at", "model") IN (0, 6));

-- AddCheckConstraint (hand-written)
-- With the constraint above, one result field stands for all six.
ALTER TABLE "link_analyses"
ADD CONSTRAINT "link_analyses_succeeded_has_result_chk"
CHECK ("status" <> 'succeeded' OR "summary" IS NOT NULL);
