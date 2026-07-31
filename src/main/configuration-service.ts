import { randomUUID } from 'node:crypto'
import {
  bootstrapDataSchema,
  mcpConfigurationResultSchema,
  mcpConfigurationSaveSchema,
  mcpServerConfigSchema,
  providerConfigurationResultSchema,
  providerConfigurationSaveSchema,
  providerProfileSchema,
  type McpConfigurationResult,
  type McpConfigurationSave,
  type ProviderConfigurationResult,
  type ProviderConfigurationSave,
  type RuntimeRequest,
  type SecretCleanupSummary,
} from '@shared/contracts'
import type { RuntimeHost } from './runtime-host'
import type { SecretVault } from './secret-vault'

interface RuntimeInvoker {
  invoke(request: RuntimeRequest): Promise<unknown>
}

interface SecretStore {
  save(secretRef: string, value: string): Promise<void>
  delete(secretRef: string): Promise<void>
  listRefs(): Promise<string[]>
}

interface ProtectedSecretRefScan {
  refs: Iterable<string>
  complete: boolean
}

type ProtectedSecretRefSource = () => Promise<ProtectedSecretRefScan>

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function hasUncertainRuntimeOutcome(error: unknown): boolean {
  return errorCode(error)?.startsWith('RUNTIME_') ?? false
}

