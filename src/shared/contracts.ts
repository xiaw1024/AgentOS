import { z } from 'zod'

export const isoDateSchema = z.iso.datetime()
export const idSchema = z.string().min(1).max(160)
export const MAX_RUN_INPUT_LENGTH = 80_000
export const runInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_RUN_INPUT_LENGTH)
export const relativeFilePathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => {
    const normalized = value.replaceAll('\\', '/')
    return (
      !normalized.startsWith('/') &&
      !/^[a-zA-Z]:\//.test(normalized) &&
      normalized.split('/').every((part) => part !== '' && part !== '..')
    )
  }, '必须是工作区内的安全相对路径')

export const providerKindSchema = z.enum(['openai', 'openai-compatible'])
export const apiModeSchema = z.enum(['responses', 'chat_completions'])
export const teamEdgeKindSchema = z.enum(['agent_tool', 'handoff'])
export const mcpTransportSchema = z.enum(['stdio', 'streamable_http', 'hosted'])
export const riskLevelSchema = z.enum(['read', 'write', 'shell', 'external'])
export const runStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'sync_ready',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'missed',
])

export const providerCapabilitiesSchema = z.object({
  responses: z.boolean(),
  streaming: z.boolean(),
  hostedTools: z.boolean(),
  hostedMcp: z.boolean(),
  tracing: z.boolean(),
  websocket: z.boolean(),
})

export const providerProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  kind: providerKindSchema,
  apiMode: apiModeSchema,
  baseUrl: z.url().optional(),
  websocketBaseUrl: z.url().optional(),
  secretRef: idSchema.optional(),
  defaultModel: z.string().trim().min(1).max(120),
  capabilities: providerCapabilitiesSchema,
  enabled: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const hostedToolKindSchema = z.enum([
  'web_search',
  'file_search',
  'code_interpreter',
  'image_generation',
])

export const skillMetadataSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(2_000),
  sourcePath: z.string().min(1).max(4_096),
})

export const agentDefinitionSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400),
  instructions: z.string().trim().min(1).max(40_000),
  providerId: idSchema,
  model: z.string().trim().min(1).max(120),
  modelSettings: z.record(z.string(), z.unknown()),
  hostedTools: z.array(hostedToolKindSchema),
  mcpServerIds: z.array(idSchema),
  skillIds: z.array(idSchema).default([]),
  maxTurns: z.number().int().min(1).max(100),
  enabled: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const teamEdgeSchema = z.object({
  fromAgentId: idSchema,
  toAgentId: idSchema,
  kind: teamEdgeKindSchema,
  description: z.string().max(400),
})

export const teamDefinitionSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400),
  rootAgentId: idSchema,
  edges: z.array(teamEdgeSchema),
  maxTurns: z.number().int().min(1).max(100),
  enabled: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  sourcePath: z.string().min(1).max(4_096),
  sandboxImage: z.string().trim().min(1).max(240),
  snapshotPath: z.string().max(4_096).optional(),
  status: z.enum(['ready', 'docker_unavailable', 'dirty', 'syncing', 'error']),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const conversationSchema = z
  .object({
    id: idSchema,
    title: z.string().trim().min(1).max(160),
    targetType: z.enum(['agent', 'team']),
    targetId: idSchema,
    providerId: idSchema.optional(),
    model: z.string().trim().min(1).max(120).optional(),
    workspaceId: idSchema.optional(),
    archived: z.boolean(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })
  .superRefine((conversation, context) => {
    if (Boolean(conversation.providerId) !== Boolean(conversation.model)) {
      context.addIssue({
        code: 'custom',
        message: '会话 Provider 与模型必须同时配置',
      })
    }
    if (
      conversation.targetType === 'team' &&
      (conversation.providerId || conversation.model)
    ) {
      context.addIssue({
        code: 'custom',
        message: '团队会话不能覆盖 Provider 或模型',
      })
    }
  })

export const messageSchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  runId: idSchema.optional(),
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string(),
  itemType: z.string().max(120),
  sequence: z.number().int().nonnegative(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: isoDateSchema,
})

