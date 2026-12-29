-- AlterTable
ALTER TABLE "links" ADD COLUMN     "profile_title" VARCHAR(80);

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" UUID NOT NULL,
    "username" VARCHAR(32) NOT NULL,
    "previous_usernames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "display_name" VARCHAR(50),
    "bio" VARCHAR(300),
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "profiles_username_key" ON "profiles"("username");

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddCheckConstraint (hand-written: Prisma's schema language cannot express CHECK constraints)
-- Same shape as SHORT_CODE_PATTERN in src/links/short-code.ts.
ALTER TABLE "profiles"
ADD CONSTRAINT "profiles_username_format_chk"
CHECK ("username" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$');

-- AddCheckConstraint (hand-written)
-- At most 3 earlier usernames: valid, all different, and never the current one.
-- CASE looks at single names only in a plain list that starts at position 1.
-- Comparing with a missing entry gives NULL, which a CHECK accepts, so lists of
-- 1 or 2 names pass. NULL lists are refused because Prisma leaves the column nullable.
ALTER TABLE "profiles"
ADD CONSTRAINT "profiles_previous_usernames_chk" CHECK (
  CASE
    WHEN "previous_usernames" IS NULL THEN false
    WHEN "previous_usernames" = '{}' THEN true
    WHEN array_ndims("previous_usernames") <> 1 THEN false
    WHEN array_lower("previous_usernames", 1) <> 1 THEN false
    ELSE
      -- 1 to 3 names, and no NULL among them
      num_nonnulls("previous_usernames"[1], "previous_usernames"[2], "previous_usernames"[3])
        = cardinality("previous_usernames")
      -- each name has the username format
      AND "previous_usernames"[1] ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'
      AND "previous_usernames"[2] ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'
      AND "previous_usernames"[3] ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'
      -- none is the current name, and all are different
      AND "username" <> ALL ("previous_usernames")
      AND "previous_usernames"[1] <> "previous_usernames"[2]
      AND "previous_usernames"[1] <> "previous_usernames"[3]
      AND "previous_usernames"[2] <> "previous_usernames"[3]
  END
);