function normalizeJsonSecret(value: string, label: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`${label}必须是有效 JSON 对象`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label}必须是 JSON 对象`)
  }
  if (Object.values(parsed).some((item) => typeof item !== 'string')) {
    throw new Error(`${label}中的所有值必须是字符串`)
  }
  return JSON.stringify(parsed)
}

export class ConfigurationService {
  readonly #runtime: RuntimeInvoker
  readonly #vault: SecretStore
  readonly #protectedSecretRefs: ProtectedSecretRefSource
  #queue: Promise<void> = Promise.resolve()

  constructor(
    runtime: RuntimeHost,
    vault: SecretVault,
    protectedSecretRefs?: ProtectedSecretRefSource,
  )
  constructor(
    runtime: RuntimeInvoker,
    vault: SecretStore,
    protectedSecretRefs?: ProtectedSecretRefSource,
  )
  constructor(
    runtime: RuntimeInvoker,
    vault: SecretStore,
    protectedSecretRefs: ProtectedSecretRefSource = async () => ({
      refs: [],
      complete: true,
    }),
  ) {
    this.#runtime = runtime
    this.#vault = vault
    this.#protectedSecretRefs = protectedSecretRefs
  }

  saveProvider(input: ProviderConfigurationSave): Promise<ProviderConfigurationResult> {
    return this.#enqueue(async () => {
      const parsed = providerConfigurationSaveSchema.parse(input)
      const bootstrap = bootstrapDataSchema.parse(
        await this.#runtime.invoke({ type: 'bootstrap.get' }),
      )
      const existing = bootstrap.providers.find(
        (provider) => provider.id === parsed.provider.id,
      )
      const provider = providerProfileSchema.parse({
        ...parsed.provider,
        ...(existing?.secretRef ? { secretRef: existing.secretRef } : {}),
      })
      if (!existing?.secretRef) delete provider.secretRef

      const newRefs: string[] = []
      if (parsed.secret !== undefined) {
        const secret = parsed.secret.trim()
        if (!secret) throw new Error('API Key 不能为空')
        const secretRef = randomUUID()
        await this.#vault.save(secretRef, secret)
        newRefs.push(secretRef)
        provider.secretRef = secretRef
      }

      try {
        const saved = providerProfileSchema.parse(
          await this.#runtime.invoke({ type: 'provider.save', provider }),
        )
        return providerConfigurationResultSchema.parse({
          value: saved,
          secretCleanup: await this.#cleanupUnreferencedSecrets(),
        })
      } catch (error) {
        if (!hasUncertainRuntimeOutcome(error)) {
          await this.#deleteRefsBestEffort(newRefs)
        }
        throw error
      }
    })
  }

  deleteProvider(
    id: string,
  ): Promise<{ deleted: boolean; secretCleanup: SecretCleanupSummary }> {
    return this.#enqueue(async () => {
      const result = (await this.#runtime.invoke({
        type: 'provider.delete',
        id,
      })) as { deleted?: unknown }
      return {
        deleted: result.deleted === true,
        secretCleanup: await this.#cleanupUnreferencedSecrets(),
      }
    })
  }

  saveMcp(input: McpConfigurationSave): Promise<McpConfigurationResult> {
    return this.#enqueue(async () => {
      const parsed = mcpConfigurationSaveSchema.parse(input)
      const bootstrap = bootstrapDataSchema.parse(
        await this.#runtime.invoke({ type: 'bootstrap.get' }),
      )
      const existing = bootstrap.mcpServers.find(
        (server) => server.id === parsed.server.id,
      )
      const server = mcpServerConfigSchema.parse({
        ...parsed.server,
        ...(existing?.environmentSecretRef
          ? { environmentSecretRef: existing.environmentSecretRef }
          : {}),
        ...(existing?.headersSecretRef
          ? { headersSecretRef: existing.headersSecretRef }
          : {}),
      })
      if (!existing?.environmentSecretRef) delete server.environmentSecretRef
      if (!existing?.headersSecretRef) delete server.headersSecretRef

      const newRefs: string[] = []
      try {
        if (parsed.environmentSecret !== undefined) {
          const secretRef = randomUUID()
          await this.#vault.save(
            secretRef,
            normalizeJsonSecret(parsed.environmentSecret, '环境变量密钥'),
          )
          newRefs.push(secretRef)
          server.environmentSecretRef = secretRef
        }
        if (parsed.headersSecret !== undefined) {
          const secretRef = randomUUID()
          await this.#vault.save(
            secretRef,
            normalizeJsonSecret(parsed.headersSecret, '请求头密钥'),
          )
          newRefs.push(secretRef)
          server.headersSecretRef = secretRef
        }

        const saved = mcpServerConfigSchema.parse(
          await this.#runtime.invoke({ type: 'mcp.save', server }),
        )
        return mcpConfigurationResultSchema.parse({
          value: saved,
          secretCleanup: await this.#cleanupUnreferencedSecrets(),
        })
      } catch (error) {
        if (!hasUncertainRuntimeOutcome(error)) {
          await this.#deleteRefsBestEffort(newRefs)
        }
        throw error
      }
    })
  }

  deleteMcp(
    id: string,
  ): Promise<{ deleted: boolean; secretCleanup: SecretCleanupSummary }> {
    return this.#enqueue(async () => {
      const result = (await this.#runtime.invoke({
        type: 'mcp.delete',
        id,
      })) as { deleted?: unknown }
      return {
        deleted: result.deleted === true,
        secretCleanup: await this.#cleanupUnreferencedSecrets(),
      }
    })
  }

  cleanupUnreferencedSecrets(): Promise<SecretCleanupSummary> {
    return this.#enqueue(() => this.#cleanupUnreferencedSecrets())
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#queue.then(operation, operation)
    this.#queue = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  async #cleanupUnreferencedSecrets(): Promise<SecretCleanupSummary> {
    let bootstrap: ReturnType<typeof bootstrapDataSchema.parse>
    try {
      bootstrap = bootstrapDataSchema.parse(
        await this.#runtime.invoke({ type: 'bootstrap.get' }),
      )
    } catch (error) {
      console.error('[secrets] 无法读取配置引用，密钥清理已延后：', error)
      return { deleted: 0, failed: 0, deferred: true }
    }

    const referenced = new Set<string>()
    for (const provider of bootstrap.providers) {
      if (provider.secretRef) referenced.add(provider.secretRef)
    }
    for (const server of bootstrap.mcpServers) {
      if (server.environmentSecretRef) referenced.add(server.environmentSecretRef)
      if (server.headersSecretRef) referenced.add(server.headersSecretRef)
    }

    let protectedRefs: ProtectedSecretRefScan
    try {
      protectedRefs = await this.#protectedSecretRefs()
    } catch (error) {
      console.error('[secrets] 无法读取备份密钥引用，密钥清理已延后：', error)
      return { deleted: 0, failed: 0, deferred: true }
    }
    if (!protectedRefs.complete) {
      console.error('[secrets] 存在无法读取的数据库备份，密钥清理已延后')
      return { deleted: 0, failed: 0, deferred: true }
    }
    for (const secretRef of protectedRefs.refs) referenced.add(secretRef)

    let deleted = 0
    let failed = 0
    for (const secretRef of await this.#vault.listRefs()) {
      if (referenced.has(secretRef)) continue
      try {
        await this.#vault.delete(secretRef)
        deleted += 1
      } catch (error) {
        failed += 1
        console.error('[secrets] 删除无引用密钥失败：', error)
      }
    }
    return { deleted, failed, deferred: false }
  }

  async #deleteRefsBestEffort(secretRefs: string[]): Promise<void> {
    for (const secretRef of secretRefs) {
      try {
        await this.#vault.delete(secretRef)
      } catch (error) {
        console.error('[secrets] 回滚新密钥失败：', error)
      }
    }
  }
}
