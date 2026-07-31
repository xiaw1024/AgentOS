import { randomUUID } from 'node:crypto'
import {
  chmod,
  copyFile,
  lstat,
  stat,
  unlink,
} from 'node:fs/promises'
import path from 'node:path'
import { databaseBackupFileNameSchema } from '../shared/contracts'

export async function exportDatabaseBackupFile(
  userDataPath: string,
  rawFileName: string,
  destinationPath: string,
): Promise<void> {
  const fileName = databaseBackupFileNameSchema.parse(rawFileName)
  const backupDirectory = path.resolve(
    userDataPath,
    'backups',
    'database',
  )
  const sourcePath = path.resolve(backupDirectory, fileName)
  if (
    path.dirname(sourcePath) !== backupDirectory ||
    path.basename(sourcePath) !== fileName
  ) {
    throw new Error('数据库备份文件名无效')
  }

  const sourceStats = await lstat(sourcePath)
  if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) {
    throw new Error('数据库备份不是受信任的普通文件')
  }

  const resolvedDestination = path.resolve(destinationPath)
  if (resolvedDestination === sourcePath) {
    throw new Error('导出位置不能覆盖 AgentOS 内部备份')
  }
  const temporaryPath = path.join(
    path.dirname(resolvedDestination),
    `.${path.basename(resolvedDestination)}.${randomUUID()}.tmp`,
  )
  try {
    await copyFile(sourcePath, temporaryPath)
    if (process.platform !== 'win32') await chmod(temporaryPath, 0o600)
    const copiedStats = await stat(temporaryPath)
    if (copiedStats.size !== sourceStats.size) {
      throw new Error('数据库备份导出校验失败')
    }
    await copyFile(temporaryPath, resolvedDestination)
    if (process.platform !== 'win32') await chmod(resolvedDestination, 0o600)
  } finally {
    await unlink(temporaryPath).catch(() => undefined)
  }
}
