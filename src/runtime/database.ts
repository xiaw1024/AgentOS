import {
  chmodSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AgentInputItem, Session } from '@openai/agents'
import {
  agentDefinitionSchema,
  appSettingsSchema,
  approvalRequestSchema,
  auditEventSchema,
  conversationSchema,
  mcpServerConfigSchema,
  messageSchema,
  providerProfileSchema,
  runSchema,
  runtimeEventSchema,
  scheduledTaskSchema,
  teamDefinitionSchema,
  workspaceSchema,
  type AgentDefinition,
  type AppSettings,
  type ApprovalRequest,
  type AuditEvent,
  type BootstrapData,
  type Conversation,
  type McpServerConfig,
  type Message,
  type ProviderProfile,
  type Run,
  type RuntimeEvent,
  type ScheduledTask,
  type TeamDefinition,
  type Workspace,
} from '@shared/contracts'
import type { z } from 'zod'
import {
  getSchemaVersion,
  LATEST_SCHEMA_VERSION,
  migrateDatabase,
} from './database-migrations'

type EntityTable =
  | 'providers'
  | 'agents'
  | 'teams'
  | 'conversations'
  | 'workspaces'
  | 'mcp_servers'
  | 'tasks'

type Entity =
  | ProviderProfile
  | AgentDefinition
  | TeamDefinition
  | Conversation
  | Workspace
  | McpServerConfig
  | ScheduledTask

const DEFAULT_SETTINGS: AppSettings = {
  tracingEnabled: false,
  traceSensitiveData: false,
  maxConcurrentRuns: 2,
  closeToTray: true,
  theme: 'system',
}

const DATABASE_BACKUP_RETENTION = 14
const DATABASE_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1_000

export interface DatabaseBackup {
  fileName: string
  createdAt: string
  sizeBytes: number
}

export interface DatabaseHealth {
  integrity: 'ok'
  schemaVersion: number
  latestSchemaVersion: number
  sizeBytes: number
  walSizeBytes: number
  backupCount: number
  lastBackupAt?: string
  lastBackupError?: string
}

export interface WorkspaceSyncRecord {
  id: string
  workspaceId: string
  backupPath: string
  paths: string[]
  createdAt: string
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

function now(): string {
  return new Date().toISOString()
}

function assertDatabaseIntegrity(
  database: DatabaseSync,
  context = 'SQLite',
): void {
  const rows = database.prepare('PRAGMA quick_check').all() as Array<
    Record<string, unknown>
  >
  const messages = rows.flatMap((row) =>
    Object.values(row).filter(
      (value): value is string => typeof value === 'string',
    ),
  )
  if (messages.length !== 1 || messages[0] !== 'ok') {
    throw new Error(
      `${context} 完整性检查失败：${messages.join('；') || '未知错误'}`,
    )
  }
}

export class AgentOSDatabase {
  readonly #db: DatabaseSync
  readonly #databasePath: string
  readonly #backupDirectory: string
  #lastBackupError: string | undefined

  constructor(databasePath: string) {
    this.#databasePath = path.resolve(databasePath)
    this.#backupDirectory = path.join(
      path.dirname(this.#databasePath),
      'backups',
      'database',
    )
    mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 })
    this.#db = new DatabaseSync(this.#databasePath)
    try {
      if (process.platform !== 'win32') chmodSync(this.#databasePath, 0o600)
      this.#db.exec(
        'PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;',
      )
      this.#assertIntegrity()
      const schemaVersion = getSchemaVersion(this.#db)
      if (schemaVersion > 0 && schemaVersion < LATEST_SCHEMA_VERSION) {
        this.#createBackup(
          `pre-migration-v${schemaVersion}-to-v${LATEST_SCHEMA_VERSION}`,
        )
      }
      migrateDatabase(this.#db)
      this.#seed()
      this.#createScheduledBackup()
    } catch (error) {
      try {
        this.#db.close()
      } catch {
        // Preserve the initialization error.
      }
      throw error
    }
  }

  close(): void {
    this.#db.close()
  }

