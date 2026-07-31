import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  runtimeEnvelopeSchema,
  type AuditEvent,
  type RuntimeEvent,
  type RuntimeRequest,
  type RuntimeResponse,
} from '@shared/contracts'
import { AgentService } from './agent-service'
import { AgentOSDatabase } from './database'
import { TaskScheduler } from './scheduler'
import { SkillService } from './skill-service'
import { WorkspaceService } from './workspace-service'

type ParentMessage =
  | { kind: 'request'; requestId: string; request: RuntimeRequest }
  | { kind: 'secret.response'; requestId: string; value: string | null }
  | { kind: 'shutdown' }

interface ParentPortLike {
  on(event: 'message', listener: (event: { data: ParentMessage } | ParentMessage) => void): void
  postMessage(message: unknown): void
}

const parentPort = (
  process as NodeJS.Process & { parentPort?: ParentPortLike }
).parentPort

if (!parentPort) throw new Error('AgentOS Runtime 必须由 Electron utilityProcess 启动')

const userDataPath = process.env.AGENTOS_USER_DATA
if (!userDataPath) throw new Error('AGENTOS_USER_DATA 未配置')
const appVersion = process.env.AGENTOS_APP_VERSION ?? '0.0.0'

const database = new AgentOSDatabase(path.join(userDataPath, 'agentos.db'))
const workspaceService = new WorkspaceService(database, userDataPath)
const skillService = new SkillService()
const workspaceInitialization = Promise.all([
  ...database
    .listWorkspaces()
    .map((workspace) => workspaceService.sanitizeWorkingCopy(workspace.id)),
  workspaceService.cleanupOrphanedSyncBackups(),
])
const secretRequests = new Map<
  string,
  { resolve: (value: string | null) => void; reject: (error: Error) => void }
>()

function post(message: unknown): void {
  parentPort.postMessage(message)
}

function resolveSecret(secretRef: string): Promise<string | null> {
  const requestId = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      secretRequests.delete(requestId)
      reject(new Error('读取密钥超时'))
    }, 10_000)
    secretRequests.set(requestId, {
      resolve: (value) => {
        clearTimeout(timeout)
        resolve(value)
      },
      reject,
    })
    post({ kind: 'secret.request', requestId, secretRef })
  })
}

const agentService = new AgentService({
  database,
  workspaceService,
  resolveSecret,
  emit: (event: RuntimeEvent) => post({ kind: 'event', event }),
  notify: (title, body) => post({ kind: 'notification', title, body }),
  skillService,
  userDataPath,
  runtimeVersion: appVersion,
})
const scheduler = new TaskScheduler(database, agentService)
let shuttingDown = false

async function shutdownRuntime(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  scheduler.stop()
  let timeout: NodeJS.Timeout | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    timeout = setTimeout(() => resolve('timeout'), 5_000)
  })
  const result = await Promise.race([
    agentService.shutdown().then(() => 'complete' as const),
    timedOut,
  ])
  if (timeout) clearTimeout(timeout)
  if (result === 'timeout') {
    console.error('[runtime] 资源清理超时，继续退出')
  }
  process.exit(0)
}

