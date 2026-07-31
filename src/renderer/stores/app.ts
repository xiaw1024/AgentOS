import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { toast } from 'vue-sonner'
import {
  approvalRequestSchema,
  bootstrapDataSchema,
  diagnosticsSchema,
  runtimeEventSchema,
  runtimeHostStatusSchema,
  type ApprovalRequest,
  type BootstrapData,
  type Diagnostics,
  type RuntimeEvent,
  type RuntimeHostStatus,
} from '@shared/contracts'

export type ToastTone = 'info' | 'success' | 'error'

const MAX_EVENTS_PER_RUN = 500
const STREAM_CLEANUP_DELAY_MS = 30_000

export const useAppStore = defineStore('app', () => {
  const data = ref<BootstrapData | null>(null)
  const diagnostics = ref<Diagnostics | null>(null)
  const loading = shallowRef(false)
  const restartingRuntime = shallowRef(false)
  const initialized = shallowRef(false)
  const runtimeStatus = shallowRef<RuntimeHostStatus>({
    state: 'offline',
    changedAt: new Date().toISOString(),
  })
  const eventsByRun = ref<Record<string, RuntimeEvent[]>>({})
  const streamedOutputByRun = ref<Record<string, string>>({})
  let unsubscribe: (() => void) | null = null
  let unsubscribeStatus: (() => void) | null = null
  const streamCleanupTimers = new Map<string, number>()

  const providers = computed(() => data.value?.providers ?? [])
  const agents = computed(() => data.value?.agents ?? [])
  const skills = computed(() => data.value?.skills ?? [])
  const teams = computed(() => data.value?.teams ?? [])
  const conversations = computed(() => data.value?.conversations ?? [])
  const workspaces = computed(() => data.value?.workspaces ?? [])
  const mcpServers = computed(() => data.value?.mcpServers ?? [])
  const tasks = computed(() => data.value?.tasks ?? [])
  const settings = computed(() => data.value?.settings)
  const pendingApprovals = computed(() => data.value?.pendingApprovals ?? [])

  async function initialize(): Promise<void> {
    if (initialized.value) return
    initialized.value = true
    unsubscribe = window.desktop.runtime.subscribe(handleRuntimeEvent)
    unsubscribeStatus = window.desktop.runtime.subscribeStatus(handleRuntimeStatus)
    await refresh()
  }

  async function refresh(): Promise<boolean> {
    loading.value = true
    try {
      const [bootstrapResult, diagnosticsResult] = await Promise.all([
        window.desktop.runtime.invoke({ type: 'bootstrap.get' }),
        window.desktop.runtime.invoke({ type: 'diagnostics.get' }),
      ])
      data.value = bootstrapDataSchema.parse(bootstrapResult)
      diagnostics.value = diagnosticsSchema.parse(diagnosticsResult)
      runtimeStatus.value = {
        state: 'ready',
        changedAt: new Date().toISOString(),
      }
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      diagnostics.value = null
      runtimeStatus.value = {
        state: 'offline',
        error: message,
        changedAt: new Date().toISOString(),
      }
      notify(message, 'error')
      return false
    } finally {
      loading.value = false
    }
  }

  function handleRuntimeStatus(rawStatus: RuntimeHostStatus): void {
    const status = runtimeHostStatusSchema.parse(rawStatus)
    runtimeStatus.value = status
    if (status.state === 'offline') diagnostics.value = null
  }

  async function restartRuntime(): Promise<boolean> {
    if (restartingRuntime.value) return false
    restartingRuntime.value = true
    try {
      await window.desktop.runtime.restart()
      const refreshed = await refresh()
      if (refreshed) notify('Runtime 已重新启动', 'success')
      return refreshed
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      runtimeStatus.value = {
        state: 'offline',
        error: message,
        changedAt: new Date().toISOString(),
      }
      notify(message, 'error')
      return false
    } finally {
      restartingRuntime.value = false
    }
  }

  function handleRuntimeEvent(rawEvent: RuntimeEvent): void {
    const event = runtimeEventSchema.parse(rawEvent)
    if (event.type === 'run.delta' && typeof event.data.delta === 'string') {
      streamedOutputByRun.value[event.runId] =
        (streamedOutputByRun.value[event.runId] ?? '') + event.data.delta
    } else {
      mergeRunEvents(event.runId, [event])
    }
    if (event.type === 'run.tool_pending') {
      const approval = approvalRequestSchema.safeParse(event.data.approval)
      if (approval.success && data.value) {
        data.value.pendingApprovals = [
          ...data.value.pendingApprovals.filter((item) => item.id !== approval.data.id),
          approval.data,
        ]
      }
    }
    if (
      event.type === 'run.completed' ||
      event.type === 'run.failed' ||
      event.type === 'run.cancelled' ||
      event.type === 'run.interrupted'
    ) {
      scheduleStreamCleanup(event.runId)
      void refresh()
    }
  }

  function mergeRunEvents(runId: string, incoming: RuntimeEvent[]): void {
    const merged = new Map(
      [...(eventsByRun.value[runId] ?? []), ...incoming]
        .filter((event) => event.type !== 'run.delta')
        .map((event) => [event.id, event]),
    )
    eventsByRun.value[runId] = [...merged.values()]
      .sort((left, right) => left.sequence - right.sequence)
      .slice(-MAX_EVENTS_PER_RUN)
  }

  function scheduleStreamCleanup(runId: string): void {
    const existing = streamCleanupTimers.get(runId)
    if (existing !== undefined) window.clearTimeout(existing)
    const timer = window.setTimeout(() => {
      delete streamedOutputByRun.value[runId]
      streamCleanupTimers.delete(runId)
    }, STREAM_CLEANUP_DELAY_MS)
    streamCleanupTimers.set(runId, timer)
  }

  function removeApprovalsForRun(runId: string): void {
    if (!data.value) return
    data.value.pendingApprovals = data.value.pendingApprovals.filter(
      (approval: ApprovalRequest) => approval.runId !== runId,
    )
  }

  function notify(message: string, tone: ToastTone = 'info'): void {
    if (tone === 'success') {
      toast.success(message)
      return
    }
    if (tone === 'error') {
      toast.error(message)
      return
    }
    toast.info(message)
  }

  function dispose(): void {
    unsubscribe?.()
    unsubscribe = null
    unsubscribeStatus?.()
    unsubscribeStatus = null
    for (const timer of streamCleanupTimers.values()) window.clearTimeout(timer)
    streamCleanupTimers.clear()
  }

  return {
    data,
    diagnostics,
    runtimeStatus,
    loading,
    restartingRuntime,
    eventsByRun,
    streamedOutputByRun,
    providers,
    agents,
    skills,
    teams,
    conversations,
    workspaces,
    mcpServers,
    tasks,
    settings,
    pendingApprovals,
    initialize,
    refresh,
    restartRuntime,
    notify,
    removeApprovalsForRun,
    mergeRunEvents,
    dispose,
  }
})
