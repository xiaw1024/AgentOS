import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { safeStorage } from 'electron'
import type { SecretOperation } from '@shared/contracts'

interface PersistedVault {
  version: 1
  secrets: Record<string, string>
}

const EMPTY_VAULT: PersistedVault = {
  version: 1,
  secrets: {},
}

export class SecretVault {
  readonly #vaultPath: string
  readonly #sessionSecrets = new Map<string, string>()
  #persisted: PersistedVault = structuredClone(EMPTY_VAULT)
  #initialized = false
  #initializing: Promise<void> | undefined
  #writeQueue: Promise<void> = Promise.resolve()

  constructor(userDataPath: string) {
    this.#vaultPath = path.join(userDataPath, 'secrets.json')
  }

  get backend(): string {
    if (!safeStorage.isEncryptionAvailable()) return 'session-memory'
    return safeStorage.getSelectedStorageBackend()
  }

  get persistent(): boolean {
    return safeStorage.isEncryptionAvailable() && this.backend !== 'basic_text'
  }

  get available(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  initialize(): Promise<void> {
    if (this.#initialized) return Promise.resolve()
    this.#initializing ??= this.#initializeNow().finally(() => {
      this.#initializing = undefined
    })
    return this.#initializing
  }

  async #initializeNow(): Promise<void> {
    if (!this.persistent) {
      this.#initialized = true
      return
    }
    try {
      const contents = await readFile(this.#vaultPath, 'utf8')
      const parsed = JSON.parse(contents) as PersistedVault
      if (parsed.version === 1 && parsed.secrets && typeof parsed.secrets === 'object') {
        this.#persisted = parsed
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.#initialized = true
  }

  async invoke(operation: SecretOperation): Promise<unknown> {
    await this.initialize()

    switch (operation.type) {
      case 'secret.status':
        return {
          available: this.available,
          persistent: this.persistent,
          backend: this.backend,
        }
      case 'secret.save': {
        const secretRef = operation.previousRef ?? randomUUID()
        await this.save(secretRef, operation.value)
        return { secretRef, persistent: this.persistent }
      }
      case 'secret.delete':
        await this.delete(operation.secretRef)
        return { deleted: true }
    }
  }

  async get(secretRef: string): Promise<string | null> {
    await this.initialize()
    const sessionValue = this.#sessionSecrets.get(secretRef)
    if (sessionValue !== undefined) return sessionValue
    if (!this.persistent) return null

    const encrypted = this.#persisted.secrets[secretRef]
    if (!encrypted) return null
    try {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
    } catch {
      return null
    }
  }

  async save(secretRef: string, value: string): Promise<void> {
    await this.initialize()
    if (!this.persistent) {
      this.#sessionSecrets.set(secretRef, value)
      return
    }

    const encrypted = safeStorage.encryptString(value).toString('base64')
    await this.#mutate((vault) => {
      vault.secrets[secretRef] = encrypted
    })
  }

  async delete(secretRef: string): Promise<void> {
    await this.initialize()
    this.#sessionSecrets.delete(secretRef)
    if (!this.persistent || !this.#persisted.secrets[secretRef]) return
    await this.#mutate((vault) => {
      delete vault.secrets[secretRef]
    })
  }

  async listRefs(): Promise<string[]> {
    await this.initialize()
    return [
      ...new Set([
        ...this.#sessionSecrets.keys(),
        ...(this.persistent ? Object.keys(this.#persisted.secrets) : []),
      ]),
    ].sort()
  }

  #mutate(mutation: (vault: PersistedVault) => void): Promise<void> {
    const operation = this.#writeQueue.then(async () => {
      const next = structuredClone(this.#persisted)
      mutation(next)
      await this.#writeNow(next)
      this.#persisted = next
    })
    this.#writeQueue = operation.catch(() => undefined)
    return operation
  }

  async #writeNow(vault: PersistedVault): Promise<void> {
    await mkdir(path.dirname(this.#vaultPath), { recursive: true })
    const temporaryPath = `${this.#vaultPath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, JSON.stringify(vault), {
        encoding: 'utf8',
        mode: 0o600,
      })
      await rename(temporaryPath, this.#vaultPath)
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined)
      throw error
    }
  }
}
