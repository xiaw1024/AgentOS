<script setup lang="ts">
import { computed } from 'vue'
import type { Run, RuntimeEvent } from '@shared/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'

const props = defineProps<{
  run: Run | null
  events: RuntimeEvent[]
}>()
const visibleEvents = computed(() =>
  props.events.filter((item) => item.type !== 'run.delta'),
)

function eventLabel(type: RuntimeEvent['type']): string {
  const labels: Record<RuntimeEvent['type'], string> = {
    'run.started': '运行启动',
    'run.delta': '生成文本',
    'run.item': '模型项目',
    'run.agent_changed': 'Agent 切换',
    'run.tool_pending': '等待审批',
    'run.approval_resolved': '审批已处理',
    'run.tool_started': '工具启动',
    'run.tool_finished': '工具完成',
    'run.usage': '用量统计',
    'run.completed': '运行完成',
    'run.failed': '运行失败',
    'run.cancelled': '运行取消',
    'run.interrupted': '运行中断',
  }
  return labels[type]
}

function visibleData(event: RuntimeEvent): string {
  if (event.type === 'run.delta') return String(event.data.delta ?? '')
  return JSON.stringify(event.data, null, 2)
}
</script>

<template>
  <aside class="run-inspector">
    <div class="inspector-heading">
      <div>
        <span class="eyebrow">RUN INSPECTOR</span>
        <h2>运行轨迹</h2>
      </div>
      <Badge
        v-if="run"
        :variant="run.status === 'failed' || run.status === 'cancelled' ? 'destructive' : 'secondary'"
      >
        {{ run.status }}
      </Badge>
    </div>
    <div v-if="run" class="run-summary">
      <dl>
        <div><dt>目标</dt><dd>{{ run.targetType }} / {{ run.targetId }}</dd></div>
        <div><dt>运行 ID</dt><dd class="mono">{{ run.id.slice(0, 12) }}</dd></div>
        <div v-if="run.error"><dt>错误</dt><dd class="error-text">{{ run.error }}</dd></div>
      </dl>
    </div>
    <div class="event-list">
      <Accordion v-if="run" type="multiple">
        <AccordionItem v-for="event in visibleEvents" :key="event.id" :value="event.id">
          <AccordionTrigger class="gap-2 py-2 text-xs">
            <span class="event-dot"></span>
            <span class="flex-1 text-left">{{ eventLabel(event.type) }}</span>
            <time class="font-normal text-muted-foreground">
              {{ new Date(event.createdAt).toLocaleTimeString('zh-CN') }}
            </time>
          </AccordionTrigger>
          <AccordionContent>
            <pre class="whitespace-pre-wrap break-all text-xs">{{ visibleData(event) }}</pre>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <Empty v-else class="border-0 px-3 py-10">
        <EmptyHeader>
          <EmptyTitle>暂无运行轨迹</EmptyTitle>
          <EmptyDescription>发送消息后可查看完整运行事件。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  </aside>
</template>
