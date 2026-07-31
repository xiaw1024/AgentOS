import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import { WorkspacePathAuthorizer } from '../src/main/workspace-path-authorizer'

describe('WorkspacePathAuthorizer', () => {
  test('accepts only explicitly selected or persisted workspace paths', () => {
    const authorizer = new WorkspacePathAuthorizer()
    const selected = path.resolve('/tmp/agentos-selected')
    const persisted = path.resolve('/tmp/agentos-persisted')

    expect(() => authorizer.assertAuthorized(selected)).toThrow('未获授权')

    authorizer.authorize(path.join(selected, '.'))
    authorizer.authorizePersisted([persisted])

    expect(() => authorizer.assertAuthorized(selected)).not.toThrow()
    expect(() => authorizer.assertAuthorized(persisted)).not.toThrow()
    expect(() =>
      authorizer.assertAuthorized(path.join(selected, 'nested')),
    ).toThrow('未获授权')
  })

  test('rejects relative workspace paths', () => {
    const authorizer = new WorkspacePathAuthorizer()
    expect(() => authorizer.authorize('relative/project')).toThrow('绝对路径')
  })
})
