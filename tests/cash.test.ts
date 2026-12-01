import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openDatabase } from '../server/database.ts'
import { accepted, openPanel } from './helpers.ts'

test('la caja usa el cobro real, conserva el precio del turno y contabiliza anulaciones el día en que se hacen', async context => {
  const day = '2030-03-15'
  const nextDay = '2030-03-16'
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(day + 'T20:00:00-03:00') })
  const { request, data } = await openPanel(context)
  const cash = async (date: string) => accepted(await request('/admin/cash?date=' + date))
  const totals = async (date: string) => {
    const ledger = await cash(date)
    return [ledger.incomeCents, ledger.expenseCents, ledger.balanceCents]
  }
  const [first, second] = (await data()).treatments
  const setPrice = (id: number, name: string, priceCents: number) =>
    request(`/admin/treatments/${id}`, 'PATCH', { name, duration: 60, active: true, priceCents })

  for (const amount of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await setPrice(first.id, first.name, amount)).status, 400)
  }
  await accepted(await setPrice(first.id, first.name, 123_456))
  await accepted(await setPrice(second.id, second.name, 76_544))
  await accepted(await request('/admin/slots', 'POST', { date: day, time: '21:00', endTime: '24:00' }), 201)
  const catalog = await accepted(await request('/catalog'))
  assert.equal('priceCents' in catalog.treatments[0], false)
  const { booking } = await accepted(await request('/bookings', 'POST', {
    slotId: catalog.slots[0].id, treatmentIds: [first.id, second.id],
    name: 'Reserva de prueba', phone: '11 0000 0042',
  }), 201)
  assert.equal('bookedPriceCents' in booking, false)
  const paymentUrl = `/admin/bookings/${booking.id}/payment`
  const payment = { amountCents: 190_000, requestId: randomUUID() }
  assert.equal((await request(paymentUrl, 'POST', payment)).status, 409)
  await accepted(await setPrice(first.id, 'Nombre actualizado', 999_999))
  await accepted(await request(`/admin/treatments/${second.id}`, 'DELETE'))
  const stored = (await data()).bookings.find(row => row.id === booking.id)!
  assert.equal(stored.bookedPriceCents, 200_000)
  assert(stored.treatmentName.includes(first.name) && stored.treatmentName.includes(second.name))
  assert.equal(stored.paidCents, null)
  assert.deepEqual(await totals(day), [0, 0, 0])

  context.mock.timers.setTime(Date.parse(day + 'T23:55:00-03:00'))
  await accepted(await request(`/admin/bookings/${booking.id}`, 'PATCH', { status: 'completed' }))
  assert.deepEqual(await totals(day), [0, 0, 0])
  for (const amountCents of [0, -1, 1.9, '100']) {
    assert.equal((await request(paymentUrl, 'POST', { requestId: randomUUID(), amountCents })).status, 400)
  }
  const retries = await Promise.all([request(paymentUrl, 'POST', payment), request(paymentUrl, 'POST', payment)])
  assert.deepEqual(retries.map(response => response.status).sort(), [200, 201])
  const [original, retry] = await Promise.all(retries.map(response => response.json()))
  assert.equal(original.id, retry.id)
  assert.equal((await request(paymentUrl, 'POST', { ...payment, amountCents: 99 })).status, 409)
  assert.equal((await request(paymentUrl, 'POST', { ...payment, requestId: randomUUID() })).status, 409)
  assert.equal((await data()).bookings.find(row => row.id === booking.id)?.paidCents, 190_000)

  const expense = { amountCents: 15_050, description: 'Insumos de prueba', requestId: randomUUID() }
  const savedExpense = await accepted(await request('/admin/cash/expenses', 'POST', expense), 201)
  assert.equal((await accepted(await request('/admin/cash/expenses', 'POST', expense))).id, savedExpense.id)
  assert.equal((await request('/admin/cash/expenses', 'POST', { ...expense, description: 'Otra compra' })).status, 409)
  assert.deepEqual(await totals(day), [190_000, 15_050, 174_950])
  assert.equal((await cash(day)).entries.length, 2)

  context.mock.timers.setTime(Date.parse(nextDay + 'T00:05:00-03:00'))
  const reverseUrl = `/admin/cash/${original.id}/reverse`
  const reversal = await accepted(await request(reverseUrl, 'POST'), 201)
  assert.equal((await accepted(await request(reverseUrl, 'POST'))).id, reversal.id)
  assert.deepEqual(await totals(day), [190_000, 15_050, 174_950])
  const [reversed] = (await cash(nextDay)).entries
  assert.equal(reversed.reversesId, original.id)
  assert.deepEqual(await totals(nextDay), [-190_000, 0, -190_000])
  assert.equal((await data()).bookings.find(row => row.id === booking.id)?.paidCents, null)
  assert.equal((await accepted(await request(paymentUrl, 'POST', payment))).id, original.id)
  const replacement = await accepted(await request(paymentUrl, 'POST', { amountCents: 200_000, requestId: randomUUID() }), 201)
  assert.notEqual(original.id, replacement.id)
  await accepted(await request(`/admin/cash/${savedExpense.id}/reverse`, 'POST'), 201)
  assert.deepEqual(await totals(nextDay), [10_000, -15_050, 25_050])
})

