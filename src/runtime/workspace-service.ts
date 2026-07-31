import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  copyFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import type { Workspace } from '@shared/contracts'
import type { AgentOSDatabase } from './database'

export interface WorkspaceDiffEntry {
  path: string
  status: 'added' | 'modified' | 'deleted'
  beforeHash?: string
  afterHash?: string
}

interface SyncManifest {
  missingBeforeSync: string[]
}

const IGNORED_NAMES = new Set([
  '.git',
  '.vite',
  'dist',
  'node_modules',
  'out',
])
const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template'])
const SENSITIVE_FILE_NAMES = new Set([
  '.envrc',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.ssh',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
])

function isSensitiveName(name: string): boolean {
  const normalized = name.toLowerCase()
  if (SENSITIVE_FILE_NAMES.has(normalized)) return true
  if (
    (normalized === '.env' || normalized.startsWith('.env.')) &&
    !SAFE_ENV_TEMPLATES.has(normalized)
  ) {
    return true
  }
  return /\.(?:key|pem|p12|pfx)$/.test(normalized)
}

function isIgnoredName(name: string): boolean {
  return IGNORED_NAMES.has(name.toLowerCase()) || isSensitiveName(name)
}

function isInsideOrSame(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function safeRelativePath(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!normalized || normalized.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`不安全的相对路径：${value}`)
  }
  return normalized
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function unlinkIfExists(target: string): Promise<void> {
  await unlink(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  })
}

async function hashFile(filePath: string): Promise<string> {
  const contents = await readFile(filePath)
  return createHash('sha256').update(contents).digest('hex')
}

async function fileMap(root: string): Promise<Map<string, string>> {
  const values = new Map<string, string>()
  if (!(await exists(root))) return values

  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (isIgnoredName(entry.name)) continue
      const absolutePath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(absolutePath)
      } else if (entry.isFile()) {
        values.set(path.relative(root, absolutePath).replaceAll('\\', '/'), await hashFile(absolutePath))
      }
    }
  }

  await walk(root)
  return values
}

export class WorkspaceService {
  readonly #database: AgentOSDatabase
  readonly #storageRoot: string

  constructor(database: AgentOSDatabase, userDataPath: string) {
    this.#database = database
    this.#storageRoot = path.join(userDataPath, 'workspaces')
  }

