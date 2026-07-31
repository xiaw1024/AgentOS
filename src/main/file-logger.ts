import {
  appendFile,
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { LogStatus } from '../shared/contracts'

type LogLevel = 'INFO' | 'WARN' | 'ERROR'

const DEFAULT_MAX_FILE_SIZE_BYTES = 2 * 1_024 * 1_024
const DEFAULT_MAX_FILES = 5
const SENSITIVE_KEY = /api[_-]?key|authorization|password|secret|token/i

function redact(value: string): string {
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(
      /(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
      '$1[REDACTED]',
    )
    .replace(
      /((?:api[_-]?key|authorization|password|secret|token)["']?\s*[:=]\s*["']?)[^,\s"'}]+/gi,
      '$1[REDACTED]',
    )
}

function serialize(value: unknown): string {
  if (value instanceof Error) {
    return redact(value.stack ?? `${value.name}: ${value.message}`)
  }
  if (typeof value === 'string') return redact(value)
  try {
    const json = JSON.stringify(value, (key, nestedValue: unknown) =>
        SENSITIVE_KEY.test(key) ? '[REDACTED]' : nestedValue,
    )
    return redact(json ?? String(value))
  } catch {
    return redact(String(value))
  }
}

export class RotatingFileLogger {
  readonly #directory: string
  readonly #filePath: string
  readonly #maxFileSizeBytes: number
  readonly #maxFiles: number
  #queue: Promise<void> = Promise.resolve()
  #lastError: string | undefined

  constructor(
    userDataPath: string,
    options: {
      maxFileSizeBytes?: number
      maxFiles?: number
    } = {},
  ) {
    this.#directory = path.join(userDataPath, 'logs')
    this.#filePath = path.join(this.#directory, 'agentos.log')
    this.#maxFileSizeBytes =
      options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES
    this.#maxFiles = Math.max(2, options.maxFiles ?? DEFAULT_MAX_FILES)
  }

  log(level: LogLevel, scope: string, values: unknown[]): void {
    const message = values.map(serialize).join(' ').slice(0, 20_000)
    const line = `${new Date().toISOString()} ${level} [${scope}] ${message}\n`
    this.#queue = this.#queue
      .catch(() => undefined)
      .then(() => this.#append(line))
      .then(() => {
        this.#lastError = undefined
      })
      .catch((error) => {
        this.#lastError = error instanceof Error ? error.message : String(error)
      })
  }

  async flush(): Promise<void> {
    await this.#queue
  }

  async getStatus(): Promise<LogStatus> {
    await this.flush()
    try {
      const files = await this.#listFiles()
      const sizes = await Promise.all(
        files.map((fileName) => stat(path.join(this.#directory, fileName))),
      )
      return {
        persistent: !this.#lastError,
        fileCount: files.length,
        sizeBytes: sizes.reduce((total, value) => total + value.size, 0),
        maxFiles: this.#maxFiles,
        maxFileSizeBytes: this.#maxFileSizeBytes,
        ...(this.#lastError ? { lastError: this.#lastError } : {}),
      }
    } catch (error) {
      return {
        persistent: false,
        fileCount: 0,
        sizeBytes: 0,
        maxFiles: this.#maxFiles,
        maxFileSizeBytes: this.#maxFileSizeBytes,
        lastError: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async export(destinationPath: string): Promise<void> {
    await this.flush()
    const files = (await this.#listFiles()).sort((left, right) => {
      const index = (value: string): number => {
        const suffix = value.match(/\.(\d+)$/)?.[1]
        return suffix ? Number.parseInt(suffix, 10) : 0
      }
      return index(right) - index(left)
    })
    const sections = await Promise.all(
      files.map(async (fileName) => {
        const contents = await readFile(
          path.join(this.#directory, fileName),
          'utf8',
        )
        return `===== ${fileName} =====\n${contents}`
      }),
    )
    const temporaryPath = `${destinationPath}.${randomUUID()}.agentos.tmp`
    try {
      await writeFile(temporaryPath, sections.join('\n'), {
        encoding: 'utf8',
        mode: 0o600,
      })
      await copyFile(temporaryPath, destinationPath)
      if (process.platform !== 'win32') await chmod(destinationPath, 0o600)
    } finally {
      await unlink(temporaryPath).catch(() => undefined)
    }
  }

  async #append(line: string): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') await chmod(this.#directory, 0o700)
    let sizeBytes = 0
    try {
      sizeBytes = (await stat(this.#filePath)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (
      sizeBytes > 0 &&
      sizeBytes + Buffer.byteLength(line) > this.#maxFileSizeBytes
    ) {
      await this.#rotate()
    }
    await appendFile(this.#filePath, line, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') await chmod(this.#filePath, 0o600)
  }

  async #rotate(): Promise<void> {
    await unlink(`${this.#filePath}.${this.#maxFiles - 1}`).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    for (let index = this.#maxFiles - 2; index >= 1; index -= 1) {
      await rename(
        `${this.#filePath}.${index}`,
        `${this.#filePath}.${index + 1}`,
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await rename(this.#filePath, `${this.#filePath}.1`)
  }

  async #listFiles(): Promise<string[]> {
    try {
      const entries = await readdir(this.#directory, { withFileTypes: true })
      return entries
        .filter(
          (entry) =>
            entry.isFile() &&
            /^agentos\.log(?:\.\d+)?$/.test(entry.name),
        )
        .map((entry) => entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}

export function installConsoleFileLogging(
  logger: RotatingFileLogger,
): () => void {
  const original = {
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  }
  console.info = (...values: unknown[]) => {
    original.info(...values)
    logger.log('INFO', 'main', values)
  }
  console.warn = (...values: unknown[]) => {
    original.warn(...values)
    logger.log('WARN', 'main', values)
  }
  console.error = (...values: unknown[]) => {
    original.error(...values)
    logger.log('ERROR', 'main', values)
  }
  return () => {
    console.info = original.info
    console.warn = original.warn
    console.error = original.error
  }
}
