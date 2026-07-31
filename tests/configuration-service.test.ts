import { describe, expect, mock, spyOn, test } from 'bun:test'
import * as contracts from '../src/shared/contracts'
import type {
  BootstrapData,
  McpServerConfig,
  ProviderProfile,
  RuntimeRequest,
} from '../src/shared/contracts'
import type { RuntimeHost } from '../src/main/runtime-host'
import type { SecretVault } from '../src/main/secret-vault'

mock.module('@shared/contracts', () => contracts)
const { ConfigurationService } = await import('../src/main/configuration-service')

const now = new Date().toISOString()

function provider(secretRef?: string): ProviderProfile {
  return {
    id: 'provider-1',
    name: '内部模型服务',
    kind: 'openai-compatible',
    apiMode: 'responses',
    baseUrl: 'https://models.example.com/v1',
    ...(secretRef ? { secretRef } : {}),
    defaultModel: 'internal-model',
    capabilities: {
      responses: true,
      streaming: true,
      hostedTools: false,
      hostedMcp: false,
      tracing: false,
      websocket: false,
    },
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
}

function mcpServer(
  environmentSecretRef?: string,
  headersSecretRef?: string,
): McpServerConfig {
  return {
    id: 'mcp-1',
    name: '内部 MCP',
    transport: 'streamable_http',
    args: [],
    url: 'https://mcp.example.com',
    ...(environmentSecretRef ? { environmentSecretRef } : {}),
    ...(headersSecretRef ? { headersSecretRef } : {}),
    allowedTools: [],
    blockedTools: [],
    requireApproval: true,
    platform: 'any',
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
}

class FakeRuntime {
  readonly bootstrap: BootstrapData = {
    providers: [],
    agents: [],
    skills: [],
    teams: [],
    conversations: [],
    workspaces: [],
    mcpServers: [],
    tasks: [],
    pendingApprovals: [],
    settings: {
      tracingEnabled: false,
      traceSensitiveData: false,
      maxConcurrentRuns: 2,
      closeToTray: true,
      theme: 'system',
    },
  }
  nextSaveError: Error | null = null

  async invoke(request: RuntimeRequest): Promise<unknown> {
    if (request.type === 'bootstrap.get') return structuredClone(this.bootstrap)
    if (request.type === 'provider.save') {
      this.#throwNextSaveError()
      this.bootstrap.providers = [
        ...this.bootstrap.providers.filter(
          (provider) => provider.id !== request.provider.id,
        ),
        structuredClone(request.provider),
      ]
      return request.provider
    }
    if (request.type === 'provider.delete') {
      const before = this.bootstrap.providers.length
      this.bootstrap.providers = this.bootstrap.providers.filter(
        (provider) => provider.id !== request.id,
      )
      return { deleted: before !== this.bootstrap.providers.length }
    }
    if (request.type === 'mcp.save') {
      this.#throwNextSaveError()
      this.bootstrap.mcpServers = [
        ...this.bootstrap.mcpServers.filter(
          (server) => server.id !== request.server.id,
        ),
        structuredClone(request.server),
      ]
      return request.server
    }
    if (request.type === 'mcp.delete') {
      const before = this.bootstrap.mcpServers.length
      this.bootstrap.mcpServers = this.bootstrap.mcpServers.filter(
        (server) => server.id !== request.id,
      )
      return { deleted: before !== this.bootstrap.mcpServers.length }
    }
    throw new Error(`未实现的测试请求：${request.type}`)
  }

  #throwNextSaveError(): void {
    const error = this.nextSaveError
    this.nextSaveError = null
    if (error) throw error
  }
}

class FakeVault {
  readonly values = new Map<string, string>()

  async save(secretRef: string, value: string): Promise<void> {
    this.values.set(secretRef, value)
  }

  async delete(secretRef: string): Promise<void> {
    this.values.delete(secretRef)
  }

  async listRefs(): Promise<string[]> {
    return [...this.values.keys()]
  }
}

function serviceFixture(
  protectedSecretRefs: () => Promise<{
    refs: Iterable<string>
    complete: boolean
  }> = async () => ({ refs: [], complete: true }),
) {
  const runtime = new FakeRuntime()
  const vault = new FakeVault()
  const service = new ConfigurationService(
    runtime as unknown as RuntimeHost,
    vault as unknown as SecretVault,
    protectedSecretRefs,
  )
  return { runtime, service, vault }
}

describe('ConfigurationService secret lifecycle', () => {
  test('replaces a Provider key and removes old and orphaned secrets', async () => {
    const { runtime, service, vault } = serviceFixture()
    runtime.bootstrap.providers = [provider('old-secret')]
    vault.values.set('old-secret', 'old-key')
    vault.values.set('legacy-orphan', 'unused')

    const result = await service.saveProvider({
      provider: provider('forged-ref'),
      secret: ' new-key ',
    })

    expect(result.value.secretRef).toBeTruthy()
    expect(result.value.secretRef).not.toBe('old-secret')
    expect(vault.values).toEqual(
      new Map([[result.value.secretRef!, 'new-key']]),
    )
    expect(result.secretCleanup).toEqual({
      deleted: 2,
      failed: 0,
      deferred: false,
    })
  })

  test('rolls back a new key after a definitive save rejection', async () => {
    const { runtime, service, vault } = serviceFixture()
    runtime.nextSaveError = Object.assign(new Error('Provider 配置无效'), {
      code: 'Error',
    })

    await expect(
      service.saveProvider({
        provider: provider(),
        secret: 'new-key',
      }),
    ).rejects.toThrow('Provider 配置无效')

    expect(vault.values.size).toBe(0)
    expect(runtime.bootstrap.providers).toHaveLength(0)
  })

  test('keeps a new key when the Runtime save outcome is unknown', async () => {
    const { runtime, service, vault } = serviceFixture()
    runtime.nextSaveError = Object.assign(new Error('请求超时'), {
      code: 'RUNTIME_REQUEST_TIMEOUT',
    })

    await expect(
      service.saveProvider({
        provider: provider(),
        secret: 'new-key',
      }),
    ).rejects.toThrow('请求超时')

    expect(vault.values.size).toBe(1)
  })

  test('validates MCP secret JSON and cleans secrets after deletion', async () => {
    const { runtime, service, vault } = serviceFixture()

    await expect(
      service.saveMcp({
        server: mcpServer(),
        environmentSecret: '{"TOKEN":123}',
      }),
    ).rejects.toThrow('所有值必须是字符串')
    expect(vault.values.size).toBe(0)

    const saved = await service.saveMcp({
      server: mcpServer(),
      environmentSecret: '{"TOKEN":"secret"}',
      headersSecret: '{"Authorization":"Bearer secret"}',
    })
    expect(saved.value.environmentSecretRef).toBeTruthy()
    expect(saved.value.headersSecretRef).toBeTruthy()
    expect(vault.values.size).toBe(2)

    const deleted = await service.deleteMcp(saved.value.id)
    expect(deleted.deleted).toBe(true)
    expect(deleted.secretCleanup.deleted).toBe(2)
    expect(vault.values.size).toBe(0)
  })

  test('preserves secrets referenced by retained database backups', async () => {
    const { runtime, service, vault } = serviceFixture(async () => ({
      refs: ['rollback-secret'],
      complete: true,
    }))
    runtime.bootstrap.providers = [provider('current-secret')]
    vault.values.set('current-secret', 'current-key')
    vault.values.set('rollback-secret', 'rollback-key')
    vault.values.set('orphan-secret', 'orphan-key')

    const cleanup = await service.cleanupUnreferencedSecrets()

    expect(cleanup).toEqual({
      deleted: 1,
      failed: 0,
      deferred: false,
    })
    expect(vault.values).toEqual(
      new Map([
        ['current-secret', 'current-key'],
        ['rollback-secret', 'rollback-key'],
      ]),
    )
  })

  test('defers cleanup when a retained backup cannot be scanned', async () => {
    const { service, vault } = serviceFixture(async () => ({
      refs: [],
      complete: false,
    }))
    vault.values.set('possibly-referenced', 'keep-me')

    const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await service.cleanupUnreferencedSecrets()).toEqual({
        deleted: 0,
        failed: 0,
        deferred: true,
      })
    } finally {
      errorSpy.mockRestore()
    }
    expect(vault.values.has('possibly-referenced')).toBe(true)
  })
})
