import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { UtilityProcess } from 'electron'
import * as contracts from '../src/shared/contracts'
import type { RuntimeRequest } from '../src/shared/contracts'
import type { SecretVault } from '../src/main/secret-vault'

mock.module('@shared/contracts', () => contracts)
mock.module('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('测试必须注入 Runtime processFactory')
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test-keychain',
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}))

const { RuntimeHost } = await import('../src/main/runtime-host')

class FakeUtilityProcess extends EventEmitter {
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  readonly sent: unknown[] = []
  killed = false

  postMessage(message: unknown): void {
    this.sent.push(message)
  }

  kill(): boolean {
    this.killed = true
    return true
  }
}

const secretVault = {
  available: true,
  persistent: true,
  backend: 'test-keychain',
  get: async () => null,
} as unknown as SecretVault

function createHost(options: {
  startupTimeoutMs?: number
  shutdownTimeoutMs?: number
  requestTimeoutMs?: (request: RuntimeRequest) => number
}) {
  const processes: FakeUtilityProcess[] = []
  const host = new RuntimeHost(secretVault, '/tmp/agentos-runtime-host-test', 'test', {
    ...options,
    processFactory: () => {
      const process = new FakeUtilityProcess()
      processes.push(process)
      return process as unknown as UtilityProcess
    },
  })
  return { host, processes }
}

async function startReady(
  host: InstanceType<typeof RuntimeHost>,
  processes: FakeUtilityProcess[],
): Promise<FakeUtilityProcess> {
  const starting = host.start()
  const process = processes.at(-1)
  if (!process) throw new Error('Runtime process 未创建')
  process.emit('message', { kind: 'ready' })
  await starting
  return process
}

describe('RuntimeHost lifecycle', () => {
  test('reports a synchronous process creation failure as offline', async () => {
    const host = new RuntimeHost(
      secretVault,
      '/tmp/agentos-runtime-host-test',
      'test',
      {
        processFactory: () => {
          throw new Error('fork unavailable')
        },
      },
    )
    const states: string[] = []
    host.onStatus((status) => states.push(status.state))

    await expect(host.start()).rejects.toMatchObject({
      code: 'RUNTIME_START_FAILED',
    })
    expect(states).toEqual(['offline', 'starting', 'offline'])
  })

  test('fails startup within the configured timeout and reports offline', async () => {
    const { host, processes } = createHost({ startupTimeoutMs: 5 })
    const states: string[] = []
    host.onStatus((status) => states.push(status.state))

    await expect(host.start()).rejects.toMatchObject({
      code: 'RUNTIME_START_TIMEOUT',
    })

    expect(processes[0]?.killed).toBe(true)
    expect(states).toEqual(['offline', 'starting', 'offline'])
  })

  test('times out an unanswered request without leaving it pending', async () => {
    const { host, processes } = createHost({
      requestTimeoutMs: () => 5,
    })
    const process = await startReady(host, processes)

    const request = host.invoke({ type: 'bootstrap.get' })
    await expect(request).rejects.toMatchObject({
      code: 'RUNTIME_REQUEST_TIMEOUT',
    })

    const sent = process.sent[0] as { requestId: string }
    process.emit('message', {
      kind: 'response',
      response: {
        ok: true,
        requestId: sent.requestId,
        data: {},
      },
    })
    expect(process.killed).toBe(false)
  })

  test('rejects in-flight requests on exit and restarts with process isolation', async () => {
    const { host, processes } = createHost({
      requestTimeoutMs: () => 1_000,
    })
    const first = await startReady(host, processes)

    const pending = host.invoke({ type: 'bootstrap.get' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.sent).toHaveLength(1)
    const observedError = pending.catch((error: unknown) => error)
    const restarting = host.restart()
    expect(first.killed).toBe(false)
    expect(first.sent.at(-1)).toEqual({ kind: 'shutdown' })
    await expect(observedError).resolves.toMatchObject({
      code: 'RUNTIME_RESTARTING',
    })

    const duringRestart = host.invoke({ type: 'diagnostics.get' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(processes).toHaveLength(1)
    first.emit('exit', 0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const second = processes.at(-1)
    if (!second || second === first) throw new Error('新的 Runtime process 未创建')
    expect(second.sent).toHaveLength(0)
    second.emit('message', { kind: 'ready' })
    await restarting
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(second.sent).toHaveLength(1)
    const sent = second.sent[0] as { requestId: string }
    second.emit('message', {
      kind: 'response',
      response: {
        ok: true,
        requestId: sent.requestId,
        data: { runtimeReady: true },
      },
    })

    await expect(duringRestart).resolves.toEqual({ runtimeReady: true })
    expect(host.start()).resolves.toBeUndefined()
  })

  test('requests graceful shutdown and falls back to termination on timeout', async () => {
    const graceful = createHost({ shutdownTimeoutMs: 20 })
    const gracefulProcess = await startReady(graceful.host, graceful.processes)
    const stopping = graceful.host.stop()

    expect(gracefulProcess.sent.at(-1)).toEqual({ kind: 'shutdown' })
    gracefulProcess.emit('exit', 0)
    await stopping
    expect(gracefulProcess.killed).toBe(false)

    const forced = createHost({ shutdownTimeoutMs: 5 })
    const forcedProcess = await startReady(forced.host, forced.processes)
    await forced.host.stop()
    expect(forcedProcess.killed).toBe(true)
    const replacement = await startReady(forced.host, forced.processes)
    expect(replacement).not.toBe(forcedProcess)
  })
})
