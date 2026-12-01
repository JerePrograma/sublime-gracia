import { copyFileSync, existsSync, constants } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const [command, liveFile, directory, release] = process.argv.slice(2)

function validate(db) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('SQLite no supero el control de integridad.')
  }
}

function checkpoint(file) {
  if (!existsSync(file)) throw new Error('No se encontro la base esperada.')
  const db = new DatabaseSync(file, { timeout: 3000 })
  try {
    if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('La base sigue en uso.')
  } finally { db.close() }
  if (['-wal', '-shm', '-journal'].some(suffix => existsSync(file + suffix))) throw new Error('SQLite sigue en uso.')
}

// The tunnel stays down until the new origin passes its health check. A local
// writer can still exist; compare both schemas and all rows before a restore.
function sameDatabase(left, right) {
  if (!existsSync(right)) throw new Error('Falta la copia de referencia.')
  const db = new DatabaseSync(left, { readOnly: true })
  try {
    db.prepare('ATTACH DATABASE ? AS reference').run(right)
    if (db.prepare('PRAGMA main.user_version').get().user_version !==
        db.prepare('PRAGMA reference.user_version').get().user_version) return false
    const schema = 'SELECT type, name, tbl_name, sql FROM '
    const schemasDiffer = ['main', 'reference'].some(source => {
      const other = source === 'main' ? 'reference' : 'main'
      return db.prepare(schema + source + '.sqlite_schema EXCEPT ' + schema + other + '.sqlite_schema LIMIT 1').get()
    })
    if (schemasDiffer) return false
    for (const { name } of db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table'").all()) {
      const table = '"' + name.replaceAll('"', '""') + '"'
      const columns = db.prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid').all(name)
        .map(column => '"' + column.name.replaceAll('"', '""') + '" COLLATE BINARY').join(', ')
      const groups = schema => `SELECT ${columns}, count(*) FROM ${schema}.${table} GROUP BY ${columns}`
      for (const [a, b] of [['main', 'reference'], ['reference', 'main']]) {
        if (db.prepare(`${groups(a)} EXCEPT ${groups(b)} LIMIT 1`).get()) return false
      }
    }
    return true
  } finally { db.close() }
}

checkpoint(liveFile)
if (command === 'prepare') {
  const backup = join(directory, 'respaldo.sqlite')
  const candidate = join(directory, 'candidata.sqlite')
  const db = new DatabaseSync(liveFile, { readOnly: true })
  try { db.prepare('VACUUM INTO ?').run(backup) } finally { db.close() }
  const check = new DatabaseSync(backup, { readOnly: true })
  try { validate(check) } finally { check.close() }
  copyFileSync(backup, candidate, constants.COPYFILE_EXCL)
  const { openDatabase } = await import(pathToFileURL(join(release, 'server', 'database.ts')))
  const migrated = openDatabase(candidate, false)
  try { validate(migrated) } finally { migrated.close() }
  checkpoint(candidate)
  checkpoint(liveFile)
} else if (command === 'check-rollback') {
  if (sameDatabase(liveFile, join(directory, 'respaldo.sqlite'))) console.log('original')
  else if (sameDatabase(liveFile, join(directory, 'candidata.sqlite'))) console.log('migrada-sin-cambios')
  else throw new Error('La base cambio desde el respaldo. Conserve la base actual y el respaldo para revisar las diferencias.')
  checkpoint(liveFile)
} else {
  throw new Error('Operacion SQLite desconocida.')
}
