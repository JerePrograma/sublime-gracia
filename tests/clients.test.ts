import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { migrateClients } from '../server/clients.ts'
import { openPanel, accepted } from './helpers.ts'

test('la migración reúne visitas por teléfono y conserva los datos originales de cada turno', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(new URL('./fixtures/schema-v2.sql', import.meta.url), 'utf8'))
    db.exec(`
      INSERT INTO treatments (id, name, duration) VALUES (1, 'Corte', 60);
      INSERT INTO slots (id, date, time, start_minute, duration) VALUES
        (1, '2030-01-01', '10:00', 600, 60), (2, '2030-02-01', '10:00', 600, 60);
      INSERT INTO bookings (id, slot_id, treatment_id, treatment_name, duration, name, phone, status) VALUES
        (1, 1, 1, 'Corte', 60, 'Nombre anterior', '11 0000 0042', 'completed'),
        (2, 2, 1, 'Corte', 60, 'Nombre más reciente', '+5491100000042', 'cancelled');
    `)
    migrateClients(db)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM clients').get()?.n, 1)
    const client = db.prepare('SELECT * FROM clients').get()!
    assert.equal(client.name, 'Nombre más reciente')
    assert.equal(client.phone, '+5491100000042')
    const history = db.prepare('SELECT name, phone, status, client_id FROM bookings ORDER BY id').all()
    assert.deepEqual(history.map(row => row.client_id), [client.id, client.id])
    assert.deepEqual(history.map(row => [row.name, row.phone, row.status]), [
      ['Nombre anterior', '11 0000 0042', 'completed'],
      ['Nombre más reciente', '+5491100000042', 'cancelled'],
    ])
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { db.close() }
})

test('alta, edición, eliminación y reactivación de fichas mantienen la identidad y el historial', async context => {
  const { request, data } = await openPanel(context)
  const profiles = '/admin/clients'
  const create = (name: string, phone: string) => request(profiles, 'POST', { name, phone })
  const first = { name: 'Ada Salón', phone: '11 0000 0001' }
  assert.equal((await request(profiles, 'POST', first, false)).status, 401)
  assert.equal((await create('Sin teléfono', '...')).status, 400)
  const { id } = await accepted(await create(first.name, first.phone), 201)
  const url = profiles + '/' + id
  const phone = '+5491100000001'
  assert.equal((await create('Duplicada', phone)).status, 409)
  const tomorrow = new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10)
  await accepted(await request('/admin/slots', 'POST', { date: tomorrow, time: '09:00', endTime: '15:00' }), 201)
  const { slots, treatments } = await accepted(await request('/catalog'))
  const book = (slotId: number, name: string, contact: string) =>
    request('/bookings', 'POST', { slotId, treatmentId: treatments[0].id, name, phone: contact }, false)
  const { booking } = await accepted(await book(slots[0].id, 'Nombre de la reserva', first.phone), 201)
  assert.equal('clientId' in booking, false)
  assert.equal((await data()).clients[0].name, first.name)
  const newPhone = '+5491100000002'
  await accepted(await request(url, 'PATCH', { name: 'Ada Actualizada', phone: newPhone }))
  const { clients, bookings } = await data()
  assert.deepEqual(clients, [{ id, name: 'Ada Actualizada', phone: newPhone, active: true }])
  assert.deepEqual([bookings[0].clientId, bookings[0].phone, bookings[0].name], [id, phone, 'Nombre de la reserva'])
  await accepted(await request(url, 'DELETE'))
  assert.equal((await create('Duplicada eliminada', newPhone)).status, 409)
  await accepted(await book(slots[3].id, 'Nombre público distinto', newPhone), 201)
  const after = await data()
  assert.deepEqual(after.clients, [{ id, name: 'Ada Actualizada', phone: newPhone, active: false }])
  assert.deepEqual(after.bookings.map(row => row.clientId), [id, id])
  assert.equal((await request(url, 'PATCH', { active: true }, false)).status, 401)
  await accepted(await request(url, 'PATCH', { active: true }))
  assert.deepEqual((await data()).clients, clients)
  const { id: secondId } = await accepted(await create('Otra ficha', first.phone), 201)
  assert.notEqual(secondId, id)
  assert.equal((await request(profiles + '/' + secondId, 'PATCH', { phone: newPhone })).status, 409)
  assert.deepEqual((await data()).bookings.map(row => row.clientId), [id, id])
})
