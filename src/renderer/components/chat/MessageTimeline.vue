<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { OrbitIcon } from '@lucide/vue'
import type { Message } from '@shared/contracts'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'

const props = defineProps<{
  messages: Message[]
  streamingText: string
  running: boolean
}>()

const timeline = ref<HTMLElement | null>(null)

watch(
  () => [props.messages.length, props.streamingText],
  async () => {
    await nextTick()
    if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight
  },
  { flush: 'post' },
)
</script>

<template>
  <div ref="timeline" class="message-timeline">
    <Empty v-if="messages.length === 0 && !running" class="min-h-[440px] border-0">
      <EmptyHeader>
        <EmptyMedia variant="icon"><OrbitIcon /></EmptyMedia>
        <EmptyTitle>开始一个清晰、可追踪的 Agent 任务</EmptyTitle>
        <EmptyDescription>
          消息、运行事件和工具审批会保存在本机。API Key 不会写入会话数据库。
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
    <article
      v-for="message in messages"
      :key="message.id"
      class="message"
      :class="`message-${message.role}`"
    >
      <header>{{ message.role === 'user' ? '你' : message.role === 'assistant' ? 'Agent' : message.role }}</header>
      <div class="message-content">{{ message.content }}</div>
    </article>
    <article v-if="running" class="message message-assistant streaming">
      <header>Agent <span class="pulse-label">运行中</span></header>
      <div v-if="streamingText" class="message-content">{{ streamingText }}</div>
      <div v-else class="flex items-center gap-2 py-2 text-sm text-muted-foreground">
        <Spinner />
        正在思考
      </div>
    </article>
  </div>
</template>
