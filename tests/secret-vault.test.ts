import { afterEach, describe, expect, mock, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

mock.module('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('SecretVault 测试不应启动 Runtime')
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test-keychain',
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}))

const { SecretVault } = await import('../src/main/secret-vault')
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe('SecretVault', () => {
  test('serializes concurrent initialization and writes without losing secrets', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'agentos-secret-vault-test-'))
    temporaryRoots.push(root)
    await writeFile(
      path.join(root, 'secrets.json'),
      JSON.stringify({
        version: 1,
        secrets: { existing: Buffer.from('old-secret').toString('base64') },
      }),
    )
    const vault = new SecretVault(root)

    await Promise.all([
      vault.save('first', 'first-secret'),
      vault.save('second', 'second-secret'),
    ])

    expect(await vault.get('existing')).toBe('old-secret')
    expect(await vault.get('first')).toBe('first-secret')
    expect(await vault.get('second')).toBe('second-secret')
    expect(await vault.listRefs()).toEqual(['existing', 'first', 'second'])
    await vault.delete('first')
    expect(await vault.get('first')).toBeNull()
    const persisted = JSON.parse(
      await readFile(path.join(root, 'secrets.json'), 'utf8'),
    ) as { secrets: Record<string, string> }
    expect(Object.keys(persisted.secrets).sort()).toEqual(['existing', 'second'])
  })
})
