import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from '../server/app.ts'
import type { AdminData, Booking, Slot, Treatment } from '../src/api.ts'

test('la reserva de varios tratamientos ocupa la hora final de forma inclusiva', async context => {
  const password = 'clave-de-prueba'
  const server = createApp({ databasePath: ':memory:', adminPassword: password }).listen(0, '127.0.0.1')
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  }))
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}/api`
  const login = await fetch(base + '/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert(cookie)

  const admin = (path: string, method = 'GET', body?: unknown) => fetch(base + '/admin' + path, {
    method,
    headers: { cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const catalog = async (): Promise<{ treatments: Treatment[], slots: Slot[] }> =>
    (await fetch(base + '/catalog')).json()
  const reserve = (slotId: number, treatmentIds: number[], fromPanel = false) => {
    const body = { slotId, treatmentIds, name: 'Clienta ficticia', phone: '11 0000 0088' }
    return fromPanel ? admin('/bookings', 'POST', body) : fetch(base + '/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  const date = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
  const day = date(4)
  const raceDay = date(5)
  const gapDay = date(6)
  const publish = (date: string, time: string, endTime: string) => admin('/slots', 'POST', { date, time, endTime })
  const { treatments } = await catalog()
  assert.equal(treatments.length, 14)
  assert(treatments.every(treatment => treatment.duration === 60))
  const cut = treatments.find(treatment => treatment.name === 'Corte tradicional mujer')
  const lifting = treatments.find(treatment => treatment.name === 'Lifting de pestañas')
  assert(cut && lifting)
  const selected = [cut.id, lifting.id]

  assert.equal((await publish(day, '09:30', '13:00')).status, 400)
  assert.equal((await publish(day, '09:00', '15:00')).status, 201)
  assert.equal((await publish(day, '08:00', '10:00')).status, 409)
  assert.deepEqual((await catalog()).slots.filter(slot => slot.date === day).map(slot => slot.time),
    ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00'])
  const starts = (await catalog()).slots.filter(slot => slot.date === day)
  const [nine, ten, eleven, twelve] = starts
  assert.equal((await reserve(nine.id, [cut.id, cut.id])).status, 400)
  const booked = await reserve(nine.id, selected)
  assert.equal(booked.status, 201)
  const { booking }: { booking: Booking } = await booked.json()
  assert.equal(booking.duration, 120)
  assert.equal(booking.blockedThrough, '11:00')
  assert(booking.treatmentName.includes(cut.name) && booking.treatmentName.includes(lifting.name))
  assert.deepEqual((await catalog()).slots.filter(slot => slot.date === day).map(slot => slot.time), ['12:00', '13:00', '14:00'])
  assert.equal((await reserve(eleven.id, [cut.id], true)).status, 409)
  assert.equal((await admin(`/slots/${ten.id}`, 'DELETE')).status, 409)
  const panel: AdminData = await (await admin('/data')).json()
  assert.deepEqual(panel.slots.filter(slot => slot.date === day && slot.blocked).map(slot => slot.time), ['09:00', '10:00', '11:00'])
  assert.equal((await reserve(twelve.id, [cut.id], true)).status, 201)
  assert.equal((await admin(`/bookings/${booking.id}`, 'PATCH', { status: 'cancelled' })).status, 200)
  assert.equal((await catalog()).slots.find(slot => slot.id === nine.id)?.availableMinutes, 120)
  assert.equal((await catalog()).slots.some(slot => slot.id === eleven.id), false,
    'un turno a las 11 también tocaría el turno existente de las 12')

  assert.equal((await publish(raceDay, '09:00', '14:00')).status, 201)
  const raceStarts = (await catalog()).slots.filter(slot => slot.date === raceDay)
  const simultaneous = await Promise.all([reserve(raceStarts[0].id, selected), reserve(raceStarts[2].id, [cut.id], true)])
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [201, 409])

  assert.equal((await publish(gapDay, '09:00', '10:00')).status, 201)
  assert.equal((await publish(gapDay, '11:00', '12:00')).status, 201)
  const gap = (await catalog()).slots.find(slot => slot.date === gapDay && slot.time === '09:00')
  assert(gap)
  assert.equal(gap.availableMinutes, 60)
  assert.equal((await reserve(gap.id, selected)).status, 409)
  assert.equal((await reserve(gap.id, [cut.id])).status, 201)
})
