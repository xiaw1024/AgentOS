import path from 'node:path'
import { realpath } from 'node:fs/promises'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray,
} from 'electron'
import {
  databaseBackupExportResultSchema,
  databaseBackupFileNameSchema,
  databaseRestoreResultSchema,
  idSchema,
  logExportResultSchema,
  logStatusSchema,
  mcpConfigurationSaveSchema,
  providerConfigurationSaveSchema,
  rendererLogEntrySchema,
  runtimeRequestSchema,
  type AppSettings,
} from '@shared/contracts'
import { ConfigurationService } from './configuration-service'
import { exportDatabaseBackupFile } from './database-backup-export'
import { scanDatabaseBackupSecretRefs } from './database-backup-secret-refs'
import { DatabaseRestoreService } from './database-restore-service'
import { ExclusiveOperationGate } from './exclusive-operation-gate'
import {
  installConsoleFileLogging,
  RotatingFileLogger,
} from './file-logger'
import { SlidingWindowRateLimiter } from './log-rate-limiter'
import { loadLocalAttachments } from './local-attachments'
import { RuntimeHost } from './runtime-host'
import { SecretVault } from './secret-vault'
import { assertTrustedIpcSender } from './ipc-security'
import { WorkspacePathAuthorizer } from './workspace-path-authorizer'
import { revealWindow } from './window-lifecycle'

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined
declare const MAIN_WINDOW_VITE_NAME: string

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let runtimeHost: RuntimeHost | null = null
let operationGate: ExclusiveOperationGate | null = null
let fileLogger: RotatingFileLogger | null = null
let isQuitting = false
let shutdownStarted = false
let shutdownComplete = false
let closeToTray = true

const TRAY_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAApUlEQVR42mNgoBAwUqifYdQABvoH4v8M/xn+M8A0gGkGMQHEvwHxPyD+CcT/gfg/EP8F4n9A/B+I/wLxXyD+C8R/gfgvEP8H4r9A/BeI/wLxXyD+C8R/gfgvEP8F4r9A/BeI/wLxXyD+C8R/gfgvEP8F4r9A/BeI/wLxXyD+C8R/gfgvEP8F4r9A/BeI/wLxXyD+C8R/gfgvEP8F4r9A/BcAAG0zG9HH2e8AAAAASUVORK5CYII='

function isSafeExternalUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0b0d12',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  mainWindow = window

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch((error) => {
        console.error('[main] 打开外部链接失败：', error)
      })
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.on('will-navigate', (event, url) => {
    const currentUrl = window.webContents.getURL()
    if (url !== currentUrl) event.preventDefault()
  })
  window.webContents.session.setPermissionCheckHandler(() => false)
  window.webContents.session.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  )
  window.on('close', (event) => {
    if (!isQuitting && closeToTray) {
      event.preventDefault()
      window.hide()
    }
  })
  window.once('ready-to-show', () => window.show())

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    await window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
  } else {
    await window.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    )
  }
}

function createTray(): void {
  const image = nativeImage.createFromDataURL(TRAY_ICON)
  tray = new Tray(image)
  tray.setToolTip('AgentOS')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '显示 AgentOS',
        click: () => revealWindow(mainWindow),
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true
          app.quit()
        },
      },
    ]),
  )
  tray.on('double-click', () => revealWindow(mainWindow))
}

const COORDINATED_CONFIGURATION_REQUESTS = new Set([
  'database.backupExported',
  'database.restored',
  'logs.exported',
  'provider.save',
  'provider.delete',
  'mcp.save',
  'mcp.delete',
])

