-- Round 13, group 2: the answer router. Additive only.
-- The level, script and reason of each agent reply (nullable columns on "Message",
-- which already has row level security), and the staff scripts.
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "answerLevel" INTEGER;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "answerScriptId" TEXT;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "answerReason" TEXT;
CREATE INDEX IF NOT EXISTS "Message_answerLevel_createdAt_idx" ON "Message" ("answerLevel", "createdAt");

CREATE TABLE IF NOT EXISTS "AnswerScript" (
  "id" TEXT PRIMARY KEY,
  "audience" TEXT NOT NULL,
  "triggers" JSONB NOT NULL DEFAULT '[]',
  "answer" TEXT NOT NULL,
  "link" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "AnswerScript_audience_active_idx" ON "AnswerScript" ("audience", "active");
ALTER TABLE "AnswerScript" ENABLE ROW LEVEL SECURITY;
