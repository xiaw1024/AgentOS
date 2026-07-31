<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  PowerIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SaveIcon,
} from '@lucide/vue'
import {
  databaseBackupExportResultSchema,
  databaseBackupSchema,
  databaseRestoreResultSchema,
  type AppSettings,
} from '@shared/contracts'
import AuditLogPanel from './AuditLogPanel.vue'
import DiagnosticsPanel from './DiagnosticsPanel.vue'
import ProviderManager from './ProviderManager.vue'
import SupportPanel from './SupportPanel.vue'
import { useAppStore } from '@/stores/app'
import { useRuntimeAction } from '@/composables/useRuntimeAction'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'

const appStore = useAppStore()
const { pending, execute, invoke } = useRuntimeAction()
const confirmation = ref<'restart' | 'restore' | 'quit' | null>(null)
const form = ref<AppSettings>({
  tracingEnabled: false,
  traceSensitiveData: false,
  maxConcurrentRuns: 2,
  closeToTray: true,
  theme: 'system',
})
const confirmationDetails = computed(() => {
  if (confirmation.value === 'restart') {
    return {
      title: '重启 Runtime？',
      description: '当前正在执行的任务会被中断，待审批任务可在重启后继续。',
      action: '确认重启',
    }
  }
  if (confirmation.value === 'restore') {
    return {
      title: '从备份恢复数据库？',
      description: '当前数据库会先创建回滚快照，随后由你选择要恢复的备份文件。',
      action: '选择备份并恢复',
    }
  }
  return {
    title: '完全退出 AgentOS？',
    description: '退出后托盘服务和计划任务都会停止，直至下次启动应用。',
    action: '退出应用',
  }
})

function copySettings(settings: AppSettings): AppSettings {
  return {
    tracingEnabled: settings.tracingEnabled,
    traceSensitiveData: settings.traceSensitiveData,
    maxConcurrentRuns: settings.maxConcurrentRuns,
    closeToTray: settings.closeToTray,
    theme: settings.theme,
  }
}

watch(
  () => appStore.settings,
  (settings) => {
    if (settings) form.value = copySettings(settings)
  },
  { immediate: true },
)

async function saveSettings(): Promise<void> {
  const result = await invoke({
    type: 'settings.update',
    settings: copySettings(form.value),
  }, '设置已保存')
  if (result) await appStore.refresh()
}

function updateTracingEnabled(enabled: boolean): void {
  form.value.tracingEnabled = enabled
  if (!enabled) form.value.traceSensitiveData = false
}

function quitApp(): void {
  void window.desktop.app.quit()
}

async function restartRuntime(): Promise<void> {
  await appStore.restartRuntime()
}

async function confirmCriticalAction(): Promise<void> {
  const action = confirmation.value
  confirmation.value = null
  if (action === 'restart') await restartRuntime()
  else if (action === 'restore') await restoreDatabaseBackup()
  else if (action === 'quit') quitApp()
}

async function createDatabaseBackup(): Promise<void> {
  const backup = await execute(async () =>
    databaseBackupSchema.parse(
      await window.desktop.runtime.invoke({ type: 'database.backup' }),
    ),
  )
  if (!backup) return
  appStore.notify(`数据库备份已创建：${backup.fileName}`, 'success')
  await appStore.refresh()
}

async function exportDatabaseBackup(): Promise<void> {
  const result = await execute(async () => {
    const backup = databaseBackupSchema.parse(
      await window.desktop.runtime.invoke({ type: 'database.backup' }),
    )
    return databaseBackupExportResultSchema.parse(
      await window.desktop.backups.export(backup.fileName),
    )
  })
  if (!result) return
  appStore.notify(
    result.exported
      ? `数据库备份已导出：${result.fileName}`
      : '已取消导出，创建的内部备份仍会保留',
    result.exported ? 'success' : 'info',
  )
  await appStore.refresh()
}

async function restoreDatabaseBackup(): Promise<void> {
  const result = await execute(async () =>
    databaseRestoreResultSchema.parse(
      await window.desktop.backups.restore(),
    ),
  )
  if (!result) return
  if (!result.restored) {
    appStore.notify('已取消数据库恢复', 'info')
    return
  }
  appStore.notify(
    `数据库已从 ${result.sourceName ?? '所选备份'} 恢复；恢复前快照：${
      result.rollbackFileName ?? '已保留'
    }`,
    'success',
  )
  await appStore.refresh()
}
</script>

