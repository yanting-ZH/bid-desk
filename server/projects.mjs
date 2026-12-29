import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { chat, failureMessage, generationContents, proposalText } from './adp.mjs'

import { drizzle } from 'drizzle-orm/node-sqlite'
import { and, eq, ne, lt, notExists, desc, inArray } from 'drizzle-orm'
import { collections as c, projects as p, pendingDeletes as deletions } from './schema.mjs'
import { objectKey, objectStores } from './storage.mjs'
import { migrate } from './migrate.mjs'
import { accounts } from './auth.mjs'

import { linkLifetime, signFile, validSignature } from './file-signature.mjs'
export { signFile, validSignature } from './file-signature.mjs'

function fileUrl(project, baseUrl) {
  const expires = Math.floor(Date.now() / 1000) + linkLifetime
  const url = new URL('/api/projects/' + project.id + '/file', baseUrl)
  url.searchParams.set('expires', String(expires))
  url.searchParams.set(
    'signature',
    signFile(project.id, expires, Buffer.from(project.file_secret, 'hex')),
  )
  return url.href
}

export function openProjects({
  databasePath,
  inviteHashes,
  appKey,
  timeoutMs,
  fetchImpl,
  getBaseUrl,
  stores = objectStores(databasePath),
}) {
  const sqlite = new DatabaseSync(databasePath)
  const db = drizzle({ client: sqlite })
  const active = new Map()
  const uploading = new Set()
  const owned = (id, user) => and(eq(p.id, id), eq(p.owner_user_id, user))
  const find = (id, user) => db.select().from(p).where(owned(id, user)).get()
  const pending = (id) => db.select().from(deletions).where(eq(deletions.id, id)).get()
  const reserved = (id) =>
    uploading.has(id) || pending(id) || db.select({ id: p.id }).from(p).where(eq(p.id, id)).get()

  async function clean(record) {
    try {
      await stores.forRecord(record).delete(objectKey(record.id, record.file_type))
      db.delete(deletions)
        .where(and(eq(deletions.id, record.id), eq(deletions.owner_user_id, record.owner_user_id)))
        .run()
    } catch {
      console.warn('对象删除暂未完成，服务下次启动时将重试。')
    }
  }

  const ready = migrate(sqlite, db, stores.current).then(async () => {
    // A single process owns running jobs. Never finalize a job started under another identity.
    for (const job of db.select().from(p).where(eq(p.status, 'running')).all()) {
      finish(job, { error_code: 'SERVICE_RESTARTED', error_message: '生成服务已重启，请重试。' })
    }
    for (const entry of db.select().from(deletions).all()) await clean(entry)
  })

  function finish(project, values) {
    const now = Date.now()
    db.update(p)
      .set({
        status: values.error_code ? 'failed' : 'success',
        updated_at: now,
        completed_at: now,
        ...values,
      })
      .where(
        and(
          owned(project.id, project.owner_user_id),
          eq(p.attempt, project.attempt),
          eq(p.status, 'running'),
        ),
      )
      .run()
  }

  async function run(project, controller, baseUrl) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
    try {
      if (getBaseUrl) {
        try {
          baseUrl = await getBaseUrl()
          if (new URL(baseUrl).protocol !== 'https:') throw Error()
        } catch {
          if (!controller.signal.aborted)
            finish(project, {
              error_code: 'TUNNEL_UNAVAILABLE',
              error_message: '文件链接无法访问，临时隧道连接失败，请检查网络后重试。',
            })
          return
        }
      }
      signal.throwIfAborted()
      const response = await chat({
        appKey,
        signal,
        fetchImpl,
        visitorId: project.owner_user_id,
        conversationId: project.adp_conversation_id,
        contents: generationContents(project, fileUrl(project, baseUrl)),
      })
      signal.throwIfAborted()
      finish(project, { result_text: proposalText(response) })
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = failureMessage(error, signal, true)
        finish(project, {
          error_code: /超时/.test(message) ? 'ADP_TIMEOUT' : error.adpCode || 'ADP_ERROR',
          error_message: message,
        })
      }
    } finally {
      if (active.get(project.id) === controller) active.delete(project.id)
    }
  }

  function draft(id, user, values) {
    const now = Date.now()
    if (reserved(id)) return false
    return (
      db
        .insert(p)
        .values({
          ...values,
          id,
          owner_user_id: user,
          status: 'draft',
          created_at: now,
          updated_at: now,
        })
        .onConflictDoNothing()
        .run().changes === 1
    )
  }

  async function attach(id, user, submission, existing) {
    const { file, bytes, conversationId, fields } = submission
    if (
      existing
        ? existing.owner_user_id !== user || existing.status !== 'draft' || uploading.has(id)
        : reserved(id)
    )
      return false
    const type = file.name.split('.').pop().toLowerCase()
    const store = stores.current
    const key = objectKey(id, type)
    uploading.add(id)
    let written = false,
      committed = false
    try {
      written = await store.put(key, bytes)
      if (!written) return false
      const now = Date.now()
      const values = {
        ...fields,
        file_name: file.name,
        file_size: bytes.byteLength,
        file_type: type,
        file_secret: randomBytes(32).toString('hex'),
        storage_id: store.id,
        status: 'ready',
        updated_at: now,
        adp_conversation_id: conversationId,
      }
      committed = existing
        ? db
            .update(p)
            .set(values)
            .where(and(owned(id, user), eq(p.status, 'draft')))
            .run().changes === 1
        : db
            .insert(p)
            .values({ ...values, id, owner_user_id: user, created_at: now })
            .onConflictDoNothing()
            .run().changes === 1
      return committed
    } finally {
      try {
        if (written && !committed) {
          const entry = { id, owner_user_id: user, storage_id: store.id, file_type: type }
          db.insert(deletions).values(entry).onConflictDoNothing().run()
          await clean(entry)
        }
      } finally {
        uploading.delete(id)
      }
    }
  }

  return {
    ready,
    accounts: accounts(db, inviteHashes),
    find,
    draft,
    attach,
    reserved,
    remember(visitorId, info) {
      db.delete(c)
        .where(
          and(
            eq(c.visitor_id, visitorId),
            lt(c.created_at, Math.floor(Date.now() / 1000) - 86400),
            notExists(
              db.select({ id: p.id }).from(p).where(eq(p.adp_conversation_id, c.conversation_id)),
            ),
          ),
        )
        .run()
      db.insert(c)
        .values({
          conversation_id: info.conversationId,
          visitor_id: visitorId,
          info,
          created_at: Math.floor(Date.now() / 1000),
        })
        .run()
    },
    collection(id, user) {
      return db
        .select()
        .from(c)
        .where(and(eq(c.conversation_id, id), eq(c.visitor_id, user)))
        .get()?.info
    },
    list(user, status) {
      return db
        .select({
          id: p.id,
          name: p.name,
          bidder: p.bidder,
          owner: p.owner,
          deadline: p.deadline,
          status: p.status,
          file_name: p.file_name,
          file_size: p.file_size,
          file_type: p.file_type,
          created_at: p.created_at,
          updated_at: p.updated_at,
          last_run_at: p.last_run_at,
          completed_at: p.completed_at,
        })
        .from(p)
        .where(and(eq(p.owner_user_id, user), status ? eq(p.status, status) : undefined))
        .orderBy(desc(p.created_at), desc(p.id))
        .all()
    },
    update(id, user, fields) {
      if (uploading.has(id)) return false
      return (
        db
          .update(p)
          .set({ ...fields, updated_at: Date.now() })
          .where(and(owned(id, user), ne(p.status, 'running')))
          .run().changes === 1
      )
    },
    start(id, user, baseUrl) {
      const now = Date.now()
      const job = db
        .update(p)
        .set({
          status: 'running',
          attempt: randomUUID(),
          last_run_at: now,
          updated_at: now,
          completed_at: null,
          error_message: null,
          error_code: null,
          result_text: null,
        })
        .where(and(owned(id, user), inArray(p.status, ['ready', 'failed'])))
        .returning()
        .get()
      if (!job) return false
      const controller = new AbortController()
      active.set(id, controller)
      void run(job, controller, baseUrl).catch(() => console.error('保存生成结果失败。'))
      return true
    },
    signedFile(id, params) {
      const row = db
        .select({
          id: p.id,
          file_secret: p.file_secret,
          storage_id: p.storage_id,
          file_name: p.file_name,
          file_size: p.file_size,
          file_type: p.file_type,
        })
        .from(p)
        .where(eq(p.id, id))
        .get()
      if (row?.file_secret && validSignature(id, params, Buffer.from(row.file_secret, 'hex'))) return row
    },
    readFile(row) {
      return stores.forRecord(row).get(objectKey(row.id, row.file_type))
    },
    async remove(id, user) {
      if (uploading.has(id)) return false
      const row = db.transaction((tx) => {
        const record = tx.delete(p).where(owned(id, user)).returning().get()
        if (!record) return
        if (record.adp_conversation_id)
          tx.delete(c)
            .where(and(eq(c.conversation_id, record.adp_conversation_id), eq(c.visitor_id, user)))
            .run()
        if (record.file_type)
          tx.insert(deletions)
            .values({
              id,
              owner_user_id: user,
              file_type: record.file_type,
              storage_id: record.storage_id,
            })
            .run()
        return record
      })
      if (!row) return false
      active.get(id)?.abort()
      if (row.file_type) await clean(row)
      return true
    },
    async close() {
      for (const controller of active.values()) controller.abort()
      await ready.catch(() => {})
      sqlite.close()
      await stores.close()
    },
  }
}
