-- CreateEnum
CREATE TYPE "SupplyType" AS ENUM ('STATIONERY', 'HOUSEKEEPING');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('CRITICAL', 'MAJOR', 'MINOR');

-- CreateEnum
CREATE TYPE "EscalationStage" AS ENUM ('FIRST', 'GM', 'DIRECTOR');

-- CreateEnum
CREATE TYPE "ComplaintEventKind" AS ENUM ('ROUTED', 'ASSIGNED', 'ESCALATED', 'RESPONDED', 'RESOLVED', 'ACTION_STARTED', 'ACTION_STOPPED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'SENIOR_MANAGER';
ALTER TYPE "Role" ADD VALUE 'DIRECTOR';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ComplaintCategory" ADD VALUE 'INTERNET_ELECTRICITY';
ALTER TYPE "ComplaintCategory" ADD VALUE 'GATEWAY_SOFTWARE';
ALTER TYPE "ComplaintCategory" ADD VALUE 'POWER_OUTAGE';
ALTER TYPE "ComplaintCategory" ADD VALUE 'TESTING_EQUIPMENT';
ALTER TYPE "ComplaintCategory" ADD VALUE 'PRINTER_TONER';
ALTER TYPE "ComplaintCategory" ADD VALUE 'SITE_INFRASTRUCTURE';
ALTER TYPE "ComplaintCategory" ADD VALUE 'STOCK_SUPPLIES';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'COMPLAINT_ASSIGNED';
ALTER TYPE "NotificationType" ADD VALUE 'COMPLAINT_ESCALATED';

-- AlterTable
ALTER TABLE "Complaint" ADD COLUMN     "assignedToId" TEXT,
ADD COLUMN     "deadlineAt" TIMESTAMPTZ(3),
ADD COLUMN     "resolveSeconds" INTEGER,
ADD COLUMN     "respondedAt" TIMESTAMPTZ(3),
ADD COLUMN     "respondedById" TEXT,
ADD COLUMN     "responseSeconds" INTEGER,
ADD COLUMN     "routed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "severity" "Severity",
ADD COLUMN     "stage" "EscalationStage" NOT NULL DEFAULT 'FIRST',
ADD COLUMN     "stageStartedAt" TIMESTAMPTZ(3),
ADD COLUMN     "supplyType" "SupplyType";

-- CreateTable
CREATE TABLE "ComplaintEvent" (
    "id" TEXT NOT NULL,
    "complaintId" TEXT NOT NULL,
    "kind" "ComplaintEventKind" NOT NULL,
    "actorId" TEXT,
    "toUserId" TEXT,
    "fromUserId" TEXT,
    "stage" "EscalationStage",
    "remark" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComplaintEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplaintAction" (
    "id" TEXT NOT NULL,
    "complaintId" TEXT NOT NULL,
    "startedById" TEXT NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "stoppedAt" TIMESTAMPTZ(3),
    "seconds" INTEGER,

    CONSTRAINT "ComplaintAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ComplaintEvent_complaintId_createdAt_idx" ON "ComplaintEvent"("complaintId", "createdAt");

-- CreateIndex
CREATE INDEX "ComplaintEvent_toUserId_createdAt_idx" ON "ComplaintEvent"("toUserId", "createdAt");

-- CreateIndex
CREATE INDEX "ComplaintEvent_actorId_createdAt_idx" ON "ComplaintEvent"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "ComplaintAction_complaintId_idx" ON "ComplaintAction"("complaintId");

-- CreateIndex
CREATE INDEX "ComplaintAction_startedById_startedAt_idx" ON "ComplaintAction"("startedById", "startedAt");

-- CreateIndex
CREATE INDEX "Complaint_status_deadlineAt_idx" ON "Complaint"("status", "deadlineAt");

-- CreateIndex
CREATE INDEX "Complaint_assignedToId_idx" ON "Complaint"("assignedToId");

-- AddForeignKey
ALTER TABLE "Complaint" ADD CONSTRAINT "Complaint_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Complaint" ADD CONSTRAINT "Complaint_respondedById_fkey" FOREIGN KEY ("respondedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintEvent" ADD CONSTRAINT "ComplaintEvent_complaintId_fkey" FOREIGN KEY ("complaintId") REFERENCES "Complaint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintEvent" ADD CONSTRAINT "ComplaintEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintEvent" ADD CONSTRAINT "ComplaintEvent_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintEvent" ADD CONSTRAINT "ComplaintEvent_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintAction" ADD CONSTRAINT "ComplaintAction_complaintId_fkey" FOREIGN KEY ("complaintId") REFERENCES "Complaint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplaintAction" ADD CONSTRAINT "ComplaintAction_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

