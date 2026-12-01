import type { Express } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { maximumPaymentCents, maximumPriceCents, salonNow, transaction } from './database.ts'
import { dateValue, idValue, integer, jsonObject, RequestError, text } from './validation.ts'

type Entry = {
  kind: 'income' | 'expense'
  bookingId: number | null
  amountCents: number
  description: string
  requestId: string
}

function requestId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)) {
    throw new RequestError(400, 'Falta el identificador de la operación.')
  }
  return value.toLowerCase()
}

function recordEntry(db: DatabaseSync, entry: Entry) {
  const previous = db.prepare(`
    SELECT id, booking_id, amount_cents, description, kind FROM cash_entries WHERE request_id = ?
  `).get(entry.requestId)
  if (previous) {
    if (previous.booking_id !== entry.bookingId || previous.amount_cents !== entry.amountCents ||
        previous.description !== entry.description || previous.kind !== entry.kind) {
      throw new RequestError(409, 'Esta operación ya se registró con otros datos.')
    }
    return { id: Number(previous.id), created: false }
  }
  if (entry.bookingId !== null && db.prepare('SELECT id FROM active_booking_payments WHERE booking_id = ?').get(entry.bookingId)) {
    throw new RequestError(409, 'El turno ya tiene un cobro registrado.')
  }
  const { date, time } = salonNow()
  const result = db.prepare(`
    INSERT INTO cash_entries (kind, booking_id, amount_cents, description, date, time, request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(entry.kind, entry.bookingId, entry.amountCents, entry.description, date, time, entry.requestId)
  return { id: Number(result.lastInsertRowid), created: true }
}

export function registerCashRoutes(app: Express, db: DatabaseSync) {
  app.get('/api/admin/cash', (req, res) => {
    const date = dateValue(req.query.date ?? salonNow().date)
    const rows = db.prepare(`
      SELECT entry.id, entry.kind, entry.amount_cents AS amountCents, entry.description,
        entry.date, entry.time, entry.booking_id AS bookingId, entry.reverses_id AS reversesId,
        reversal.id IS NOT NULL AS reversed
      FROM cash_entries AS entry LEFT JOIN cash_entries AS reversal ON reversal.reverses_id = entry.id
      WHERE entry.date = ? ORDER BY entry.id DESC
    `).all(date)
    let incomeCents = 0
    let expenseCents = 0
    for (const entry of rows) {
      const signed = Number(entry.amountCents) * (entry.reversesId === null ? 1 : -1)
      if (entry.kind === 'income') incomeCents += signed
      else expenseCents += signed
    }
    const entries = rows.map(row => ({ ...row, reversed: Boolean(row.reversed) }))
    res.json({ date, entries, incomeCents, expenseCents, balanceCents: incomeCents - expenseCents })
  })

  app.post('/api/admin/bookings/:id/payment', (req, res) => {
    const bookingId = idValue(Number(req.params.id))
    const body = jsonObject(req.body)
    const amountCents = integer(body.amountCents, 0, maximumPaymentCents, 'Ingresá un importe de cobro válido.')
    const key = requestId(body.requestId)
    const saved = transaction(db, () => {
      const booking = db.prepare('SELECT status, treatment_name, booked_price_cents FROM bookings WHERE id = ?').get(bookingId)
      if (!booking) throw new RequestError(404, 'El turno no está en la agenda.')
      if (booking.status !== 'completed') throw new RequestError(409, 'Sólo se pueden cobrar turnos atendidos.')
      if (amountCents === 0 && booking.booked_price_cents !== 0) {
        throw new RequestError(400, 'Para este turno el importe del cobro debe ser mayor que cero.')
      }
      return recordEntry(db, {
        kind: 'income', bookingId, amountCents, description: String(booking.treatment_name), requestId: key,
      })
    })
    res.status(saved.created ? 201 : 200).json({ ok: true, id: saved.id })
  })

  app.post('/api/admin/cash/expenses', (req, res) => {
    const body = jsonObject(req.body)
    const amountCents = integer(body.amountCents, 1, maximumPriceCents, 'Ingresá un importe de gasto válido.')
    const description = text(body.description, 'el concepto del gasto', 140)
    const key = requestId(body.requestId)
    const saved = transaction(db, () => recordEntry(db, {
      kind: 'expense', bookingId: null, amountCents, description, requestId: key,
    }))
    res.status(saved.created ? 201 : 200).json({ ok: true, id: saved.id })
  })

  app.post('/api/admin/cash/:id/reverse', (req, res) => {
    const entryId = idValue(Number(req.params.id))
    const saved = transaction(db, () => {
      const entry = db.prepare('SELECT id, reverses_id FROM cash_entries WHERE id = ?').get(entryId)
      if (!entry) throw new RequestError(404, 'El movimiento no existe.')
      if (entry.reverses_id !== null) throw new RequestError(409, 'Una anulación no puede anularse.')
      const previous = db.prepare('SELECT id FROM cash_entries WHERE reverses_id = ?').get(entryId)
      if (previous) return { id: Number(previous.id), created: false }
      const { date, time } = salonNow()
      const reversal = db.prepare(`
        INSERT INTO cash_entries (kind, booking_id, amount_cents, description, date, time, reverses_id)
        SELECT kind, booking_id, amount_cents, description, ?, ?, id FROM cash_entries WHERE id = ?
      `).run(date, time, entryId)
      return { id: Number(reversal.lastInsertRowid), created: true }
    })
    res.status(saved.created ? 201 : 200).json({ ok: true, id: saved.id })
  })
}
