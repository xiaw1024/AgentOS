<script setup lang="ts">
import { nextTick, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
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
  conversationId?: string
  messages: Message[]
  streamingText: string
  running: boolean
}>()

const timeline = useTemplateRef<HTMLElement>('timeline')
const followsLatest = shallowRef(true)
const bottomThreshold = 96

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= bottomThreshold
}

function updateFollowState(): void {
  if (timeline.value) followsLatest.value = isNearBottom(timeline.value)
}

function scrollToBottom(): void {
  if (!timeline.value) return
  timeline.value.scrollTop = timeline.value.scrollHeight
  followsLatest.value = true
}

async function followLatest(force = false): Promise<void> {
  const shouldFollow = force || followsLatest.value
  await nextTick()
  if (shouldFollow) scrollToBottom()
}

onMounted(() => {
  void followLatest(true)
})

watch(
  () => props.conversationId,
  () => {
    void followLatest(true)
  },
  { flush: 'post' },
)

watch(
  () => props.messages.at(-1)?.id,
  () => {
    const latestMessage = props.messages.at(-1)
    void followLatest(latestMessage?.role === 'user')
  },
  { flush: 'post' },
)

watch(
  () => props.running,
  (running, wasRunning) => {
    if (running && !wasRunning) void followLatest(true)
  },
  { flush: 'post' },
)

watch(
  () => props.streamingText,
  () => {
    void followLatest()
  },
  { flush: 'post' },
)
</script>

<template>
  <div ref="timeline" class="message-timeline" @scroll.passive="updateFollowState">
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
