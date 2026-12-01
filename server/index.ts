import express from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApp } from './app.ts';

const demo = process.argv.includes('--demo');
const development = process.argv.includes('--dev');
const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const secureCookies = !demo && (process.env.SECURE_COOKIES === 'true' || !['127.0.0.1', '::1', 'localhost'].includes(host));
const password = demo ? 'sublime-demo' : process.env.ADMIN_PASSWORD?.trim();
if (!password || password.length < 12) {
  throw new Error('Configurá ADMIN_PASSWORD con al menos 12 caracteres en el archivo .env.');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT tiene que ser un puerto válido.');
}

const app = createApp({
  adminPassword: password,
  databasePath: demo ? ':memory:' : process.env.DATABASE_PATH || 'data/salon.sqlite',
  secureCookies,
  demo,
});

if (development) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true } });
  app.use(vite.middlewares);
} else {
  const dist = resolve('dist');
  let html = await readFile(resolve(dist, 'index.html'), 'utf8').catch(() => {
    throw new Error('Ejecutá npm run build antes de iniciar la aplicación.');
  });
  if (demo) html = html.replace('name="salon-mode" content="production"', 'name="salon-mode" content="demo"');
  app.get(['/', '/panel', '/index.html'], (_request, response) => {
    response.set('Cache-Control', 'no-cache').type('html').send(html);
  });
  app.use(express.static(dist, { index: false }));
}

const address = host.includes(':') ? `[${host}]` : host;
app.listen(port, host, () => {
  console.log(`Sublime Gracia${demo ? ' (demostración)' : ''}: http://${address}:${port}`);
});