function validateTeamGraph(rootAgentId: string, edges: Array<{ fromAgentId: string; toAgentId: string }>): void {
  const agentIds = new Set(database.listAgents().map((agent) => agent.id))
  if (!agentIds.has(rootAgentId)) throw new Error('团队根 Agent 不存在')
  for (const edge of edges) {
    if (!agentIds.has(edge.fromAgentId) || !agentIds.has(edge.toAgentId)) {
      throw new Error('团队连线引用了不存在的 Agent')
    }
    if (edge.fromAgentId === edge.toAgentId) throw new Error('团队 Agent 不能委派给自身')
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (agentId: string): void => {
    if (visiting.has(agentId)) throw new Error('团队配置不能包含循环委派')
    if (visited.has(agentId)) return
    visiting.add(agentId)
    for (const edge of edges.filter((candidate) => candidate.fromAgentId === agentId)) {
      visit(edge.toAgentId)
    }
    visiting.delete(agentId)
    visited.add(agentId)
  }
  visit(rootAgentId)
}

function validateConversation(
  conversation: Extract<RuntimeRequest, { type: 'conversation.create' }>['conversation'],
): void {
  const targetExists =
    conversation.targetType === 'agent'
      ? Boolean(database.getAgent(conversation.targetId))
      : Boolean(database.getTeam(conversation.targetId))
  if (!targetExists) throw new Error('会话目标不存在')
  if (conversation.workspaceId && !database.getWorkspace(conversation.workspaceId)) {
    throw new Error('会话工作区不存在')
  }

  if (conversation.providerId) {
    const provider = database.getProvider(conversation.providerId)
    if (!provider || !provider.enabled) throw new Error('会话 Provider 不存在或已停用')
  }
}

function validateTask(
  task: Extract<RuntimeRequest, { type: 'task.save' }>['task'],
): void {
  const targetExists =
    task.targetType === 'agent'
      ? Boolean(database.getAgent(task.targetId))
      : Boolean(database.getTeam(task.targetId))
  if (!targetExists) throw new Error('计划任务目标不存在')
  if (task.workspaceId && !database.getWorkspace(task.workspaceId)) {
    throw new Error('计划任务工作区不存在')
  }
}

const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'awaiting_approval'])
const AUDITED_REQUEST_TYPES = new Set<RuntimeRequest['type']>([
  'database.backup',
  'database.backupExported',
  'database.restored',
  'logs.exported',
  'provider.save',
  'provider.delete',
  'provider.test',
  'agent.save',
  'agent.delete',
  'team.save',
  'team.delete',
  'conversation.create',
  'conversation.update',
  'conversation.delete',
  'run.start',
  'run.cancel',
  'run.resolveApproval',
  'mcp.save',
  'mcp.delete',
  'mcp.test',
  'workspace.save',
  'workspace.delete',
  'workspace.sync',
  'workspace.revert',
  'task.save',
  'task.delete',
  'task.runNow',
  'settings.update',
])

function auditTarget(request: RuntimeRequest): {
  targetType: string
  targetId?: string
} {
  switch (request.type) {
    case 'provider.save':
      return { targetType: 'provider', targetId: request.provider.id }
    case 'agent.save':
      return { targetType: 'agent', targetId: request.agent.id }
    case 'team.save':
      return { targetType: 'team', targetId: request.team.id }
    case 'conversation.create':
    case 'conversation.update':
      return {
        targetType: 'conversation',
        targetId: request.conversation.id,
      }
    case 'run.resolveApproval':
      return { targetType: 'approval', targetId: request.approvalId }
    case 'workspace.save':
      return { targetType: 'workspace', targetId: request.workspace.id }
    case 'task.save':
      return { targetType: 'task', targetId: request.task.id }
    case 'run.start':
      return {
        targetType: 'conversation',
        targetId: request.conversationId,
      }
    case 'database.backupExported':
      return { targetType: 'database-backup', targetId: request.fileName }
    case 'database.restored':
      return { targetType: 'database' }
    case 'logs.exported':
      return { targetType: 'support-log' }
    case 'run.cancel':
      return { targetType: 'run', targetId: request.runId }
    case 'workspace.revert':
      return { targetType: 'sync', targetId: request.syncId }
    case 'provider.delete':
    case 'provider.test':
      return { targetType: 'provider', targetId: request.id }
    case 'agent.delete':
      return { targetType: 'agent', targetId: request.id }
    case 'team.delete':
      return { targetType: 'team', targetId: request.id }
    case 'conversation.delete':
      return { targetType: 'conversation', targetId: request.id }
    case 'mcp.delete':
    case 'mcp.test':
      return { targetType: 'mcp', targetId: request.id }
    case 'workspace.delete':
    case 'workspace.sync':
      return { targetType: 'workspace', targetId: request.id }
    case 'task.delete':
    case 'task.runNow':
      return { targetType: 'task', targetId: request.id }
    case 'mcp.save':
      return { targetType: 'mcp', targetId: request.server.id }
    default:
      return { targetType: request.type.split('.')[0] ?? 'runtime' }
  }
}

