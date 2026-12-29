-- Whether a check-in came from another internet connection than the clinic's, as saved at that moment
-- (clinics.settings.attendance.networks). NULL: nothing was saved to compare with, or the time was entered by hand.
ALTER TABLE attendance_entries ADD COLUMN IF NOT EXISTS in_away boolean;
