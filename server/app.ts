import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import express, { type ErrorRequestHandler, type Request, type RequestHandler } from 'express'
import {
  dayMinutes, hourMinutes, maximumTreatments, minutesToTime,
  openDatabase, salonNow, timeInMinutes, transaction,
} from './database.ts'
import { blockedThrough, readSchedule } from './schedule.ts'

export type AppOptions = {
  databasePath: string
  adminPassword: string
  secureCookies?: boolean
  demo?: boolean
}

const sessionCookie = 'sublime_session'
const sessionDuration = 8 * 60 * 60 * 1000
const loginWindow = 15 * 60 * 1000
const stockLimit = 1_000_000
const stockFields = 'id, name, quantity, minimum, unit'

class RequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function jsonObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || !body || Array.isArray(body)) {
    throw new RequestError(400, 'Revisá los datos enviados.')
  }
  return body as Record<string, unknown>
}

function text(value: unknown, label: string, maximum: number) {
  const cleaned = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (!cleaned || cleaned.length > maximum) {
    throw new RequestError(400, `Ingresá ${label} (hasta ${maximum} caracteres).`)
  }
  return cleaned
}

function integer(value: unknown, min: number, max: number, message: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RequestError(400, message)
  }
  return value
}

function idValue(value: unknown) {
  return integer(value, 1, Number.MAX_SAFE_INTEGER, 'El registro seleccionado no es válido.')
}

function phoneValue(value: unknown) {
  const phone = text(value, 'un teléfono con código de área', 35)
  const invalid = new RequestError(400, 'Ingresá un teléfono válido con código de área.')
  if (!/^\+?[0-9 ()-]+$/.test(phone)) throw invalid
  const international = phone.startsWith('+') || phone.startsWith('00')
  const digits = phone.replace(/\D/g, '').replace(/^00/, '')
  if (digits.length < 8 || digits.length > 15) throw invalid

  if (/^549\d{10}$/.test(digits)) return '+' + digits
  if (/^54\d{10}$/.test(digits)) return '+' + digits
  if (international) return '+' + digits

  const national = digits.replace(/^0/, '')
  const mobile = national.length === 12 ? national.match(/^(\d{2,4})15(\d{6,8})$/) : null
  if (mobile) return '+549' + mobile[1] + mobile[2]
  if (national.length === 10) return '+549' + national
  return digits
}

function dateValue(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + 'T12:00:00Z')
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === value) return value
  }
  throw new RequestError(400, 'Elegí una fecha válida.')
}

function timeValue(value: unknown) {
  if (typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return value
  throw new RequestError(400, 'Elegí una hora válida.')
}

function isFuture(date: string, time: string) {
  const now = salonNow()
  return date > now.date || (date === now.date && time > now.time)
}

function tokenFrom(req: Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)sublime_session=([0-9a-f]{64})(?:;|$)/)?.[1]
}

