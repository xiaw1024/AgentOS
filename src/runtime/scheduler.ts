import { Cron } from 'croner'
import type { ScheduledTask } from '@shared/contracts'
import type { AgentService } from './agent-service'
import type { AgentOSDatabase } from './database'

export class TaskScheduler {
  readonly #database: AgentOSDatabase
  readonly #agentService: AgentService
  readonly #jobs = new Map<string, Cron>()

  constructor(database: AgentOSDatabase, agentService: AgentService) {
    this.#database = database
    this.#agentService = agentService
  }

  start(): void {
    for (const task of this.#database.listTasks()) {
      try {
        this.schedule(task)
      } catch (error) {
        console.error(`[scheduler] 无法恢复计划任务 ${task.name}：`, error)
        const failed: ScheduledTask = {
          ...task,
          enabled: false,
          lastStatus: 'failed',
          updatedAt: new Date().toISOString(),
        }
        delete failed.nextRunAt
        try {
          this.#database.saveTask(failed)
        } catch (saveError) {
          console.error(
            `[scheduler] 无法停用异常计划任务 ${task.name}：`,
            saveError,
          )
        }
      }
    }
  }

  stop(): void {
    for (const job of this.#jobs.values()) job.stop()
    this.#jobs.clear()
  }

  schedule(task: ScheduledTask): ScheduledTask {
    if (!task.enabled) {
      const disabled = { ...task }
      delete disabled.nextRunAt
      this.#database.saveTask(disabled)
      this.#jobs.get(task.id)?.stop()
      this.#jobs.delete(task.id)
      return disabled
    }

    if (task.schedule.type === 'once') {
      const runAt = new Date(task.schedule.runAt)
      if (runAt.getTime() <= Date.now()) {
        const missed: ScheduledTask = {
          ...task,
          enabled: false,
          lastRunAt: task.schedule.runAt,
          lastStatus: 'missed',
          updatedAt: new Date().toISOString(),
        }
        delete missed.nextRunAt
        this.#database.saveTask(missed)
        this.#jobs.get(task.id)?.stop()
        this.#jobs.delete(task.id)
        return missed
      }
    }

    const job = new Cron(
      task.schedule.type === 'once' ? new Date(task.schedule.runAt) : task.schedule.expression,
      {
        name: `agentos:${task.id}`,
        timezone: task.timezone,
        paused: true,
        protect: true,
        catch: (error) => console.error(`[scheduler] ${task.name}:`, error),
      },
      () => this.#run(task.id),
    )
    const nextRun = job.nextRun()
    const scheduled: ScheduledTask = {
      ...task,
      ...(nextRun ? { nextRunAt: nextRun.toISOString() } : {}),
    }
    try {
      this.#database.saveTask(scheduled)
    } catch (error) {
      job.stop()
      throw error
    }
    this.#jobs.get(task.id)?.stop()
    this.#jobs.set(task.id, job)
    job.resume()
    return scheduled
  }

  delete(taskId: string): boolean {
    this.#jobs.get(taskId)?.stop()
    this.#jobs.delete(taskId)
    return this.#database.deleteEntity('tasks', taskId)
  }

  async runNow(taskId: string): Promise<unknown> {
    const task = this.#database.getTask(taskId)
    if (!task) throw new Error('计划任务不存在')
    if (this.#database.hasActiveTaskRun(taskId)) {
      throw new Error('该计划任务已有运行中的实例，请等待其结束后重试')
    }
    const startedAt = new Date().toISOString()
    try {
      const run = await this.#agentService.startTaskRun(taskId)
      this.#database.saveTask({
        ...task,
        lastRunAt: startedAt,
        lastStatus: 'queued',
        updatedAt: startedAt,
      })
      return run
    } catch (error) {
      this.#database.saveTask({
        ...task,
        lastRunAt: startedAt,
        lastStatus: 'failed',
        updatedAt: startedAt,
      })
      throw error
    }
  }

  async #run(taskId: string): Promise<void> {
    const task = this.#database.getTask(taskId)
    if (!task || !task.enabled) return
    const startedAt = new Date().toISOString()
    const job = this.#jobs.get(taskId)
    const nextRun = job?.nextRun()
    if (this.#database.hasActiveTaskRun(taskId)) {
      const missed: ScheduledTask = {
        ...task,
        lastRunAt: startedAt,
        lastStatus: 'missed',
        updatedAt: startedAt,
        ...(nextRun ? { nextRunAt: nextRun.toISOString() } : {}),
        ...(task.schedule.type === 'once' ? { enabled: false } : {}),
      }
      if (task.schedule.type === 'once') delete missed.nextRunAt
      this.#database.saveTask(missed)
      return
    }
    try {
      await this.#agentService.startTaskRun(taskId)
      const updated: ScheduledTask = {
        ...task,
        lastRunAt: startedAt,
        lastStatus: 'queued',
        updatedAt: startedAt,
        ...(nextRun ? { nextRunAt: nextRun.toISOString() } : {}),
        ...(task.schedule.type === 'once' ? { enabled: false } : {}),
      }
      if (task.schedule.type === 'once') delete updated.nextRunAt
      this.#database.saveTask(updated)
    } catch (error) {
      const failed: ScheduledTask = {
        ...task,
        lastRunAt: startedAt,
        lastStatus: 'failed',
        updatedAt: startedAt,
        ...(nextRun ? { nextRunAt: nextRun.toISOString() } : {}),
        ...(task.schedule.type === 'once' ? { enabled: false } : {}),
      }
      if (task.schedule.type === 'once') delete failed.nextRunAt
      this.#database.saveTask(failed)
      throw error
    }
  }
}
