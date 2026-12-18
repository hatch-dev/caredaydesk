-- A02.3 Rooms & equipment: "Out of service until 20 Dec". A room or machine out of service (is_active = false) can
-- have the date it is back; from that date it is available again.

ALTER TABLE clinic_rooms ADD COLUMN IF NOT EXISTS out_until date;
