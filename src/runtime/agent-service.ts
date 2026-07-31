import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  Agent,
  codeInterpreterTool,
  getAllMcpTools,
  hostedMcpTool,
  imageGenerationTool,
  MCPServerStdio,
  MCPServerStreamableHttp,
  OpenAIProvider,
  RunState,
  Runner,
  webSearchTool,
  type MCPServer,
  type Model,
  type ModelSettings,
  type RunToolApprovalItem,
  type StreamedRunResult,
  type Tool,
} from '@openai/agents'
import {
  DockerSandboxClient,
  type DockerSandboxSession,
} from '@openai/agents/sandbox/local'
import {
  filesystem,
  localDir,
  Manifest,
  SandboxAgent,
  shell,
  type SandboxPathGrantInit,
} from '@openai/agents/sandbox'
import {
  type AgentDefinition,
  type ApprovalRequest,
  type McpServerConfig,
  type Message,
  type ProviderProfile,
  type Run,
  type RuntimeEvent,
  type TeamDefinition,
} from '@shared/contracts'
import type { AgentOSDatabase } from './database'
import { SkillService } from './skill-service'
import type { WorkspaceService } from './workspace-service'

type SecretResolver = (secretRef: string) => Promise<string | null>
type EventEmitter = (event: RuntimeEvent) => void
type NotificationEmitter = (title: string, body: string) => void

interface BuiltWorkflow {
  root: Agent<any, any>
  maxTurns: number
  providers: OpenAIProvider[]
  mcpServers: MCPServer[]
  dockerClient?: DockerSandboxClient
  dockerSession?: DockerSandboxSession
  sandboxRepoPath?: string
  tracingApiKey?: string
}

interface ActiveExecution {
  abortController: AbortController
  workflow: BuiltWorkflow
  state?: RunState<any, Agent<any, any>>
  interruptions: RunToolApprovalItem[]
}

function timestamp(): string {
  return new Date().toISOString()
}

function jsonRecord(value: unknown): Record<string, unknown> {
  const parsed = JSON.parse(JSON.stringify(value)) as unknown
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>
  }
  return { value: parsed }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const ABANDONED_RUN_STATUSES = new Set<Run['status']>(['queued', 'running'])
const ABANDONED_RUN_REASON = '上次运行因 AgentOS Runtime 退出而中断'
const SHUTDOWN_RUN_REASON = '运行因 AgentOS 正常退出而中断'

function toolRisk(toolName: string): ApprovalRequest['risk'] {
  const normalized = toolName.toLowerCase()
  if (normalized.includes('exec') || normalized.includes('shell') || normalized.includes('stdin')) {
    return 'shell'
  }
  if (
    normalized.includes('apply_patch') ||
    normalized.includes('write') ||
    normalized.includes('delete') ||
    normalized.includes('move')
  ) {
    return 'write'
  }
  return 'external'
}

function toolArguments(item: RunToolApprovalItem): Record<string, unknown> {
  if (!item.arguments) return {}
  try {
    return jsonRecord(JSON.parse(item.arguments))
  } catch {
    return { raw: item.arguments }
  }
}

function runCommand(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(stderr.trim() || `${command} 退出码：${code ?? 'unknown'}`))
    })
  })
}

function childProcessEnvironment(): Record<string, string> {
  const allowedKeys = [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'HOME',
    'SHELL',
    'LANG',
    'LC_ALL',
  ]
  return Object.fromEntries(
    allowedKeys.flatMap((key) => {
      const value = process.env[key]
      return value === undefined ? [] : [[key, value]]
    }),
  )
}

export class AgentService {
  readonly #database: AgentOSDatabase
  readonly #workspaceService: WorkspaceService
  readonly #resolveSecret: SecretResolver
  readonly #emitToHost: EventEmitter
  readonly #notify: NotificationEmitter
  readonly #skillService: SkillService
  readonly #active = new Map<string, ActiveExecution>()
  readonly #reservations = new Map<string, AbortController>()
  readonly #eventSequences = new Map<string, number>()
  readonly #userDataPath: string
  readonly #runtimeVersion: string

  constructor(options: {
    database: AgentOSDatabase
    workspaceService: WorkspaceService
    resolveSecret: SecretResolver
    emit: EventEmitter
    notify: NotificationEmitter
    skillService?: SkillService
    userDataPath: string
    runtimeVersion: string
  }) {
    this.#database = options.database
    this.#workspaceService = options.workspaceService
    this.#resolveSecret = options.resolveSecret
    this.#emitToHost = options.emit
    this.#notify = options.notify
    this.#skillService = options.skillService ?? new SkillService()
    this.#userDataPath = options.userDataPath
    this.#runtimeVersion = options.runtimeVersion
  }

