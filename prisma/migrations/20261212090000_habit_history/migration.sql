ALTER TABLE "HabitOccurrence"
  ADD COLUMN "originalPlannedStartsAt" TIMESTAMPTZ(3),
  ADD COLUMN "actualStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "actualMinutes" INTEGER,
  ADD COLUMN "minimal" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "historyUpdatedAt" TIMESTAMPTZ(3);

UPDATE "HabitOccurrence" AS occurrence
SET "originalPlannedStartsAt" = event."startsAt"
FROM "Event" AS event
WHERE event."occurrenceId" = occurrence.id AND event."userId" = occurrence."userId";
