<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshCwIcon } from '@lucide/vue'
import {
  auditEventSchema,
  type AuditEvent,
} from '@shared/contracts'
import { useRuntimeAction } from '@/composables/useRuntimeAction'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'

const { pending, execute } = useRuntimeAction()
const events = ref<AuditEvent[]>([])

const latestOperations = computed(() => {
  const operations = new Map<string, AuditEvent>()
  for (const event of events.value) {
    if (!operations.has(event.operationId)) {
      operations.set(event.operationId, event)
    }
  }
  return [...operations.values()]
})

const operationLabels: Record<string, string> = {
  'database.backup': '创建数据库备份',
  'database.backupExported': '导出数据库备份',
  'database.restored': '恢复数据库备份',
  'logs.exported': '导出支持日志',
  'provider.save': '保存 Provider',
  'provider.delete': '删除 Provider',
  'provider.test': '测试 Provider',
  'agent.save': '保存 Agent',
  'agent.delete': '删除 Agent',
  'team.save': '保存团队',
  'team.delete': '删除团队',
  'conversation.create': '创建会话',
  'conversation.update': '更新会话',
  'conversation.delete': '删除会话',
  'run.start': '启动运行',
  'run.cancel': '取消运行',
  'run.resolveApproval': '处理工具审批',
  'mcp.save': '保存 MCP',
  'mcp.delete': '删除 MCP',
  'mcp.test': '测试 MCP',
  'workspace.save': '准备工作副本',
  'workspace.delete': '删除工作副本',
  'workspace.sync': '同步工作区文件',
  'workspace.revert': '撤销工作区同步',
  'task.save': '保存计划任务',
  'task.delete': '删除计划任务',
  'task.runNow': '立即运行任务',
  'settings.update': '更新设置',
}

function outcomeLabel(outcome: AuditEvent['outcome']): string {
  if (outcome === 'succeeded') return '成功'
  if (outcome === 'failed') return '失败'
  return '状态未确认'
}

function outcomeVariant(outcome: AuditEvent['outcome']): 'secondary' | 'destructive' | 'outline' {
  if (outcome === 'succeeded') return 'secondary'
  if (outcome === 'failed') return 'destructive'
  return 'outline'
}

async function load(): Promise<void> {
  const result = await execute(async () =>
    auditEventSchema.array().parse(
      await window.desktop.runtime.invoke({ type: 'audit.list', limit: 100 }),
    ),
  )
  if (result === null) return
  events.value = result
}

onMounted(() => void load())
</script>

<template>
  <section class="settings-section">
    <div class="settings-heading">
      <div><span class="eyebrow">AUDIT LOG</span><h2>操作审计</h2></div>
      <Button variant="outline" :disabled="pending" @click="load">
        <Spinner v-if="pending" data-icon="inline-start" />
        <RefreshCwIcon v-else data-icon="inline-start" />
        {{ pending ? '正在加载' : '刷新记录' }}
      </Button>
    </div>
    <Card>
      <CardContent>
        <ScrollArea v-if="latestOperations.length > 0" class="max-h-[34rem]">
          <div class="grid gap-2 pr-3">
            <article
              v-for="event in latestOperations"
              :key="event.operationId"
              class="flex items-start justify-between gap-4 rounded-lg border p-4 max-md:flex-col"
            >
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <strong>{{ operationLabels[event.operation] ?? event.operation }}</strong>
                  <Badge :variant="outcomeVariant(event.outcome)">
                    {{ outcomeLabel(event.outcome) }}
                  </Badge>
                </div>
                <p v-if="event.targetId" class="mt-1 break-all font-mono text-xs text-muted-foreground">
                  {{ event.targetType }} · {{ event.targetId }}
                </p>
                <p v-if="event.error" class="mt-1 text-sm text-destructive">
                  {{ event.error }}
                </p>
              </div>
              <time class="shrink-0 text-xs text-muted-foreground">
                {{ new Date(event.createdAt).toLocaleString('zh-CN') }}
              </time>
            </article>
          </div>
        </ScrollArea>
        <Empty v-else>
          <EmptyHeader>
            <EmptyTitle>暂无审计记录</EmptyTitle>
            <EmptyDescription>关键配置与运行操作会显示在这里。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </CardContent>
    </Card>
  </section>
</template>