  getWorkingPath(workspaceId: string): string {
    return path.join(this.#storageRoot, workspaceId, 'working')
  }

  getBaselinePath(workspaceId: string): string {
    return path.join(this.#storageRoot, workspaceId, 'baseline')
  }

  async save(workspace: Workspace): Promise<Workspace> {
    const sourceStats = await stat(workspace.sourcePath)
    if (!sourceStats.isDirectory()) throw new Error('工作区源路径必须是目录')

    const existing = this.#database.getWorkspace(workspace.id)
    if (
      existing &&
      path.resolve(existing.sourcePath) !== path.resolve(workspace.sourcePath)
    ) {
      throw new Error('已创建工作副本的源目录不能修改，请新建工作区')
    }

    const sourceRoot = path.resolve(workspace.sourcePath)
    const workspaceRoot = path.resolve(path.join(this.#storageRoot, workspace.id))
    if (
      isInsideOrSame(sourceRoot, workspaceRoot) ||
      isInsideOrSame(workspaceRoot, sourceRoot)
    ) {
      throw new Error('工作区源目录不能与 AgentOS 缓存目录重叠')
    }

    if (!(await exists(this.getBaselinePath(workspace.id)))) {
      await mkdir(workspaceRoot, { recursive: true })
      await Promise.all([
        this.#copyTree(workspace.sourcePath, this.getBaselinePath(workspace.id)),
        this.#copyTree(workspace.sourcePath, this.getWorkingPath(workspace.id)),
      ])
    }
    this.#database.saveWorkspace(workspace)
    return workspace
  }

  async delete(workspaceId: string): Promise<boolean> {
    const workspace = this.#database.getWorkspace(workspaceId)
    if (!workspace) return false
    const syncBackupRoot = path.resolve(
      path.join(this.#storageRoot, 'sync-backups'),
    )
    const syncRecords = this.#database.listSyncRecords(workspaceId)
    const backupPaths = syncRecords.map((record) =>
      path.resolve(record.backupPath),
    )
    for (const [index, backupPath] of backupPaths.entries()) {
      const record = syncRecords[index]
      const expectedPath = record
        ? path.resolve(path.join(syncBackupRoot, record.id))
        : ''
      if (backupPath !== expectedPath) {
        throw new Error('同步备份路径超出 AgentOS 管理目录，已停止删除')
      }
    }
    await Promise.all([
      rm(path.join(this.#storageRoot, workspaceId), {
        recursive: true,
        force: true,
      }),
      ...[...new Set(backupPaths)].map((backupPath) =>
        rm(backupPath, { recursive: true, force: true }),
      ),
    ])
    return this.#database.deleteWorkspace(workspaceId)
  }

  async cleanupOrphanedSyncBackups(): Promise<number> {
    const syncBackupRoot = path.resolve(
      path.join(this.#storageRoot, 'sync-backups'),
    )
    let deleted = 0
    for (const record of this.#database.listOrphanedSyncRecords()) {
      const backupPath = path.resolve(record.backupPath)
      const expectedPath = path.resolve(
        path.join(syncBackupRoot, record.id),
      )
      if (backupPath !== expectedPath) {
        console.error(
          `[workspace] 跳过路径异常的孤儿同步备份：${record.id}`,
        )
        continue
      }
      try {
        await rm(backupPath, { recursive: true, force: true })
        if (this.#database.deleteSyncRecord(record.id)) deleted += 1
      } catch (error) {
        console.error(
          `[workspace] 清理孤儿同步备份失败：${record.id}`,
          error,
        )
      }
    }
    return deleted
  }

  async diff(workspaceId: string): Promise<WorkspaceDiffEntry[]> {
    const workspace = this.#requiredWorkspace(workspaceId)
    const [baseline, working] = await Promise.all([
      fileMap(this.getBaselinePath(workspace.id)),
      fileMap(this.getWorkingPath(workspace.id)),
    ])
    const allPaths = new Set([...baseline.keys(), ...working.keys()])
    const result: WorkspaceDiffEntry[] = []
    for (const relativePath of [...allPaths].sort()) {
      const beforeHash = baseline.get(relativePath)
      const afterHash = working.get(relativePath)
      if (beforeHash === afterHash) continue
      if (!beforeHash && afterHash) result.push({ path: relativePath, status: 'added', afterHash })
      else if (beforeHash && !afterHash)
        result.push({ path: relativePath, status: 'deleted', beforeHash })
      else
        result.push({
          path: relativePath,
          status: 'modified',
          beforeHash: beforeHash!,
          afterHash: afterHash!,
        })
    }
    return result
  }

  async sync(workspaceId: string, requestedPaths: string[]): Promise<{ syncId: string }> {
    const workspace = this.#requiredWorkspace(workspaceId)
    const changes = new Map((await this.diff(workspaceId)).map((entry) => [entry.path, entry]))
    const paths = [...new Set(requestedPaths.map(safeRelativePath))]
    if (paths.length === 0) throw new Error('没有选择需要同步的文件')
    for (const relativePath of paths) {
      if (!changes.has(relativePath)) throw new Error(`文件不在待同步变更中：${relativePath}`)
    }

    const baselineRoot = this.getBaselinePath(workspaceId)
    const workingRoot = this.getWorkingPath(workspaceId)
    const conflicts: string[] = []
    for (const relativePath of paths) {
      const baselineFile = path.join(baselineRoot, relativePath)
      const sourceFile = path.join(workspace.sourcePath, relativePath)
      const baselineHash = (await exists(baselineFile)) ? await hashFile(baselineFile) : null
      const sourceHash = (await exists(sourceFile)) ? await hashFile(sourceFile) : null
      if (baselineHash !== sourceHash) conflicts.push(relativePath)
    }
    if (conflicts.length > 0) {
      throw new Error(`源目录中的文件已发生变化，请先处理冲突：${conflicts.join('、')}`)
    }

    const syncId = randomUUID()
    const backupRoot = path.join(this.#storageRoot, 'sync-backups', syncId)
    const missingBeforeSync: string[] = []
    await mkdir(backupRoot, { recursive: true })

    for (const relativePath of paths) {
      const sourceFile = path.join(workspace.sourcePath, relativePath)
      const backupFile = path.join(backupRoot, 'files', relativePath)
      if (await exists(sourceFile)) {
        await mkdir(path.dirname(backupFile), { recursive: true })
        await copyFile(sourceFile, backupFile)
      } else {
        missingBeforeSync.push(relativePath)
      }
    }
    const manifest: SyncManifest = { missingBeforeSync }
    await writeFile(path.join(backupRoot, 'manifest.json'), JSON.stringify(manifest), 'utf8')

    try {
      for (const relativePath of paths) {
        const workingFile = path.join(workingRoot, relativePath)
        const sourceFile = path.join(workspace.sourcePath, relativePath)
        const baselineFile = path.join(baselineRoot, relativePath)
        if (await exists(workingFile)) {
          await mkdir(path.dirname(sourceFile), { recursive: true })
          await copyFile(workingFile, sourceFile)
          await mkdir(path.dirname(baselineFile), { recursive: true })
          await copyFile(workingFile, baselineFile)
        } else {
          await unlinkIfExists(sourceFile)
          await unlinkIfExists(baselineFile)
        }
      }
    } catch (error) {
      try {
        await this.#restoreBackup(workspace, backupRoot, manifest, paths)
        await rm(backupRoot, { recursive: true, force: true })
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `同步失败且自动回滚未完成，备份保留在：${backupRoot}`,
        )
      }
      throw error
    }
    this.#database.saveSyncRecord(syncId, workspaceId, backupRoot, paths, new Date().toISOString())
    return { syncId }
  }

  async revert(syncId: string): Promise<{ restored: string[] }> {
    const record = this.#database.getSyncRecord(syncId)
    if (!record) throw new Error('找不到同步记录')
    const workspace = this.#requiredWorkspace(record.workspaceId)
    const manifest = JSON.parse(
      await readFile(path.join(record.backupPath, 'manifest.json'), 'utf8'),
    ) as SyncManifest

    const baselineRoot = this.getBaselinePath(workspace.id)
    const conflicts: string[] = []
    for (const relativePath of record.paths) {
      const sourceFile = path.join(workspace.sourcePath, relativePath)
      const baselineFile = path.join(baselineRoot, relativePath)
      const sourceHash = (await exists(sourceFile)) ? await hashFile(sourceFile) : null
      const baselineHash = (await exists(baselineFile)) ? await hashFile(baselineFile) : null
      if (sourceHash !== baselineHash) conflicts.push(relativePath)
    }
    if (conflicts.length > 0) {
      throw new Error(`源目录中的文件在同步后又发生变化，不能撤销：${conflicts.join('、')}`)
    }

    await this.#restoreBackup(workspace, record.backupPath, manifest, record.paths)
    return { restored: record.paths }
  }

  async refreshWorkingCopy(workspaceId: string): Promise<void> {
    const workspace = this.#requiredWorkspace(workspaceId)
    await Promise.all([
      rm(this.getBaselinePath(workspaceId), { recursive: true, force: true }),
      rm(this.getWorkingPath(workspaceId), { recursive: true, force: true }),
    ])
    await Promise.all([
      this.#copyTree(workspace.sourcePath, this.getBaselinePath(workspaceId)),
      this.#copyTree(workspace.sourcePath, this.getWorkingPath(workspaceId)),
    ])
  }

  async sanitizeWorkingCopy(workspaceId: string): Promise<void> {
    this.#requiredWorkspace(workspaceId)
    await Promise.all([
      this.#sanitizeTree(this.getBaselinePath(workspaceId)),
      this.#sanitizeTree(this.getWorkingPath(workspaceId)),
    ])
  }

  async #copyTree(source: string, destination: string): Promise<void> {
    await mkdir(path.dirname(destination), { recursive: true })
    await cp(source, destination, {
      recursive: true,
      force: true,
      dereference: false,
      filter: async (candidate) => {
        if (path.resolve(candidate) === path.resolve(source)) return true
        const name = path.basename(candidate)
        if (isIgnoredName(name)) return false
        return !(await lstat(candidate)).isSymbolicLink()
      },
    })
  }

  async #sanitizeTree(root: string): Promise<void> {
    if (!(await exists(root))) return
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      const candidate = path.join(root, entry.name)
      if (entry.isSymbolicLink() || isSensitiveName(entry.name)) {
        await rm(candidate, { recursive: true, force: true })
      } else if (
        entry.isDirectory() &&
        !IGNORED_NAMES.has(entry.name.toLowerCase())
      ) {
        await this.#sanitizeTree(candidate)
      }
    }
  }

  async #restoreBackup(
    workspace: Workspace,
    backupRoot: string,
    manifest: SyncManifest,
    paths: string[],
  ): Promise<void> {
    const missing = new Set(manifest.missingBeforeSync)
    const baselineRoot = this.getBaselinePath(workspace.id)
    for (const relativePath of paths) {
      const destinations = [
        path.join(workspace.sourcePath, relativePath),
        path.join(baselineRoot, relativePath),
      ]
      if (missing.has(relativePath)) {
        await Promise.all(destinations.map((destination) => unlinkIfExists(destination)))
        continue
      }

      const backupFile = path.join(backupRoot, 'files', relativePath)
      for (const destination of destinations) {
        await mkdir(path.dirname(destination), { recursive: true })
        await copyFile(backupFile, destination)
      }
    }
  }

  #requiredWorkspace(id: string): Workspace {
    const workspace = this.#database.getWorkspace(id)
    if (!workspace) throw new Error('工作区不存在')
    return workspace
  }
}