function registerIpc(
  host: RuntimeHost,
  configuration: ConfigurationService,
  workspacePaths: WorkspacePathAuthorizer,
  userDataPath: string,
  logger: RotatingFileLogger,
  operations: ExclusiveOperationGate,
): void {
  const rendererLogLimiter = new SlidingWindowRateLimiter(30, 60_000)
  const databaseRestore = new DatabaseRestoreService(userDataPath, host)
  ipcMain.handle('runtime:invoke', async (event, rawRequest: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const request = runtimeRequestSchema.parse(rawRequest)
    if (COORDINATED_CONFIGURATION_REQUESTS.has(request.type)) {
      throw new Error('Provider 和 MCP 配置必须通过安全配置通道修改')
    }
    if (request.type === 'workspace.save') {
      workspacePaths.assertAuthorized(request.workspace.sourcePath)
    }
    return operations.runShared(async () => {
      const result = await host.invoke(request)
      if (request.type === 'settings.update') {
        closeToTray = request.settings.closeToTray
      }
      if (request.type === 'bootstrap.get') {
        const settings = (result as { settings?: AppSettings }).settings
        if (settings) closeToTray = settings.closeToTray
        const workspaces = (
          result as { workspaces?: Array<{ sourcePath: string }> }
        ).workspaces
        if (workspaces) {
          workspacePaths.authorizePersisted(
            workspaces.map((workspace) => workspace.sourcePath),
          )
        }
      }
      return result
    })
  })
  ipcMain.handle('runtime:restart', (event) => {
    assertTrustedIpcSender(event, mainWindow)
    return operations.runExclusive(() => host.restart())
  })
  ipcMain.handle('config:provider-save', (event, rawInput: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const input = providerConfigurationSaveSchema.parse(rawInput)
    return operations.runShared(() => configuration.saveProvider(input))
  })
  ipcMain.handle('config:provider-delete', (event, rawId: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const id = idSchema.parse(rawId)
    return operations.runShared(() => configuration.deleteProvider(id))
  })
  ipcMain.handle('config:mcp-save', (event, rawInput: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const input = mcpConfigurationSaveSchema.parse(rawInput)
    return operations.runShared(() => configuration.saveMcp(input))
  })
  ipcMain.handle('config:mcp-delete', (event, rawId: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const id = idSchema.parse(rawId)
    return operations.runShared(() => configuration.deleteMcp(id))
  })
  ipcMain.handle('database:export-backup', async (event, rawFileName: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const fileName = databaseBackupFileNameSchema.parse(rawFileName)
    const selection = await dialog.showSaveDialog(mainWindow!, {
      title: '导出 AgentOS 数据库备份',
      defaultPath: fileName,
      filters: [{ name: 'SQLite 数据库', extensions: ['db'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) {
      return databaseBackupExportResultSchema.parse({
        exported: false,
        fileName,
      })
    }
    return operations.runShared(async () => {
      await exportDatabaseBackupFile(
        userDataPath,
        fileName,
        selection.filePath!,
      )
      await host
        .invoke({ type: 'database.backupExported', fileName })
        .catch((error) =>
          console.error('[audit] 数据库备份已导出，但审计写入失败：', error),
        )
      return databaseBackupExportResultSchema.parse({
        exported: true,
        fileName,
      })
    })
  })
  ipcMain.handle('database:restore-backup', async (event) => {
    assertTrustedIpcSender(event, mainWindow)
    const selection = await dialog.showOpenDialog(mainWindow!, {
      title: '选择 AgentOS 数据库备份',
      filters: [{ name: 'SQLite 数据库', extensions: ['db'] }],
      properties: ['openFile'],
    })
    const sourcePath = selection.canceled
      ? undefined
      : selection.filePaths[0]
    if (!sourcePath) {
      return databaseRestoreResultSchema.parse({ restored: false })
    }

    await databaseRestore.validate(sourcePath)
    const confirmation = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      buttons: ['取消', '确认恢复'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '恢复数据库备份',
      message: '恢复会中断正在运行的任务并替换本地数据',
      detail:
        '系统会先创建并校验恢复前快照；Provider 密钥仍由当前设备的安全存储提供。',
    })
    if (confirmation.response !== 1) {
      return databaseRestoreResultSchema.parse({ restored: false })
    }

    return operations.runExclusive(async () => {
      const result = await databaseRestore.restore(sourcePath)
      await host
        .invoke({ type: 'database.restored' })
        .catch((error) =>
          console.error('[audit] 数据库已恢复，但审计写入失败：', error),
        )
      return databaseRestoreResultSchema.parse({
        restored: true,
        ...result,
      })
    })
  })
  ipcMain.handle('logs:status', async (event) => {
    assertTrustedIpcSender(event, mainWindow)
    return logStatusSchema.parse(await logger.getStatus())
  })
  ipcMain.handle('logs:export', async (event) => {
    assertTrustedIpcSender(event, mainWindow)
    const timestamp = new Date().toISOString().replaceAll(':', '-')
    const selection = await dialog.showSaveDialog(mainWindow!, {
      title: '导出 AgentOS 运行日志',
      defaultPath: `agentos-support-logs-${timestamp}.txt`,
      filters: [{ name: '文本日志', extensions: ['txt', 'log'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) {
      return logExportResultSchema.parse({ exported: false })
    }
    return operations.runShared(async () => {
      await logger.export(selection.filePath!)
      await host
        .invoke({ type: 'logs.exported' })
        .catch((error) =>
          console.error('[audit] 日志已导出，但审计写入失败：', error),
        )
      return logExportResultSchema.parse({ exported: true })
    })
  })
  ipcMain.handle('logs:capture', (event, rawEntry: unknown) => {
    assertTrustedIpcSender(event, mainWindow)
    const entry = rendererLogEntrySchema.parse(rawEntry)
    if (!rendererLogLimiter.allow()) return false
    logger.log(
      entry.level === 'error' ? 'ERROR' : 'WARN',
      'renderer',
      [entry.context, entry.message],
    )
    return true
  })
  ipcMain.handle('dialog:select-workspace', async (event) => {
    assertTrustedIpcSender(event, mainWindow)
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择工作区',
      properties: ['openDirectory'],
    })
    const selectedPath = result.canceled ? null : (result.filePaths[0] ?? null)
    if (!selectedPath) return null
    const canonicalPath = await realpath(selectedPath)
    workspacePaths.authorize(canonicalPath)
    return canonicalPath
  })
  ipcMain.handle('dialog:select-files', async (event) => {
    assertTrustedIpcSender(event, mainWindow)
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择附件',
      properties: ['openFile', 'multiSelections'],
    })
    return result.canceled ? [] : loadLocalAttachments(result.filePaths)
  })
  ipcMain.handle('app:quit', (event) => {
    assertTrustedIpcSender(event, mainWindow)
    isQuitting = true
    app.quit()
  })
  host.subscribe((event) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('runtime:event', event)
    }
  })
  host.onStatus((status) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('runtime:status', status)
    }
  })
  host.onNotification((title, body) => {
    if (Notification.isSupported()) new Notification({ title, body }).show()
  })
}

