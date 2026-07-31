<script setup lang="ts">
import {
  ArchiveRestoreIcon,
  DatabaseBackupIcon,
  DownloadIcon,
} from '@lucide/vue'
import type { Diagnostics, RuntimeHostStatus } from '@shared/contracts'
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

defineProps<{
  diagnostics: Diagnostics | null
  runtimeStatus: RuntimeHostStatus
  pending: boolean
}>()

defineEmits<{
  backup: []
  exportBackup: []
  restoreBackup: []
}>()

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return 'unknown'
  if (bytes < 1_024) return `${bytes} B`
  if (bytes < 1_024 ** 2) return `${(bytes / 1_024).toFixed(1)} KB`
  return `${(bytes / 1_024 ** 2).toFixed(1)} MB`
}

function formatDate(value?: string): string {
  return value ? new Date(value).toLocaleString() : '暂无备份'
}
</script>

<template>
  <section class="settings-section">
    <div class="settings-heading">
      <div><span class="eyebrow">DIAGNOSTICS</span><h2>环境诊断</h2></div>
    </div>
    <div class="grid gap-4 md:grid-cols-2">
      <Card :class="{ 'border-destructive/40': runtimeStatus.state !== 'ready' }">
        <CardHeader>
          <div class="flex items-center justify-between gap-3">
            <CardTitle>Runtime</CardTitle>
            <Badge :variant="runtimeStatus.state === 'ready' ? 'secondary' : 'destructive'">
              {{ runtimeStatus.state }}
            </Badge>
          </div>
          <CardDescription>
          {{
            runtimeStatus.error ??
            `${diagnostics?.platform ?? 'unknown'} · v${diagnostics?.appVersion ?? 'unknown'}`
          }}
          </CardDescription>
        </CardHeader>
      </Card>
      <Card :class="{ 'border-destructive/40': !diagnostics?.databaseReady }">
        <CardHeader>
          <div class="flex items-center justify-between gap-3">
            <CardTitle>SQLite</CardTitle>
            <Badge :variant="diagnostics?.databaseReady ? 'secondary' : 'destructive'">
              {{ diagnostics?.databaseReady ? '正常' : '异常' }}
            </Badge>
          </div>
          <CardDescription v-if="diagnostics?.database">
          Schema v{{ diagnostics.database.schemaVersion }}/{{ diagnostics.database.latestSchemaVersion }}
          · {{ formatBytes(diagnostics.database.sizeBytes) }}
          · WAL {{ formatBytes(diagnostics.database.walSizeBytes) }}
          </CardDescription>
        </CardHeader>
        <CardContent class="grid gap-2 text-sm text-muted-foreground">
          <p v-if="diagnostics?.database">
            {{ diagnostics.database.backupCount }} 个备份 ·
            {{ formatDate(diagnostics.database.lastBackupAt) }}
          </p>
          <p v-if="diagnostics?.database.lastBackupError" class="text-destructive">
            最近备份失败：{{ diagnostics.database.lastBackupError }}
          </p>
        </CardContent>
        <CardFooter class="flex-wrap gap-2">
          <Button
            variant="outline"
            :disabled="pending || runtimeStatus.state !== 'ready'"
            @click="$emit('backup')"
          >
            <Spinner v-if="pending" data-icon="inline-start" />
            <DatabaseBackupIcon v-else data-icon="inline-start" />
            {{ pending ? '正在处理' : '立即备份' }}
          </Button>
          <Button
            variant="outline"
            :disabled="pending || runtimeStatus.state !== 'ready'"
            @click="$emit('exportBackup')"
          >
            <DownloadIcon data-icon="inline-start" />
            备份并导出
          </Button>
          <Button
            variant="destructive"
            :disabled="pending || runtimeStatus.state !== 'ready'"
            @click="$emit('restoreBackup')"
          >
            <ArchiveRestoreIcon data-icon="inline-start" />
            从备份恢复
          </Button>
        </CardFooter>
      </Card>
      <Card :class="{ 'border-destructive/40': !diagnostics?.docker.reachable }">
        <CardHeader>
          <div class="flex items-center justify-between gap-3">
            <CardTitle>Docker</CardTitle>
            <Badge :variant="diagnostics?.docker.reachable ? 'secondary' : 'destructive'">
              {{ diagnostics?.docker.reachable ? '已连接' : '不可用' }}
            </Badge>
          </div>
          <CardDescription>
            {{ diagnostics?.docker.version ?? diagnostics?.docker.error ?? '正在检测' }}
          </CardDescription>
        </CardHeader>
      </Card>
      <Card :class="{ 'border-destructive/40': !diagnostics?.secureStorage.persistent }">
        <CardHeader>
          <div class="flex items-center justify-between gap-3">
            <CardTitle>Secret Storage</CardTitle>
            <Badge :variant="diagnostics?.secureStorage.persistent ? 'secondary' : 'destructive'">
              {{ diagnostics?.secureStorage.persistent ? '已加密' : '仅当前会话' }}
            </Badge>
          </div>
          <CardDescription>
            {{ diagnostics?.secureStorage.backend ?? '正在检测' }}
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  </section>
</template>