export const runSchema = z.object({
  id: idSchema,
  conversationId: idSchema.optional(),
  taskId: idSchema.optional(),
  status: runStatusSchema,
  targetType: z.enum(['agent', 'team']),
  targetId: idSchema,
  providerId: idSchema.optional(),
  model: z.string().trim().min(1).max(120).optional(),
  workspaceId: idSchema.optional(),
  input: z.string(),
  output: z.string(),
  error: z.string().optional(),
  definitionSnapshot: z.record(z.string(), z.unknown()),
  serializedState: z.string().optional(),
  runtimeVersion: z.string(),
  usage: z.record(z.string(), z.unknown()),
  startedAt: isoDateSchema.optional(),
  finishedAt: isoDateSchema.optional(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const approvalRequestSchema = z.object({
  id: idSchema,
  runId: idSchema,
  toolName: z.string().min(1).max(200),
  risk: riskLevelSchema,
  arguments: z.record(z.string(), z.unknown()),
  summary: z.string().max(2_000),
  status: z.enum(['pending', 'approved', 'rejected', 'superseded']),
  createdAt: isoDateSchema,
  resolvedAt: isoDateSchema.optional(),
})

export const mcpServerConfigSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  transport: mcpTransportSchema,
  command: z.string().max(2_048).optional(),
  args: z.array(z.string().max(2_048)),
  url: z.url().optional(),
  environmentSecretRef: idSchema.optional(),
  headersSecretRef: idSchema.optional(),
  allowedTools: z.array(z.string().max(200)),
  blockedTools: z.array(z.string().max(200)),
  requireApproval: z.boolean(),
  platform: z.enum(['any', 'windows', 'linux']),
  enabled: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const scheduleSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('once'),
    runAt: isoDateSchema,
  }),
  z.object({
    type: z.literal('cron'),
    expression: z.string().trim().min(1).max(120),
  }),
])

export const scheduledTaskSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  targetType: z.enum(['agent', 'team']),
  targetId: idSchema,
  workspaceId: idSchema.optional(),
  prompt: z.string().trim().min(1).max(40_000),
  schedule: scheduleSchema,
  timezone: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  nextRunAt: isoDateSchema.optional(),
  lastRunAt: isoDateSchema.optional(),
  lastStatus: runStatusSchema.optional(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})

export const appSettingsSchema = z.object({
  tracingEnabled: z.boolean(),
  traceSensitiveData: z.boolean(),
  maxConcurrentRuns: z.number().int().min(1).max(8),
  closeToTray: z.boolean(),
  theme: z.enum(['system', 'light', 'dark']),
})

export const runtimeEventSchema = z.object({
  id: idSchema,
  runId: idSchema,
  sequence: z.number().int().nonnegative(),
  type: z.enum([
    'run.started',
    'run.delta',
    'run.item',
    'run.agent_changed',
    'run.tool_pending',
    'run.approval_resolved',
    'run.tool_started',
    'run.tool_finished',
    'run.usage',
    'run.completed',
    'run.failed',
    'run.cancelled',
    'run.interrupted',
  ]),
  data: z.record(z.string(), z.unknown()),
  createdAt: isoDateSchema,
})

export const auditEventSchema = z.object({
  id: idSchema,
  operationId: idSchema,
  operation: z.string().min(1).max(80),
  outcome: z.enum(['started', 'succeeded', 'failed']),
  targetType: z.string().min(1).max(80).optional(),
  targetId: idSchema.optional(),
  error: z.string().max(2_000).optional(),
  createdAt: isoDateSchema,
})

export const diagnosticsSchema = z.object({
  runtimeReady: z.boolean(),
  databaseReady: z.boolean(),
  database: z.object({
    integrity: z.literal('ok'),
    schemaVersion: z.number().int().nonnegative(),
    latestSchemaVersion: z.number().int().nonnegative(),
    sizeBytes: z.number().int().nonnegative(),
    walSizeBytes: z.number().int().nonnegative(),
    backupCount: z.number().int().nonnegative(),
    lastBackupAt: isoDateSchema.optional(),
    lastBackupError: z.string().optional(),
  }),
  docker: z.object({
    installed: z.boolean(),
    reachable: z.boolean(),
    version: z.string().optional(),
    error: z.string().optional(),
  }),
  secureStorage: z.object({
    available: z.boolean(),
    persistent: z.boolean(),
    backend: z.string(),
  }),
  platform: z.string(),
  appVersion: z.string(),
})

export const runtimeHostStatusSchema = z.object({
  state: z.enum(['starting', 'ready', 'offline']),
  error: z.string().max(2_000).optional(),
  changedAt: isoDateSchema,
})

export const bootstrapDataSchema = z.object({
  providers: z.array(providerProfileSchema),
  agents: z.array(agentDefinitionSchema),
  skills: z.array(skillMetadataSchema),
  teams: z.array(teamDefinitionSchema),
  conversations: z.array(conversationSchema),
  workspaces: z.array(workspaceSchema),
  mcpServers: z.array(mcpServerConfigSchema),
  tasks: z.array(scheduledTaskSchema),
  pendingApprovals: z.array(approvalRequestSchema),
  settings: appSettingsSchema,
})

export const databaseBackupFileNameSchema = z
  .string()
  .regex(/^agentos-[A-Za-z0-9._-]+\.db$/)

