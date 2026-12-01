-- Esquema de la ultima version sin caja. Sin datos del salon.
CREATE TABLE treatments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 720),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
  ) STRICT;
CREATE TABLE slots (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    start_minute INTEGER NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
    duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 720),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    CHECK (start_minute + duration <= 1440)
  ) STRICT;
CREATE INDEX slots_by_day ON slots(date, start_minute) WHERE active = 1;
CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 1000000),
    minimum INTEGER NOT NULL CHECK (minimum BETWEEN 0 AND 1000000),
    unit TEXT NOT NULL
  ) STRICT;
CREATE TABLE "bookings" (
    id INTEGER PRIMARY KEY,
    slot_id INTEGER NOT NULL REFERENCES slots(id),
    treatment_id INTEGER NOT NULL REFERENCES treatments(id),
    treatment_name TEXT NOT NULL,
    duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 1440),
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked'
      CHECK (status IN ('booked', 'completed', 'cancelled', 'no-show')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status_updated_at TEXT,
    reserved_minutes INTEGER CHECK (reserved_minutes IS NULL OR reserved_minutes = duration + 1)
  ) STRICT;
CREATE UNIQUE INDEX one_booking_per_slot ON bookings(slot_id) WHERE status <> 'cancelled';
CREATE INDEX bookings_by_slot ON bookings(slot_id);
CREATE UNIQUE INDEX active_slot_at_hour ON slots(date, start_minute) WHERE active = 1;
PRAGMA user_version = 2;
