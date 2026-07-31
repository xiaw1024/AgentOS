import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'

export function isTrustedIpcSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  mainWindow: BrowserWindow | null,
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  const { webContents } = mainWindow
  return (
    !webContents.isDestroyed() &&
    event.sender === webContents &&
    event.senderFrame === webContents.mainFrame
  )
}

export function assertTrustedIpcSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  mainWindow: BrowserWindow | null,
): void {
  if (!isTrustedIpcSender(event, mainWindow)) {
    throw new Error('拒绝来自非主窗口的 IPC 请求')
  }
}
