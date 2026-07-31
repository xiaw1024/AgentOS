import { describe, expect, test } from 'bun:test'
import {
  agentDefinitionSchema,
  appSettingsSchema,
  auditEventSchema,
  conversationSchema,
  databaseBackupExportResultSchema,
  databaseRestoreResultSchema,
  databaseBackupSchema,
  diagnosticsSchema,
  providerProfileSchema,
  runtimeHostStatusSchema,
  runtimeRequestSchema,
  skillMetadataSchema,
} from '../src/shared/contracts'

describe('shared contracts', () => {
  test('provider profile only persists a secret reference', () => {
    const now = new Date().toISOString()
    const provider = providerProfileSchema.parse({
      id: 'provider-1',
      name: 'OpenAI',
      kind: 'openai',
      apiMode: 'responses',
      secretRef: 'secret-1',
      defaultModel: 'gpt-5.4-mini',
      capabilities: {
        responses: true,
        streaming: true,
        hostedTools: true,
        hostedMcp: true,
        tracing: true,
        websocket: true,
      },
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })

    expect(provider.secretRef).toBe('secret-1')
    expect(JSON.stringify(provider)).not.toContain('sk-')
  })

  test('supports discovered Skills and defaults legacy Agents to no Skills', () => {
    const now = new Date().toISOString()
    const agent = agentDefinitionSchema.parse({
      id: 'agent-1',
      name: 'Agent',
      description: '',
      instructions: '测试',
      providerId: 'provider-1',
      model: 'gpt-5.4-mini',
      modelSettings: {},
      hostedTools: [],
      mcpServerIds: [],
      maxTurns: 20,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })

    expect(agent.skillIds).toEqual([])
    expect(
      skillMetadataSchema.safeParse({
        id: 'api-review',
        name: 'api-review',
        description: '核对 API 契约',
        sourcePath: '/home/user/.agents/skills/api-review',
      }).success,
    ).toBe(true)
  })

  test('rejects unsafe or malformed runtime requests at the IPC boundary', () => {
    expect(
      runtimeRequestSchema.safeParse({
        type: 'workspace.sync',
        id: '',
        paths: ['../../outside'],
      }).success,
    ).toBe(false)
    expect(
      runtimeRequestSchema.safeParse({
        type: 'run.start',
        conversationId: 'conversation-1',
        input: '',
      }).success,
    ).toBe(false)
  })

  test('keeps tracing sensitive data disabled independently', () => {
    const settings = appSettingsSchema.parse({
      tracingEnabled: true,
      traceSensitiveData: false,
      maxConcurrentRuns: 2,
      closeToTray: true,
      theme: 'system',
    })
    expect(settings.tracingEnabled).toBe(true)
    expect(settings.traceSensitiveData).toBe(false)
  })

  test('validates Runtime host status messages before renderer state updates', () => {
    expect(
      runtimeHostStatusSchema.safeParse({
        state: 'offline',
        error: 'Runtime 已退出',
        changedAt: new Date().toISOString(),
      }).success,
    ).toBe(true)
    expect(
      runtimeHostStatusSchema.safeParse({
        state: 'unknown',
        changedAt: 'not-a-date',
      }).success,
    ).toBe(false)
  })

  test('validates database diagnostics and manual backup requests', () => {
    const createdAt = new Date().toISOString()
    expect(
      diagnosticsSchema.safeParse({
        runtimeReady: true,
        databaseReady: true,
        database: {
          integrity: 'ok',
          schemaVersion: 3,
          latestSchemaVersion: 3,
          sizeBytes: 4_096,
          walSizeBytes: 0,
          backupCount: 1,
          lastBackupAt: createdAt,
        },
        docker: { installed: false, reachable: false },
        secureStorage: {
          available: true,
          persistent: true,
          backend: 'safeStorage',
        },
        platform: 'linux',
        appVersion: '0.1.0',
      }).success,
    ).toBe(true)
    expect(
      runtimeRequestSchema.safeParse({ type: 'database.backup' }).success,
    ).toBe(true)
    expect(
      databaseBackupSchema.safeParse({
        fileName: 'agentos-backup.db',
        createdAt,
        sizeBytes: 4_096,
      }).success,
    ).toBe(true)
    expect(
      databaseBackupExportResultSchema.safeParse({
        exported: true,
        fileName: 'agentos-2026-07-31T12-00-00.000Z-manual-abcd1234.db',
      }).success,
    ).toBe(true)
    expect(
      databaseRestoreResultSchema.safeParse({
        restored: true,
        sourceName: 'selected-backup.db',
        rollbackFileName:
          'agentos-2026-07-31T12-00-00.000Z-pre-restore-abcd1234.db',
      }).success,
    ).toBe(true)
    expect(
      runtimeRequestSchema.safeParse({ type: 'database.restored' }).success,
    ).toBe(true)
    expect(
      runtimeRequestSchema.safeParse({
        type: 'database.backupExported',
        fileName: '../agentos.db',
      }).success,
    ).toBe(false)
  })

  test('validates operation audit records and bounded audit queries', () => {
    const createdAt = new Date().toISOString()
    expect(
      auditEventSchema.safeParse({
        id: 'audit-1',
        operationId: 'operation-1',
        operation: 'workspace.sync',
        outcome: 'succeeded',
        targetType: 'workspace',
        targetId: 'workspace-1',
        createdAt,
      }).success,
    ).toBe(true)
    expect(
      runtimeRequestSchema.safeParse({ type: 'audit.list', limit: 100 }).success,
    ).toBe(true)
    expect(
      runtimeRequestSchema.safeParse({ type: 'audit.list', limit: 1_000 }).success,
    ).toBe(false)
  })

  test('supports a Provider and model override for single-Agent conversations', () => {
    const now = new Date().toISOString()
    const conversation = conversationSchema.parse({
      id: 'conversation-1',
      title: 'DeepSeek 会话',
      targetType: 'agent',
      targetId: 'assistant-default',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      archived: false,
      createdAt: now,
      updatedAt: now,
    })

    expect(conversation.providerId).toBe('deepseek')
    expect(conversation.model).toBe('deepseek-v4-flash')
    expect(
      runtimeRequestSchema.safeParse({
        type: 'conversation.update',
        conversation,
      }).success,
    ).toBe(true)
  })

  test('rejects incomplete overrides and Provider overrides for team conversations', () => {
    const now = new Date().toISOString()
    const baseConversation = {
      id: 'conversation-1',
      title: '会话',
      targetId: 'target-1',
      archived: false,
      createdAt: now,
      updatedAt: now,
    }

    expect(
      conversationSchema.safeParse({
        ...baseConversation,
        targetType: 'agent',
        providerId: 'deepseek',
      }).success,
    ).toBe(false)
    expect(
      conversationSchema.safeParse({
        ...baseConversation,
        targetType: 'team',
        providerId: 'deepseek',
        model: 'deepseek-v4-flash',
      }).success,
    ).toBe(false)
  })
})
