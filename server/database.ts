import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateClients } from './clients.ts'
import { catalogNames } from './treatments.ts'

export const hourMinutes = 60
export const maximumTreatments = 24
export const dayMinutes = hourMinutes * 24
export const maximumPriceCents = 99_999_999_999
export const maximumPaymentCents = maximumPriceCents * maximumTreatments

const argentinaTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function salonNow() {
  const [date, time] = argentinaTime.format(new Date()).split(' ')
  return { date, time }
}

export function timeInMinutes(time: string) {
  const [hour, minute] = time.split(':').map(Number)
  return hour * hourMinutes + minute
}

export function minutesToTime(minutes: number) {
  return [
    Math.floor(minutes / hourMinutes),
    minutes % hourMinutes,
  ].map(part => String(part).padStart(2, '0')).join(':')
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// V1. Preserve this schema migration once a database has been created.
const initialSchema = `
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

  CREATE TABLE bookings (
    id INTEGER PRIMARY KEY,
    slot_id INTEGER NOT NULL REFERENCES slots(id),
    treatment_id INTEGER NOT NULL REFERENCES treatments(id),
    treatment_name TEXT NOT NULL,
    duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 720),
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked'
      CHECK (status IN ('booked', 'completed', 'cancelled', 'no-show')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status_updated_at TEXT
  ) STRICT;
  CREATE UNIQUE INDEX one_booking_per_slot ON bookings(slot_id) WHERE status <> 'cancelled';
  CREATE INDEX bookings_by_slot ON bookings(slot_id);

  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 1000000),
    minimum INTEGER NOT NULL CHECK (minimum BETWEEN 0 AND 1000000),
    unit TEXT NOT NULL
  ) STRICT;
`

// V2. Preserve booking snapshots and history while introducing hourly availability.
const hourlySchema = `
  CREATE TABLE bookings_hourly (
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

  INSERT INTO bookings_hourly (
    id, slot_id, treatment_id, treatment_name, duration, name, phone, status, created_at, status_updated_at
  ) SELECT
    id, slot_id, treatment_id, treatment_name, duration, name, phone, status, created_at, status_updated_at
  FROM bookings;

  DROP TABLE bookings;
  ALTER TABLE bookings_hourly RENAME TO bookings;
  CREATE UNIQUE INDEX one_booking_per_slot ON bookings(slot_id) WHERE status <> 'cancelled';
  CREATE INDEX bookings_by_slot ON bookings(slot_id);
`

function migrateHourly(db: DatabaseSync) {
  db.exec(hourlySchema)
  const oldSlots = db.prepare(`
    SELECT id, date, start_minute, duration FROM slots
    WHERE active = 1 ORDER BY date, start_minute
  `).all()
  const archiveSlot = db.prepare('UPDATE slots SET active = 0 WHERE id = ?')
  const addHour = db.prepare('INSERT INTO slots (date, time, start_minute, duration) VALUES (?, ?, ?, 60)')
  const days = new Map<string, { periods: { start: number; end: number }[]; kept: Set<number> }>()
  for (const slot of oldSlots) {
    const date = String(slot.date)
    const start = Number(slot.start_minute)
    const duration = Number(slot.duration)
    const end = start + duration
    const day = days.get(date) ?? { periods: [], kept: new Set<number>() }
    const previous = day.periods.at(-1)
    if (previous && previous.end >= start) previous.end = Math.max(previous.end, end)
    else day.periods.push({ start, end })
    if (start % hourMinutes === 0 && duration === hourMinutes) day.kept.add(start)
    else archiveSlot.run(slot.id)
    days.set(date, day)
  }
  for (const [date, { periods, kept }] of days) {
    for (const { start, end } of periods) {
      for (let hour = Math.ceil(start / hourMinutes) * hourMinutes; hour + hourMinutes <= end; hour += hourMinutes) {
        if (!kept.has(hour)) addHour.run(date, minutesToTime(hour), hour)
      }
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX active_slot_at_hour ON slots(date, start_minute) WHERE active = 1;
    UPDATE treatments SET duration = 60 WHERE duration <> 60;
  `)

  const existing = new Set(db.prepare('SELECT name FROM treatments').all().map(
    row => String(row.name).normalize('NFC').toLocaleLowerCase('es-AR'),
  ))
  const addTreatment = db.prepare('INSERT INTO treatments (name, duration) VALUES (?, 60)')
  for (const name of catalogNames) {
    if (!existing.has(name.normalize('NFC').toLocaleLowerCase('es-AR'))) addTreatment.run(name)
  }
}

// V3. Existing appointments have no reliable historical price.
const cashSchema = `
  ALTER TABLE treatments ADD COLUMN price_cents INTEGER
    CHECK (price_cents BETWEEN 0 AND ${maximumPriceCents});
  ALTER TABLE bookings ADD COLUMN booked_price_cents INTEGER
    CHECK (booked_price_cents BETWEEN 0 AND ${maximumPaymentCents});
  ALTER TABLE products ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));

  CREATE TABLE cash_entries (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 0 AND ${maximumPaymentCents}),
    description TEXT NOT NULL,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    booking_id INTEGER REFERENCES bookings(id),
    request_id TEXT UNIQUE,
    reverses_id INTEGER UNIQUE REFERENCES cash_entries(id),
    CHECK ((kind = 'income') = (booking_id IS NOT NULL)),
    CHECK (amount_cents > 0 OR kind = 'income'),
    CHECK ((request_id IS NULL) = (reverses_id IS NOT NULL))
  ) STRICT;
  CREATE INDEX cash_by_day ON cash_entries(date, id);
  CREATE INDEX cash_by_booking ON cash_entries(booking_id) WHERE booking_id IS NOT NULL;

  CREATE VIEW active_booking_payments AS
    SELECT charge.id, charge.booking_id, charge.amount_cents FROM cash_entries AS charge
    WHERE charge.kind = 'income' AND charge.reverses_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM cash_entries AS reversal WHERE reversal.reverses_id = charge.id
    );
