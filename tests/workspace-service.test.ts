import { afterEach, describe, expect, test } from 'bun:test'
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Workspace } from '../src/shared/contracts'
import type { AgentOSDatabase } from '../src/runtime/database'
import { WorkspaceService } from '../src/runtime/workspace-service'

const temporaryRoots: string[] = []

class FakeDatabase {
  readonly workspaces = new Map<string, Workspace>()
  readonly syncRecords = new Map<
    string,
    { workspaceId: string; backupPath: string; paths: string[]; createdAt: string }
  >()

  saveWorkspace(workspace: Workspace): void {
    this.workspaces.set(workspace.id, structuredClone(workspace))
  }

  getWorkspace(id: string): Workspace | null {
    return this.workspaces.get(id) ?? null
  }

  deleteEntity(_table: string, id: string): boolean {
    return this.workspaces.delete(id)
  }

  saveSyncRecord(
    id: string,
    workspaceId: string,
    backupPath: string,
    paths: string[],
    createdAt: string,
  ): void {
    this.syncRecords.set(id, { workspaceId, backupPath, paths, createdAt })
  }

  getSyncRecord(id: string) {
    const record = this.syncRecords.get(id)
    return record ? { id, ...record } : null
  }

  listSyncRecords(workspaceId: string) {
    return [...this.syncRecords.entries()].flatMap(([id, record]) =>
      record.workspaceId === workspaceId ? [{ id, ...record }] : [],
    )
  }

  deleteWorkspace(id: string): boolean {
    for (const [syncId, record] of this.syncRecords) {
      if (record.workspaceId === id) this.syncRecords.delete(syncId)
    }
    return this.workspaces.delete(id)
  }

  listOrphanedSyncRecords() {
    return [...this.syncRecords.entries()].flatMap(([id, record]) =>
      this.workspaces.has(record.workspaceId) ? [] : [{ id, ...record }],
    )
  }

  deleteSyncRecord(id: string): boolean {
    return this.syncRecords.delete(id)
  }
}

