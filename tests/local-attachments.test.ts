import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadLocalAttachments } from '../src/main/local-attachments'

const temporaryRoots: string[] = []

async function temporaryFile(
  name: string,
  contents: string | Uint8Array,
): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'agentos-attachment-test-'))
  temporaryRoots.push(root)
  const filePath = path.join(root, name)
  await writeFile(filePath, contents)
  return filePath
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  )
})

describe('local attachments', () => {
  test('loads selected UTF-8 text without exposing its absolute path', async () => {
    const filePath = await temporaryFile('context.md', '# Context\nhello')
    const attachments = await loadLocalAttachments([filePath, filePath])

    expect(attachments).toEqual([
      {
        name: 'context.md',
        content: '# Context\nhello',
        sizeBytes: 15,
      },
    ])
    expect(JSON.stringify(attachments)).not.toContain(path.dirname(filePath))
  })

  test('rejects binary and oversized files', async () => {
    const binaryPath = await temporaryFile(
      'binary.dat',
      new Uint8Array([0, 1, 2, 3]),
    )
    const largePath = await temporaryFile(
      'large.txt',
      'a'.repeat(64 * 1_024 + 1),
    )

    await expect(loadLocalAttachments([binaryPath])).rejects.toThrow('二进制')
    await expect(loadLocalAttachments([largePath])).rejects.toThrow('64 KB')
  })
})