function appendAuditEvent(
  request: RuntimeRequest,
  operationId: string,
  outcome: AuditEvent['outcome'],
  error?: unknown,
): void {
  const target = auditTarget(request)
  database.saveAuditEvent({
    id: crypto.randomUUID(),
    operationId,
    operation: request.type,
    outcome,
    targetType: target.targetType,
    ...(target.targetId ? { targetId: target.targetId } : {}),
    ...(error
      ? {
          error: (error instanceof Error ? error.message : String(error)).slice(
            0,
            2_000,
          ),
        }
      : {}),
    createdAt: new Date().toISOString(),
  })
}

function listAuditEvents(runId: string, afterSequence = -1): RuntimeEvent[] {
  return database
    .listEvents(runId, afterSequence)
    .filter((event) => event.type !== 'run.delta')
}

function dockerDiagnostics(): Promise<{
  installed: boolean
  reachable: boolean
  version?: string
  error?: string
}> {
  return new Promise((resolve) => {
    const child = spawn('docker', ['version', '--format', '{{.Server.Version}}'], {
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: {
      installed: boolean
      reachable: boolean
      version?: string
      error?: string
    }): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve(result)
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish({
        installed: true,
        reachable: false,
        error: 'Docker 诊断超时（8 秒）',
      })
    }, 8_000)
    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        installed: error.code !== 'ENOENT',
        reachable: false,
        error: error.message,
      })
    })
    child.on('exit', (code) => {
      if (code === 0) {
        finish({ installed: true, reachable: true, version: stdout.trim() })
      } else {
        finish({
          installed: true,
          reachable: false,
          error: stderr.trim() || `Docker 退出码：${code ?? 'unknown'}`,
        })
      }
    })
  })
}

