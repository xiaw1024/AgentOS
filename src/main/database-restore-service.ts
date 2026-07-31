import { randomUUID } from 'node:crypto'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  rename,
  unlink,
} from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  getSchemaVersion,
  LATEST_SCHEMA_VERSION,
} from '../runtime/database-migrations'

interface RuntimeController {
  stop(): Promise<void>
  start(): Promise<void>
}

const REQUIRED_TABLES = [
  'agents',
  'conversations',
  'metadata',
  'providers',
  'runs',
  'workspaces',
]

function assertIntegrity(database: DatabaseSync, label: string): void {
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
      `${label}完整性检查失败：${messages.join('；') || '未知错误'}`,
    )
  }
}

function validateAgentOSDatabase(filePath: string, label: string): number {
  const database = new DatabaseSync(filePath, { readOnly: true })
  try {
    assertIntegrity(database, label)
    const tables = new Set(
      (
        database
          .prepare(
            `SELECT name FROM sqlite_master
             WHERE type = 'table'`,
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name),
    )
    const missingTables = REQUIRED_TABLES.filter((table) => !tables.has(table))
    if (missingTables.length > 0) {
      throw new Error(
        `${label}不是有效的 AgentOS 数据库，缺少：${missingTables.join('、')}`,
      )
    }
    const version = getSchemaVersion(database)
    if (version < 1 || version > LATEST_SCHEMA_VERSION) {
      throw new Error(
        `${label}版本 ${version} 不在支持范围 1-${LATEST_SCHEMA_VERSION}`,
      )
    }
    return version
  } finally {
    database.close()
  }
}

async function removeSidecars(databasePath: string): Promise<void> {
  await Promise.all(
    [`${databasePath}-wal`, `${databasePath}-shm`].map((filePath) =>
      unlink(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      }),
    ),
  )
}

export class DatabaseRestoreService {
  readonly #userDataPath: string
  readonly #databasePath: string
  readonly #runtime: RuntimeController

  constructor(userDataPath: string, runtime: RuntimeController) {
    this.#userDataPath = userDataPath
    this.#databasePath = path.join(userDataPath, 'agentos.db')
    this.#runtime = runtime
  }

  async validate(sourcePath: string): Promise<number> {
    const sourceStats = await lstat(sourcePath)
    if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) {
      throw new Error('所选备份必须是普通文件')
    }
    const resolvedSource = path.resolve(sourcePath)
    if (resolvedSource === path.resolve(this.#databasePath)) {
      throw new Error('不能选择当前正在使用的数据库')
    }
    return validateAgentOSDatabase(resolvedSource, '所选备份')
  }

  async restore(sourcePath: string): Promise<{
    sourceName: string
    rollbackFileName: string
  }> {
    const resolvedSource = path.resolve(sourcePath)
    await this.validate(resolvedSource)

    await this.#runtime.stop()
    let replacementAttempted = false
    let rollbackPath: string | undefined
    const temporaryPath = `${this.#databasePath}.${randomUUID()}.restore.tmp`
    const rollbackTemporaryPath =
      `${this.#databasePath}.${randomUUID()}.rollback.tmp`
    try {
      this.#checkpointAndAssertUnlocked()
      const backupDirectory = path.join(
        this.#userDataPath,
        'backups',
        'database',
      )
      await mkdir(backupDirectory, { recursive: true, mode: 0o700 })
      const timestamp = new Date().toISOString().replaceAll(':', '-')
      const rollbackFileName =
        `agentos-${timestamp}-pre-restore-${randomUUID().slice(0, 8)}.db`
      rollbackPath = path.join(backupDirectory, rollbackFileName)
      await copyFile(this.#databasePath, rollbackPath)
      if (process.platform !== 'win32') await chmod(rollbackPath, 0o600)
      validateAgentOSDatabase(rollbackPath, '恢复前快照')

      await copyFile(resolvedSource, temporaryPath)
      if (process.platform !== 'win32') await chmod(temporaryPath, 0o600)
      validateAgentOSDatabase(temporaryPath, '所选备份')

      replacementAttempted = true
      await removeSidecars(this.#databasePath)
      await rename(temporaryPath, this.#databasePath)
      await this.#runtime.start()
      return {
        sourceName: path.basename(resolvedSource),
        rollbackFileName,
      }
    } catch (error) {
      if (replacementAttempted && rollbackPath) {
        try {
          await this.#runtime.stop()
          await copyFile(rollbackPath, rollbackTemporaryPath)
          if (process.platform !== 'win32') {
            await chmod(rollbackTemporaryPath, 0o600)
          }
          validateAgentOSDatabase(rollbackTemporaryPath, '自动回滚快照')
          await removeSidecars(this.#databasePath)
          await rename(rollbackTemporaryPath, this.#databasePath)
          await this.#runtime.start()
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            '数据库恢复失败，自动回滚也未完成；恢复前快照已保留',
          )
        }
      } else {
        await this.#runtime.start().catch((restartError) => {
          throw new AggregateError(
            [error, restartError],
            '数据库恢复前检查失败，Runtime 重新启动也失败',
          )
        })
      }
      throw error
    } finally {
      await Promise.all([
        unlink(temporaryPath).catch(() => undefined),
        unlink(rollbackTemporaryPath).catch(() => undefined),
      ])
    }
  }

  #checkpointAndAssertUnlocked(): void {
    const database = new DatabaseSync(this.#databasePath)
    try {
      database.exec('PRAGMA busy_timeout = 1000')
      database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all()
      assertIntegrity(database, '当前数据库')
      database.exec('BEGIN EXCLUSIVE')
      database.exec('ROLLBACK')
    } catch (error) {
      throw new Error(
        `Runtime 未完全释放当前数据库：${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      )
    } finally {
      database.close()
    }
  }
}
