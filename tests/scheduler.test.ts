import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { scheduledJobs } from 'croner'
import type {
  Run,
  ScheduledTask,
} from '../src/shared/contracts'
import type { AgentService } from '../src/runtime/agent-service'
import type { AgentOSDatabase } from '../src/runtime/database'
import { TaskScheduler } from '../src/runtime/scheduler'

const schedulers: TaskScheduler[] = []

function task(id: string = crypto.randomUUID()): ScheduledTask {
  const createdAt = new Date().toISOString()
  return {
    id,
    name: `任务 ${id}`,
    targetType: 'agent',
    targetId: 'assistant-default',
    prompt: '执行测试',
    schedule: { type: 'cron', expression: '0 0 1 1 *' },
    timezone: 'UTC',
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

class SchedulerDatabase {
  readonly tasks = new Map<string, ScheduledTask>()
  readonly runs = new Map<string, Run>()

  listTasks(): ScheduledTask[] {
    return [...this.tasks.values()]
  }

  getTask(id: string): ScheduledTask | null {
    return this.tasks.get(id) ?? null
  }

  saveTask(value: ScheduledTask): void {
    this.tasks.set(value.id, value)
  }

  listRuns(): Run[] {
    return [...this.runs.values()]
  }

  hasActiveTaskRun(taskId: string): boolean {
    return [...this.runs.values()].some(
      (run) =>
        run.taskId === taskId &&
        ['queued', 'running', 'awaiting_approval'].includes(run.status),
    )
  }

  deleteEntity(_entity: string, id: string): boolean {
    return this.tasks.delete(id)
  }
}

function createScheduler(database: SchedulerDatabase) {
  const startedTaskIds: string[] = []
  const agentService = {
    startTaskRun: async (taskId: string) => {
      startedTaskIds.push(taskId)
      return {} as Run
    },
  } as AgentService
  const scheduler = new TaskScheduler(
    database as unknown as AgentOSDatabase,
    agentService,
  )
  schedulers.push(scheduler)
  return { scheduler, startedTaskIds }
}

afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.stop()
})

describe('TaskScheduler reliability', () => {
  test('keeps the existing job active when a replacement cron is invalid', () => {
    const database = new SchedulerDatabase()
    const value = task()
    const { scheduler } = createScheduler(database)
    scheduler.schedule(value)
    const currentJob = scheduledJobs.find(
      (job) => job.name === `agentos:${value.id}`,
    )
    if (!currentJob) throw new Error('测试计划任务未创建')

    expect(() =>
      scheduler.schedule({
        ...value,
        schedule: { type: 'cron', expression: 'invalid cron' },
      }),
    ).toThrow()
    expect(currentJob.isRunning()).toBe(true)
    expect(
      scheduledJobs.find((job) => job.name === `agentos:${value.id}`),
    ).toBe(currentJob)
  })

  test('marks an overlapping trigger as missed instead of duplicating a run', async () => {
    const database = new SchedulerDatabase()
    const value = task()
    const { scheduler, startedTaskIds } = createScheduler(database)
    scheduler.schedule(value)
    database.runs.set('active-run', {
      id: 'active-run',
      taskId: value.id,
      status: 'running',
      targetType: 'agent',
      targetId: 'assistant-default',
      input: 'test',
      output: '',
      definitionSnapshot: {},
      runtimeVersion: 'test',
      usage: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    const job = scheduledJobs.find(
      (candidate) => candidate.name === `agentos:${value.id}`,
    )
    if (!job) throw new Error('测试计划任务未创建')

    await job.trigger()

    expect(startedTaskIds).toEqual([])
    expect(database.getTask(value.id)?.lastStatus).toBe('missed')
    expect(database.getTask(value.id)?.enabled).toBe(true)
  })

  test('prevents overlapping manual runs and records a successful enqueue', async () => {
    const database = new SchedulerDatabase()
    const value = task()
    database.tasks.set(value.id, value)
    const { scheduler, startedTaskIds } = createScheduler(database)
    database.runs.set('active-run', {
      id: 'active-run',
      taskId: value.id,
      status: 'awaiting_approval',
      targetType: 'agent',
      targetId: 'assistant-default',
      input: 'test',
      output: '',
      definitionSnapshot: {},
      runtimeVersion: 'test',
      usage: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    await expect(scheduler.runNow(value.id)).rejects.toThrow(
      '该计划任务已有运行中的实例',
    )
    database.runs.clear()
    await scheduler.runNow(value.id)

    expect(startedTaskIds).toEqual([value.id])
    expect(database.getTask(value.id)?.lastStatus).toBe('queued')
    expect(database.getTask(value.id)?.lastRunAt).toBeDefined()
  })

  test('isolates an invalid persisted task while restoring valid jobs', () => {
    const database = new SchedulerDatabase()
    const invalid = {
      ...task('invalid-task'),
      schedule: { type: 'cron', expression: 'invalid cron' } as const,
    }
    const valid = task('valid-task')
    database.tasks.set(invalid.id, invalid)
    database.tasks.set(valid.id, valid)
    const { scheduler } = createScheduler(database)
    const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      scheduler.start()
    } finally {
      errorSpy.mockRestore()
    }

    expect(database.getTask(invalid.id)?.enabled).toBe(false)
    expect(database.getTask(invalid.id)?.lastStatus).toBe('failed')
    expect(
      scheduledJobs.some((job) => job.name === `agentos:${valid.id}`),
    ).toBe(true)
  })
})
