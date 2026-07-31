import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  databaseBackupFileNameSchema,
  mcpServerConfigSchema,
  providerProfileSchema,
} from '@shared/contracts'
import {
  getSchemaVersion,
  LATEST_SCHEMA_VERSION,
} from '../runtime/database-migrations'

export interface DatabaseBackupSecretRefScan {
  refs: string[]
  complete: boolean
  scannedBackups: number
}

function readSecretRefs(filePath: string): string[] {
  const database = new DatabaseSync(filePath, { readOnly: true })
  try {
    const integrityRows = database.prepare('PRAGMA quick_check').all() as Array<
      Record<string, unknown>
    >
    const integrityMessages = integrityRows.flatMap((row) =>
      Object.values(row).filter(
        (value): value is string => typeof value === 'string',
      ),
    )
    if (
      integrityMessages.length !== 1 ||
      integrityMessages[0] !== 'ok'
    ) {
      throw new Error('数据库完整性检查失败')
    }
    const version = getSchemaVersion(database)
    if (version < 1 || version > LATEST_SCHEMA_VERSION) {
      throw new Error(
        `数据库版本 ${version} 不在支持范围 1-${LATEST_SCHEMA_VERSION}`,
      )
    }

    const refs = new Set<string>()
    const providers = database
      .prepare('SELECT json FROM providers')
      .all() as Array<{ json: string }>
    for (const row of providers) {
      const provider = providerProfileSchema.parse(JSON.parse(row.json))
      if (provider.secretRef) refs.add(provider.secretRef)
    }
    const servers = database
      .prepare('SELECT json FROM mcp_servers')
      .all() as Array<{ json: string }>
    for (const row of servers) {
      const server = mcpServerConfigSchema.parse(JSON.parse(row.json))
      if (server.environmentSecretRef) refs.add(server.environmentSecretRef)
      if (server.headersSecretRef) refs.add(server.headersSecretRef)
    }
    return [...refs]
  } finally {
    database.close()
  }
}

export async function scanDatabaseBackupSecretRefs(
  userDataPath: string,
): Promise<DatabaseBackupSecretRefScan> {
  const backupDirectory = path.join(userDataPath, 'backups', 'database')
  let entries
  try {
    entries = await readdir(backupDirectory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { refs: [], complete: true, scannedBackups: 0 }
    }
    throw error
  }

  const refs = new Set<string>()
  let complete = true
  let scannedBackups = 0
  for (const entry of entries) {
    if (
      !entry.isFile() ||
      !databaseBackupFileNameSchema.safeParse(entry.name).success
    ) {
      continue
    }
    scannedBackups += 1
    try {
      for (const secretRef of readSecretRefs(
        path.join(backupDirectory, entry.name),
      )) {
        refs.add(secretRef)
      }
    } catch (error) {
      complete = false
      console.error(
        `[secrets] 无法读取数据库备份中的密钥引用：${entry.name}`,
        error,
      )
    }
  }
  return {
    refs: [...refs].sort(),
    complete,
    scannedBackups,
  }
}