async function handleRequest(request: RuntimeRequest): Promise<unknown> {
  switch (request.type) {
    case 'bootstrap.get':
      return {
        ...database.getBootstrapData(),
        skills: skillService.listSkills(),
      }
    case 'diagnostics.get': {
      const docker = await dockerDiagnostics()
      return {
        runtimeReady: true,
        databaseReady: true,
        database: database.getHealth(),
        docker,
        secureStorage: {
          available: process.env.AGENTOS_SECURE_AVAILABLE === 'true',
          persistent: process.env.AGENTOS_SECURE_PERSISTENT === 'true',
          backend: process.env.AGENTOS_SECURE_BACKEND ?? 'unknown',
        },
        platform: process.platform,
        appVersion,
      }
    }
    case 'database.backup':
      return database.createBackup()
    case 'database.backupExported':
      return { recorded: true }
    case 'database.restored':
      return { recorded: true }
    case 'logs.exported':
      return { recorded: true }
    case 'audit.list':
      return database.listAuditEvents(request.limit)
    case 'entity.list': {
      const lists = {
        providers: () => database.listProviders(),
        agents: () => database.listAgents(),
        skills: () => skillService.listSkills(),
        teams: () => database.listTeams(),
        conversations: () => database.listConversations(),
        workspaces: () => database.listWorkspaces(),
        mcpServers: () => database.listMcpServers(),
        tasks: () => database.listTasks(),
      }
      return lists[request.entity]()
    }
    case 'provider.save':
      if (request.provider.kind === 'openai-compatible' && !request.provider.baseUrl) {
        throw new Error('OpenAI 兼容 Provider 必须配置 Base URL')
      }
      database.saveProvider(request.provider)
      return request.provider
    case 'provider.delete':
      if (
        database.listAgents().some((agent) => agent.providerId === request.id) ||
        database.listConversations().some(
          (conversation) => conversation.providerId === request.id,
        )
      ) {
        throw new Error('该 Provider 正被 Agent 或会话使用，不能删除')
      }
      return { deleted: database.deleteEntity('providers', request.id) }
    case 'provider.test':
      return agentService.testProvider(request.id)
    case 'agent.save':
      if (!database.getProvider(request.agent.providerId)) throw new Error('Provider 不存在')
      skillService.requireSkills(request.agent.skillIds)
      database.saveAgent(request.agent)
      return request.agent
    case 'agent.delete':
      if (
        database.listConversations().some(
          (conversation) =>
            conversation.targetType === 'agent' && conversation.targetId === request.id,
        ) ||
        database.listTeams().some(
          (team) =>
            team.rootAgentId === request.id ||
            team.edges.some(
              (edge) => edge.fromAgentId === request.id || edge.toAgentId === request.id,
            ),
        ) ||
        database.listTasks().some(
          (task) => task.targetType === 'agent' && task.targetId === request.id,
        ) ||
        database.listRuns().some(
          (run) =>
            ACTIVE_RUN_STATUSES.has(run.status) &&
            run.targetType === 'agent' &&
            run.targetId === request.id,
        )
      ) {
        throw new Error('该 Agent 正被会话、团队、计划任务或运行使用，不能删除')
      }
      return { deleted: database.deleteEntity('agents', request.id) }
    case 'team.save':
      validateTeamGraph(request.team.rootAgentId, request.team.edges)
      database.saveTeam(request.team)
      return request.team
    case 'team.delete':
      if (
        database.listConversations().some(
          (conversation) =>
            conversation.targetType === 'team' && conversation.targetId === request.id,
        ) ||
        database.listTasks().some(
          (task) => task.targetType === 'team' && task.targetId === request.id,
        ) ||
        database.listRuns().some(
          (run) =>
            ACTIVE_RUN_STATUSES.has(run.status) &&
            run.targetType === 'team' &&
            run.targetId === request.id,
        )
      ) {
        throw new Error('该团队正被会话、计划任务或运行使用，不能删除')
      }
      return { deleted: database.deleteEntity('teams', request.id) }
    case 'conversation.create':
      validateConversation(request.conversation)
      database.saveConversation(request.conversation)
      return request.conversation
    case 'conversation.update':
      if (!database.getConversation(request.conversation.id)) throw new Error('会话不存在')
      validateConversation(request.conversation)
      database.saveConversation(request.conversation)
      return request.conversation
    case 'conversation.get': {
      const conversation = database.getConversation(request.id)
      if (!conversation) throw new Error('会话不存在')
      const runs = database.listRuns(request.id)
      return {
        conversation,
        messages: database.listMessages(request.id),
        runs,
        events: runs[0] ? listAuditEvents(runs[0].id) : [],
      }
    }
    case 'conversation.delete':
      if (
        database.listRuns(request.id).some((run) => ACTIVE_RUN_STATUSES.has(run.status))
      ) {
        throw new Error('该会话仍有运行中的任务，不能删除')
      }
      return { deleted: database.deleteConversation(request.id) }
    case 'run.start':
      return agentService.startConversationRun(request.conversationId, request.input)
    case 'run.cancel':
      return agentService.cancel(request.runId)
    case 'run.resolveApproval':
      return agentService.resolveApproval({
        runId: request.runId,
        approvalId: request.approvalId,
        decision: request.decision,
        rememberForRun: request.rememberForRun,
        ...(request.message ? { message: request.message } : {}),
      })
    case 'run.events':
      return listAuditEvents(request.runId, request.afterSequence)
    case 'mcp.save':
      if (request.server.transport === 'hosted' && request.server.blockedTools.length > 0) {
        throw new Error('Hosted MCP 不支持禁止列表，请改用只允许列表')
      }
      database.saveMcpServer(request.server)
      return request.server
    case 'mcp.delete':
      if (database.listAgents().some((agent) => agent.mcpServerIds.includes(request.id))) {
        throw new Error('该 MCP 服务正被 Agent 使用，不能删除')
      }
      return { deleted: database.deleteEntity('mcp_servers', request.id) }
    case 'mcp.test':
      return agentService.testMcp(request.id)
    case 'workspace.save':
      return workspaceService.save(request.workspace)
    case 'workspace.delete':
      if (
        database.listConversations().some((conversation) => conversation.workspaceId === request.id)
        ||
        database.listTasks().some((task) => task.workspaceId === request.id)
        ||
        database.listRuns().some(
          (run) =>
            run.workspaceId === request.id &&
            (ACTIVE_RUN_STATUSES.has(run.status) || run.status === 'sync_ready'),
        )
      ) {
        throw new Error('该工作区正被会话、计划任务或待处理运行使用，不能删除')
      }
      return { deleted: await workspaceService.delete(request.id) }
    case 'workspace.diff':
      return workspaceService.diff(request.id)
    case 'workspace.sync':
      return workspaceService.sync(request.id, request.paths)
    case 'workspace.revert':
      return workspaceService.revert(request.syncId)
    case 'task.save':
      validateTask(request.task)
      return scheduler.schedule(request.task)
    case 'task.delete':
      if (
        database.listRuns().some(
          (run) => run.taskId === request.id && ACTIVE_RUN_STATUSES.has(run.status),
        )
      ) {
        throw new Error('该计划任务仍有运行中的实例，不能删除')
      }
      return { deleted: scheduler.delete(request.id) }
    case 'task.runNow':
      return scheduler.runNow(request.id)
    case 'settings.update':
      database.saveSettings(request.settings)
      return request.settings
  }
}

