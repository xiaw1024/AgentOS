import type { DatabaseSync } from 'node:sqlite'

interface Migration {
  version: number
  sql: string
}

export const LATEST_SCHEMA_VERSION = 3

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS teams (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_items (
        conversation_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (conversation_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        run_id TEXT,
        sequence INTEGER NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_conversation_sequence
        ON messages (conversation_id, sequence);
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        task_id TEXT,
        status TEXT NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_conversation_created
        ON runs (conversation_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS run_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (run_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS approvals_status ON approvals (status);
      CREATE TABLE IF NOT EXISTS sync_records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        backup_path TEXT NOT NULL,
        paths_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE INDEX IF NOT EXISTS runs_task_updated
        ON runs (task_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_status_updated
        ON runs (status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS approvals_run_status
        ON approvals (run_id, status);
      CREATE INDEX IF NOT EXISTS sync_records_workspace_created
        ON sync_records (workspace_id, created_at DESC);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        outcome TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS audit_events_created
        ON audit_events (created_at DESC);
      CREATE INDEX IF NOT EXISTS audit_events_operation_created
        ON audit_events (operation, created_at DESC);
      CREATE INDEX IF NOT EXISTS audit_events_operation_id
        ON audit_events (operation_id, created_at ASC);
    `,
  },
]

function metadataTableExists(database: DatabaseSync): boolean {
  const row = database
    .prepare(
      `SELECT 1 AS present
       FROM sqlite_master
       WHERE type = 'table' AND name = 'metadata'`,
    )
    .get() as { present: number } | undefined
  return row?.present === 1
}

export function getSchemaVersion(database: DatabaseSync): number {
  const pragma = database.prepare('PRAGMA user_version').get() as {
    user_version: number
  }
  if (!metadataTableExists(database)) return pragma.user_version

  const row = database
    .prepare("SELECT value FROM metadata WHERE key = 'schema_version'")
    .get() as { value: string } | undefined
  if (!row) return pragma.user_version
  const metadataVersion = Number.parseInt(row.value, 10)
  if (!Number.isInteger(metadataVersion) || metadataVersion < 0) {
    throw new Error(`数据库 schema_version 无效：${row.value}`)
  }
  return Math.max(metadataVersion, pragma.user_version)
}

export function migrateDatabase(database: DatabaseSync): {
  fromVersion: number
  toVersion: number
} {
  const fromVersion = getSchemaVersion(database)
  if (fromVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `数据库版本 ${fromVersion} 高于当前应用支持的版本 ${LATEST_SCHEMA_VERSION}，请升级 AgentOS`,
    )
  }

  const pending = MIGRATIONS.filter(
    (migration) => migration.version > fromVersion,
  )
  if (pending.length === 0) {
    database.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`)
    return { fromVersion, toVersion: fromVersion }
  }

  database.exec('BEGIN IMMEDIATE')
  try {
    for (const migration of pending) {
      database.exec(migration.sql)
      database
        .prepare(
          `INSERT INTO metadata (key, value) VALUES ('schema_version', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(String(migration.version))
      database.exec(`PRAGMA user_version = ${migration.version}`)
    }
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
  return { fromVersion, toVersion: LATEST_SCHEMA_VERSION }
}
