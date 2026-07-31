import { describe, expect, test } from 'bun:test'
import type {
  Run,
  RuntimeEvent,
  ScheduledTask,
} from '../src/shared/contracts'
import { AgentService } from '../src/runtime/agent-service'
import type { AgentOSDatabase } from '../src/runtime/database'
import type { WorkspaceService } from '../src/runtime/workspace-service'

const createdAt = new Date(Date.now() - 60_000).toISOString()

function run(
  id: string,
  status: Run['status'],
  taskId?: string,
): Run {
  return {
    id,
    ...(taskId ? { taskId } : {}),
    status,
    targetType: 'agent',
    targetId: 'assistant-default',
    input: '测试运行恢复',
    output: '',
    definitionSnapshot: {},
    runtimeVersion: 'test',
    usage: {},
    createdAt,
    updatedAt: createdAt,
  }
}

class RecoveryDatabase {
  readonly runs = new Map<string, Run>()
  readonly tasks = new Map<string, ScheduledTask>()
  readonly events = new Map<string, RuntimeEvent[]>()
  readonly supersededRuns: string[] = []

  listRuns(): Run[] {
    return [...this.runs.values()]
  }

  getRun(id: string): Run | null {
    return this.runs.get(id) ?? null
  }

  saveRun(value: Run): void {
    this.runs.set(value.id, value)
  }

  getTask(id: string): ScheduledTask | null {
    return this.tasks.get(id) ?? null
  }

  saveTask(value: ScheduledTask): void {
    this.tasks.set(value.id, value)
  }

  supersedePendingApprovals(runId: string): void {
    this.supersededRuns.push(runId)
  }

  listEvents(runId: string, afterSequence = -1): RuntimeEvent[] {
    return (this.events.get(runId) ?? []).filter(
      (event) => event.sequence > afterSequence,
    )
  }

  saveEvent(event: RuntimeEvent): void {
    this.events.set(event.runId, [...(this.events.get(event.runId) ?? []), event])
  }
}

describe('AgentService startup recovery', () => {
  test('marks abandoned runs as interrupted and keeps approval runs resumable', () => {
    const database = new RecoveryDatabase()
    const task: ScheduledTask = {
      id: 'scheduled-task',
      name: '恢复测试任务',
      targetType: 'agent',
      targetId: 'assistant-default',
      prompt: '测试',
      schedule: {
        type: 'cron',
        expression: '0 * * * *',
      },
      timezone: 'Asia/Shanghai',
      enabled: true,
      createdAt,
      updatedAt: createdAt,
    }
    database.tasks.set(task.id, task)
    database.runs.set('queued-run', run('queued-run', 'queued', task.id))
    database.runs.set('running-run', run('running-run', 'running'))
    database.runs.set('approval-run', run('approval-run', 'awaiting_approval'))

    const service = new AgentService({
      database: database as unknown as AgentOSDatabase,
      workspaceService: {} as WorkspaceService,
      resolveSecret: async () => null,
      emit: () => undefined,
      notify: () => undefined,
      userDataPath: '/tmp/agentos-run-recovery-test',
      runtimeVersion: 'test',
    })

    const recovered = service.recoverAbandonedRuns()

    expect(recovered.map((item) => item.id).sort()).toEqual([
      'queued-run',
      'running-run',
    ])
    expect(database.getRun('queued-run')?.status).toBe('interrupted')
    expect(database.getRun('running-run')?.status).toBe('interrupted')
    expect(database.getRun('approval-run')?.status).toBe('awaiting_approval')
    expect(database.getTask(task.id)?.lastStatus).toBe('interrupted')
    expect(database.listEvents('queued-run')).toHaveLength(1)
    expect(database.listEvents('queued-run')[0]?.type).toBe('run.interrupted')
    expect(database.listEvents('running-run')[0]?.data.previousStatus).toBe('running')
    expect(database.supersededRuns.sort()).toEqual(['queued-run', 'running-run'])

    expect(service.recoverAbandonedRuns()).toEqual([])
    expect(database.listEvents('queued-run')).toHaveLength(1)
  })
})
