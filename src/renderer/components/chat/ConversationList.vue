<script setup lang="ts">
import { MessageSquarePlusIcon, Trash2Icon } from '@lucide/vue'
import type { Conversation } from '@shared/contracts'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'

defineProps<{
  conversations: Conversation[]
  activeId: string | undefined
}>()

const emit = defineEmits<{
  select: [id: string]
  create: []
  delete: [id: string]
}>()
</script>

<template>
  <aside class="conversation-sidebar">
    <div class="sidebar-heading">
      <div>
        <span class="eyebrow">LOCAL-FIRST</span>
        <h1>会话</h1>
      </div>
      <Button size="icon" aria-label="新建会话" @click="emit('create')">
        <MessageSquarePlusIcon />
      </Button>
    </div>
    <div class="conversation-list flex flex-col gap-1">
      <div
        v-for="conversation in conversations"
        :key="conversation.id"
        class="group flex items-start gap-1"
      >
        <Button
          variant="ghost"
          class="h-auto min-w-0 flex-1 flex-col items-start gap-1 px-3 py-2.5"
          :class="{ 'bg-accent text-accent-foreground': conversation.id === activeId }"
          @click="emit('select', conversation.id)"
        >
          <span class="w-full truncate text-left text-sm font-medium">
            {{ conversation.title }}
          </span>
          <span class="text-xs font-normal text-muted-foreground">
            {{ conversation.targetType === 'agent' ? 'Agent' : '团队' }}
            · {{ new Date(conversation.updatedAt).toLocaleDateString('zh-CN') }}
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          class="mt-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          aria-label="删除会话"
          @click.stop="emit('delete', conversation.id)"
        >
          <Trash2Icon />
        </Button>
      </div>
      <Empty v-if="conversations.length === 0" class="border-0 px-3 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有会话</EmptyTitle>
          <EmptyDescription>新建会话后，历史记录会保存在本机。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  </aside>
</template>
