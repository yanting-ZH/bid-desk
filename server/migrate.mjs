import { readFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { projects } from './schema.mjs'
import { objectKey } from './storage.mjs'

const ddl = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

function checksum(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
async function copyFile(store, row) {
  const ext = row.file_name.split('.').pop().toLowerCase()
  const key = objectKey(row.id, ext)
  // Conditional writes allow a partially completed migration to be safely resumed.
  await store.put(key, row.file_data)
  const hash = createHash('sha256')
  const body = await store.get(key)
  for await (const chunk of body) hash.update(chunk)
  if (hash.digest('hex') !== checksum(row.file_data))
    throw new Error('对象存储中的文件校验失败，已保留原数据库。')
  return ext
}

export async function migrate(sqlite, orm, store) {
  sqlite.exec(
    'PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;',
  )
  const legacy = sqlite
    .prepare('PRAGMA table_info(projects)')
    .all()
    .some((field) => field.name === 'file_data')
  if (!legacy) {
    sqlite.exec(ddl)
    return
  }
  sqlite.exec('BEGIN IMMEDIATE')
  try {
    const records = []
    const files = sqlite.prepare(`
      SELECT p.*,c.visitor_id,c.created_at AS collected
      FROM projects p LEFT JOIN collections c USING(conversation_id)
    `)
    for (const row of files.iterate()) {
      if (!row.visitor_id) throw new Error('旧项目缺少所属用户，迁移已停止。')
      const type = await copyFile(store, row)
      const created = row.started_at ?? row.collected * 1000
      const message = row.failure || null
      records.push({
        id: row.id,
        owner_user_id: row.visitor_id,
        name: row.name || row.file_name.replace(/\.[^.]+$/, ''),
        bidder: row.bidder || '',
        deadline: row.deadline?.slice(0, 10) || null,
        owner: row.owner || '',
        notes: row.notes ?? null,
        requirements: row.requirements,
        status: row.status,
        file_name: row.file_name,
        file_size: row.file_data.length,
        file_type: type,
        result_text: row.result_text,
        error_code: message ? message.match(/\b\d{6}\b/)?.[0] || 'LEGACY_ERROR' : null,
        error_message: message,
        adp_conversation_id: row.conversation_id,
        created_at: created,
        updated_at: row.completed_at ?? created,
        last_run_at: row.started_at ?? null,
        completed_at: row.completed_at ?? null,
        file_secret: row.file_key
          ? Buffer.from(row.file_key).toString('hex')
          : randomBytes(32).toString('hex'),
        attempt: row.attempt,
        storage_id: store.id,
      })
    }
    sqlite.exec('ALTER TABLE projects RENAME TO legacy_projects')
    sqlite.exec(ddl)
    for (const record of records) orm.insert(projects).values(record).run()
    if (
      sqlite.prepare('SELECT count(*) AS n FROM projects').get().n !== records.length ||
      sqlite.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Error('项目迁移校验失败。')
    sqlite.exec('DROP TABLE legacy_projects; COMMIT')
  } catch (error) {
    sqlite.exec('ROLLBACK')
    throw error
  }
  sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)')
}