async function respond(requestId: string, request: RuntimeRequest): Promise<void> {
  let response: RuntimeResponse
  const audited = AUDITED_REQUEST_TYPES.has(request.type)
  const auditOperationId = crypto.randomUUID()
  if (audited) {
    try {
      appendAuditEvent(request, auditOperationId, 'started')
    } catch (error) {
      response = {
        ok: false,
        requestId,
        error: `无法写入操作审计，已阻止本次操作：${
          error instanceof Error ? error.message : String(error)
        }`,
        code: 'AUDIT_WRITE_FAILED',
      }
      post({ kind: 'response', response })
      return
    }
  }
  try {
    const data = await handleRequest(request)
    if (audited) {
      try {
        appendAuditEvent(request, auditOperationId, 'succeeded')
      } catch (error) {
        console.error('[audit] 无法写入操作成功记录：', error)
      }
    }
    response = { ok: true, requestId, data }
  } catch (error) {
    if (audited) {
      try {
        appendAuditEvent(request, auditOperationId, 'failed', error)
      } catch (auditError) {
        console.error('[audit] 无法写入操作失败记录：', auditError)
      }
    }
    response = {
      ok: false,
      requestId,
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof Error ? error.name : 'RUNTIME_ERROR',
    }
  }
  post({ kind: 'response', response })
}

parentPort.on('message', (rawEvent) => {
  const message = 'data' in rawEvent ? rawEvent.data : rawEvent
  if (message.kind === 'shutdown') {
    void shutdownRuntime()
    return
  }
  if (message.kind === 'secret.response') {
    const pending = secretRequests.get(message.requestId)
    if (!pending) return
    secretRequests.delete(message.requestId)
    pending.resolve(message.value)
    return
  }
  const envelope = runtimeEnvelopeSchema.parse({
    requestId: message.requestId,
    request: message.request,
  })
  void respond(envelope.requestId, envelope.request)
})

process.on('exit', () => {
  scheduler.stop()
  try {
    database.close()
  } catch {
    // The database may already be unavailable during process teardown.
  }
})

process.on('SIGTERM', () => {
  void shutdownRuntime()
})

void workspaceInitialization
  .then(() => {
    const recoveredRuns = agentService.recoverAbandonedRuns()
    if (recoveredRuns.length > 0) {
      console.warn(`[runtime] 已将 ${recoveredRuns.length} 个遗留运行标记为中断`)
    }
    scheduler.start()
    post({ kind: 'ready' })
  })
  .catch((error) => {
    console.error('[runtime] 工作区安全初始化失败：', error)
    process.exit(1)
  })