<template>
  <div class="settings-page">
    <header class="page-header settings-page-header">
      <div><span class="eyebrow">AGENTOS CONFIGURATION</span><h1>设置</h1></div>
      <div class="header-actions">
        <Button
          variant="outline"
          :disabled="appStore.loading || appStore.restartingRuntime"
          @click="appStore.refresh"
        >
          <RefreshCwIcon data-icon="inline-start" />
          刷新诊断
        </Button>
        <Button
          variant="destructive"
          :disabled="appStore.restartingRuntime"
          @click="confirmation = 'restart'"
        >
          <Spinner v-if="appStore.restartingRuntime" data-icon="inline-start" />
          <RotateCwIcon v-else data-icon="inline-start" />
          {{ appStore.restartingRuntime ? '正在重启' : '重启 Runtime' }}
        </Button>
      </div>
    </header>

    <ProviderManager />

    <section class="settings-section">
      <div class="settings-heading"><div><span class="eyebrow">RUNTIME</span><h2>运行与隐私</h2></div></div>
      <Card>
        <CardHeader>
          <CardTitle>Runtime 偏好</CardTitle>
          <CardDescription>控制并发、外观以及可观测数据的采集范围。</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <div class="grid gap-5 md:grid-cols-2">
              <Field>
                <FieldLabel for="max-concurrent-runs">最大并发运行数</FieldLabel>
                <Input
                  id="max-concurrent-runs"
                  v-model.number="form.maxConcurrentRuns"
                  type="number"
                  min="1"
                  max="8"
                />
                <FieldDescription>允许同时运行 1–8 个任务。</FieldDescription>
              </Field>
              <Field>
                <FieldLabel for="app-theme">主题</FieldLabel>
                <Select v-model="form.theme">
                  <SelectTrigger id="app-theme">
                    <SelectValue placeholder="选择主题" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="system">跟随系统</SelectItem>
                      <SelectItem value="dark">深色</SelectItem>
                      <SelectItem value="light">浅色</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel for="close-to-tray">关闭窗口时驻留托盘</FieldLabel>
                <FieldDescription>保持计划任务和后台运行持续可用。</FieldDescription>
              </FieldContent>
              <Switch id="close-to-tray" v-model="form.closeToTray" />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel for="tracing-enabled">启用 OpenAI SDK Tracing</FieldLabel>
                <FieldDescription>记录运行链路以便排查模型调用问题。</FieldDescription>
              </FieldContent>
              <Switch
                id="tracing-enabled"
                :model-value="form.tracingEnabled"
                @update:model-value="updateTracingEnabled"
              />
            </Field>
            <Field orientation="horizontal" :data-disabled="!form.tracingEnabled">
              <FieldContent>
                <FieldLabel for="trace-sensitive-data">记录敏感 Trace 数据</FieldLabel>
                <FieldDescription>包含输入、输出和工具参数，需按内部数据规范使用。</FieldDescription>
              </FieldContent>
              <Switch
                id="trace-sensitive-data"
                v-model="form.traceSensitiveData"
                :disabled="!form.tracingEnabled"
              />
            </Field>
          </FieldGroup>
        </CardContent>
        <CardFooter class="justify-end">
          <Button :disabled="pending" @click="saveSettings">
            <Spinner v-if="pending" data-icon="inline-start" />
            <SaveIcon v-else data-icon="inline-start" />
            {{ pending ? '正在保存' : '保存设置' }}
          </Button>
        </CardFooter>
      </Card>
    </section>

    <DiagnosticsPanel
      :diagnostics="appStore.diagnostics"
      :runtime-status="appStore.runtimeStatus"
      :pending="pending"
      @backup="createDatabaseBackup"
      @export-backup="exportDatabaseBackup"
      @restore-backup="confirmation = 'restore'"
    />

    <AuditLogPanel />

    <SupportPanel />

    <section class="settings-section">
      <Card class="border-destructive/40">
        <CardHeader>
          <CardTitle>完全退出 AgentOS</CardTitle>
          <CardDescription>退出后托盘服务和计划任务都会停止。</CardDescription>
        </CardHeader>
        <CardFooter class="justify-end">
          <Button variant="destructive" @click="confirmation = 'quit'">
            <PowerIcon data-icon="inline-start" />
            退出应用
          </Button>
        </CardFooter>
      </Card>
    </section>

    <AlertDialog
      :open="confirmation !== null"
      @update:open="confirmation = $event ? confirmation : null"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ confirmationDetails.title }}</AlertDialogTitle>
          <AlertDialogDescription>
            {{ confirmationDetails.description }}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel @click="confirmation = null">取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="confirmCriticalAction">
            {{ confirmationDetails.action }}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
