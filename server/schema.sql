CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS redeemed_invites (
  code_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  conversation_id TEXT PRIMARY KEY NOT NULL,
  visitor_id TEXT NOT NULL,
  info TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX IF NOT EXISTS collection_owner ON collections(conversation_id, visitor_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id)=36 AND substr(id,9,1)='-' AND substr(id,14,1)='-' AND substr(id,19,1)='-' AND substr(id,24,1)='-'
    AND length(replace(id,'-',''))=32 AND replace(id,'-','') NOT GLOB '*[^0-9a-f]*'
  ),
  owner_user_id TEXT NOT NULL CHECK (length(owner_user_id)>0),
  name TEXT NOT NULL CHECK (length(trim(name))>0),
  bidder TEXT NOT NULL,
  deadline TEXT CHECK (deadline IS NULL OR
    (length(deadline)=10 AND date(deadline,'+0 days') IS deadline)),
  owner TEXT NOT NULL DEFAULT '',
  notes TEXT,
  requirements TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','running','success','failed')),
  file_name TEXT,
  file_size INTEGER CHECK (file_size BETWEEN 1 AND 20971520),
  file_type TEXT CHECK (file_type IN ('pdf','docx','txt','doc')),
  result_text TEXT,
  error_code TEXT,
  error_message TEXT,
  adp_conversation_id TEXT UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000),
  last_run_at INTEGER,
  completed_at INTEGER,
  file_secret TEXT,
  attempt TEXT,
  storage_id TEXT,
  FOREIGN KEY (adp_conversation_id, owner_user_id) REFERENCES collections(conversation_id, visitor_id),
  CHECK ((status='draft' AND file_name IS NULL AND file_size IS NULL AND file_type IS NULL)
    OR (file_name IS NOT NULL AND file_size IS NOT NULL AND file_type IS NOT NULL
      AND file_secret IS NOT NULL AND storage_id IS NOT NULL AND adp_conversation_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS projects_owner_user_id ON projects(owner_user_id);
CREATE INDEX IF NOT EXISTS projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS projects_created_at ON projects(created_at DESC);
CREATE INDEX IF NOT EXISTS projects_owner_created ON projects(owner_user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS projects_owner_status_created ON projects(owner_user_id,status,created_at DESC,id DESC);

-- Keep delete work durable if object storage is briefly unavailable.
CREATE TABLE IF NOT EXISTS pending_deletes (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL,
  file_type TEXT NOT NULL,
  storage_id TEXT NOT NULL
);
