-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ChatThread" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "supervisorId" TEXT,
    "directKey" TEXT,
    "userAId" TEXT,
    "userBId" TEXT,
    "lastMessageAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatThread_supervisorId_fkey" FOREIGN KEY ("supervisorId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChatThread_userAId_fkey" FOREIGN KEY ("userAId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChatThread_userBId_fkey" FOREIGN KEY ("userBId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ChatThread" ("createdAt", "id", "lastMessageAt", "supervisorId") SELECT "createdAt", "id", "lastMessageAt", "supervisorId" FROM "ChatThread";
DROP TABLE "ChatThread";
ALTER TABLE "new_ChatThread" RENAME TO "ChatThread";
CREATE UNIQUE INDEX "ChatThread_supervisorId_key" ON "ChatThread"("supervisorId");
CREATE UNIQUE INDEX "ChatThread_directKey_key" ON "ChatThread"("directKey");
CREATE INDEX "ChatThread_lastMessageAt_idx" ON "ChatThread"("lastMessageAt");
CREATE INDEX "ChatThread_userAId_idx" ON "ChatThread"("userAId");
CREATE INDEX "ChatThread_userBId_idx" ON "ChatThread"("userBId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

