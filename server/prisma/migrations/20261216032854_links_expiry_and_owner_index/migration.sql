-- DropIndex
DROP INDEX "links_user_id_idx";

-- AlterTable
ALTER TABLE "links" ADD COLUMN     "expires_at" TIMESTAMPTZ(6),
ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "links_user_id_created_at_id_idx" ON "links"("user_id", "created_at" DESC, "id" DESC);
