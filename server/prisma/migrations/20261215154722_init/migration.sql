-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "links" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "short_code" VARCHAR(64) NOT NULL,
    "original_url" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clicks" (
    "id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "clicked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "referrer" VARCHAR(2048),
    "user_agent" VARCHAR(512),
    "country" CHAR(2),

    CONSTRAINT "clicks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "links_short_code_key" ON "links"("short_code");

-- CreateIndex
CREATE INDEX "links_user_id_idx" ON "links"("user_id");

-- CreateIndex
CREATE INDEX "clicks_link_id_clicked_at_idx" ON "clicks"("link_id", "clicked_at");

-- AddForeignKey
ALTER TABLE "links" ADD CONSTRAINT "links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddCheckConstraint (hand-written: Prisma's schema language cannot express CHECK constraints)
-- Emails are stored lowercase so the UNIQUE index is effectively case-insensitive.
ALTER TABLE "users"
ADD CONSTRAINT "users_email_lowercase_chk"
CHECK ("email" = lower("email"));

-- AddCheckConstraint (hand-written)
-- Short codes are case-insensitive, so they are stored lowercase.
ALTER TABLE "links"
ADD CONSTRAINT "links_short_code_lowercase_chk"
CHECK ("short_code" = lower("short_code"));

-- AddCheckConstraint (hand-written)
-- Country is optional; when present it must be an ISO 3166-1 alpha-2 code, e.g. 'IN'.
ALTER TABLE "clicks"
ADD CONSTRAINT "clicks_country_format_chk"
CHECK (
    "country" IS NULL
    OR "country"::text ~ '^[A-Z]{2}$'
);
