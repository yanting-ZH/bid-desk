import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { objectStores, objectKey } from './storage.mjs'
import { openProjects } from './projects.mjs'

test('S3-compatible requests sign the canonical private object path and never overwrite existing keys', async (t) => {
  const id = randomUUID()
  const key = objectKey(id, 'docx')
  const bytes = randomBytes(8192)
  let data
  const requests = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    requests.push({
      method: req.method,
      path: url.pathname,
      signed: req.headers.authorization?.startsWith('AWS4-HMAC-SHA256'),
      condition: req.headers['if-none-match'],
    })
    if (req.method === 'PUT') {
      if (data) return res.writeHead(412).end()
      data = await buffer(req)
      res.writeHead(200, { ETag: '"test"' }).end()
    } else if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Length': data.length }).end(data)
    } else if (req.method === 'DELETE') {
      data = undefined
      res.writeHead(204).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const stores = objectStores(':memory:', {
    OBJECT_STORAGE: 's3',
    S3_BUCKET: 'private',
    S3_REGION: 'us-east-1',
    S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port,
    S3_ACCESS_KEY_ID: 'example',
    S3_SECRET_ACCESS_KEY: 'test-only',
    S3_FORCE_PATH_STYLE: 'true',
  })
  t.after(async () => {
    await stores.close()
    server.closeAllConnections()
    server.close()
  })
  const store = stores.current
  assert.equal(await store.put(key, bytes), true)
  assert.equal(await store.put(key, Buffer.from('duplicate')), false)
  assert.deepEqual(await buffer(await store.get(key)), bytes)
  await store.delete(key)
  assert.equal(data, undefined)
  assert.deepEqual(
    requests.map((r) => r.method),
    ['PUT', 'PUT', 'GET', 'DELETE'],
  )
  assert.ok(
    requests.every((r) => r.path === '/private/projects/' + id + '/tender-file.docx' && r.signed),
  )
  assert.equal(requests[0].condition, '*')
  assert.throws(() => objectKey('../secret', 'pdf'))
  assert.throws(() => objectKey(id, '../txt'))
})

test('legacy migration rolls back on storage failure and verifies all bytes before dropping BLOBs', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bid-migration-'))
  const databasePath = join(folder, 'legacy.sqlite')
  const id = randomUUID()
  const source = randomBytes(1024)
  const old = new DatabaseSync(databasePath)
  old.exec(`
    CREATE TABLE collections(conversation_id TEXT PRIMARY KEY, visitor_id TEXT, info TEXT, created_at INTEGER);
    CREATE TABLE projects(id TEXT PRIMARY KEY,conversation_id TEXT,file_name TEXT,file_data BLOB,file_key BLOB,
      requirements TEXT,status TEXT,result_text TEXT,failure TEXT,attempt TEXT);
    INSERT INTO collections VALUES('session','alice','{}',1700000000);
  `)
  old
    .prepare(
      "INSERT INTO projects VALUES(?, 'session','测试.TXT',?,?,'需求','success','投标方案',NULL,'run')",
    )
    .run(id, source, randomBytes(32))
  old.close()
  const invalid = openProjects({
    databasePath,
    stores: {
      current: { id: 'bad', put: async () => true, get: async () => [Buffer.from('corrupt')] },
      close: async () => {},
    },
  })
  await assert.rejects(invalid.ready, /校验失败/)
  await invalid.close()
  const check = new DatabaseSync(databasePath)
  assert.deepEqual(Buffer.from(check.prepare('SELECT file_data FROM projects').get().file_data), source)
  check.close()
  const stores = () => objectStores(databasePath, { OBJECT_STORAGE: 'local-r2' })
  try {
    for (let i = 0; i < 2; i++) {
      const repo = openProjects({ databasePath, stores: stores() })
      try {
        await repo.ready
        const p = repo.find(id, 'alice')
        assert.equal(p.owner_user_id, 'alice')
        assert.equal(p.result_text, '投标方案')
        assert.equal(p.created_at, 1700000000000)
        assert.equal(p.file_size, source.length)
        assert.equal(p.file_type, 'txt')
        assert.ok(!('file_data' in p))
        assert.ok(!repo.find(id, 'bob'))
        assert.deepEqual(await buffer(await repo.readFile(p)), source)
        if (i === 1) assert.equal(await repo.remove(id, 'alice'), true)
      } finally {
        await repo.close()
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  }
})
