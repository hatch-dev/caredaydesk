-- A02.3 Rooms & equipment: each entry is a room (or chair, cubicle, area) or a piece of equipment, and says how many
-- bookings can use it at the same time (above 1 for shared areas like a physio gym).

ALTER TABLE clinic_rooms ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'room' CHECK (category IN ('room', 'equipment'));
ALTER TABLE clinic_rooms ADD COLUMN IF NOT EXISTS capacity integer NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 50);
