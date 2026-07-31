import path from 'node:path'

function normalizePath(value: string): string {
  if (!path.isAbsolute(value)) {
    throw new Error('工作区源路径必须是绝对路径')
  }
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export class WorkspacePathAuthorizer {
  readonly #authorizedPaths = new Set<string>()

  authorize(value: string): void {
    this.#authorizedPaths.add(normalizePath(value))
  }

  authorizePersisted(values: Iterable<string>): void {
    for (const value of values) this.authorize(value)
  }

  assertAuthorized(value: string): void {
    if (!this.#authorizedPaths.has(normalizePath(value))) {
      throw new Error('工作区源目录未获授权，请通过系统目录选择器重新选择')
    }
  }
}