async function fixture(): Promise<{
  source: string
  storage: string
  database: FakeDatabase
  service: WorkspaceService
  workspace: Workspace
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'agentos-workspace-test-'))
  temporaryRoots.push(root)
  const source = path.join(root, 'source')
  const storage = path.join(root, 'storage')
  await mkdir(source, { recursive: true })
  await writeFile(path.join(source, 'hello.txt'), 'before\n')
  await writeFile(path.join(source, 'nested'), 'source blocker\n')
  await writeFile(path.join(source, '.env'), 'TOKEN=secret\n')
  await writeFile(path.join(source, '.env.local'), 'TOKEN=local-secret\n')
  await writeFile(path.join(source, '.env.example'), 'TOKEN=\n')
  await writeFile(path.join(source, '.npmrc'), '//registry.example/:_authToken=secret\n')
  await writeFile(path.join(source, 'private.pem'), 'secret key\n')
  await mkdir(path.join(source, '.ssh'))
  await writeFile(path.join(source, '.ssh', 'id_rsa'), 'secret key\n')
  const database = new FakeDatabase()
  const service = new WorkspaceService(
    database as unknown as AgentOSDatabase,
    storage,
  )
  const now = new Date().toISOString()
  const workspace: Workspace = {
    id: 'workspace-1',
    name: 'Fixture',
    sourcePath: source,
    sandboxImage: 'node:24-bookworm-slim',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
  }
  await service.save(workspace)
  return { source, storage, database, service, workspace }
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe('WorkspaceService', () => {
  test('syncs only selected changes and can restore the pre-sync backup', async () => {
    const { source, service, workspace } = await fixture()
    const workingFile = path.join(service.getWorkingPath(workspace.id), 'hello.txt')
    await writeFile(workingFile, 'after\n')

    expect(await service.diff(workspace.id)).toMatchObject([
      { path: 'hello.txt', status: 'modified' },
    ])

    const { syncId } = await service.sync(workspace.id, ['hello.txt'])
    expect(await readFile(path.join(source, 'hello.txt'), 'utf8')).toBe('after\n')

    await service.revert(syncId)
    expect(await readFile(path.join(source, 'hello.txt'), 'utf8')).toBe('before\n')
    expect(await service.diff(workspace.id)).toMatchObject([
      { path: 'hello.txt', status: 'modified' },
    ])

    await service.sync(workspace.id, ['hello.txt'])
    expect(await readFile(path.join(source, 'hello.txt'), 'utf8')).toBe('after\n')
  })

  test('refuses to overwrite a source file changed outside AgentOS', async () => {
    const { source, service, workspace } = await fixture()
    await writeFile(path.join(service.getWorkingPath(workspace.id), 'hello.txt'), 'agent\n')
    await writeFile(path.join(source, 'hello.txt'), 'external\n')

    await expect(service.sync(workspace.id, ['hello.txt'])).rejects.toThrow(
      '源目录中的文件已发生变化',
    )
  })

  test('does not copy source secrets into the isolated working tree', async () => {
    const { service, workspace } = await fixture()
    const workingRoot = service.getWorkingPath(workspace.id)
    const baselineRoot = service.getBaselinePath(workspace.id)

    for (const relativePath of [
      '.env',
      '.env.local',
      '.npmrc',
      'private.pem',
      '.ssh/id_rsa',
    ]) {
      await expect(access(path.join(workingRoot, relativePath))).rejects.toThrow()
    }
    expect(await readFile(path.join(workingRoot, '.env.example'), 'utf8')).toBe('TOKEN=\n')

    await writeFile(path.join(workingRoot, '.env'), 'legacy secret\n')
    await writeFile(path.join(baselineRoot, 'private.key'), 'legacy key\n')
    await service.sanitizeWorkingCopy(workspace.id)
    await expect(access(path.join(workingRoot, '.env'))).rejects.toThrow()
    await expect(access(path.join(baselineRoot, 'private.key'))).rejects.toThrow()
  })

  test('rejects changing the source directory of an existing workspace', async () => {
    const { source, service, workspace } = await fixture()
    const otherSource = path.join(path.dirname(source), 'other-source')
    await mkdir(otherSource)

    await expect(
      service.save({ ...workspace, sourcePath: otherSource }),
    ).rejects.toThrow('源目录不能修改')
  })

  test('rolls source and baseline back when a multi-file sync fails', async () => {
    const { source, service, workspace } = await fixture()
    const workingRoot = service.getWorkingPath(workspace.id)
    await writeFile(path.join(workingRoot, 'hello.txt'), 'after\n')
    await unlink(path.join(workingRoot, 'nested'))
    await mkdir(path.join(workingRoot, 'nested'))
    await writeFile(path.join(workingRoot, 'nested', 'file.txt'), 'new\n')

    await expect(
      service.sync(workspace.id, ['hello.txt', 'nested/file.txt']),
    ).rejects.toThrow()
    expect(await readFile(path.join(source, 'hello.txt'), 'utf8')).toBe('before\n')
    expect(
      await readFile(path.join(service.getBaselinePath(workspace.id), 'hello.txt'), 'utf8'),
    ).toBe('before\n')
  })

  test('deletes the working copy, sync backups, and sync records together', async () => {
    const { database, service, workspace } = await fixture()
    await writeFile(
      path.join(service.getWorkingPath(workspace.id), 'hello.txt'),
      'after\n',
    )
    const { syncId } = await service.sync(workspace.id, ['hello.txt'])
    const backupPath = database.getSyncRecord(syncId)?.backupPath
    if (!backupPath) throw new Error('同步备份未创建')

    expect(await service.delete(workspace.id)).toBe(true)
    expect(database.getWorkspace(workspace.id)).toBeNull()
    expect(database.listSyncRecords(workspace.id)).toEqual([])
    await expect(access(service.getWorkingPath(workspace.id))).rejects.toThrow()
    await expect(access(backupPath)).rejects.toThrow()
  })

  test('cleans legacy orphaned sync backups without touching unsafe paths', async () => {
    const { storage, database, service } = await fixture()
    const orphanedAt = new Date().toISOString()
    const safeId = 'orphan-sync'
    const safeBackupPath = path.join(
      storage,
      'workspaces',
      'sync-backups',
      safeId,
    )
    await mkdir(safeBackupPath, { recursive: true })
    database.syncRecords.set(safeId, {
      workspaceId: 'deleted-workspace',
      backupPath: safeBackupPath,
      paths: ['hello.txt'],
      createdAt: orphanedAt,
    })
    database.syncRecords.set('unsafe-sync', {
      workspaceId: 'deleted-workspace',
      backupPath: path.join(storage, 'outside'),
      paths: ['hello.txt'],
      createdAt: orphanedAt,
    })

    expect(await service.cleanupOrphanedSyncBackups()).toBe(1)
    expect(database.getSyncRecord(safeId)).toBeNull()
    expect(database.getSyncRecord('unsafe-sync')).not.toBeNull()
    await expect(access(safeBackupPath)).rejects.toThrow()
  })
})