test('las bajas de catálogo y stock son reversibles y la caja exige una sesión privada', async context => {
  const { request, data } = await openPanel(context, true)
  const description = { name: 'Producto de prueba', unit: 'frascos', minimum: 3, quantity: 12 }
  await accepted(await request('/admin/products', 'POST', description), 201)
  const product = (await data()).products.find(row => row.name === description.name)!
  const productUrl = '/admin/products/' + product.id
  await accepted(await request(productUrl, 'PATCH', { ...description, quantity: 11 }))
  await accepted(await request(productUrl, 'DELETE'))
  const removed = (await data()).products.find(row => row.id === product.id)!
  assert.deepEqual([removed.active, removed.quantity], [false, 11])
  assert(!(await request(productUrl, 'PATCH', { delta: 1 })).ok)
  await accepted(await request(productUrl, 'PATCH', { active: true }))
  await accepted(await request(productUrl, 'PATCH', { delta: 1 }))
  const restored = (await data()).products.find(row => row.id === product.id)!
  assert.deepEqual([restored.active, restored.quantity, restored.minimum, restored.unit], [true, 12, 3, 'frascos'])

  const serviceName = 'Servicio de prueba'
  await accepted(await request('/admin/treatments', 'POST', { name: serviceName, priceCents: 60_099 }), 201)
  const service = (await data()).treatments.find(row => row.name === serviceName)!
  const serviceUrl = '/admin/treatments/' + service.id
  await accepted(await request(serviceUrl, 'DELETE'))
  const catalog = async () => accepted(await request('/catalog'))
  const afterDelete = await catalog()
  const offered = (rows: { id: number }[]) => rows.some(row => row.id === service.id)
  assert(!offered(afterDelete.treatments))
  const slot = afterDelete.slots.find((row: { availableMinutes: number }) => row.availableMinutes >= 120)
  assert(slot)
  const selection = {
    slotId: slot.id, treatmentIds: [service.id, afterDelete.treatments[0].id],
    name: 'Clienta de prueba', phone: '1100000024',
  }
  assert(!(await request('/bookings', 'POST', selection)).ok)
  await accepted(await request(serviceUrl, 'PATCH', { active: true }))
  assert(offered((await catalog()).treatments))
  assert.equal((await data()).treatments.find(row => row.id === service.id)?.priceCents, 60_099)
  const { booking } = await accepted(await request('/bookings', 'POST', selection), 201)
  const mixed = (await data()).bookings.find(row => row.id === booking.id)!
  assert.equal(mixed.bookedPriceCents, null, 'un servicio sin tarifar no debe contabilizarse como gratuito')

  const historical = (await data()).bookings.find(row => row.status === 'completed')!
  assert.equal(historical.bookedPriceCents, null)
  assert.equal(historical.paidCents, null)
  const payment = { amountCents: 100, requestId: randomUUID() }
  assert.equal((await request('/admin/cash', 'GET', undefined, false)).status, 401)
  assert.equal((await request(`/admin/bookings/${historical.id}/payment`, 'POST', payment, false)).status, 401)
  assert.equal((await request('/admin/cash/expenses', 'POST', { ...payment, description: 'Prueba' }, false)).status, 401)
  assert.equal((await request('/admin/cash/1/reverse', 'POST', undefined, false)).status, 401)
  assert.equal((await request(`/admin/bookings/${historical.id}/payment`, 'POST', { ...payment, amountCents: 0 })).status, 400)
  for (const row of (await data()).bookings.filter(row => row.status === 'cancelled' || row.status === 'no-show')) {
    assert.equal((await request(`/admin/bookings/${row.id}/payment`, 'POST', payment)).status, 409)
  }
  await accepted(await request(`/admin/bookings/${historical.id}/payment`, 'POST', payment), 201)
  assert.equal((await data()).bookings.find(row => row.id === historical.id)?.paidCents, 100)
})

