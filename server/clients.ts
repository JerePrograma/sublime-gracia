import type { Express } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './database.ts'
import { RequestError, idValue, jsonObject, phoneValue, text } from './validation.ts'

export function migrateClients(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE clients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    ) STRICT;
    ALTER TABLE bookings ADD COLUMN client_id INTEGER REFERENCES clients(id);
    CREATE INDEX bookings_by_client ON bookings(client_id);
  `)
  // The old directory displayed the name from the most recent appointment for each phone.
  const history = db.prepare(`
    SELECT b.id, b.name, b.phone FROM bookings b JOIN slots s ON s.id = b.slot_id
    ORDER BY s.date DESC, s.time DESC, b.id DESC
  `).all()
  const insert = db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)')
  const link = db.prepare('UPDATE bookings SET client_id = ? WHERE id = ?')
  const ids = new Map<string, number>()
  for (const booking of history) {
    let phone = String(booking.phone)
    try { phone = phoneValue(phone) } catch (error) {
      // A legacy value that cannot be normalized still owns its historical visits.
      if (!(error instanceof RequestError)) throw error
    }
    let id = ids.get(phone)
    if (id === undefined) {
      id = Number(insert.run(booking.name, phone).lastInsertRowid)
      ids.set(phone, id)
    }
    link.run(id, booking.id)
  }
}

// Called inside the booking transaction. A public reservation must never overwrite a private profile.
export function attachClient(db: DatabaseSync, bookingId: number, name: string, phone: string) {
  db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?) ON CONFLICT(phone) DO NOTHING').run(name, phone)
  db.prepare('UPDATE bookings SET client_id = (SELECT id FROM clients WHERE phone = ?) WHERE id = ?')
    .run(phone, bookingId)
}

export function listClients(db: DatabaseSync) {
  return db.prepare('SELECT id, name, phone, active FROM clients ORDER BY name COLLATE NOCASE, id').all()
    .map(client => ({ ...client, active: Boolean(client.active) }))
}

function ensurePhoneAvailable(db: DatabaseSync, phone: string, id = 0) {
  const duplicate = db.prepare('SELECT active FROM clients WHERE phone = ? AND id <> ?').get(phone, id)
  if (duplicate) {
    throw new RequestError(409, duplicate.active
      ? 'Ya hay una ficha con ese teléfono.'
      : 'Ya hay una ficha eliminada con ese teléfono. Podés reactivarla desde Eliminadas.')
  }
}

export function registerClientRoutes(app: Express, db: DatabaseSync) {
  app.post('/api/admin/clients', (req, res) => {
    const body = jsonObject(req.body)
    const name = text(body.name, 'el nombre y apellido', 100)
    const phone = phoneValue(body.phone)
    const id = transaction(db, () => {
      ensurePhoneAvailable(db, phone)
      return Number(db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid)
    })
    res.status(201).json({ ok: true, id })
  })

  app.patch('/api/admin/clients/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    const body = jsonObject(req.body)
    const name = 'name' in body ? text(body.name, 'el nombre y apellido', 100) : null
    const phone = 'phone' in body ? phoneValue(body.phone) : null
    if ('active' in body && typeof body.active !== 'boolean') throw new RequestError(400, 'Revisá el estado de la ficha.')
    if (name === null && phone === null && body.active === undefined) throw new RequestError(400, 'Indicá el cambio para la ficha.')
    transaction(db, () => {
      const current = db.prepare('SELECT active FROM clients WHERE id = ?').get(id)
      if (!current) throw new RequestError(404, 'La ficha no existe.')
      if (!current.active && body.active !== true && (name !== null || phone !== null)) {
        throw new RequestError(409, 'Reactivá la ficha para editarla.')
      }
      if (phone !== null) ensurePhoneAvailable(db, phone, id)
      db.prepare(`
        UPDATE clients SET name = COALESCE(?, name), phone = COALESCE(?, phone),
          active = COALESCE(?, active) WHERE id = ?
      `).run(name, phone, body.active === undefined ? null : Number(body.active), id)
    })
    res.json({ ok: true, id })
  })

  app.delete('/api/admin/clients/:id', (req, res) => {
    const id = idValue(Number(req.params.id))
    if (!db.prepare('UPDATE clients SET active = 0 WHERE id = ?').run(id).changes) {
      throw new RequestError(404, 'La ficha no existe.')
    }
    res.json({ ok: true, id })
  })
}
