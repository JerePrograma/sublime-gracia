import type { DatabaseSync } from 'node:sqlite'
import { dayMinutes, hourMinutes, maximumTreatments, minutesToTime } from './database.ts'

type StoredSlot = {
  id: number
  date: string
  time: string
  duration: number
  start: number
  active: number
}

type Reservation = {
  date: string
  start: number
  minutes: number
}

type MinuteRange = { start: number; end: number }

function dayNumber(date: string) {
  return Date.parse(date + 'T00:00:00Z') / 86_400_000
}

function overlaps(ranges: MinuteRange[] | undefined, start: number, end: number) {
  return ranges?.some(range => range.start < end && range.end > start) ?? false
}

export function blockedThrough(start: number, reservedMinutes: number | null) {
  return reservedMinutes === null ? null : minutesToTime(start + reservedMinutes - 1)
}

export function readSchedule(
  db: DatabaseSync,
  { from = '0000-01-01', through = '9999-12-31', includeHistory = false } = {},
) {
  const slots = db.prepare(`
    SELECT id, date, time, duration, start_minute AS start, active FROM slots
    WHERE date BETWEEN ? AND ? AND (
      active = 1 OR (? AND EXISTS (
        SELECT 1 FROM bookings WHERE slot_id = slots.id AND status <> 'cancelled'
      ))
    )
    ORDER BY date, time, active DESC, id
  `).all(from, through, Number(includeHistory)) as unknown as StoredSlot[]

  const reservations = db.prepare(`
    SELECT slots.date, slots.start_minute AS start,
      COALESCE(bookings.reserved_minutes, slots.duration) AS minutes
    FROM bookings JOIN slots ON slots.id = bookings.slot_id
    WHERE bookings.status <> 'cancelled' AND slots.date BETWEEN
      COALESCE(date(?, '-1 day'), '0000-01-01') AND COALESCE(date(?, '+1 day'), '9999-12-31')
  `).all(from, through) as unknown as Reservation[]

  const occupied = new Map<number, MinuteRange[]>()
  function addRange(day: number, range: MinuteRange) {
    const ranges = occupied.get(day) ?? []
    ranges.push(range)
    occupied.set(day, ranges)
  }
  for (const { date, start, minutes } of reservations) {
    const day = dayNumber(date)
    const end = start + minutes
    addRange(day, { start, end: Math.min(end, dayMinutes) })
    if (end > dayMinutes) addRange(day + 1, { start: 0, end: end - dayMinutes })
  }

  const published = new Map<string, Set<number>>()
  for (const slot of slots) {
    if (!slot.active) continue
    const hours = published.get(slot.date) ?? new Set<number>()
    hours.add(slot.start)
    published.set(slot.date, hours)
  }

  return slots.map(({ id, date, time, duration, start, active }) => {
    const day = dayNumber(date)
    const reservationsToday = occupied.get(day)
    const blocked = overlaps(reservationsToday, start, start + duration)
    let availableMinutes = 0
    const hours = published.get(date)
    if (active && !blocked) {
      for (let count = 1; count <= maximumTreatments; count++) {
        const lastHour = start + (count - 1) * hourMinutes
        if (!hours?.has(lastHour)) break
        const end = lastHour + hourMinutes
        const reachesBooking = overlaps(reservationsToday, start, end + 1) ||
          (end === dayMinutes && overlaps(occupied.get(day + 1), 0, 1))
        if (reachesBooking) break
        availableMinutes = count * hourMinutes
      }
    }
    return { id, date, time, duration, availableMinutes, blocked }
  })
}