test('un turno gratuito atendido se puede saldar sin sumar ingresos y deja constancia aunque el precio actual cambie', async context => {
  const day = '2030-07-12'
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(day + 'T10:00:00-03:00') })
  const { request, data } = await openPanel(context)
  const service = (await data()).treatments[0]
  const setPrice = (priceCents: number) => request(`/admin/treatments/${service.id}`, 'PATCH', {
    name: service.name, duration: 60, active: true, priceCents,
  })
  await accepted(await setPrice(0))
  await accepted(await request('/admin/slots', 'POST', { date: day, time: '11:00', endTime: '12:00' }), 201)
  const { slots } = await accepted(await request('/catalog'))
  const { booking } = await accepted(await request('/bookings', 'POST', {
    slotId: slots[0].id, treatmentIds: [service.id], name: 'Prueba sin cargo', phone: '1100000046',
  }), 201)
  await accepted(await setPrice(85_000))
  const savedBooking = async () => (await data()).bookings.find(row => row.id === booking.id)!
  assert.equal((await savedBooking()).bookedPriceCents, 0)
  assert.equal((await savedBooking()).paidCents, null)

  const paymentUrl = `/admin/bookings/${booking.id}/payment`
  const zero = { amountCents: 0, requestId: randomUUID() }
  assert.equal((await request(paymentUrl, 'POST', zero)).status, 409)
  context.mock.timers.setTime(Date.parse(day + 'T12:00:00-03:00'))
  await accepted(await request(`/admin/bookings/${booking.id}`, 'PATCH', { status: 'completed' }))
  const settled = await accepted(await request(paymentUrl, 'POST', zero), 201)
  assert.equal((await accepted(await request(paymentUrl, 'POST', zero))).id, settled.id)
  assert.equal((await savedBooking()).paidCents, 0)
  assert.equal((await request(paymentUrl, 'POST', { ...zero, requestId: randomUUID() })).status, 409)
  assert.equal((await request('/admin/cash/expenses', 'POST', {
    amountCents: 0, description: 'Gasto inválido', requestId: randomUUID(),
  })).status, 400)
  const report = await accepted(await request('/admin/cash?date=' + day))
  assert.deepEqual([report.incomeCents, report.expenseCents, report.balanceCents], [0, 0, 0])
  assert.equal(report.entries.length, 1)
  assert.deepEqual([report.entries[0].id, report.entries[0].bookingId, report.entries[0].amountCents],
    [settled.id, booking.id, 0])

  await accepted(await request(`/admin/cash/${settled.id}/reverse`, 'POST'), 201)
  assert.equal((await savedBooking()).paidCents, null)
  const reversed = await accepted(await request('/admin/cash?date=' + day))
  assert.equal(reversed.incomeCents, 0)
  assert.equal(reversed.entries[0].reversesId, settled.id)
})

test('actualizar y reabrir una base v2 conserva turnos y stock sin inventar precios ni ingresos', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sublime-caja-test-'))
  const path = join(dir, 'test.sqlite')
  let db = new DatabaseSync(path)
  try {
    db.exec(readFileSync(new URL('./fixtures/schema-v2.sql', import.meta.url), 'utf8'))
    db.exec(`
      INSERT INTO treatments VALUES (7, 'Servicio dado de baja', 60, 0);
      INSERT INTO slots VALUES (3, '2020-01-03', '09:00', 540, 60, 1);
      INSERT INTO bookings (id, slot_id, treatment_id, treatment_name, duration, reserved_minutes, name, phone, status)
        VALUES (9, 3, 7, 'Nombre al reservar', 120, 121, 'Ejemplo', '1100000001', 'completed');
      INSERT INTO products VALUES (12, 'Prueba', 2, 3, 'unidades');
    `)
    db.close()
    db = openDatabase(path, false)
    db.close()
    db = openDatabase(path, false)
    const booking = db.prepare('SELECT * FROM bookings WHERE id = 9').get()!
    assert.deepEqual([booking.treatment_name, booking.status, booking.duration, booking.booked_price_cents],
      ['Nombre al reservar', 'completed', 120, null])
    const service = db.prepare('SELECT * FROM treatments WHERE id = 7').get()!
    assert.deepEqual([service.active, service.price_cents], [0, null])
    const product = db.prepare('SELECT * FROM products WHERE id = 12').get()!
    assert.deepEqual([product.active, product.quantity, product.minimum], [1, 2, 3])
    assert.equal(db.prepare('SELECT count(*) AS n FROM cash_entries').get()?.n, 0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    if (db.isOpen) db.close()
    unlinkSync(path)
    rmdirSync(dir)
  }
})