export function createApp({
  databasePath,
  adminPassword,
  secureCookies = false,
  demo = false,
}: AppOptions) {
  if (!adminPassword || adminPassword.length > 512) {
    throw new Error('Configurá una contraseña de entre 1 y 512 caracteres para el salón.')
  }

  const db = openDatabase(databasePath, demo)
  const app = express()
  app.disable('x-powered-by')
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    const source = req.get('Sec-Fetch-Site')
    if (req.method !== 'GET' && req.method !== 'HEAD' && (source === 'cross-site' || source === 'same-site')) {
      res.status(403).json({ error: 'La solicitud debe hacerse desde Sublime Gracia.' })
      return
    }
    next()
  }, express.json({ limit: '8kb' }))

  const passwordHash = createHash('sha256').update(adminPassword).digest()
  const sessions = new Map<string, number>()
  const attempts = new Map<string, { expiresAt: number; count: number }>()
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'strict' as const, path: '/api/admin' }

  function isAuthenticated(req: Request) {
    const token = tokenFrom(req)
    return Boolean(token && (sessions.get(token) ?? 0) > Date.now())
  }

  app.get('/api/health', (_req, res) => {
    db.prepare('SELECT 1').get()
    res.json({ ok: true })
  })

  const listTreatments = (activeOnly: boolean) => {
    return db.prepare(`
      SELECT id, name, duration, active FROM treatments
      WHERE active = 1 OR ? = 0 ORDER BY id
    `).all(Number(activeOnly)).map(treatment => ({ ...treatment, active: Boolean(treatment.active) }))
  }

  app.get('/api/catalog', (_req, res) => {
    const { date, time } = salonNow()
    const treatments = listTreatments(true)
    const slots = readSchedule(db, { from: date }).filter(slot =>
      slot.availableMinutes > 0 && (slot.date > date || slot.time > time),
    )
    res.json({ treatments, slots })
  })

  const bookSlot: RequestHandler = (req, res) => {
    const body = jsonObject(req.body)
    const slotId = idValue(body.slotId)
    const selection = body.treatmentIds ?? (body.treatmentId === undefined ? [] : [body.treatmentId])
    if (!Array.isArray(selection) || selection.length < 1 || selection.length > maximumTreatments) {
      throw new RequestError(400, `Elegí entre 1 y ${maximumTreatments} tratamientos.`)
    }
    const treatmentIds = selection.map(idValue)
    if (new Set(treatmentIds).size !== treatmentIds.length) {
      throw new RequestError(400, 'Elegí cada tratamiento una sola vez.')
    }
    const duration = treatmentIds.length * hourMinutes
    const name = text(body.name, 'tu nombre', 100)
    const phone = phoneValue(body.phone)

    const booking = transaction(db, () => {
      const findTreatment = db.prepare('SELECT name FROM treatments WHERE id = ? AND active = 1')
      const treatmentName = treatmentIds.map(treatmentId => {
        const treatment = findTreatment.get(treatmentId)
        if (!treatment) throw new RequestError(409, 'Uno de los tratamientos elegidos ya no está disponible.')
        return treatment.name
      }).join(' · ')
      const published = db.prepare('SELECT date FROM slots WHERE id = ? AND active = 1').get(slotId)
      const date = published ? String(published.date) : ''
      const slot = published && readSchedule(db, { from: date, through: date }).find(hour => hour.id === slotId)
      if (!slot || !isFuture(slot.date, slot.time) || slot.availableMinutes < duration) {
        throw new RequestError(409, 'Ese horario ya no está disponible para los tratamientos. Elegí otro.')
      }
      // Include the end minute. A new appointment cannot begin exactly at that time.
      const reservedMinutes = duration + 1
      const saved = db.prepare(`
        INSERT INTO bookings (slot_id, treatment_id, treatment_name, duration, reserved_minutes, name, phone)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(slotId, treatmentIds[0], treatmentName, duration, reservedMinutes, name, phone)
      return {
        id: Number(saved.lastInsertRowid),
        date: slot.date,
        time: slot.time,
        treatmentName,
        duration,
        blockedThrough: blockedThrough(timeInMinutes(slot.time), reservedMinutes),
        name,
      }
    })

    res.status(201).json({ booking })
  }

  app.post('/api/bookings', bookSlot)

  app.get('/api/admin/session', (req, res) => {
    res.json({ authenticated: isAuthenticated(req) })
  })

  app.post('/api/admin/login', (req, res) => {
    const { password } = jsonObject(req.body)
    const now = Date.now()
    const address = req.ip ?? 'local'
    for (const [ip, attempt] of attempts) {
      if (attempt.expiresAt <= now) attempts.delete(ip)
    }
    const attempt = attempts.get(address) ?? { count: 0, expiresAt: now + loginWindow }
    if (attempt.count >= 6) {
      throw new RequestError(429, 'Hubo varios intentos de ingreso. Volvé a intentar en unos minutos.')
    }

    if (typeof password !== 'string' || !timingSafeEqual(createHash('sha256').update(password).digest(), passwordHash)) {
      attempt.count += 1
      attempts.set(address, attempt)
      throw new RequestError(401, 'La contraseña es incorrecta.')
    }

    attempts.delete(address)
    for (const [token, expiresAt] of sessions) {
      if (expiresAt <= now) sessions.delete(token)
    }
    const previousToken = tokenFrom(req)
    if (previousToken) sessions.delete(previousToken)
    const token = randomBytes(32).toString('hex')
    sessions.set(token, now + sessionDuration)
    res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionDuration })
    res.json({ authenticated: true })
  })

  app.post('/api/admin/logout', (req, res) => {
    const token = tokenFrom(req)
    if (token) sessions.delete(token)
    res.clearCookie(sessionCookie, cookieOptions)
    res.json({ authenticated: false })
  })

  app.use('/api/admin', (req, res, next) => {
    if (!isAuthenticated(req)) {
      res.status(401).json({ error: 'Ingresá al panel para continuar.' })
      return
    }
    next()
  })

  app.get('/api/admin/data', (_req, res) => {
    const treatments = listTreatments(false)
    const slots = readSchedule(db, { includeHistory: true })
    const bookings = db.prepare(`
      SELECT bookings.id, slot_id AS slotId, treatment_id AS treatmentId, slots.date, slots.time,
        bookings.duration, treatment_name AS treatmentName, bookings.name, phone, status,
        slots.start_minute AS start, reserved_minutes AS reservedMinutes
      FROM bookings JOIN slots ON slots.id = bookings.slot_id
      ORDER BY slots.date DESC, slots.time DESC, bookings.id DESC
    `).all().map(({ start, reservedMinutes, ...booking }) => ({
      ...booking,
      blockedThrough: blockedThrough(Number(start), reservedMinutes === null ? null : Number(reservedMinutes)),
    }))
    const products = db.prepare(`SELECT ${stockFields} FROM products ORDER BY name COLLATE NOCASE`).all()
    res.json({ treatments, slots, bookings, products })
  })

  app.post('/api/admin/slots', (req, res) => {
    const body = jsonObject(req.body)
    const date = dateValue(body.date)
    const time = timeValue(body.time)
    const start = timeInMinutes(time)
    let end = dayMinutes
    if (body.endTime === undefined) {
      end = start + integer(body.duration, hourMinutes, dayMinutes, 'Elegí la hora de cierre.')
    } else if (body.endTime !== '24:00') {
      end = timeInMinutes(timeValue(body.endTime))
    }
    if (start % hourMinutes !== 0 || end % hourMinutes !== 0) {
      throw new RequestError(400, 'Elegí horas en punto.')
    }
    if (end <= start || end > dayMinutes) {
      throw new RequestError(400, 'La hora de cierre tiene que ser posterior a la de inicio, en el mismo día.')
    }
    if (!isFuture(date, time)) throw new RequestError(400, 'Elegí un día y una hora futuros.')

    transaction(db, () => {
      const alreadyPublished = db.prepare(`
        SELECT 1 FROM slots WHERE active = 1 AND date = ?
          AND start_minute >= ? AND start_minute < ?
      `).get(date, start, end)
      if (alreadyPublished) throw new RequestError(409, 'Ese rango incluye horarios que ya están publicados.')
      const addHour = db.prepare(`
        INSERT INTO slots (date, time, start_minute, duration) VALUES (?, ?, ?, 60)
      `)
      for (let hour = start; hour < end; hour += hourMinutes) {
        addHour.run(date, minutesToTime(hour), hour)
      }
    })
    res.status(201).json({ ok: true })
  })

  app.delete('/api/admin/slots/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    transaction(db, () => {
      const published = db.prepare('SELECT date FROM slots WHERE id = ? AND active = 1').get(id)
      if (!published) throw new RequestError(404, 'El horario ya no está publicado.')
      const date = String(published.date)
      const slot = readSchedule(db, { from: date, through: date }).find(hour => hour.id === id)
      if (!slot) throw new RequestError(404, 'El horario ya no está publicado.')
      if (slot.blocked) throw new RequestError(409, 'Este horario está ocupado por un turno.')
      db.prepare('UPDATE slots SET active = 0 WHERE id = ?').run(id)
    })
    res.json({ ok: true })
  })

  app.post('/api/admin/bookings', bookSlot)

  app.patch('/api/admin/bookings/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    const { status } = jsonObject(req.body)
    if (status !== 'completed' && status !== 'cancelled' && status !== 'no-show') {
      throw new RequestError(400, 'Elegí un estado válido para el turno.')
    }

    const appointment = db.prepare(`
      SELECT bookings.status, slots.date, slots.time FROM bookings
      JOIN slots ON slots.id = bookings.slot_id WHERE bookings.id = ?
    `).get(id)
    if (!appointment) throw new RequestError(404, 'El turno no está en la agenda.')
    if (appointment.status === status) {
      res.json({ ok: true })
      return
    }
    if (appointment.status !== 'booked') throw new RequestError(409, 'El turno ya tiene un estado final.')
    if (status !== 'cancelled' && isFuture(String(appointment.date), String(appointment.time))) {
      throw new RequestError(409, 'Podés cambiar este estado a partir de la hora del turno.')
    }
    const changed = db.prepare(`
      UPDATE bookings SET status = ?, status_updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'booked'
    `).run(status, id)
    if (changed.changes === 0) throw new RequestError(409, 'El estado del turno cambió. Actualizá la agenda.')
    res.json({ ok: true })
  })

  app.post('/api/admin/treatments', (req, res) => {
    const body = jsonObject(req.body)
    const name = text(body.name, 'el nombre del tratamiento', 100)
    if (body.duration !== undefined && body.duration !== hourMinutes) {
      throw new RequestError(400, 'Cada tratamiento dura 60 minutos.')
    }
    db.prepare('INSERT INTO treatments (name, duration) VALUES (?, ?)').run(name, hourMinutes)
    res.status(201).json({ ok: true })
  })

  app.patch('/api/admin/treatments/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    const body = jsonObject(req.body)
    const name = text(body.name, 'el nombre del tratamiento', 100)
    if (body.duration !== undefined && body.duration !== hourMinutes) {
      throw new RequestError(400, 'Cada tratamiento dura 60 minutos.')
    }
    if (typeof body.active !== 'boolean') throw new RequestError(400, 'Revisá el estado del tratamiento.')
    const result = db.prepare('UPDATE treatments SET name = ?, duration = ?, active = ? WHERE id = ?')
      .run(name, hourMinutes, Number(body.active), id)
    if (result.changes === 0) throw new RequestError(404, 'El tratamiento no existe.')
    res.json({ ok: true })
  })

  function productFields(body: Record<string, unknown>) {
    return {
      name: text(body.name, 'el nombre del producto', 100),
      quantity: integer(body.quantity, 0, stockLimit, 'Ingresá una cantidad entera de 0 a 1.000.000.'),
      minimum: integer(body.minimum, 0, stockLimit, 'Ingresá un mínimo entero de 0 a 1.000.000.'),
      unit: text(body.unit, 'la unidad de medida', 25),
    }
  }

  app.post('/api/admin/products', (req, res) => {
    const { name, quantity, minimum, unit } = productFields(jsonObject(req.body))
    db.prepare('INSERT INTO products (name, quantity, minimum, unit) VALUES (?, ?, ?, ?)')
      .run(name, quantity, minimum, unit)
    res.status(201).json({ ok: true })
  })

  app.patch('/api/admin/products/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    const body = jsonObject(req.body)
    if ('delta' in body) {
      const step = body.delta
      if (step !== -1 && step !== 1) throw new RequestError(400, 'El ajuste tiene que ser de una unidad.')
      const adjusted = db.prepare(`
        UPDATE products SET quantity = quantity + ?
        WHERE id = ? AND quantity + ? BETWEEN 0 AND ?
      `).run(step, id, step, stockLimit)
      if (adjusted.changes === 0) {
        if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(id)) {
          throw new RequestError(404, 'El producto ya no está en el stock.')
        }
        throw new RequestError(409, step < 0 ? 'El producto ya está agotado.' : 'El producto alcanzó el máximo.')
      }
    } else {
      const { name, quantity, minimum, unit } = productFields(body)
      const edited = db.prepare('UPDATE products SET name = ?, quantity = ?, minimum = ?, unit = ? WHERE id = ?')
        .run(name, quantity, minimum, unit, id)
      if (edited.changes === 0) throw new RequestError(404, 'El producto ya no está en el stock.')
    }
    res.json({ ok: true })
  })

  app.delete('/api/admin/products/:id', (req, res) => {
    const result = db.prepare('DELETE FROM products WHERE id = ?').run(idValue(Number(req.params.id)))
    if (result.changes === 0) throw new RequestError(404, 'El producto ya no está en el stock.')
    res.json({ ok: true })
  })

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Esta opción no está disponible.' })
  })

  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error)
      return
    }
    if (error instanceof RequestError) {
      res.status(error.status).json({ error: error.message })
      return
    }
    if (error && typeof error === 'object' && 'type' in error) {
      if (error.type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Revisá los datos enviados.' })
        return
      }
      if (error.type === 'entity.too.large') {
        res.status(413).json({ error: 'Los datos enviados exceden el tamaño permitido.' })
        return
      }
    }
    console.error('Error al procesar una solicitud de Sublime Gracia.')
    res.status(500).json({ error: 'Ocurrió un error. Volvé a intentar en un momento.' })
  }
  app.use(handleError)
  return app
}
