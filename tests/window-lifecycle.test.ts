import { describe, expect, test } from 'bun:test'
import {
  revealWindow,
  type RevealableWindow,
} from '../src/main/window-lifecycle'

function createWindow(options: {
  destroyed?: boolean
  minimized?: boolean
} = {}) {
  const calls: string[] = []
  const window: RevealableWindow = {
    isDestroyed: () => options.destroyed ?? false,
    isMinimized: () => options.minimized ?? false,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
  }
  return { calls, window }
}

describe('window lifecycle', () => {
  test('restores, shows, and focuses a minimized primary window', () => {
    const target = createWindow({ minimized: true })

    expect(revealWindow(target.window)).toBe(true)
    expect(target.calls).toEqual(['restore', 'show', 'focus'])
  })

  test('does not interact with a missing or destroyed window', () => {
    const target = createWindow({ destroyed: true })

    expect(revealWindow(null)).toBe(false)
    expect(revealWindow(target.window)).toBe(false)
    expect(target.calls).toEqual([])
  })
})
