import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scanDatabaseBackupSecretRefs } from '../src/main/database-backup-secret-refs'
import { DatabaseRestoreService } from '../src/main/database-restore-service'
import { AgentOSDatabase } from '../src/runtime/database'

const root = await mkdtemp(path.join(tmpdir(), 'agentos-database-smoke-'))
const databasePath = path.join(root, 'agentos.db')

function updateMaxConcurrentRuns(filePath: string, value: number): void {
  const database = new DatabaseSync(filePath)
  try {
    const row = database
      .prepare(`SELECT value FROM metadata WHERE key = 'settings'`)
      .get() as { value: string }
    const settings = JSON.parse(row.value) as Record<string, unknown>
    database
      .prepare(`UPDATE metadata SET value = ? WHERE key = 'settings'`)
      .run(JSON.stringify({ ...settings, maxConcurrentRuns: value }))
  } finally {
    database.close()
  }
}

function readMaxConcurrentRuns(filePath: string): number {
  const database = new DatabaseSync(filePath, { readOnly: true })
  try {
    const row = database
      .prepare(`SELECT value FROM metadata WHERE key = 'settings'`)
      .get() as { value: string }
    return (JSON.parse(row.value) as { maxConcurrentRuns: number })
      .maxConcurrentRuns
  } finally {
    database.close()
  }
}