  getHealth(): DatabaseHealth {
    this.#assertIntegrity()
    const backups = this.#listBackups()
    const databaseStats = statSync(this.#databasePath)
    const walPath = `${this.#databasePath}-wal`
    let walSizeBytes = 0
    try {
      walSizeBytes = statSync(walPath).size
    } catch {
      walSizeBytes = 0
    }
    return {
      integrity: 'ok',
      schemaVersion: getSchemaVersion(this.#db),
      latestSchemaVersion: LATEST_SCHEMA_VERSION,
      sizeBytes: databaseStats.size,
      walSizeBytes,
      backupCount: backups.length,
      ...(backups[0] ? { lastBackupAt: backups[0].createdAt } : {}),
      ...(this.#lastBackupError
        ? { lastBackupError: this.#lastBackupError }
        : {}),
    }
  }

  createBackup(): DatabaseBackup {
    const backup = this.#createBackup('manual')
    this.#lastBackupError = undefined
    return backup
  }

  #assertIntegrity(): void {
    assertDatabaseIntegrity(this.#db)
  }

  #createScheduledBackup(): void {
    const backups = this.#listBackups()
    const lastBackupAt = backups[0]
      ? new Date(backups[0].createdAt).getTime()
      : 0
    if (Date.now() - lastBackupAt < DATABASE_BACKUP_INTERVAL_MS) {
      this.#pruneBackups(backups)
      return
    }
    try {
      this.#createBackup('scheduled')
      this.#lastBackupError = undefined
    } catch (error) {
      this.#lastBackupError =
        error instanceof Error ? error.message : String(error)
      console.error('[database] 自动备份失败：', error)
    }
  }

  #createBackup(kind: string): DatabaseBackup {
    mkdirSync(this.#backupDirectory, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(this.#backupDirectory, 0o700)
    const createdAt = new Date().toISOString()
    const timestamp = createdAt.replaceAll(':', '-')
    const fileName = `agentos-${timestamp}-${kind}-${randomUUID().slice(0, 8)}.db`
    const backupPath = path.join(this.#backupDirectory, fileName)
    const escapedPath = backupPath.replaceAll("'", "''")
    try {
      this.#db.exec(`VACUUM INTO '${escapedPath}'`)
      const verificationDatabase = new DatabaseSync(backupPath, {
        readOnly: true,
      })
      try {
        assertDatabaseIntegrity(verificationDatabase, 'SQLite 备份')
      } finally {
        verificationDatabase.close()
      }
      if (process.platform !== 'win32') chmodSync(backupPath, 0o600)
    } catch (error) {
      try {
        unlinkSync(backupPath)
      } catch {
        // The failed VACUUM may not have created a destination file.
      }
      throw new Error(
        `数据库备份创建失败：${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      )
    }
    const backup = {
      fileName,
      createdAt,
      sizeBytes: statSync(backupPath).size,
    }
    this.#pruneBackups(this.#listBackups())
    return backup
  }

  #listBackups(): DatabaseBackup[] {
    try {
      return readdirSync(this.#backupDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.db'))
        .map((entry) => {
          const stats = statSync(path.join(this.#backupDirectory, entry.name))
          return {
            fileName: entry.name,
            createdAt: stats.mtime.toISOString(),
            sizeBytes: stats.size,
          }
        })
        .sort(
          (left, right) =>
            new Date(right.createdAt).getTime() -
            new Date(left.createdAt).getTime(),
        )
    } catch {
      return []
    }
  }

  #pruneBackups(backups: DatabaseBackup[]): void {
    for (const backup of backups.slice(DATABASE_BACKUP_RETENTION)) {
      try {
        unlinkSync(path.join(this.#backupDirectory, backup.fileName))
      } catch (error) {
        console.error(`[database] 删除过期备份失败：${backup.fileName}`, error)
      }
    }
  }

  #seed(): void {
    const createdAt = now()
    if (this.listProviders().length === 0) {
      this.saveProvider({
        id: 'openai-default',
        name: 'OpenAI',
        kind: 'openai',
        apiMode: 'responses',
        defaultModel: 'gpt-5.4-mini',
        capabilities: {
          responses: true,
          streaming: true,
          hostedTools: true,
          hostedMcp: true,
          tracing: true,
          websocket: true,
        },
        enabled: true,
        createdAt,
        updatedAt: createdAt,
      })
    }
    if (this.listAgents().length === 0) {
      this.saveAgent({
        id: 'assistant-default',
        name: '通用助手',
        description: '默认中文助手，可按需启用工具和工作区。',
        instructions:
          '你是 AgentOS 中的通用助手。优先使用中文，结论清晰；调用工具前判断风险，不要声称完成未验证的工作。',
        providerId: 'openai-default',
        model: 'gpt-5.4-mini',
        modelSettings: {},
        hostedTools: [],
        mcpServerIds: [],
        skillIds: [],
        maxTurns: 20,
        enabled: true,
        createdAt,
        updatedAt: createdAt,
      })
    }
    if (!this.#getMetadata('settings')) this.saveSettings(DEFAULT_SETTINGS)
  }

  #getMetadata(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM metadata WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  #list<T>(table: EntityTable, schema: z.ZodType<T>): T[] {
    const rows = this.#db
      .prepare(`SELECT json FROM ${table} ORDER BY updated_at DESC`)
      .all() as Array<{ json: string }>
    return rows.map((row) => schema.parse(parseJson(row.json)))
  }

  #get<T>(table: EntityTable, id: string, schema: z.ZodType<T>): T | null {
    const row = this.#db.prepare(`SELECT json FROM ${table} WHERE id = ?`).get(id) as
      | { json: string }
      | undefined
    return row ? schema.parse(parseJson(row.json)) : null
  }

  #save(table: EntityTable, entity: Entity): void {
    this.#db
      .prepare(
        `INSERT INTO ${table} (id, json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      )
      .run(entity.id, JSON.stringify(entity), entity.updatedAt)
  }

  deleteEntity(table: EntityTable, id: string): boolean {
    return this.#db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes > 0
  }

  listProviders(): ProviderProfile[] {
    return this.#list('providers', providerProfileSchema)
  }
  getProvider(id: string): ProviderProfile | null {
    return this.#get('providers', id, providerProfileSchema)
  }
  saveProvider(value: ProviderProfile): void {
    this.#save('providers', providerProfileSchema.parse(value))
  }

  listAgents(): AgentDefinition[] {
    return this.#list('agents', agentDefinitionSchema)
  }
  getAgent(id: string): AgentDefinition | null {
    return this.#get('agents', id, agentDefinitionSchema)
  }
  saveAgent(value: AgentDefinition): void {
    this.#save('agents', agentDefinitionSchema.parse(value))
  }

  listTeams(): TeamDefinition[] {
    return this.#list('teams', teamDefinitionSchema)
  }
  getTeam(id: string): TeamDefinition | null {
    return this.#get('teams', id, teamDefinitionSchema)
  }
  saveTeam(value: TeamDefinition): void {
    this.#save('teams', teamDefinitionSchema.parse(value))
  }

  listConversations(): Conversation[] {
    return this.#list('conversations', conversationSchema)
  }
  getConversation(id: string): Conversation | null {
    return this.#get('conversations', id, conversationSchema)
  }
  saveConversation(value: Conversation): void {
    this.#save('conversations', conversationSchema.parse(value))
  }
  deleteConversation(id: string): boolean {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#db.prepare('DELETE FROM session_items WHERE conversation_id = ?').run(id)
      this.#db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
      this.#db
        .prepare('DELETE FROM approvals WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)')
        .run(id)
      this.#db
        .prepare('DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)')
        .run(id)
      this.#db.prepare('DELETE FROM runs WHERE conversation_id = ?').run(id)
      const deleted = this.deleteEntity('conversations', id)
      this.#db.exec('COMMIT')
      return deleted
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  deleteWorkspace(id: string): boolean {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#db
        .prepare('DELETE FROM sync_records WHERE workspace_id = ?')
        .run(id)
      const deleted = this.deleteEntity('workspaces', id)
      this.#db.exec('COMMIT')
      return deleted
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  listWorkspaces(): Workspace[] {
    return this.#list('workspaces', workspaceSchema)
  }
  getWorkspace(id: string): Workspace | null {
    return this.#get('workspaces', id, workspaceSchema)
  }
  saveWorkspace(value: Workspace): void {
    this.#save('workspaces', workspaceSchema.parse(value))
  }

  listMcpServers(): McpServerConfig[] {
    return this.#list('mcp_servers', mcpServerConfigSchema)
  }
  getMcpServer(id: string): McpServerConfig | null {
    return this.#get('mcp_servers', id, mcpServerConfigSchema)
  }
  saveMcpServer(value: McpServerConfig): void {
    this.#save('mcp_servers', mcpServerConfigSchema.parse(value))
  }

  listTasks(): ScheduledTask[] {
    return this.#list('tasks', scheduledTaskSchema)
  }
  getTask(id: string): ScheduledTask | null {
    return this.#get('tasks', id, scheduledTaskSchema)
  }
  saveTask(value: ScheduledTask): void {
    this.#save('tasks', scheduledTaskSchema.parse(value))
  }

  getSettings(): AppSettings {
    const value = this.#getMetadata('settings')
    return value ? appSettingsSchema.parse(parseJson(value)) : DEFAULT_SETTINGS
  }

  saveSettings(settings: AppSettings): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)')
      .run('settings', JSON.stringify(appSettingsSchema.parse(settings)))
  }

  getBootstrapData(): BootstrapData {
    return {
      providers: this.listProviders(),
      agents: this.listAgents(),
      skills: [],
      teams: this.listTeams(),
      conversations: this.listConversations(),
      workspaces: this.listWorkspaces(),
      mcpServers: this.listMcpServers(),
      tasks: this.listTasks(),
      pendingApprovals: this.listApprovals('pending'),
      settings: this.getSettings(),
    }
  }

  createSession(conversationId: string): SqliteSession {
    return new SqliteSession(this.#db, conversationId)
  }

  saveAuditEvent(event: AuditEvent): void {
    const parsed = auditEventSchema.parse(event)
    this.#db
      .prepare(
        `INSERT INTO audit_events (
           id, operation_id, operation, outcome, target_type, target_id, error,
           created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.id,
        parsed.operationId,
        parsed.operation,
        parsed.outcome,
        parsed.targetType ?? null,
        parsed.targetId ?? null,
        parsed.error ?? null,
        parsed.createdAt,
      )
  }

  listAuditEvents(limit = 100): AuditEvent[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
    const rows = this.#db
      .prepare(
        `SELECT id, operation_id AS operationId, operation, outcome,
                target_type AS targetType, target_id AS targetId,
                error, created_at AS createdAt
         FROM audit_events
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{
        id: string
        operationId: string
        operation: string
        outcome: AuditEvent['outcome']
        targetType: string | null
        targetId: string | null
        error: string | null
        createdAt: string
      }>
    return rows.map((row) =>
      auditEventSchema.parse({
        id: row.id,
        operationId: row.operationId,
        operation: row.operation,
        outcome: row.outcome,
        ...(row.targetType ? { targetType: row.targetType } : {}),
        ...(row.targetId ? { targetId: row.targetId } : {}),
        ...(row.error ? { error: row.error } : {}),
        createdAt: row.createdAt,
      }),
    )
  }

  listMessages(conversationId: string): Message[] {
    const rows = this.#db
      .prepare('SELECT json FROM messages WHERE conversation_id = ? ORDER BY sequence ASC')
      .all(conversationId) as Array<{ json: string }>
    return rows.map((row) => messageSchema.parse(parseJson(row.json)))
  }

  saveMessage(message: Message): void {
    const parsed = messageSchema.parse(message)
    this.#db
      .prepare(
        `INSERT INTO messages (id, conversation_id, run_id, sequence, json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.id,
        parsed.conversationId,
        parsed.runId ?? null,
        parsed.sequence,
        JSON.stringify(parsed),
        parsed.createdAt,
      )
  }

  nextMessageSequence(conversationId: string): number {
    const row = this.#db
      .prepare('SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE conversation_id = ?')
      .get(conversationId) as { sequence: number }
    return row.sequence
  }

  listRuns(conversationId?: string): Run[] {
    const rows = (
      conversationId
        ? this.#db
            .prepare('SELECT json FROM runs WHERE conversation_id = ? ORDER BY updated_at DESC')
            .all(conversationId)
        : this.#db.prepare('SELECT json FROM runs ORDER BY updated_at DESC').all()
    ) as Array<{ json: string }>
    return rows.map((row) => runSchema.parse(parseJson(row.json)))
  }

  hasActiveTaskRun(taskId: string): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM runs
           WHERE task_id = ?
             AND status IN ('queued', 'running', 'awaiting_approval')
           LIMIT 1`,
        )
        .get(taskId),
    )
  }

  getRun(id: string): Run | null {
    const row = this.#db.prepare('SELECT json FROM runs WHERE id = ?').get(id) as
      | { json: string }
      | undefined
    return row ? runSchema.parse(parseJson(row.json)) : null
  }

  saveRun(run: Run): void {
    const parsed = runSchema.parse(run)
    this.#db
      .prepare(
        `INSERT INTO runs (id, conversation_id, task_id, status, json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           conversation_id = excluded.conversation_id,
           task_id = excluded.task_id,
           status = excluded.status,
           json = excluded.json,
           updated_at = excluded.updated_at`,
      )
      .run(
        parsed.id,
        parsed.conversationId ?? null,
        parsed.taskId ?? null,
        parsed.status,
        JSON.stringify(parsed),
        parsed.updatedAt,
      )
  }

  saveEvent(event: RuntimeEvent): void {
    const parsed = runtimeEventSchema.parse(event)
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO run_events (id, run_id, sequence, json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(parsed.id, parsed.runId, parsed.sequence, JSON.stringify(parsed), parsed.createdAt)
  }

  listEvents(runId: string, afterSequence = -1): RuntimeEvent[] {
    const rows = this.#db
      .prepare(
        'SELECT json FROM run_events WHERE run_id = ? AND sequence > ? ORDER BY sequence ASC',
      )
      .all(runId, afterSequence) as Array<{ json: string }>
    return rows.map((row) => runtimeEventSchema.parse(parseJson(row.json)))
  }

  saveApproval(approval: ApprovalRequest): void {
    const parsed = approvalRequestSchema.parse(approval)
    this.#db
      .prepare(
        `INSERT INTO approvals (id, run_id, status, json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, json = excluded.json`,
      )
      .run(
        parsed.id,
        parsed.runId,
        parsed.status,
        JSON.stringify(parsed),
        parsed.createdAt,
      )
  }

  getApproval(id: string): ApprovalRequest | null {
    const row = this.#db.prepare('SELECT json FROM approvals WHERE id = ?').get(id) as
      | { json: string }
      | undefined
    return row ? approvalRequestSchema.parse(parseJson(row.json)) : null
  }

  listApprovals(status?: ApprovalRequest['status']): ApprovalRequest[] {
    const rows = (
      status
        ? this.#db
            .prepare('SELECT json FROM approvals WHERE status = ? ORDER BY created_at ASC')
            .all(status)
        : this.#db.prepare('SELECT json FROM approvals ORDER BY created_at ASC').all()
    ) as Array<{ json: string }>
    return rows.map((row) => approvalRequestSchema.parse(parseJson(row.json)))
  }

  supersedePendingApprovals(runId: string, exceptId?: string): void {
    const rows = this.#db
      .prepare(
        `SELECT json FROM approvals
         WHERE run_id = ? AND status = 'pending'
         ORDER BY created_at ASC`,
      )
      .all(runId) as Array<{ json: string }>
    const resolvedAt = now()
    for (const row of rows) {
      const approval = approvalRequestSchema.parse(parseJson(row.json))
      if (approval.id === exceptId) continue
      this.saveApproval({
        ...approval,
        status: 'superseded',
        resolvedAt,
      })
    }
  }

  saveSyncRecord(
    id: string,
    workspaceId: string,
    backupPath: string,
    paths: string[],
    createdAt: string,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO sync_records (id, workspace_id, backup_path, paths_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, workspaceId, backupPath, JSON.stringify(paths), createdAt)
  }

  getSyncRecord(id: string): {
    id: string
    workspaceId: string
    backupPath: string
    paths: string[]
    createdAt: string
  } | null {
    const row = this.#db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, backup_path AS backupPath,
                paths_json AS pathsJson, created_at AS createdAt
         FROM sync_records WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string
          workspaceId: string
          backupPath: string
          pathsJson: string
          createdAt: string
        }
      | undefined
    if (!row) return null
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      backupPath: row.backupPath,
      paths: parseJson<string[]>(row.pathsJson),
      createdAt: row.createdAt,
    }
  }

  listSyncRecords(workspaceId: string): WorkspaceSyncRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT id, workspace_id AS workspaceId, backup_path AS backupPath,
                paths_json AS pathsJson, created_at AS createdAt
         FROM sync_records
         WHERE workspace_id = ?
         ORDER BY created_at DESC`,
      )
      .all(workspaceId) as Array<{
        id: string
        workspaceId: string
        backupPath: string
        pathsJson: string
        createdAt: string
      }>
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      backupPath: row.backupPath,
      paths: parseJson<string[]>(row.pathsJson),
      createdAt: row.createdAt,
    }))
  }

  listOrphanedSyncRecords(): WorkspaceSyncRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT sync_records.id,
                sync_records.workspace_id AS workspaceId,
                sync_records.backup_path AS backupPath,
                sync_records.paths_json AS pathsJson,
                sync_records.created_at AS createdAt
         FROM sync_records
         LEFT JOIN workspaces ON workspaces.id = sync_records.workspace_id
         WHERE workspaces.id IS NULL
         ORDER BY sync_records.created_at ASC`,
      )
      .all() as Array<{
        id: string
        workspaceId: string
        backupPath: string
        pathsJson: string
        createdAt: string
      }>
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      backupPath: row.backupPath,
      paths: parseJson<string[]>(row.pathsJson),
      createdAt: row.createdAt,
    }))
  }