  async testProvider(providerId: string): Promise<{ ok: true; models: string[] }> {
    const provider = this.#requiredProvider(providerId)
    const apiKey = await this.#providerKey(provider)
    const baseUrl = (provider.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '')
    const response = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      const body = await response.text()
      throw new Error(`连接失败（HTTP ${response.status}）：${body.slice(0, 500)}`)
    }
    const body = (await response.json()) as { data?: Array<{ id?: string }> }
    return {
      ok: true,
      models: (body.data ?? []).flatMap((item) => (item.id ? [item.id] : [])).slice(0, 50),
    }
  }

  async testMcp(serverId: string): Promise<{ ok: true; tools: string[] }> {
    const config = this.#database.getMcpServer(serverId)
    if (!config) throw new Error('MCP 服务不存在')
    if (config.transport === 'hosted') {
      if (!config.url) throw new Error('Hosted MCP 缺少 URL')
      if (config.blockedTools.length > 0) {
        throw new Error('Hosted MCP 不支持禁止列表，请改用只允许列表')
      }
      return { ok: true, tools: ['由 OpenAI Responses API 在运行时发现'] }
    }
    const server = await this.#createLocalMcpServer(config)
    try {
      await server.connect()
      const tools = await server.listTools()
      return { ok: true, tools: tools.map((tool) => tool.name) }
    } finally {
      await server.close()
    }
  }

  async startConversationRun(conversationId: string, input: string): Promise<Run> {
    const conversation = this.#database.getConversation(conversationId)
    if (!conversation) throw new Error('会话不存在')
    this.#validateSkillConfiguration(
      conversation.targetType,
      conversation.targetId,
      conversation.workspaceId,
    )
    const runId = randomUUID()
    const abortController = this.#reserve(runId)

    try {
      let providerId: string | undefined
      let model: string | undefined
      if (conversation.targetType === 'agent') {
        const definition = this.#requiredAgent(conversation.targetId)
        providerId = conversation.providerId ?? definition.providerId
        model = conversation.model ?? definition.model
        await this.#providerKey(this.#requiredProvider(providerId))
      }

      const createdAt = timestamp()
      const run: Run = {
        id: runId,
        conversationId,
        status: 'queued',
        targetType: conversation.targetType,
        targetId: conversation.targetId,
        ...(providerId ? { providerId } : {}),
        ...(model ? { model } : {}),
        ...(conversation.workspaceId ? { workspaceId: conversation.workspaceId } : {}),
        input,
        output: '',
        definitionSnapshot: {},
        runtimeVersion: this.#runtimeVersion,
        usage: {},
        createdAt,
        updatedAt: createdAt,
      }
      this.#database.saveRun(run)
      const userMessage: Message = {
        id: randomUUID(),
        conversationId,
        runId: run.id,
        role: 'user',
        content: input,
        itemType: 'message',
        sequence: this.#database.nextMessageSequence(conversationId),
        metadata: {},
        createdAt,
      }
      this.#database.saveMessage(userMessage)
      void this.#execute(run, abortController)
      return run
    } catch (error) {
      this.#reservations.delete(runId)
      throw error
    }
  }

  async startTaskRun(taskId: string): Promise<Run> {
    const task = this.#database.getTask(taskId)
    if (!task) throw new Error('计划任务不存在')
    this.#validateSkillConfiguration(
      task.targetType,
      task.targetId,
      task.workspaceId,
    )
    const runId = randomUUID()
    const abortController = this.#reserve(runId)
    const createdAt = timestamp()
    const run: Run = {
      id: runId,
      taskId,
      status: 'queued',
      targetType: task.targetType,
      targetId: task.targetId,
      ...(task.workspaceId ? { workspaceId: task.workspaceId } : {}),
      input: task.prompt,
      output: '',
      definitionSnapshot: {},
      runtimeVersion: this.#runtimeVersion,
      usage: {},
      createdAt,
      updatedAt: createdAt,
    }
    try {
      this.#database.saveRun(run)
      void this.#execute(run, abortController)
      return run
    } catch (error) {
      this.#reservations.delete(runId)
      throw error
    }
  }

  cancel(runId: string): Run {
    const run = this.#requiredRun(runId)
    if (!['queued', 'running', 'awaiting_approval'].includes(run.status)) {
      throw new Error('当前运行状态不能取消')
    }
    const active = this.#active.get(runId)
    active?.abortController.abort()
    this.#reservations.get(runId)?.abort()
    const updated: Run = {
      ...run,
      status: 'cancelled',
      finishedAt: timestamp(),
      updatedAt: timestamp(),
    }
    this.#database.saveRun(updated)
    this.#database.supersedePendingApprovals(runId)
    this.#emit(runId, 'run.cancelled', {})
    this.#updateTaskStatus(updated)
    if (active) void this.#cleanup(runId)
    return updated
  }

  recoverAbandonedRuns(): Run[] {
    return this.#interruptRuns(
      this.#database
        .listRuns()
        .filter((run) => ABANDONED_RUN_STATUSES.has(run.status)),
      ABANDONED_RUN_REASON,
    )
  }

  async resolveApproval(options: {
    runId: string
    approvalId: string
    decision: 'approve' | 'reject'
    rememberForRun: boolean
    message?: string
  }): Promise<Run> {
    const run = this.#requiredRun(options.runId)
    const approval = this.#database.getApproval(options.approvalId)
    if (!approval || approval.runId !== run.id || approval.status !== 'pending') {
      throw new Error('审批请求不存在或已处理')
    }

    let active = this.#active.get(run.id)
    if (!active?.state) {
      const abortController = this.#reserve(run.id)
      try {
        const workflow = await this.#buildWorkflow(run)
        if (!run.serializedState) throw new Error('运行状态缺失，无法恢复审批')
        const state = await RunState.fromString(workflow.root, run.serializedState)
        active = {
          abortController,
          workflow,
          state,
          interruptions: state.getInterruptions(),
        }
        this.#reservations.delete(run.id)
        this.#active.set(run.id, active)
      } catch (error) {
        this.#reservations.delete(run.id)
        throw error
      }
    }

    const interruptionIndex = Number(approval.arguments.__interruptionIndex ?? 0)
    const item = active.interruptions[interruptionIndex]
    if (!item) throw new Error('审批对应的工具调用已失效')
    const state = active.state
    if (!state) throw new Error('运行状态缺失，无法处理审批')
    if (options.decision === 'approve') {
      state.approve(item, { alwaysApprove: options.rememberForRun })
    } else {
      state.reject(item, {
        alwaysReject: options.rememberForRun,
        ...(options.message ? { message: options.message } : {}),
      })
    }

    const resolvedAt = timestamp()
    this.#database.saveApproval({
      ...approval,
      status: options.decision === 'approve' ? 'approved' : 'rejected',
      resolvedAt,
    })
    this.#database.supersedePendingApprovals(run.id)
    this.#emit(run.id, 'run.approval_resolved', {
      approvalId: approval.id,
      toolName: approval.toolName,
      risk: approval.risk,
      decision: options.decision,
      rememberForRun: options.rememberForRun,
    })
    const resumed: Run = {
      ...run,
      status: 'running',
      updatedAt: resolvedAt,
    }
    this.#database.saveRun(resumed)
    void this.#consume(resumed, active, state)
    return resumed
  }

  async #execute(run: Run, abortController: AbortController): Promise<void> {
    try {
      const workflow = await this.#buildWorkflow(run)
      const active: ActiveExecution = {
        abortController,
        workflow,
        interruptions: [],
      }
      this.#reservations.delete(run.id)
      this.#active.set(run.id, active)
      if (abortController.signal.aborted) {
        await this.#cleanup(run.id)
        return
      }
      const startedAt = timestamp()
      const definitionSnapshot =
        run.targetType === 'agent'
          ? jsonRecord(this.#effectiveAgentDefinition(run))
          : jsonRecord(this.#database.getTeam(run.targetId))
      const running: Run = {
        ...run,
        status: 'running',
        definitionSnapshot,
        startedAt,
        updatedAt: startedAt,
      }
      this.#database.saveRun(running)
      this.#emit(run.id, 'run.started', { targetId: run.targetId })
      await this.#consume(running, active, run.input)
    } catch (error) {
      this.#reservations.delete(run.id)
      await this.#failRun(run.id, error)
    }
  }

  async #consume(
    run: Run,
    active: ActiveExecution,
    input: string | RunState<any, Agent<any, any>>,
  ): Promise<void> {
    try {
      const settings = this.#database.getSettings()
      const stream = await new Runner({
        tracingDisabled: !settings.tracingEnabled || !active.workflow.tracingApiKey,
        traceIncludeSensitiveData: settings.traceSensitiveData,
        workflowName: run.targetType === 'team' ? 'AgentOS Team' : 'AgentOS Agent',
        groupId: run.conversationId ?? run.taskId ?? run.id,
        ...(settings.tracingEnabled && active.workflow.tracingApiKey
          ? { tracing: { apiKey: active.workflow.tracingApiKey } }
          : {}),
      }).run(active.workflow.root, input, {
        stream: true,
        maxTurns: active.workflow.maxTurns,
        signal: active.abortController.signal,
        ...(run.conversationId
          ? { session: this.#database.createSession(run.conversationId) }
          : {}),
        ...(active.workflow.dockerSession
          ? { sandbox: { session: active.workflow.dockerSession } }
          : {}),
      })
      await this.#consumeStream(run.id, stream)
      await stream.completed

      active.state = stream.state
      active.interruptions = stream.interruptions
      if (stream.interruptions.length > 0) {
        const serializedState = stream.state.toString()
        const interruptedAt = timestamp()
        this.#database.saveRun({
          ...this.#requiredRun(run.id),
          status: 'awaiting_approval',
          serializedState,
          updatedAt: interruptedAt,
        })
        this.#database.supersedePendingApprovals(run.id)
        stream.interruptions.forEach((item, index) => {
          const approval: ApprovalRequest = {
            id: randomUUID(),
            runId: run.id,
            toolName: item.name ?? item.toolName ?? 'unknown_tool',
            risk: toolRisk(item.name ?? item.toolName ?? ''),
            arguments: {
              ...toolArguments(item),
              __interruptionIndex: index,
            },
            summary: `${item.agent.name} 请求调用 ${item.name ?? item.toolName ?? '工具'}`,
            status: 'pending',
            createdAt: interruptedAt,
          }
          this.#database.saveApproval(approval)
          this.#emit(run.id, 'run.tool_pending', { approval })
        })
        this.#notify('AgentOS 等待审批', `${stream.interruptions.length} 个工具调用需要确认`)
        return
      }

      await this.#exportSandboxWorkspace(run, active.workflow)
      const finalOutput =
        typeof stream.finalOutput === 'string'
          ? stream.finalOutput
          : stream.finalOutput === undefined
            ? ''
            : JSON.stringify(stream.finalOutput, null, 2)
      const finishedAt = timestamp()
      const completed: Run = {
        ...this.#requiredRun(run.id),
        status: run.workspaceId ? 'sync_ready' : 'completed',
        output: finalOutput,
        usage: jsonRecord(stream.runContext.usage),
        finishedAt,
        updatedAt: finishedAt,
      }
      this.#database.saveRun(completed)
      this.#updateTaskStatus(completed)
      if (run.conversationId && finalOutput) {
        this.#database.saveMessage({
          id: randomUUID(),
          conversationId: run.conversationId,
          runId: run.id,
          role: 'assistant',
          content: finalOutput,
          itemType: 'message',
          sequence: this.#database.nextMessageSequence(run.conversationId),
          metadata: {},
          createdAt: finishedAt,
        })
      }
      this.#emit(run.id, 'run.usage', { usage: completed.usage })
      this.#emit(run.id, 'run.completed', {
        output: finalOutput,
        status: completed.status,
      })
      if (run.taskId) this.#notify('AgentOS 任务完成', finalOutput.slice(0, 160) || '任务已完成')
      await this.#cleanup(run.id)
    } catch (error) {
      if (active.abortController.signal.aborted) {
        await this.#cleanup(run.id)
        return
      }
      await this.#failRun(run.id, error)
    }
  }

  async #consumeStream(
    runId: string,
    stream: StreamedRunResult<any, Agent<any, any>>,
  ): Promise<void> {
    for await (const event of stream) {
      if (event.type === 'raw_model_stream_event') {
        const data = jsonRecord(event.data)
        const delta = typeof data.delta === 'string' ? data.delta : null
        if (delta) this.#emit(runId, 'run.delta', { delta })
      } else if (event.type === 'agent_updated_stream_event') {
        this.#emit(runId, 'run.agent_changed', { name: event.agent.name })
      } else {
        const eventType =
          event.name === 'tool_called'
            ? 'run.tool_started'
            : event.name === 'tool_output'
              ? 'run.tool_finished'
              : 'run.item'
        this.#emit(runId, eventType, {
          name: event.name,
          item: jsonRecord(event.item.toJSON()),
        })
      }
    }
  }

  async #buildWorkflow(run: Run): Promise<BuiltWorkflow> {
    const providers: OpenAIProvider[] = []
    const mcpServers: MCPServer[] = []
    const modelCache = new Map<string, Model>()
    const localMcpToolCache = new Map<string, Tool<any>[]>()
    const skillPathGrants = new Map<string, SandboxPathGrantInit>()
    let tracingApiKey: string | undefined

    const modelFor = async (definition: AgentDefinition): Promise<Model> => {
      const cacheKey = `${definition.providerId}:${definition.model}`
      const cached = modelCache.get(cacheKey)
      if (cached) return cached
      const providerProfile = this.#requiredProvider(definition.providerId)
      const apiKey = await this.#providerKey(providerProfile)
      if (
        !tracingApiKey &&
        providerProfile.kind === 'openai' &&
        providerProfile.capabilities.tracing
      ) {
        tracingApiKey = apiKey
      }
      const provider = new OpenAIProvider({
        apiKey,
        ...(providerProfile.baseUrl ? { baseURL: providerProfile.baseUrl } : {}),
        ...(providerProfile.websocketBaseUrl
          ? { websocketBaseURL: providerProfile.websocketBaseUrl }
          : {}),
        useResponses: providerProfile.apiMode === 'responses',
        useResponsesWebSocket: false,
        strictFeatureValidation: providerProfile.kind === 'openai',
      })
      providers.push(provider)
      const model = await provider.getModel(definition.model)
      modelCache.set(cacheKey, model)
      return model
    }

    const toolsFor = async (definition: AgentDefinition): Promise<Tool<any>[]> => {
      const provider = this.#requiredProvider(definition.providerId)
      const tools: Tool<any>[] = []
      for (const kind of definition.hostedTools) {
        if (!provider.capabilities.hostedTools || provider.apiMode !== 'responses') {
          throw new Error(`${provider.name} 不支持 Hosted Tools`)
        }
        if (kind === 'web_search') tools.push(webSearchTool())
        if (kind === 'code_interpreter') tools.push(codeInterpreterTool())
        if (kind === 'image_generation') tools.push(imageGenerationTool())
        if (kind === 'file_search') {
          throw new Error('File Search 需要 Vector Store ID，当前 Agent 配置尚未提供')
        }
      }

      for (const serverId of definition.mcpServerIds) {
        const config = this.#database.getMcpServer(serverId)
        if (!config || !config.enabled) continue
        const currentPlatform = process.platform === 'win32' ? 'windows' : process.platform
        if (config.platform !== 'any' && config.platform !== currentPlatform) continue
        if (config.transport === 'hosted') {
          if (!provider.capabilities.hostedMcp || provider.apiMode !== 'responses') {
            throw new Error(`${provider.name} 不支持 Hosted MCP`)
          }
          if (!config.url) throw new Error(`${config.name} 缺少 Hosted MCP URL`)
          if (config.blockedTools.length > 0) {
            throw new Error(`${config.name} 使用 Hosted MCP 时不支持禁止列表，请改用只允许列表`)
          }
          const headers = await this.#secretJson(config.headersSecretRef)
          const hostedBase = {
              serverLabel: config.name.replaceAll(/[^a-zA-Z0-9_-]/g, '_'),
              serverUrl: config.url,
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
              ...(config.allowedTools.length > 0 ? { allowedTools: config.allowedTools } : {}),
            }
          tools.push(
            config.requireApproval
              ? hostedMcpTool({ ...hostedBase, requireApproval: 'always' })
              : hostedMcpTool({ ...hostedBase, requireApproval: 'never' }),
          )
          continue
        }

        let mcpTools = localMcpToolCache.get(serverId)
        if (!mcpTools) {
          const server = await this.#createLocalMcpServer(config)
          await server.connect()
          mcpServers.push(server)
          const discovered = await getAllMcpTools([server])
          mcpTools = discovered
            .filter((tool) => {
              if (config.allowedTools.length > 0 && !config.allowedTools.includes(tool.name)) {
                return false
              }
              return !config.blockedTools.includes(tool.name)
            })
            .map((tool) =>
              config.requireApproval
                ? ({ ...tool, needsApproval: async () => true } as Tool<any>)
                : tool,
            )
          localMcpToolCache.set(serverId, mcpTools)
        }
        tools.push(...mcpTools)
      }
      return tools
    }

    const buildAgent = async (
      definition: AgentDefinition,
      handoffs: Agent<any, any>[],
      agentTools: Agent<any, any>[],
    ): Promise<Agent<any, any>> => {
      const common = {
        name: definition.name,
        instructions: definition.instructions,
        handoffDescription: definition.description,
        model: await modelFor(definition),
        modelSettings: definition.modelSettings as ModelSettings,
        tools: [
          ...(await toolsFor(definition)),
          ...agentTools.map((agent) =>
            agent.asTool({
              toolName: `delegate_${agent.name.replaceAll(/[^a-zA-Z0-9_-]/g, '_')}`,
              toolDescription: `委派给 ${agent.name}：${agent.handoffDescription}`,
            }),
          ),
        ],
        handoffs,
        mcpServers: [],
      }
      if (!run.workspaceId) {
        if (definition.skillIds.length > 0) {
          throw new Error(
            `Agent「${definition.name}」配置了 Skills，运行时必须选择工作区`,
          )
        }
        return new Agent(common)
      }
      const skillBundle = this.#skillService.createRuntimeBundle(
        definition.skillIds,
      )
      for (const grant of skillBundle?.pathGrants ?? []) {
        skillPathGrants.set(grant.path, grant)
      }
      return new SandboxAgent({
        ...common,
        baseInstructions:
          '代码、工作区文件和命令操作必须在 /workspace/repo 中进行；仅可额外读取 /workspace/.agents/skills 下按需加载的 Skill。',
        capabilities: [
          filesystem({
            configureTools: (capabilityTools) =>
              capabilityTools.map((tool) =>
                tool.name === 'apply_patch'
                  ? ({ ...tool, needsApproval: async () => true } as Tool<any>)
                  : tool,
              ),
          }),
          shell({
            configureTools: (capabilityTools) =>
              capabilityTools.map(
                (tool) => ({ ...tool, needsApproval: async () => true }) as Tool<any>,
              ),
          }),
          ...(skillBundle ? [skillBundle.capability] : []),
        ],
      })
    }

    let root: Agent<any, any>
    let maxTurns: number
    if (run.targetType === 'agent') {
      const definition = this.#effectiveAgentDefinition(run)
      root = await buildAgent(definition, [], [])
      maxTurns = definition.maxTurns
    } else {
      const team = this.#requiredTeam(run.targetId)
      const definitionById = new Map(
        this.#database.listAgents().map((definition) => [definition.id, definition]),
      )
      const built = new Map<string, Agent<any, any>>()
      const visiting = new Set<string>()
      const buildTeamAgent = async (agentId: string): Promise<Agent<any, any>> => {
        const cached = built.get(agentId)
        if (cached) return cached
        if (visiting.has(agentId)) throw new Error('团队配置包含循环委派')
        const definition = definitionById.get(agentId)
        if (!definition || !definition.enabled) throw new Error(`团队 Agent 不可用：${agentId}`)
        visiting.add(agentId)
        const outgoing = team.edges.filter((edge) => edge.fromAgentId === agentId)
        const targets = await Promise.all(outgoing.map((edge) => buildTeamAgent(edge.toAgentId)))
        const handoffs = targets.filter(
          (_target, index) => outgoing[index]?.kind === 'handoff',
        )
        const agentTools = targets.filter(
          (_target, index) => outgoing[index]?.kind === 'agent_tool',
        )
        const agent = await buildAgent(definition, handoffs, agentTools)
        visiting.delete(agentId)
        built.set(agentId, agent)
        return agent
      }
      root = await buildTeamAgent(team.rootAgentId)
      maxTurns = team.maxTurns
    }

    if (!run.workspaceId) {
      return {
        root,
        maxTurns,
        providers,
        mcpServers,
        ...(tracingApiKey ? { tracingApiKey } : {}),
      }
    }
    const workspace = this.#database.getWorkspace(run.workspaceId)
    if (!workspace) throw new Error('运行引用的工作区不存在')
    await this.#workspaceService.sanitizeWorkingCopy(workspace.id)
    const workingPath = this.#workspaceService.getWorkingPath(workspace.id)
    const manifest = new Manifest({
      root: '/workspace',
      entries: {
        repo: localDir({
          src: workingPath,
          description: 'AgentOS 隔离工作副本',
        }),
      },
      extraPathGrants: [
        {
          path: '/agentos-source',
          hostPath: workingPath,
          readOnly: true,
          description: '只允许从 AgentOS 工作副本复制到容器',
        },
        ...skillPathGrants.values(),
      ],
    })
    const dockerClient = new DockerSandboxClient({
      image: workspace.sandboxImage,
      workspaceBaseDir: path.dirname(workingPath),
      concurrencyLimits: { manifestEntries: 8, localDirFiles: 50_000 },
      archiveLimits: {
        maxInputBytes: 512 * 1024 * 1024,
        maxExtractedBytes: 1024 * 1024 * 1024,
        maxMembers: 100_000,
      },
    })
    const dockerSession = await dockerClient.create({ manifest })
    return {
      root,
      maxTurns,
      providers,
      mcpServers,
      dockerClient,
      dockerSession,
      sandboxRepoPath: '/workspace/repo',
      ...(tracingApiKey ? { tracingApiKey } : {}),
    }
  }

  async #createLocalMcpServer(config: McpServerConfig): Promise<MCPServer> {
    const toolFilter = {
      ...(config.allowedTools.length > 0 ? { allowedToolNames: config.allowedTools } : {}),
      ...(config.blockedTools.length > 0 ? { blockedToolNames: config.blockedTools } : {}),
    }

    if (config.transport === 'stdio') {
      if (!config.command) throw new Error(`${config.name} 缺少启动命令`)
      const environment = await this.#secretJson(config.environmentSecretRef)
      return new MCPServerStdio({
        name: config.name,
        command: config.command,
        args: config.args,
        env: { ...childProcessEnvironment(), ...environment },
        cacheToolsList: true,
        toolFilter,
        timeout: 15_000,
      })
    }
    if (!config.url) throw new Error(`${config.name} 缺少 URL`)
    const headers = await this.#secretJson(config.headersSecretRef)
    return new MCPServerStreamableHttp({
      name: config.name,
      url: config.url,
      requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
      cacheToolsList: true,
      toolFilter,
      timeout: 15_000,
    })
  }

  async #secretJson(secretRef?: string): Promise<Record<string, string>> {
    if (!secretRef) return {}
    const raw = await this.#resolveSecret(secretRef)
    if (!raw) throw new Error('引用的密钥已丢失，请重新保存')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('MCP 密钥配置必须是 JSON 对象')
    }
    const entries = Object.entries(parsed as Record<string, unknown>)
    if (entries.some(([, value]) => typeof value !== 'string')) {
      throw new Error('MCP 密钥配置的所有值必须是字符串')
    }
    return Object.fromEntries(entries) as Record<string, string>
  }

  async #providerKey(provider: ProviderProfile): Promise<string> {
    if (!provider.secretRef) throw new Error(`${provider.name} 尚未配置 API Key`)
    const apiKey = await this.#resolveSecret(provider.secretRef)
    if (!apiKey) throw new Error(`${provider.name} 的 API Key 不可用，请重新保存`)
    return apiKey
  }

  async #exportSandboxWorkspace(run: Run, workflow: BuiltWorkflow): Promise<void> {
    if (!run.workspaceId || !workflow.dockerSession || !workflow.sandboxRepoPath) return
    const destination = this.#workspaceService.getWorkingPath(run.workspaceId)
    await rm(destination, { recursive: true, force: true })
    await mkdir(destination, { recursive: true })
    await runCommand('docker', [
      'cp',
      `${workflow.dockerSession.state.containerId}:${workflow.sandboxRepoPath}/.`,
      destination,
    ])
  }

  async #cleanup(runId: string): Promise<void> {
    this.#reservations.delete(runId)
    const active = this.#active.get(runId)
    if (!active) return
    this.#active.delete(runId)
    await Promise.allSettled([
      ...active.workflow.mcpServers.map((server) => server.close()),
      ...active.workflow.providers.map((provider) => provider.close()),
      active.workflow.dockerSession?.close() ?? Promise.resolve(),
    ])
  }

  async shutdown(): Promise<void> {
    const interruptedRunIds = new Set([
      ...this.#active.keys(),
      ...this.#reservations.keys(),
    ])
    for (const active of this.#active.values()) active.abortController.abort()
    for (const abortController of this.#reservations.values()) abortController.abort()
    await Promise.allSettled([...this.#active.keys()].map((runId) => this.#cleanup(runId)))
    this.#interruptRuns(
      [...interruptedRunIds].flatMap((runId) => {
        const run = this.#database.getRun(runId)
        return run && ABANDONED_RUN_STATUSES.has(run.status) ? [run] : []
      }),
      SHUTDOWN_RUN_REASON,
    )
  }

  #interruptRuns(runs: Run[], reason: string): Run[] {
    const interruptedAt = timestamp()
    return runs.map((run) => {
      const interrupted: Run = {
        ...run,
        status: 'interrupted',
        error: run.error ?? reason,
        finishedAt: interruptedAt,
        updatedAt: interruptedAt,
      }
      this.#database.saveRun(interrupted)
      this.#database.supersedePendingApprovals(run.id)
      this.#updateTaskStatus(interrupted)
      this.#emit(run.id, 'run.interrupted', {
        previousStatus: run.status,
        reason,
      })
      return interrupted
    })
  }

  async #failRun(runId: string, error: unknown): Promise<void> {
    this.#reservations.delete(runId)
    const run = this.#database.getRun(runId)
    if (!run || run.status === 'cancelled') {
      await this.#cleanup(runId)
      return
    }
    const finishedAt = timestamp()
    this.#database.saveRun({
      ...run,
      status: 'failed',
      error: errorMessage(error),
      finishedAt,
      updatedAt: finishedAt,
    })
    this.#database.supersedePendingApprovals(runId)
    this.#updateTaskStatus(this.#requiredRun(runId))
    this.#emit(runId, 'run.failed', { error: errorMessage(error) })
    await this.#cleanup(runId)
  }

  #reserve(runId: string): AbortController {
    if (this.#active.has(runId) || this.#reservations.has(runId)) {
      throw new Error('该运行正在处理中')
    }
    const maxConcurrentRuns = this.#database.getSettings().maxConcurrentRuns
    if (this.#active.size + this.#reservations.size >= maxConcurrentRuns) {
      throw new Error('已达到最大并发运行数')
    }
    const abortController = new AbortController()
    this.#reservations.set(runId, abortController)
    return abortController
  }

  #emit(runId: string, type: RuntimeEvent['type'], data: Record<string, unknown>): void {
    const existing = this.#eventSequences.get(runId)
    const sequence =
      existing ??
      ((this.#database.listEvents(runId).at(-1)?.sequence ?? -1) + 1)
    const event: RuntimeEvent = {
      id: randomUUID(),
      runId,
      sequence,
      type,
      data: jsonRecord(data),
      createdAt: timestamp(),
    }
    this.#eventSequences.set(runId, sequence + 1)
    if (type !== 'run.delta') this.#database.saveEvent(event)
    this.#emitToHost(event)
  }

  #requiredProvider(id: string): ProviderProfile {
    const provider = this.#database.getProvider(id)
    if (!provider || !provider.enabled) throw new Error(`Provider 不存在或已停用：${id}`)
    return provider
  }

  #validateSkillConfiguration(
    targetType: Run['targetType'],
    targetId: string,
    workspaceId?: string,
  ): void {
    let definitions: AgentDefinition[]
    if (targetType === 'agent') {
      definitions = [this.#requiredAgent(targetId)]
    } else {
      const team = this.#requiredTeam(targetId)
      definitions = [
        team.rootAgentId,
        ...team.edges.flatMap((edge) => [
          edge.fromAgentId,
          edge.toAgentId,
        ]),
      ].map((agentId) => this.#requiredAgent(agentId))
    }
    const uniqueDefinitions = new Map(
      definitions.map((definition) => [definition.id, definition]),
    )
    for (const definition of uniqueDefinitions.values()) {
      if (definition.skillIds.length === 0) continue
      if (!workspaceId) {
        throw new Error(
          `Agent「${definition.name}」配置了 Skills，运行时必须选择工作区`,
        )
      }
      this.#skillService.requireSkills(definition.skillIds)
    }
  }

  #requiredAgent(id: string): AgentDefinition {
    const agent = this.#database.getAgent(id)
    if (!agent || !agent.enabled) throw new Error(`Agent 不存在或已停用：${id}`)
    return agent
  }

  #effectiveAgentDefinition(run: Run): AgentDefinition {
    const definition = this.#requiredAgent(run.targetId)
    return {
      ...definition,
      ...(run.providerId ? { providerId: run.providerId } : {}),
      ...(run.model ? { model: run.model } : {}),
    }
  }

  #requiredTeam(id: string): TeamDefinition {
    const team = this.#database.getTeam(id)
    if (!team || !team.enabled) throw new Error(`团队不存在或已停用：${id}`)
    return team
  }

  #requiredRun(id: string): Run {
    const run = this.#database.getRun(id)
    if (!run) throw new Error('运行不存在')
    return run
  }

  #updateTaskStatus(run: Run): void {
    if (!run.taskId) return
    const task = this.#database.getTask(run.taskId)
    if (!task) return
    this.#database.saveTask({
      ...task,
      lastStatus: run.status,
      updatedAt: timestamp(),
    })
  }
}