try {
  const database = new AgentOSDatabase(databasePath)
  const bootstrap = database.getBootstrapData()
  if (bootstrap.providers.length !== 1 || bootstrap.agents.length !== 1) {
    throw new Error('默认 Provider 或 Agent 初始化失败')
  }
  database.saveSettings({
    ...bootstrap.settings,
    maxConcurrentRuns: 3,
  })
  if (database.getSettings().maxConcurrentRuns !== 3) {
    throw new Error('SQLite 设置持久化失败')
  }
  const initialHealth = database.getHealth()
  if (
    initialHealth.integrity !== 'ok' ||
    initialHealth.schemaVersion !== 3 ||
    initialHealth.latestSchemaVersion !== 3 ||
    initialHealth.backupCount < 1
  ) {
    throw new Error('SQLite 健康状态或首次自动备份异常')
  }
  const manualBackup = database.createBackup()
  const manualBackupStats = await stat(
    path.join(root, 'backups', 'database', manualBackup.fileName),
  )
  if (
    manualBackup.sizeBytes <= 0 ||
    manualBackupStats.size !== manualBackup.sizeBytes ||
    database.getHealth().backupCount <= initialHealth.backupCount
  ) {
    throw new Error('SQLite 手动备份创建失败')
  }
  const backupDatabase = new DatabaseSync(
    path.join(root, 'backups', 'database', manualBackup.fileName),
  )
  try {
    const row = backupDatabase
      .prepare(`SELECT id, json FROM providers LIMIT 1`)
      .get() as { id: string; json: string }
    const backupProvider = JSON.parse(row.json) as Record<string, unknown>
    backupDatabase
      .prepare(`UPDATE providers SET json = ? WHERE id = ?`)
      .run(
        JSON.stringify({
          ...backupProvider,
          secretRef: 'backup-only-secret',
        }),
        row.id,
      )
  } finally {
    backupDatabase.close()
  }
  const protectedSecretRefs = await scanDatabaseBackupSecretRefs(root)
  if (
    !protectedSecretRefs.complete ||
    !protectedSecretRefs.refs.includes('backup-only-secret')
  ) {
    throw new Error('数据库备份密钥引用保护扫描失败')
  }
  const auditOperationId = crypto.randomUUID()
  database.saveAuditEvent({
    id: crypto.randomUUID(),
    operationId: auditOperationId,
    operation: 'settings.update',
    outcome: 'started',
    targetType: 'settings',
    createdAt: new Date().toISOString(),
  })
  database.saveAuditEvent({
    id: crypto.randomUUID(),
    operationId: auditOperationId,
    operation: 'settings.update',
    outcome: 'succeeded',
    targetType: 'settings',
    createdAt: new Date().toISOString(),
  })
  if (
    database.listAuditEvents(2).map((event) => event.outcome).join(',') !==
    'succeeded,started'
  ) {
    throw new Error('操作审计记录持久化失败')
  }
  const workspaceCreatedAt = new Date().toISOString()
  database.saveWorkspace({
    id: 'smoke-workspace',
    name: 'Smoke workspace',
    sourcePath: root,
    sandboxImage: 'node:24-bookworm-slim',
    status: 'ready',
    createdAt: workspaceCreatedAt,
    updatedAt: workspaceCreatedAt,
  })
  database.saveSyncRecord(
    'smoke-sync',
    'smoke-workspace',
    path.join(root, 'sync-backup'),
    ['hello.txt'],
    workspaceCreatedAt,
  )
  if (
    !database.deleteWorkspace('smoke-workspace') ||
    database.listSyncRecords('smoke-workspace').length !== 0
  ) {
    throw new Error('工作区同步记录事务清理失败')
  }

  const now = new Date().toISOString()
  database.saveConversation({
    id: 'smoke-conversation',
    title: 'Smoke',
    targetType: 'agent',
    targetId: bootstrap.agents[0]!.id,
    archived: false,
    createdAt: now,
    updatedAt: now,
  })
  database.saveRun({
    id: 'smoke-run',
    conversationId: 'smoke-conversation',
    status: 'completed',
    targetType: 'agent',
    targetId: bootstrap.agents[0]!.id,
    input: 'test',
    output: 'ok',
    definitionSnapshot: {},
    runtimeVersion: 'smoke',
    usage: {},
    createdAt: now,
    updatedAt: now,
    finishedAt: now,
  })
  if (database.hasActiveTaskRun('missing-task')) {
    throw new Error('计划任务活跃运行查询误报')
  }
  database.saveEvent({
    id: 'smoke-event',
    runId: 'smoke-run',
    sequence: 0,
    type: 'run.completed',
    data: {},
    createdAt: now,
  })
  for (const id of ['smoke-approval-1', 'smoke-approval-2']) {
    database.saveApproval({
      id,
      runId: 'smoke-run',
      toolName: 'shell',
      risk: 'shell',
      arguments: {},
      summary: 'test',
      status: 'pending',
      createdAt: now,
    })
  }
  database.supersedePendingApprovals('smoke-run', 'smoke-approval-1')
  if (
    database.getApproval('smoke-approval-1')?.status !== 'pending' ||
    database.getApproval('smoke-approval-2')?.status !== 'superseded'
  ) {
    throw new Error('审批失效处理失败')
  }
  database.deleteConversation('smoke-conversation')
  if (
    database.getRun('smoke-run') ||
    database.listEvents('smoke-run').length > 0 ||
    database.getApproval('smoke-approval-1')
  ) {
    throw new Error('会话关联运行数据清理失败')
  }
  database.close()

  const legacyDatabase = new DatabaseSync(databasePath)
  legacyDatabase.exec(`
    DROP TABLE audit_events;
    UPDATE metadata SET value = '2' WHERE key = 'schema_version';
    PRAGMA user_version = 2;
  `)
  legacyDatabase.close()

  const migratedDatabase = new AgentOSDatabase(databasePath)
  const migratedHealth = migratedDatabase.getHealth()
  if (
    migratedHealth.schemaVersion !== 3 ||
    migratedHealth.backupCount <= initialHealth.backupCount + 1
  ) {
    throw new Error('SQLite 版本迁移或迁移前备份失败')
  }
  migratedDatabase.close()

  const verificationDatabase = new DatabaseSync(databasePath)
  const migratedIndex = verificationDatabase
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'index' AND name = 'audit_events_operation_id'`,
    )
    .get() as { name: string } | undefined
  verificationDatabase.close()
  if (migratedIndex?.name !== 'audit_events_operation_id') {
    throw new Error('SQLite v3 审计表迁移失败')
  }

  const selectedBackupPath = path.join(root, 'selected-backup.db')
  await copyFile(databasePath, selectedBackupPath)
  updateMaxConcurrentRuns(databasePath, 5)
  let successfulStopCount = 0
  let successfulStartCount = 0
  const restoreService = new DatabaseRestoreService(root, {
    stop: async () => {
      successfulStopCount += 1
    },
    start: async () => {
      successfulStartCount += 1
    },
  })
  const restoreResult = await restoreService.restore(selectedBackupPath)
  await stat(
    path.join(root, 'backups', 'database', restoreResult.rollbackFileName),
  )
  if (
    restoreResult.sourceName !== 'selected-backup.db' ||
    readMaxConcurrentRuns(databasePath) !== 3 ||
    successfulStopCount !== 1 ||
    successfulStartCount !== 1
  ) {
    throw new Error('SQLite 备份恢复或恢复前快照创建失败')
  }

  const failingBackupPath = path.join(root, 'failing-backup.db')
  await copyFile(databasePath, failingBackupPath)
  updateMaxConcurrentRuns(failingBackupPath, 4)
  updateMaxConcurrentRuns(databasePath, 6)
  let rollbackStopCount = 0
  let rollbackStartCount = 0
  const rollbackService = new DatabaseRestoreService(root, {
    stop: async () => {
      rollbackStopCount += 1
    },
    start: async () => {
      rollbackStartCount += 1
      if (rollbackStartCount === 1) {
        throw new Error('模拟新数据库启动失败')
      }
    },
  })
  let restoreFailed = false
  try {
    await rollbackService.restore(failingBackupPath)
  } catch (error) {
    restoreFailed =
      error instanceof Error &&
      error.message === '模拟新数据库启动失败'
  }
  if (
    !restoreFailed ||
    readMaxConcurrentRuns(databasePath) !== 6 ||
    rollbackStopCount !== 2 ||
    rollbackStartCount !== 2
  ) {
    throw new Error('SQLite 恢复失败后的自动回滚异常')
  }
  console.info('runtime sqlite smoke: ok')
} finally {
  await rm(root, { recursive: true, force: true })
}