`

export function openDatabase(path: string, demo: boolean) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path, { timeout: 3000 })
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version !== 0 && version !== 1 && version !== 2 && version !== 3 && version !== 4) {
        throw new Error('La base de datos tiene una versión incompatible.')
      }
      if (version === 0) db.exec(initialSchema)
      if (version < 2) {
        migrateHourly(db)
        if (version === 0 && demo) seedDemo(db)
        db.exec('PRAGMA user_version = 2')
      }
      if (version < 3) {
        db.exec(cashSchema)
        db.exec('PRAGMA user_version = 3')
      }
      if (version < 4) {
        migrateClients(db)
        db.exec('PRAGMA user_version = 4')
      }
    })
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function seedDemo(db: DatabaseSync) {
  const today = salonNow()
  const addSlot = db.prepare('INSERT INTO slots (date, time, start_minute, duration) VALUES (?, ?, ?, 60)')
  const addProduct = db.prepare('INSERT INTO products (name, quantity, minimum, unit) VALUES (?, ?, ?, ?)')
  const addBooking = db.prepare(`
    INSERT INTO bookings (slot_id, treatment_id, treatment_name, duration, reserved_minutes, name, phone, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const treatments = db.prepare('SELECT id, name FROM treatments ORDER BY id').all()

  // The synthetic phone suffixes are for preview data only.
  const clients = [
    { name: 'Florencia Pérez', phone: '+5491100000001' },
    { name: 'Lucía Gómez', phone: '+5491100000002' },
    { name: 'Camila Ruiz', phone: '+5491100000003' },
  ]

  const addDemoBooking = (slot: number | bigint, selection: number[], client: number, status: string) => {
    const duration = selection.length * hourMinutes
    addBooking.run(
      slot,
      treatments[selection[0]].id,
      selection.map(index => treatments[index].name).join(' · '),
      duration,
      duration + 1,
      clients[client].name,
      clients[client].phone,
      status,
    )
  }

  const dateAt = (offset: number) => {
    const day = new Date(today.date + 'T12:00:00Z')
    day.setUTCDate(day.getUTCDate() + offset)
    return day.toISOString().slice(0, 10)
  }

  for (const offset of [-14, -7, 0, 1, 2, 4, 5, 7, 9]) {
    const date = dateAt(offset)
    for (let hour = 9; hour < (offset < 0 ? 11 : 18); hour++) {
      const time = minutesToTime(hour * hourMinutes)
      const slot = addSlot.run(date, time, hour * hourMinutes).lastInsertRowid
      if (offset === -14 && hour === 9) addDemoBooking(slot, [0], 0, 'completed')
      if (offset === -7 && hour === 9) addDemoBooking(slot, [2], 1, 'no-show')
      if (offset === 0 && time === '09:00') {
        addDemoBooking(slot, [0], 0, time <= today.time ? 'completed' : 'booked')
      }
      if (offset === 0 && time === '12:00') addDemoBooking(slot, [2], 2, 'cancelled')
      if (offset === 0 && time === '14:00') addDemoBooking(slot, [3], 1, 'booked')
      if (offset === 1 && time === '14:00') addDemoBooking(slot, [0, 4], 2, 'booked')
    }
  }

  addProduct.run('Esmalte base gel', 8, 3, 'frascos')
  addProduct.run('Removedor de esmalte', 2, 3, 'botellas')
  addProduct.run('Limas descartables', 14, 5, 'unidades')
  addProduct.run('Aceite para cutículas', 0, 2, 'frascos')
}
