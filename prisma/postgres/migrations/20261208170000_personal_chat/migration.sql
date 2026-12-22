-- AlterTable
ALTER TABLE "ChatThread" ADD COLUMN     "directKey" TEXT,
ADD COLUMN     "userAId" TEXT,
ADD COLUMN     "userBId" TEXT,
ALTER COLUMN "supervisorId" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "ChatThread_directKey_key" ON "ChatThread"("directKey");

-- CreateIndex
CREATE INDEX "ChatThread_userAId_idx" ON "ChatThread"("userAId");

-- CreateIndex
CREATE INDEX "ChatThread_userBId_idx" ON "ChatThread"("userBId");

-- AddForeignKey
ALTER TABLE "ChatThread" ADD CONSTRAINT "ChatThread_userAId_fkey" FOREIGN KEY ("userAId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatThread" ADD CONSTRAINT "ChatThread_userBId_fkey" FOREIGN KEY ("userBId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

