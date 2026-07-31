import { describe, expect, test } from 'bun:test'
import { ExclusiveOperationGate } from '../src/main/exclusive-operation-gate'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('ExclusiveOperationGate', () => {
  test('rejects maintenance while a shared operation is active', async () => {
    const gate = new ExclusiveOperationGate()
    const pending = deferred()
    const shared = gate.runShared(() => pending.promise)

    await expect(
      gate.runExclusive(async () => undefined),
    ).rejects.toMatchObject({ code: 'OPERATION_BUSY' })
    pending.resolve()
    await shared
    await expect(
      gate.runExclusive(async () => 'complete'),
    ).resolves.toBe('complete')
  })

  test('rejects shared work during maintenance and releases after failure', async () => {
    const gate = new ExclusiveOperationGate()
    const pending = deferred()
    const exclusive = gate.runExclusive(() => pending.promise)

    await expect(
      gate.runShared(async () => undefined),
    ).rejects.toMatchObject({ code: 'OPERATION_BUSY' })
    pending.resolve()
    await exclusive
    await expect(
      gate.runExclusive(async () => {
        throw new Error('maintenance failed')
      }),
    ).rejects.toThrow('maintenance failed')
    await expect(
      gate.runShared(async () => 'available'),
    ).resolves.toBe('available')
  })

  test('drains active work and permanently rejects new operations', async () => {
    const gate = new ExclusiveOperationGate()
    const pending = deferred()
    const shared = gate.runShared(() => pending.promise)
    let drained = false
    const draining = gate.drain().then(() => {
      drained = true
    })

    await expect(
      gate.runShared(async () => undefined),
    ).rejects.toMatchObject({ code: 'OPERATION_BUSY' })
    expect(drained).toBe(false)
    pending.resolve()
    await Promise.all([shared, draining])
    expect(drained).toBe(true)
  })
})
