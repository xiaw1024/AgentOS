import path from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import {
  runtimeEventSchema,
  runtimeResponseSchema,
  type RuntimeEvent,
  type RuntimeHostStatus,
  type RuntimeRequest,
  type RuntimeResponse,
} from '@shared/contracts'
import type { SecretVault } from './secret-vault'

type RuntimeMessage =
  | { kind: 'ready' }
  | { kind: 'response'; response: RuntimeResponse }
  | { kind: 'event'; event: RuntimeEvent }
  | { kind: 'secret.request'; requestId: string; secretRef: string }
  | { kind: 'notification'; title: string; body: string }

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

type RuntimeProcessFactory = (
  modulePath: string,
  args: string[],
  options: Electron.ForkOptions,
) => UtilityProcess

export interface RuntimeHostOptions {
  startupTimeoutMs?: number
  shutdownTimeoutMs?: number
  requestTimeoutMs?: (request: RuntimeRequest) => number
  processFactory?: RuntimeProcessFactory
}

const DEFAULT_STARTUP_TIMEOUT_MS = 20_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 6_000
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const LONG_REQUEST_TIMEOUT_MS = 10 * 60_000
const TEST_REQUEST_TIMEOUT_MS = 30_000
const LONG_REQUEST_TYPES = new Set<RuntimeRequest['type']>([
  'database.backup',
  'workspace.save',
  'workspace.delete',
  'workspace.diff',
  'workspace.sync',
  'workspace.revert',
])
const CONNECTION_TEST_TYPES = new Set<RuntimeRequest['type']>([
  'provider.test',
  'mcp.test',
  'diagnostics.get',
])

function defaultRequestTimeoutMs(request: RuntimeRequest): number {
  if (LONG_REQUEST_TYPES.has(request.type)) return LONG_REQUEST_TIMEOUT_MS
  if (CONNECTION_TEST_TYPES.has(request.type)) return TEST_REQUEST_TIMEOUT_MS
  return DEFAULT_REQUEST_TIMEOUT_MS
}

function runtimeError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