app.on('before-quit', (event) => {
  isQuitting = true
  const host = runtimeHost
  if (shutdownComplete || !host) return
  event.preventDefault()
  if (shutdownStarted) return
  shutdownStarted = true
  void (operationGate?.drain() ?? Promise.resolve())
    .then(() => host.stop())
    .then(() => fileLogger?.flush())
    .finally(() => {
      shutdownComplete = true
      app.quit()
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !closeToTray) app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  else revealWindow(mainWindow)
})

if (!app.requestSingleInstanceLock()) {
  isQuitting = true
  shutdownComplete = true
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!revealWindow(mainWindow) && app.isReady()) {
      void createWindow().catch((error) => {
        console.error('[main] 无法为第二次启动请求恢复窗口：', error)
      })
    }
  })

  void app
    .whenReady()
    .then(async () => {
      const userDataPath = app.getPath('userData')
      const logger = new RotatingFileLogger(userDataPath)
      fileLogger = logger
      installConsoleFileLogging(logger)
      console.info(`[main] AgentOS ${app.getVersion()} 正在启动`)
      const secretVault = new SecretVault(userDataPath)
      await secretVault.initialize()
      runtimeHost = new RuntimeHost(secretVault, userDataPath, app.getVersion())
      const operations = new ExclusiveOperationGate()
      operationGate = operations
      const configuration = new ConfigurationService(
        runtimeHost,
        secretVault,
        () => scanDatabaseBackupSecretRefs(userDataPath),
      )
      const workspacePaths = new WorkspacePathAuthorizer()
      registerIpc(
        runtimeHost,
        configuration,
        workspacePaths,
        userDataPath,
        logger,
        operations,
      )
      createTray()
      await Promise.all([
        createWindow(),
        operations
          .runShared(async () => {
            await runtimeHost!.start()
            const cleanup = await configuration.cleanupUnreferencedSecrets()
            if (
              cleanup.deleted > 0 ||
              cleanup.failed > 0 ||
              cleanup.deferred
            ) {
              console.info(
                `[secrets] 启动清理完成：删除 ${cleanup.deleted}，失败 ${
                  cleanup.failed
                }${cleanup.deferred ? '，已延后' : ''}`,
              )
            }
          })
          .catch((error) => {
            console.error('[main] Runtime 启动失败，应用将以离线模式继续：', error)
          }),
      ])
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[main] AgentOS 启动失败：', error)
      dialog.showErrorBox('AgentOS 启动失败', message)
      app.quit()
    })
}

app.on('will-quit', () => {
  runtimeHost?.kill()
})
