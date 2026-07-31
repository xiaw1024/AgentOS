import { afterEach, describe, expect, test } from 'bun:test'
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RotatingFileLogger } from '../src/main/file-logger'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  )
})

describe('RotatingFileLogger', () => {
  test('redacts secrets, rotates bounded files, and exports a support log', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'agentos-logger-test-'))
    temporaryRoots.push(root)
    const logger = new RotatingFileLogger(root, {
      maxFileSizeBytes: 220,
      maxFiles: 3,
    })

    for (let index = 0; index < 12; index += 1) {
      logger.log('INFO', 'rotation', [`message-${index}-${'x'.repeat(48)}`])
    }
    logger.log('ERROR', 'test', [
      'Authorization: Bearer very-sensitive-token',
      { apiKey: 'sk-super-secret-value', safe: 'visible' },
    ])
    await logger.flush()

    const status = await logger.getStatus()
    expect(status.persistent).toBe(true)
    expect(status.fileCount).toBeGreaterThan(1)
    expect(status.fileCount).toBeLessThanOrEqual(3)

    const logDirectory = path.join(root, 'logs')
    const contents = (
      await Promise.all(
        (await readdir(logDirectory)).map((fileName) =>
          readFile(path.join(logDirectory, fileName), 'utf8'),
        ),
      )
    ).join('\n')
    expect(contents).not.toContain('very-sensitive-token')
    expect(contents).not.toContain('sk-super-secret-value')
    expect(contents).toContain('[REDACTED]')

    const exportPath = path.join(root, 'support.txt')
    await logger.export(exportPath)
    const exported = await readFile(exportPath, 'utf8')
    expect(exported).toContain('===== agentos.log')
    expect(exported).not.toContain('very-sensitive-token')
  })
})
