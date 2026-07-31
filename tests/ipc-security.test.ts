import { describe, expect, test } from 'bun:test'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import {
  assertTrustedIpcSender,
  isTrustedIpcSender,
} from '../src/main/ipc-security'

function fixture() {
  const mainFrame = {}
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
  }
  const mainWindow = {
    isDestroyed: () => false,
    webContents,
  } as unknown as BrowserWindow
  const event = {
    sender: webContents,
    senderFrame: mainFrame,
  } as unknown as Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>
  return { event, mainFrame, mainWindow, webContents }
}

describe('IPC sender validation', () => {
  test('allows only the live main window main frame', () => {
    const { event, mainWindow } = fixture()

    expect(isTrustedIpcSender(event, mainWindow)).toBe(true)
    expect(() => assertTrustedIpcSender(event, mainWindow)).not.toThrow()
  })

  test('rejects foreign windows, child frames, and destroyed windows', () => {
    const { event, mainFrame, mainWindow, webContents } = fixture()

    expect(
      isTrustedIpcSender(
        { ...event, sender: {} as typeof event.sender },
        mainWindow,
      ),
    ).toBe(false)
    expect(
      isTrustedIpcSender(
        { ...event, senderFrame: {} as typeof event.senderFrame },
        mainWindow,
      ),
    ).toBe(false)
    expect(
      isTrustedIpcSender(
        event,
        {
          isDestroyed: () => true,
          webContents: {
            ...webContents,
            mainFrame,
          },
        } as unknown as BrowserWindow,
      ),
    ).toBe(false)
    expect(() => assertTrustedIpcSender(event, null)).toThrow(
      '拒绝来自非主窗口的 IPC 请求',
    )
  })
})
