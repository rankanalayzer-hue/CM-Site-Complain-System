-- Shared group chats and chat attachments / locations / forwarding. Additive only.
ALTER TABLE "ChatThread" ADD COLUMN "groupKey" TEXT;
CREATE UNIQUE INDEX "ChatThread_groupKey_key" ON "ChatThread"("groupKey");
ALTER TABLE "ChatMessage" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'TEXT';
ALTER TABLE "ChatMessage" ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ChatMessage" ADD COLUMN "fileKey" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN "fileName" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN "fileType" TEXT;
ALTER TABLE "ChatMessage" ADD COLUMN "fileSize" INTEGER;
ALTER TABLE "ChatMessage" ADD COLUMN "durationSec" INTEGER;
ALTER TABLE "ChatMessage" ADD COLUMN "lat" REAL;
ALTER TABLE "ChatMessage" ADD COLUMN "lng" REAL;
ALTER TABLE "ChatMessage" ADD COLUMN "accuracy" REAL;
ALTER TABLE "ChatMessage" ADD COLUMN "locationAt" DATETIME;
ALTER TABLE "ChatMessage" ADD COLUMN "liveUntil" DATETIME;
