import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { TestContext } from 'node:test'
import { createApp } from '../server/app.ts'
import type { AdminData } from '../src/api.ts'

export async function openPanel(context: TestContext, demo = false) {
  const password = 'clave-ficticia-caja'
  const server = createApp({ databasePath: ':memory:', adminPassword: password, demo }).listen(0, '127.0.0.1')
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  }))
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}/api`
  let cookie = ''
  const request = (path: string, method = 'GET', body?: unknown, authenticated = true) =>
    fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', cookie: authenticated ? cookie : '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const login = await request('/admin/login', 'POST', { password })
  assert.equal(login.status, 200)
  cookie = login.headers.get('set-cookie')!.split(';')[0]
  const data = async (): Promise<AdminData> => (await request('/admin/data')).json()
  return { request, data }
}

export async function accepted(response: Response, status = 200) {
  const body = await response.json()
  assert.equal(response.status, status, JSON.stringify(body))
  return body
}