export const databaseBackupSchema = z.object({
  fileName: databaseBackupFileNameSchema,
  createdAt: isoDateSchema,
  sizeBytes: z.number().int().nonnegative(),
})

export const databaseBackupExportResultSchema = z.object({
  exported: z.boolean(),
  fileName: databaseBackupFileNameSchema,
})

export const databaseRestoreResultSchema = z.object({
  restored: z.boolean(),
  sourceName: z.string().min(1).max(255).optional(),
  rollbackFileName: databaseBackupFileNameSchema.optional(),
})

export const logStatusSchema = z.object({
  persistent: z.boolean(),
  fileCount: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
  maxFiles: z.number().int().positive(),
  maxFileSizeBytes: z.number().int().positive(),
  lastError: z.string().max(2_000).optional(),
})

export const logExportResultSchema = z.object({
  exported: z.boolean(),
})

export const rendererLogEntrySchema = z.object({
  level: z.enum(['warn', 'error']),
  message: z.string().trim().min(1).max(2_000),
  context: z.string().trim().min(1).max(500),
})

export const localAttachmentSchema = z.object({
  name: z.string().min(1).max(255),
  content: z.string().max(40_000),
  sizeBytes: z.number().int().nonnegative(),
})

const entityNameSchema = z.enum([
  'providers',
  'agents',
  'skills',
  'teams',
  'conversations',
  'workspaces',
  'mcpServers',
  'tasks',
])

export const runtimeRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bootstrap.get') }),
  z.object({ type: z.literal('diagnostics.get') }),
  z.object({ type: z.literal('database.backup') }),
  z.object({
    type: z.literal('database.backupExported'),
    fileName: databaseBackupFileNameSchema,
  }),
  z.object({ type: z.literal('database.restored') }),
  z.object({ type: z.literal('logs.exported') }),
  z.object({
    type: z.literal('audit.list'),
    limit: z.number().int().min(1).max(200),
  }),
  z.object({ type: z.literal('entity.list'), entity: entityNameSchema }),
  z.object({
    type: z.literal('provider.save'),
    provider: providerProfileSchema,
  }),
  z.object({ type: z.literal('provider.delete'), id: idSchema }),
  z.object({ type: z.literal('provider.test'), id: idSchema }),
  z.object({ type: z.literal('agent.save'), agent: agentDefinitionSchema }),
  z.object({ type: z.literal('agent.delete'), id: idSchema }),
  z.object({ type: z.literal('team.save'), team: teamDefinitionSchema }),
  z.object({ type: z.literal('team.delete'), id: idSchema }),
  z.object({
    type: z.literal('conversation.create'),
    conversation: conversationSchema,
  }),
  z.object({
    type: z.literal('conversation.update'),
    conversation: conversationSchema,
  }),
  z.object({ type: z.literal('conversation.get'), id: idSchema }),
  z.object({ type: z.literal('conversation.delete'), id: idSchema }),
  z.object({
    type: z.literal('run.start'),
    conversationId: idSchema,
    input: runInputSchema,
  }),
  z.object({ type: z.literal('run.cancel'), runId: idSchema }),
  z.object({
    type: z.literal('run.resolveApproval'),
    runId: idSchema,
    approvalId: idSchema,
    decision: z.enum(['approve', 'reject']),
    rememberForRun: z.boolean(),
    message: z.string().max(2_000).optional(),
  }),
  z.object({
    type: z.literal('run.events'),
    runId: idSchema,
    afterSequence: z.number().int().min(-1),
  }),
  z.object({
    type: z.literal('mcp.save'),
    server: mcpServerConfigSchema,
  }),
  z.object({ type: z.literal('mcp.delete'), id: idSchema }),
  z.object({ type: z.literal('mcp.test'), id: idSchema }),
  z.object({
    type: z.literal('workspace.save'),
    workspace: workspaceSchema,
  }),
  z.object({ type: z.literal('workspace.delete'), id: idSchema }),
  z.object({ type: z.literal('workspace.diff'), id: idSchema }),
  z.object({
    type: z.literal('workspace.sync'),
    id: idSchema,
    paths: z.array(relativeFilePathSchema),
  }),
  z.object({ type: z.literal('workspace.revert'), syncId: idSchema }),
  z.object({
    type: z.literal('task.save'),
    task: scheduledTaskSchema,
  }),
  z.object({ type: z.literal('task.delete'), id: idSchema }),
  z.object({ type: z.literal('task.runNow'), id: idSchema }),
  z.object({
    type: z.literal('settings.update'),
    settings: appSettingsSchema,
  }),
])

export const runtimeEnvelopeSchema = z.object({
  requestId: idSchema,
  request: runtimeRequestSchema,
})

