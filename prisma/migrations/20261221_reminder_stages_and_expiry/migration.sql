-- Track which MOT/service reminder was last sent, so a missed cron run
-- catches up the next day instead of skipping that reminder for good.
-- Booking "expired" status needs no schema change (status is a plain string).
ALTER TABLE "Vehicle"
  ADD COLUMN IF NOT EXISTS "motReminderFor" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "motReminderStage" INTEGER,
  ADD COLUMN IF NOT EXISTS "serviceReminderFor" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "serviceReminderStage" INTEGER;
