<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'
import { DownloadIcon, RefreshCwIcon } from '@lucide/vue'
import {
  logExportResultSchema,
  logStatusSchema,
  type LogStatus,
} from '@shared/contracts'
import { useAppStore } from '@/stores/app'
import { useRuntimeAction } from '@/composables/useRuntimeAction'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'

const appStore = useAppStore()
const { pending, execute } = useRuntimeAction()
const status = shallowRef<LogStatus | null>(null)

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return 'unknown'
  if (bytes < 1_024) return `${bytes} B`
  if (bytes < 1_024 ** 2) return `${(bytes / 1_024).toFixed(1)} KB`
  return `${(bytes / 1_024 ** 2).toFixed(1)} MB`
}

async function load(): Promise<void> {
  const result = await execute(async () =>
    logStatusSchema.parse(await window.desktop.logs.status()),
  )
  if (result) status.value = result
}

async function exportLogs(): Promise<void> {
  const result = await execute(async () =>
    logExportResultSchema.parse(await window.desktop.logs.export()),
  )
  if (!result) return
  appStore.notify(
    result.exported ? '运行日志已导出' : '已取消日志导出',
    result.exported ? 'success' : 'info',
  )
  await load()
}

onMounted(() => void load())
</script>

<template>
  <section class="settings-section">
    <div class="settings-heading">
      <div><span class="eyebrow">SUPPORT</span><h2>支持与日志</h2></div>
      <Button variant="outline" :disabled="pending" @click="load">
        <Spinner v-if="pending" data-icon="inline-start" />
        <RefreshCwIcon v-else data-icon="inline-start" />
        刷新状态
      </Button>
    </div>
    <Card>
      <CardHeader>
        <div class="flex items-start justify-between gap-4">
          <div>
            <CardTitle>本地运行日志</CardTitle>
            <CardDescription>
              {{
                status?.persistent
                  ? `${status.fileCount} 个文件 · ${formatBytes(status.sizeBytes)}`
                  : status?.lastError ?? '正在读取日志状态'
              }}
            </CardDescription>
          </div>
          <Badge :variant="status?.persistent ? 'secondary' : 'destructive'">
            {{ status?.persistent ? '已持久化' : '不可用' }}
          </Badge>
        </div>
      </CardHeader>
      <CardContent v-if="status" class="text-sm text-muted-foreground">
        单文件上限 {{ formatBytes(status.maxFileSizeBytes) }}，最多保留
        {{ status.maxFiles }} 份；敏感字段和常见密钥格式会在写入前脱敏。
      </CardContent>
      <CardFooter class="justify-end">
        <Button :disabled="pending || !status?.persistent" @click="exportLogs">
          <Spinner v-if="pending" data-icon="inline-start" />
          <DownloadIcon v-else data-icon="inline-start" />
          {{ pending ? '正在处理' : '导出支持日志' }}
        </Button>
      </CardFooter>
    </Card>
  </section>
</template>
