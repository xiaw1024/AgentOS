import { contextBridge, ipcRenderer } from 'electron'
import type {
  DesktopBridge,
  DatabaseBackupExportResult,
  DatabaseRestoreResult,
  LocalAttachment,
  LogExportResult,
  LogStatus,
  McpConfigurationSave,
  ProviderConfigurationSave,
  RendererLogEntry,
  RuntimeEvent,
  RuntimeHostStatus,
  RuntimeRequest,
} from '@shared/contracts'

const bridge: DesktopBridge = {
  runtime: {
    invoke: (request: RuntimeRequest) => ipcRenderer.invoke('runtime:invoke', request),
    subscribe: (listener: (event: RuntimeEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: RuntimeEvent) => listener(value)
      ipcRenderer.on('runtime:event', handler)
      return () => ipcRenderer.removeListener('runtime:event', handler)
    },
    subscribeStatus: (listener: (status: RuntimeHostStatus) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: RuntimeHostStatus) =>
        listener(value)
      ipcRenderer.on('runtime:status', handler)
      return () => ipcRenderer.removeListener('runtime:status', handler)
    },
    restart: () => ipcRenderer.invoke('runtime:restart'),
  },
  configuration: {
    saveProvider: (input: ProviderConfigurationSave) =>
      ipcRenderer.invoke('config:provider-save', input),
    deleteProvider: (id: string) => ipcRenderer.invoke('config:provider-delete', id),
    saveMcp: (input: McpConfigurationSave) =>
      ipcRenderer.invoke('config:mcp-save', input),
    deleteMcp: (id: string) => ipcRenderer.invoke('config:mcp-delete', id),
  },
  backups: {
    export: (fileName: string) =>
      ipcRenderer.invoke(
        'database:export-backup',
        fileName,
      ) as Promise<DatabaseBackupExportResult>,
    restore: () =>
      ipcRenderer.invoke(
        'database:restore-backup',
      ) as Promise<DatabaseRestoreResult>,
  },
  logs: {
    status: () => ipcRenderer.invoke('logs:status') as Promise<LogStatus>,
    export: () => ipcRenderer.invoke('logs:export') as Promise<LogExportResult>,
    capture: (entry: RendererLogEntry) =>
      ipcRenderer.invoke('logs:capture', entry) as Promise<boolean>,
  },
  dialogs: {
    selectWorkspace: () => ipcRenderer.invoke('dialog:select-workspace'),
    selectFiles: () =>
      ipcRenderer.invoke('dialog:select-files') as Promise<LocalAttachment[]>,
  },
  app: {
    quit: () => ipcRenderer.invoke('app:quit'),
  },
}

contextBridge.exposeInMainWorld('desktop', bridge)
