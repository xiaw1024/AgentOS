function operationBusy(message: string): Error {
  return Object.assign(new Error(message), { code: 'OPERATION_BUSY' })
}

export class ExclusiveOperationGate {
  #sharedOperations = 0
  #exclusiveOperation = false
  #draining = false
  readonly #idleWaiters = new Set<() => void>()

  get busy(): boolean {
    return this.#exclusiveOperation || this.#sharedOperations > 0
  }

  async runShared<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#draining) {
      throw operationBusy('AgentOS 正在退出，不能开始新的操作')
    }
    if (this.#exclusiveOperation) {
      throw operationBusy('系统正在执行数据库维护，请稍后重试')
    }
    this.#sharedOperations += 1
    try {
      return await operation()
    } finally {
      this.#sharedOperations -= 1
      this.#notifyIdle()
    }
  }

  async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#draining) {
      throw operationBusy('AgentOS 正在退出，不能开始新的操作')
    }
    if (this.busy) {
      throw operationBusy('系统仍有操作正在处理，请稍后重试')
    }
    this.#exclusiveOperation = true
    try {
      return await operation()
    } finally {
      this.#exclusiveOperation = false
      this.#notifyIdle()
    }
  }

  drain(): Promise<void> {
    this.#draining = true
    if (!this.busy) return Promise.resolve()
    return new Promise((resolve) => this.#idleWaiters.add(resolve))
  }

  #notifyIdle(): void {
    if (this.busy) return
    for (const resolve of this.#idleWaiters) resolve()
    this.#idleWaiters.clear()
  }
}