  deleteSyncRecord(id: string): boolean {
    return (
      this.#db.prepare('DELETE FROM sync_records WHERE id = ?').run(id)
        .changes > 0
    )
  }
}

export class SqliteSession implements Session {
  readonly #db: DatabaseSync
  readonly #conversationId: string

  constructor(db: DatabaseSync, conversationId: string) {
    this.#db = db
    this.#conversationId = conversationId
  }

  async getSessionId(): Promise<string> {
    return this.#conversationId
  }

  async getItems(limit?: number): Promise<AgentInputItem[]> {
    const rows = (
      limit === undefined
        ? this.#db
            .prepare(
              'SELECT json FROM session_items WHERE conversation_id = ? ORDER BY sequence ASC',
            )
            .all(this.#conversationId)
        : this.#db
            .prepare(
              `SELECT json FROM (
                 SELECT sequence, json FROM session_items
                 WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?
               ) ORDER BY sequence ASC`,
            )
            .all(this.#conversationId, limit)
    ) as Array<{ json: string }>
    return rows.map((row) => parseJson<AgentInputItem>(row.json))
  }

  async addItems(items: AgentInputItem[]): Promise<void> {
    if (items.length === 0) return
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.#db
        .prepare(
          'SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM session_items WHERE conversation_id = ?',
        )
        .get(this.#conversationId) as { sequence: number }
      const insert = this.#db.prepare(
        'INSERT INTO session_items (conversation_id, sequence, json) VALUES (?, ?, ?)',
      )
      items.forEach((item, index) => {
        insert.run(this.#conversationId, row.sequence + index, JSON.stringify(item))
      })
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  async popItem(): Promise<AgentInputItem | undefined> {
    const row = this.#db
      .prepare(
        `SELECT sequence, json FROM session_items
         WHERE conversation_id = ? ORDER BY sequence DESC LIMIT 1`,
      )
      .get(this.#conversationId) as { sequence: number; json: string } | undefined
    if (!row) return undefined
    this.#db
      .prepare('DELETE FROM session_items WHERE conversation_id = ? AND sequence = ?')
      .run(this.#conversationId, row.sequence)
    return parseJson<AgentInputItem>(row.json)
  }

  async clearSession(): Promise<void> {
    this.#db
      .prepare('DELETE FROM session_items WHERE conversation_id = ?')
      .run(this.#conversationId)
  }
}
