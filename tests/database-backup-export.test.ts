import { afterEach, describe, expect, test } from 'bun:test'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { exportDatabaseBackupFile } from '../src/main/database-backup-export'

const temporaryRoots: string[] = []

async function fixture(): Promise<{
  root: string
  userDataPath: string
  fileName: string
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'agentos-backup-export-test-'))
  temporaryRoots.push(root)
  const userDataPath = path.join(root, 'user-data')
  const fileName = 'agentos-2026-07-31T12-00-00.000Z-manual-abcd1234.db'
  const backupDirectory = path.join(userDataPath, 'backups', 'database')
  await mkdir(backupDirectory, { recursive: true })
  await writeFile(path.join(backupDirectory, fileName), 'sqlite-backup')
  return { root, userDataPath, fileName }
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  )
})

describe('database backup export', () => {
  test('copies only an internal regular backup and removes temporary files', async () => {
    const { root, userDataPath, fileName } = await fixture()
    const destination = path.join(root, 'exported.db')

    await exportDatabaseBackupFile(userDataPath, fileName, destination)

    expect(await readFile(destination, 'utf8')).toBe('sqlite-backup')
    expect((await readdir(root)).sort()).toEqual(['exported.db', 'user-data'])
  })

  test('rejects traversal and symbolic-link backup sources', async () => {
    const { root, userDataPath } = await fixture()
    await expect(
      exportDatabaseBackupFile(userDataPath, '../outside.db', path.join(root, 'x.db')),
    ).rejects.toThrow()

    const source = path.join(root, 'outside.db')
    const linkedName = 'agentos-linked.db'
    await writeFile(source, 'outside')
    await symlink(
      source,
      path.join(userDataPath, 'backups', 'database', linkedName),
    )
    await expect(
      exportDatabaseBackupFile(
        userDataPath,
        linkedName,
        path.join(root, 'linked-export.db'),
      ),
    ).rejects.toThrow('普通文件')
    await expect(access(path.join(root, 'linked-export.db'))).rejects.toThrow()
  })
})
