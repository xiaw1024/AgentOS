import { describe, expect, test } from 'bun:test'
import {
  bumpVersion,
  requiredBump,
  type ReleaseCommit,
} from '../scripts/release-version'

function commit(subject: string, body = ''): ReleaseCommit {
  return {
    sha: 'test',
    subject,
    body,
  }
}

describe('release version automation', () => {
  test('bumps semantic versions', () => {
    expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4')
    expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0')
    expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0')
  })

  test('uses the highest bump required by conventional commits', () => {
    expect(requiredBump([commit('fix(runtime): 修复启动失败')])).toBe('patch')
    expect(requiredBump([commit('feat(chat): 支持附件')])).toBe('minor')
    expect(
      requiredBump([
        commit('feat(api)!: 调整 Provider 契约'),
        commit('fix(ui): 修复布局'),
      ]),
    ).toBe('major')
    expect(
      requiredBump([
        commit('refactor(runtime): 调整执行器', 'BREAKING CHANGE: 删除旧接口'),
      ]),
    ).toBe('major')
  })

  test('falls back to a patch release for non-conventional commits', () => {
    expect(requiredBump([commit('更新说明文档')])).toBe('patch')
  })
})