export const runtimeResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    requestId: idSchema,
    data: z.unknown(),
  }),
  z.object({
    ok: z.literal(false),
    requestId: idSchema,
    error: z.string(),
    code: z.string(),
  }),
])

export const secretOperationSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('secret.save'),
    value: z.string().min(1).max(100_000),
    previousRef: idSchema.optional(),
  }),
  z.object({ type: z.literal('secret.delete'), secretRef: idSchema }),
  z.object({ type: z.literal('secret.status') }),
])

export const providerConfigurationSaveSchema = z.object({
  provider: providerProfileSchema,
  secret: z.string().min(1).max(100_000).optional(),
})

export const mcpConfigurationSaveSchema = z.object({
  server: mcpServerConfigSchema,
  environmentSecret: z.string().min(1).max(100_000).optional(),
  headersSecret: z.string().min(1).max(100_000).optional(),
})

export const secretCleanupSummarySchema = z.object({
  deleted: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  deferred: z.boolean(),
})

export const providerConfigurationResultSchema = z.object({
  value: providerProfileSchema,
  secretCleanup: secretCleanupSummarySchema,
})

export const mcpConfigurationResultSchema = z.object({
  value: mcpServerConfigSchema,
  secretCleanup: secretCleanupSummarySchema,
})

export type ProviderProfile = z.infer<typeof providerProfileSchema>
export type AgentDefinition = z.infer<typeof agentDefinitionSchema>
export type SkillMetadata = z.infer<typeof skillMetadataSchema>
export type TeamDefinition = z.infer<typeof teamDefinitionSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type Conversation = z.infer<typeof conversationSchema>
export type Message = z.infer<typeof messageSchema>
export type Run = z.infer<typeof runSchema>
export type ApprovalRequest = z.infer<typeof approvalRequestSchema>
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>
export type AppSettings = z.infer<typeof appSettingsSchema>
export type RuntimeEvent = z.infer<typeof runtimeEventSchema>
export type AuditEvent = z.infer<typeof auditEventSchema>
export type Diagnostics = z.infer<typeof diagnosticsSchema>
export type DatabaseBackup = z.infer<typeof databaseBackupSchema>
export type DatabaseBackupExportResult = z.infer<
  typeof databaseBackupExportResultSchema
>
export type DatabaseRestoreResult = z.infer<
  typeof databaseRestoreResultSchema
>
export type LocalAttachment = z.infer<typeof localAttachmentSchema>
export type LogStatus = z.infer<typeof logStatusSchema>
export type LogExportResult = z.infer<typeof logExportResultSchema>
export type RendererLogEntry = z.infer<typeof rendererLogEntrySchema>
export type RuntimeHostStatus = z.infer<typeof runtimeHostStatusSchema>
export type BootstrapData = z.infer<typeof bootstrapDataSchema>
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>
export type RuntimeResponse = z.infer<typeof runtimeResponseSchema>
export type SecretOperation = z.infer<typeof secretOperationSchema>
export type ProviderConfigurationSave = z.infer<
  typeof providerConfigurationSaveSchema
>
export type McpConfigurationSave = z.infer<typeof mcpConfigurationSaveSchema>
export type SecretCleanupSummary = z.infer<typeof secretCleanupSummarySchema>
export type ProviderConfigurationResult = z.infer<
  typeof providerConfigurationResultSchema
>
export type McpConfigurationResult = z.infer<
  typeof mcpConfigurationResultSchema
>

export interface DesktopBridge {
  runtime: {
    invoke(request: RuntimeRequest): Promise<unknown>
    subscribe(listener: (event: RuntimeEvent) => void): () => void
    subscribeStatus(listener: (status: RuntimeHostStatus) => void): () => void
    restart(): Promise<void>
  }
  configuration: {
    saveProvider(input: ProviderConfigurationSave): Promise<ProviderConfigurationResult>
    deleteProvider(id: string): Promise<{ deleted: boolean; secretCleanup: SecretCleanupSummary }>
    saveMcp(input: McpConfigurationSave): Promise<McpConfigurationResult>
    deleteMcp(id: string): Promise<{ deleted: boolean; secretCleanup: SecretCleanupSummary }>
  }
  backups: {
    export(fileName: string): Promise<DatabaseBackupExportResult>
    restore(): Promise<DatabaseRestoreResult>
  }
  logs: {
    status(): Promise<LogStatus>
    export(): Promise<LogExportResult>
    capture(entry: RendererLogEntry): Promise<boolean>
  }
  dialogs: {
    selectWorkspace(): Promise<string | null>
    selectFiles(): Promise<LocalAttachment[]>
  }
  app: {
    quit(): Promise<void>
  }
}
