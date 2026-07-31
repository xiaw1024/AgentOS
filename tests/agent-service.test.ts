import { describe, expect, test } from 'bun:test'
import type {
  AgentDefinition,
  Conversation,
  Message,
  ProviderProfile,
  Run,
} from '../src/shared/contracts'
import { AgentService } from '../src/runtime/agent-service'
import type { AgentOSDatabase } from '../src/runtime/database'
import type { WorkspaceService } from '../src/runtime/workspace-service'

const now = new Date().toISOString()

class FakeDatabase {
  readonly runs: Run[] = []
  readonly messages: Message[] = []
  readonly providers = new Map<string, ProviderProfile>()
  readonly agents = new Map<string, AgentDefinition>()
  conversation: Conversation
  maxConcurrentRuns = 2

  constructor(conversation: Conversation) {
    this.conversation = conversation
  }

  getConversation(id: string): Conversation | null {
    return id === this.conversation.id ? this.conversation : null
  }

  getSettings() {
    return { maxConcurrentRuns: this.maxConcurrentRuns }
  }

  getAgent(id: string): AgentDefinition | null {
    return this.agents.get(id) ?? null
  }

  getProvider(id: string): ProviderProfile | null {
    return this.providers.get(id) ?? null
  }

  saveRun(run: Run): void {
    this.runs.push(run)
  }

  saveMessage(message: Message): void {
    this.messages.push(message)
  }
}

function provider(
  id: string,
  name: string,
  secretRef?: string,
): ProviderProfile {
  return {
    id,
    name,
    kind: 'openai-compatible',
    apiMode: 'chat_completions',
    baseUrl: 'https://example.com/v1',
    ...(secretRef ? { secretRef } : {}),
    defaultModel: `${id}-model`,
    capabilities: {
      responses: false,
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

function agent(): AgentDefinition {
  return {
    id: 'assistant-default',
    name: '通用助手',
    description: '',
    instructions: '测试',
    providerId: 'openai-default',
    model: 'openai-model',
    modelSettings: {},
    hostedTools: [],
    mcpServerIds: [],
    skillIds: [],
    maxTurns: 20,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
}

describe('AgentService conversation Provider preflight', () => {
  test('uses the conversation override and creates no run when its key is unavailable', async () => {
    const conversation: Conversation = {
      id: 'conversation-1',
      title: 'DeepSeek 会话',
      targetType: 'agent',
      targetId: 'assistant-default',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      archived: false,
      createdAt: now,
      updatedAt: now,
    }
    const database = new FakeDatabase(conversation)
    database.agents.set('assistant-default', agent())
    database.providers.set('openai-default', provider('openai-default', 'OpenAI'))
    database.providers.set('deepseek', provider('deepseek', 'DeepSeek', 'deepseek-secret'))
    const service = new AgentService({
      database: database as unknown as AgentOSDatabase,
      workspaceService: {} as WorkspaceService,
      resolveSecret: async () => null,
      emit: () => undefined,
      notify: () => undefined,
      userDataPath: '/tmp/agentos-test',
      runtimeVersion: 'test',
    })

    await expect(
      service.startConversationRun(conversation.id, '你好'),
    ).rejects.toThrow('DeepSeek 的 API Key 不可用，请重新保存')
    expect(database.runs).toHaveLength(0)
    expect(database.messages).toHaveLength(0)
  })

  test('reserves concurrency before asynchronous workflow preparation completes', async () => {
    const conversation: Conversation = {
      id: 'conversation-1',
      title: '并发会话',
      targetType: 'agent',
      targetId: 'assistant-default',
      archived: false,
      createdAt: now,
      updatedAt: now,
    }
    const database = new FakeDatabase(conversation)
    database.maxConcurrentRuns = 1
    database.agents.set('assistant-default', agent())
    database.providers.set(
      'openai-default',
      provider('openai-default', 'OpenAI', 'openai-secret'),
    )
    let resolveSecret!: (value: string | null) => void
    const secretGate = new Promise<string | null>((resolve) => {
      resolveSecret = resolve
    })
    const service = new AgentService({
      database: database as unknown as AgentOSDatabase,
      workspaceService: {} as WorkspaceService,
      resolveSecret: async () => secretGate,
      emit: () => undefined,
      notify: () => undefined,
      userDataPath: '/tmp/agentos-test',
      runtimeVersion: 'test',
    })

    const firstRun = service.startConversationRun(conversation.id, '第一个')
    await Promise.resolve()
    await expect(
      service.startConversationRun(conversation.id, '第二个'),
    ).rejects.toThrow('已达到最大并发运行数')

    resolveSecret(null)
    await expect(firstRun).rejects.toThrow('API Key 不可用')
    expect(database.runs).toHaveLength(0)
  })

  test('rejects a Skill-enabled Agent before creating a run without a workspace', async () => {
    const conversation: Conversation = {
      id: 'conversation-1',
      title: 'Skills 会话',
      targetType: 'agent',
      targetId: 'assistant-default',
      archived: false,
      createdAt: now,
      updatedAt: now,
    }
    const database = new FakeDatabase(conversation)
    const definition = agent()
    definition.skillIds = ['bun']
    database.agents.set(definition.id, definition)
    database.providers.set(
      'openai-default',
      provider('openai-default', 'OpenAI', 'openai-secret'),
    )
    const service = new AgentService({
      database: database as unknown as AgentOSDatabase,
      workspaceService: {} as WorkspaceService,
      resolveSecret: async () => 'secret',
      emit: () => undefined,
      notify: () => undefined,
      userDataPath: '/tmp/agentos-test',
      runtimeVersion: 'test',
    })

    await expect(
      service.startConversationRun(conversation.id, '使用 Skill'),
    ).rejects.toThrow('运行时必须选择工作区')
    expect(database.runs).toHaveLength(0)
    expect(database.messages).toHaveLength(0)
  })
})
