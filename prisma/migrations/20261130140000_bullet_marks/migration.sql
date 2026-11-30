-- Each guide bullet is tracked on its own (stage 1 first pass + stage 2 retest). Legacy CheckResult/CoverageItem rows are left untouched.
-- CreateEnum
CREATE TYPE "Mark" AS ENUM ('CHECK', 'CROSS');

-- CreateTable
CREATE TABLE "BulletMark" (
    "id" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "checkNumber" INTEGER NOT NULL,
    "bullet" INTEGER NOT NULL,
    "firstPass" "Mark",
    "retest" "Mark",
    "finding" TEXT NOT NULL DEFAULT '',
    "owner" TEXT NOT NULL DEFAULT '',
    "screenshotLinks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retestResult" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BulletMark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BulletMark_auditId_checkNumber_bullet_key" ON "BulletMark"("auditId", "checkNumber", "bullet");

-- AddForeignKey
ALTER TABLE "BulletMark" ADD CONSTRAINT "BulletMark_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "Audit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