function runtimeEnvironment(): Record<string, string> {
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

export class RuntimeHost {
  readonly #secretVault: SecretVault
  readonly #userDataPath: string
  readonly #appVersion: string
  readonly #pending = new Map<string, PendingRequest>()
  readonly #eventListeners = new Set<(event: RuntimeEvent) => void>()
  readonly #notificationListeners = new Set<(title: string, body: string) => void>()
  readonly #statusListeners = new Set<(status: RuntimeHostStatus) => void>()
  readonly #startupTimeoutMs: number
  readonly #shutdownTimeoutMs: number
  readonly #requestTimeoutMs: (request: RuntimeRequest) => number
  readonly #processFactory: RuntimeProcessFactory
  #child: UtilityProcess | null = null
  #readyPromise: Promise<void> | null = null
  #resolveReady: (() => void) | null = null
  #rejectReady: ((error: Error) => void) | null = null
  #readyTimeout: NodeJS.Timeout | null = null
  #stopPromise: Promise<void> | null = null
  #status: RuntimeHostStatus = {
    state: 'offline',
    changedAt: new Date().toISOString(),
  }

  constructor(
    secretVault: SecretVault,
    userDataPath: string,
    appVersion: string,
    options: RuntimeHostOptions = {},
  ) {
    this.#secretVault = secretVault
    this.#userDataPath = userDataPath
    this.#appVersion = appVersion
    this.#startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
    this.#shutdownTimeoutMs =
      options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS
    this.#requestTimeoutMs = options.requestTimeoutMs ?? defaultRequestTimeoutMs
    this.#processFactory =
      options.processFactory ??
      ((modulePath, args, forkOptions) =>
        utilityProcess.fork(modulePath, args, forkOptions))
  }

  async start(): Promise<void> {
    if (this.#stopPromise) await this.#stopPromise
    if (this.#child) return this.#readyPromise ?? Promise.resolve()

    this.#updateStatus({ state: 'starting' })
    const runtimeEntry = path.join(__dirname, 'runtime.js')
    let child: UtilityProcess
    try {
      child = this.#processFactory(runtimeEntry, [], {
        serviceName: 'AgentOS Runtime',
        env: {
          ...runtimeEnvironment(),
          AGENTOS_USER_DATA: this.#userDataPath,
          AGENTOS_APP_VERSION: this.#appVersion,
          AGENTOS_SECURE_AVAILABLE: String(this.#secretVault.available),
          AGENTOS_SECURE_PERSISTENT: String(this.#secretVault.persistent),
          AGENTOS_SECURE_BACKEND: this.#secretVault.backend,
        },
        stdio: 'pipe',
      })
    } catch (error) {
      const failure = runtimeError(
        `无法启动 AgentOS Runtime：${
          error instanceof Error ? error.message : String(error)
        }`,
        'RUNTIME_START_FAILED',
      )
      this.#updateStatus({ state: 'offline', error: failure.message })
      throw failure
    }

    const readyPromise = new Promise<void>((resolve, reject) => {
      this.#resolveReady = resolve
      this.#rejectReady = reject
    })
    this.#readyPromise = readyPromise
    this.#child = child
    child.stdout?.on('data', (data: Buffer) => console.info(`[runtime] ${data.toString().trimEnd()}`))
    child.stderr?.on('data', (data: Buffer) => console.error(`[runtime] ${data.toString().trimEnd()}`))
    child.on('message', (message: RuntimeMessage) => this.#handleMessage(child, message))
    child.on('exit', (code) => {
      this.#failChild(
        child,
        runtimeError(
          `AgentOS Runtime 已退出（code: ${code ?? 'unknown'}）`,
          'RUNTIME_EXITED',
        ),
      )
    })
    child.on('error', (type, location) => {
      this.#failChild(
        child,
        runtimeError(
          `AgentOS Runtime 发生致命错误（${type}，${location || 'unknown'}）`,
          'RUNTIME_FATAL_ERROR',
        ),
        true,
      )
    })
    this.#readyTimeout = setTimeout(() => {
      this.#failChild(
        child,
        runtimeError(
          `AgentOS Runtime 启动超时（${this.#startupTimeoutMs}ms）`,
          'RUNTIME_START_TIMEOUT',
        ),
        true,
      )
    }, this.#startupTimeoutMs)
    this.#readyTimeout.unref()

    return readyPromise
  }

  async invoke(request: RuntimeRequest): Promise<unknown> {
    const child = await this.#readyChild()
    const requestId = crypto.randomUUID()
    return new Promise<unknown>((resolve, reject) => {
      const timeoutMs = this.#requestTimeoutMs(request)
      const timeout = setTimeout(() => {
        this.#pending.delete(requestId)
        reject(
          runtimeError(
            `Runtime 请求超时：${request.type}（${timeoutMs}ms）`,
            'RUNTIME_REQUEST_TIMEOUT',
          ),
        )
      }, timeoutMs)
      timeout.unref()
      this.#pending.set(requestId, { resolve, reject, timeout })
      try {
        child.postMessage({ kind: 'request', requestId, request })
      } catch (error) {
        clearTimeout(timeout)
        this.#pending.delete(requestId)
        reject(
          runtimeError(
            `无法向 AgentOS Runtime 发送请求：${
              error instanceof Error ? error.message : String(error)
            }`,
            'RUNTIME_SEND_FAILED',
          ),
        )
      }
    })
  }

  async #readyChild(): Promise<UtilityProcess> {
    while (true) {
      if (this.#stopPromise) await this.#stopPromise
      await this.start()
      const child = this.#child
      if (child && this.#status.state === 'ready') return child
    }
  }

  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.#eventListeners.add(listener)
    return () => this.#eventListeners.delete(listener)
  }

  onNotification(listener: (title: string, body: string) => void): () => void {
    this.#notificationListeners.add(listener)
    return () => this.#notificationListeners.delete(listener)
  }

  onStatus(listener: (status: RuntimeHostStatus) => void): () => void {
    this.#statusListeners.add(listener)
    try {
      listener({ ...this.#status })
    } catch (error) {
      console.error('[runtime] 状态监听器执行失败：', error)
    }
    return () => this.#statusListeners.delete(listener)
  }

  async restart(): Promise<void> {
    if (this.#child) {
      this.#rejectAll(
        runtimeError('AgentOS Runtime 正在重启', 'RUNTIME_RESTARTING'),
      )
    }
    await this.stop()
    await this.start()
  }

  async stop(): Promise<void> {
    if (this.#stopPromise) return this.#stopPromise
    const child = this.#child
    if (!child) return
    const stopping = new Promise<void>((resolve) => {
      let settled = false
      let forceTimeout: NodeJS.Timeout | undefined
      let hardTimeout: NodeJS.Timeout | undefined
      const finish = (): void => {
        if (settled) return
        settled = true
        if (forceTimeout) clearTimeout(forceTimeout)
        if (hardTimeout) clearTimeout(hardTimeout)
        resolve()
      }
      child.once('exit', finish)
      const forceStop = (error: Error): void => {
        if (this.#child === child) {
          this.#failChild(child, error, true)
        }
        hardTimeout = setTimeout(
          finish,
          Math.min(1_000, this.#shutdownTimeoutMs),
        )
      }
      forceTimeout = setTimeout(
        () =>
          forceStop(
            runtimeError(
              'AgentOS Runtime 优雅关闭超时',
              'RUNTIME_STOP_TIMEOUT',
            ),
          ),
        this.#shutdownTimeoutMs,
      )
      try {
        child.postMessage({ kind: 'shutdown' })
      } catch (error) {
        console.error('[runtime] 无法发送关闭请求：', error)
        forceStop(
          runtimeError(
            `无法发送 Runtime 关闭请求：${
              error instanceof Error ? error.message : String(error)
            }`,
            'RUNTIME_STOP_SEND_FAILED',
          ),
        )
      }
    })
    this.#stopPromise = stopping.finally(() => {
      this.#stopPromise = null
    })
    return this.#stopPromise
  }

  kill(): void {
    const child = this.#child
    if (!child) return
    this.#failChild(
      child,
      runtimeError('AgentOS Runtime 已停止', 'RUNTIME_STOPPED'),
      true,
    )
  }

  #handleMessage(child: UtilityProcess, message: RuntimeMessage): void {
    if (this.#child !== child) return
    try {
      switch (message.kind) {
        case 'ready':
          this.#resolveReady?.()
          this.#clearReadyState()
          this.#updateStatus({ state: 'ready' })
          return
        case 'response': {
          const response = runtimeResponseSchema.parse(message.response)
          const pending = this.#pending.get(response.requestId)
          if (!pending) return
          clearTimeout(pending.timeout)
          this.#pending.delete(response.requestId)
          if (response.ok) pending.resolve(response.data)
          else pending.reject(Object.assign(new Error(response.error), { code: response.code }))
          return
        }
        case 'event': {
          const event = runtimeEventSchema.parse(message.event)
          for (const listener of this.#eventListeners) {
            try {
              listener(event)
            } catch (error) {
              console.error('[runtime] 运行事件监听器执行失败：', error)
            }
          }
          return
        }
        case 'notification':
          for (const listener of this.#notificationListeners) {
            try {
              listener(message.title, message.body)
            } catch (error) {
              console.error('[runtime] 通知监听器执行失败：', error)
            }
          }
          return
        case 'secret.request':
          void this.#respondWithSecret(child, message.requestId, message.secretRef)
      }
    } catch (error) {
      this.#failChild(
        child,
        runtimeError(
          `AgentOS Runtime 返回了无效消息：${
            error instanceof Error ? error.message : String(error)
          }`,
          'RUNTIME_PROTOCOL_ERROR',
        ),
        true,
      )
    }
  }

  async #respondWithSecret(
    child: UtilityProcess,
    requestId: string,
    secretRef: string,
  ): Promise<void> {
    let value: string | null = null
    try {
      value = await this.#secretVault.get(secretRef)
    } catch (error) {
      console.error('[runtime] 读取密钥失败：', error)
    }
    if (this.#child === child) {
      try {
        child.postMessage({
          kind: 'secret.response',
          requestId,
          value,
        })
      } catch (error) {
        this.#failChild(
          child,
          runtimeError(
            `无法向 AgentOS Runtime 返回密钥读取结果：${
              error instanceof Error ? error.message : String(error)
            }`,
            'RUNTIME_SEND_FAILED',
          ),
          true,
        )
      }
    }
  }

  #failChild(child: UtilityProcess, error: Error, terminate = false): void {
    if (this.#child !== child) return
    this.#child = null
    this.#rejectReady?.(error)
    this.#clearReadyState()
    this.#rejectAll(error)
    this.#updateStatus({ state: 'offline', error: error.message })
    if (terminate) {
      try {
        child.kill()
      } catch (killError) {
        console.error('[runtime] 终止 Runtime 失败：', killError)
      }
    }
  }

  #clearReadyState(): void {
    if (this.#readyTimeout) clearTimeout(this.#readyTimeout)
    this.#readyTimeout = null
    this.#readyPromise = null
    this.#resolveReady = null
    this.#rejectReady = null
  }

  #updateStatus(
    value:
      | { state: 'starting' | 'ready' }
      | { state: 'offline'; error?: string },
  ): void {
    this.#status = {
      state: value.state,
      ...('error' in value && value.error ? { error: value.error } : {}),
      changedAt: new Date().toISOString(),
    }
    for (const listener of this.#statusListeners) {
      try {
        listener({ ...this.#status })
      } catch (error) {
        console.error('[runtime] 状态监听器执行失败：', error)
      }
    }
  }

  #rejectAll(error: Error): void {
    for (const request of this.#pending.values()) {
      clearTimeout(request.timeout)
      request.reject(error)
    }
    this.#pending.clear()
  }
}
