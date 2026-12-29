import { desc } from 'drizzle-orm'
import { sqliteTable, text, integer, index, uniqueIndex, foreignKey } from 'drizzle-orm/sqlite-core'

export const statuses = ['draft', 'ready', 'running', 'success', 'failed']
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export const fileTypes = ['pdf', 'docx', 'txt', 'doc']

export const users = sqliteTable('users', {
  id: text().primaryKey(),
  username: text().notNull(),
  username_key: text().notNull().unique(),
  password_hash: text().notNull(),
  created_at: integer().notNull(),
})

export const sessions = sqliteTable(
  'sessions',
  {
    token_hash: text().primaryKey(),
    user_id: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expires_at: integer().notNull(),
  },
  (t) => [index('sessions_expiry').on(t.expires_at)],
)

export const redeemedInvites = sqliteTable('redeemed_invites', {
  code_hash: text().primaryKey(),
  user_id: text()
    .notNull()
    .unique()
    .references(() => users.id),
  used_at: integer().notNull(),
})

export const collections = sqliteTable(
  'collections',
  {
    conversation_id: text().primaryKey(),
    visitor_id: text().notNull(),
    info: text({ mode: 'json' }).notNull(),
    created_at: integer().notNull(),
  },
  (t) => [uniqueIndex('collection_owner').on(t.conversation_id, t.visitor_id)],
)

export const projects = sqliteTable(
  'projects',
  {
    id: text().primaryKey(),
    owner_user_id: text().notNull(),
    name: text().notNull(),
    bidder: text().notNull(),
    deadline: text(),
    owner: text().notNull().default(''),
    notes: text(),
    requirements: text().notNull().default(''),
    status: text({ enum: statuses }).notNull().default('draft'),
    file_name: text(),
    file_size: integer(),
    file_type: text({ enum: fileTypes }),
    result_text: text(),
    error_code: text(),
    error_message: text(),
    adp_conversation_id: text().unique(),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
    last_run_at: integer(),
    completed_at: integer(),
    file_secret: text(),
    attempt: text(),
    storage_id: text(),
  },
  (t) => [
    index('projects_owner_user_id').on(t.owner_user_id),
    index('projects_status').on(t.status),
    index('projects_created_at').on(desc(t.created_at)),
    index('projects_owner_created').on(t.owner_user_id, desc(t.created_at), desc(t.id)),
    index('projects_owner_status_created').on(t.owner_user_id, t.status, desc(t.created_at), desc(t.id)),
    foreignKey({
      columns: [t.adp_conversation_id, t.owner_user_id],
      foreignColumns: [collections.conversation_id, collections.visitor_id],
    }),
  ],
)

export const pendingDeletes = sqliteTable('pending_deletes', {
  id: text().primaryKey(),
  owner_user_id: text().notNull(),
  file_type: text().notNull(),
  storage_id: text().notNull(),
})
