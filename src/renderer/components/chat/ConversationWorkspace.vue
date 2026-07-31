<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  conversationSchema,
  messageSchema,
  runSchema,
  runtimeEventSchema,
  type Conversation,
  type Message,
  type Run,
} from '@shared/contracts'
import ApprovalDialog from './ApprovalDialog.vue'
import ComposerBox from './ComposerBox.vue'
import ConversationModelPicker from './ConversationModelPicker.vue'
import ConversationList from './ConversationList.vue'
import MessageTimeline from './MessageTimeline.vue'
import NewConversationDialog from './NewConversationDialog.vue'
import ProviderRecoveryDialog from './ProviderRecoveryDialog.vue'
import RunInspector from './RunInspector.vue'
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
import { Badge } from '@/components/ui/badge'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const { invoke, pending } = useRuntimeAction()
const detail = ref<{
  conversation: Conversation
  messages: Message[]
  runs: Run[]
} | null>(null)
const showNewDialog = ref(false)
const showProviderRecovery = ref(false)
const pendingInput = ref<string | null>(null)
const currentRunId = ref<string | null>(null)
const pendingDeleteId = ref<string | null>(null)
let loadGeneration = 0

const conversationId = computed(() =>
  typeof route.params.conversationId === 'string' ? route.params.conversationId : undefined,
)
const currentRun = computed(() => {
  const id = currentRunId.value ?? detail.value?.runs[0]?.id
  return detail.value?.runs.find((run) => run.id === id) ?? null
})
const runEvents = computed(() =>
  currentRun.value ? (appStore.eventsByRun[currentRun.value.id] ?? []) : [],
)
const running = computed(
  () =>
    currentRun.value?.status === 'queued' ||
    currentRun.value?.status === 'running' ||
    currentRun.value?.status === 'awaiting_approval',
)
const streamingText = computed(() =>
  currentRun.value ? (appStore.streamedOutputByRun[currentRun.value.id] ?? '') : '',
)
const activeApproval = computed(() =>
  currentRun.value
    ? appStore.pendingApprovals.find((approval) => approval.runId === currentRun.value?.id)
    : undefined,
)
const currentAgent = computed(() => {
  const conversation = detail.value?.conversation
  if (!conversation || conversation.targetType !== 'agent') return undefined
  return appStore.agents.find((agent) => agent.id === conversation.targetId)
})
const currentProviderId = computed(
  () => detail.value?.conversation.providerId ?? currentAgent.value?.providerId,
)
const currentProvider = computed(() =>
  appStore.providers.find((provider) => provider.id === currentProviderId.value),
)
const enabledProviders = computed(() =>
  appStore.providers.filter((provider) => provider.enabled),
)
const configuredProviders = computed(() =>
  enabledProviders.value.filter((provider) => provider.secretRef),
)

watch(
  [conversationId, () => appStore.conversations.length],
  async ([id]) => {
    if (id) await loadConversation(id)
    else if (appStore.conversations[0]) {
      await router.replace(`/chat/${appStore.conversations[0].id}`)
    } else {
      detail.value = null
    }
  },
  { immediate: true },
)

watch(
  () => runEvents.value.at(-1)?.type,
  (eventType) => {
    if (
      eventType === 'run.completed' ||
      eventType === 'run.failed' ||
      eventType === 'run.cancelled' ||
      eventType === 'run.interrupted'
    ) {
      if (conversationId.value) void loadConversation(conversationId.value)
    }
  },
)

async function loadConversation(id: string): Promise<void> {
  const generation = ++loadGeneration
  const result = await invoke<unknown>({ type: 'conversation.get', id })
  if (!result || typeof result !== 'object') return
  if (generation !== loadGeneration || conversationId.value !== id) return
  const raw = result as {
    conversation: unknown
    messages: unknown[]
    runs: unknown[]
    events?: unknown[]
  }
  const runs = raw.runs.map((item) => runSchema.parse(item))
  detail.value = {
    conversation: conversationSchema.parse(raw.conversation),
    messages: raw.messages.map((item) => messageSchema.parse(item)),
    runs,
  }
  currentRunId.value = runs[0]?.id ?? null
  if (runs[0] && Array.isArray(raw.events)) {
    appStore.mergeRunEvents(
      runs[0].id,
      raw.events.map((item) => runtimeEventSchema.parse(item)),
    )
  }
}

async function createConversation(value: {
  title: string
  targetType: 'agent' | 'team'
  targetId: string
  providerId?: string
  model?: string
  workspaceId?: string
}): Promise<void> {
  const createdAt = new Date().toISOString()
  const conversation = conversationSchema.parse({
    id: crypto.randomUUID(),
    title: value.title,
    targetType: value.targetType,
    targetId: value.targetId,
    ...(value.providerId && value.model
      ? { providerId: value.providerId, model: value.model }
      : {}),
    ...(value.workspaceId ? { workspaceId: value.workspaceId } : {}),
    archived: false,
    createdAt,
    updatedAt: createdAt,
  })
  const result = await invoke<Conversation>({
    type: 'conversation.create',
    conversation,
  })
  if (!result) return
  showNewDialog.value = false
  await appStore.refresh()
  await router.push(`/chat/${result.id}`)
}

async function deleteConversation(id: string): Promise<void> {
  const result = await invoke({ type: 'conversation.delete', id }, '会话已删除')
  if (!result) return
  await appStore.refresh()
  await router.push('/chat')
}

async function confirmDeleteConversation(): Promise<void> {
  const id = pendingDeleteId.value
  if (!id) return
  pendingDeleteId.value = null
  await deleteConversation(id)
}

async function submit(input: string): Promise<void> {
  if (!detail.value) return
  if (
    detail.value.conversation.targetType === 'agent' &&
    (!currentProvider.value?.enabled || !currentProvider.value.secretRef)
  ) {
    pendingInput.value = input
    showProviderRecovery.value = true
    return
  }
  await startRun(input)
}

async function startRun(input: string): Promise<void> {
  if (!detail.value) return
  const result = await invoke<unknown>({
    type: 'run.start',
    conversationId: detail.value.conversation.id,
    input,
  })
  if (!result) return
  const run = runSchema.parse(result)
  currentRunId.value = run.id
  appStore.streamedOutputByRun[run.id] = ''
  await loadConversation(detail.value.conversation.id)
  currentRunId.value = run.id
}

async function updateConversationModel(
  value: { providerId: string; model: string },
  successMessage = '会话 Provider 已更新',
): Promise<boolean> {
  if (!detail.value || detail.value.conversation.targetType !== 'agent') return false
  const conversation = conversationSchema.parse({
    ...detail.value.conversation,
    providerId: value.providerId,
    model: value.model,
    updatedAt: new Date().toISOString(),
  })
  const result = await invoke<unknown>(
    { type: 'conversation.update', conversation },
    successMessage,
  )
  if (!result) return false
  detail.value = {
    ...detail.value,
    conversation: conversationSchema.parse(result),
  }
  await appStore.refresh()
  return true
}

async function switchProviderAndResume(value: {
  providerId: string
  model: string
}): Promise<void> {
  const updated = await updateConversationModel(value, '已切换会话 Provider')
  if (!updated) return
  const input = pendingInput.value
  pendingInput.value = null
  showProviderRecovery.value = false
  if (input) await startRun(input)
}

function closeProviderRecovery(): void {
  pendingInput.value = null
  showProviderRecovery.value = false
}

async function configureProvider(): Promise<void> {
  closeProviderRecovery()
  appStore.notify('请配置 Provider 后返回会话重新发送任务', 'info')
  await router.push('/settings')
}

async function cancel(): Promise<void> {
  if (!currentRun.value) return
  await invoke({ type: 'run.cancel', runId: currentRun.value.id }, '已请求停止运行')
}

async function resolveApproval(
  decision: 'approve' | 'reject',
  rememberForRun: boolean,
  message?: string,
): Promise<void> {
  if (!activeApproval.value || !currentRun.value) return
  const approvalId = activeApproval.value.id
  const runId = currentRun.value.id
  const result = await invoke({
    type: 'run.resolveApproval',
    runId,
    approvalId,
    decision,
    rememberForRun,
    ...(message ? { message } : {}),
  })
  if (result) appStore.removeApprovalsForRun(runId)
}
</script>

<template>
  <div class="chat-layout">
    <ConversationList
      :conversations="appStore.conversations"
      :active-id="conversationId"
      @select="router.push(`/chat/${$event}`)"
      @create="showNewDialog = true"
      @delete="pendingDeleteId = $event"
    />

    <section class="chat-main">
      <header class="chat-header">
        <div>
          <span class="eyebrow">
            {{ detail?.conversation.targetType === 'team' ? 'TEAM SESSION' : 'AGENT SESSION' }}
          </span>
          <h2>{{ detail?.conversation.title ?? 'AgentOS' }}</h2>
        </div>
        <div class="header-actions">
          <ConversationModelPicker
            v-if="detail?.conversation.targetType === 'agent'"
            :conversation="detail.conversation"
            :agent="currentAgent"
            :providers="enabledProviders"
            :disabled="running || pending"
            @update="updateConversationModel"
          />
          <Badge v-if="detail?.conversation.workspaceId" variant="outline">
            Docker 工作区
          </Badge>
        </div>
      </header>
      <MessageTimeline
        :conversation-id="conversationId"
        :messages="detail?.messages ?? []"
        :streaming-text="streamingText"
        :running="running"
      />
      <ComposerBox
        :disabled="!detail || pending"
        :running="running"
        @submit="submit"
        @cancel="cancel"
      />
    </section>

    <RunInspector :run="currentRun" :events="runEvents" />

    <NewConversationDialog
      v-if="showNewDialog"
      :agents="appStore.agents.filter((item) => item.enabled)"
      :providers="enabledProviders"
      :teams="appStore.teams.filter((item) => item.enabled)"
      :workspaces="appStore.workspaces"
      @close="showNewDialog = false"
      @create="createConversation"
    />
    <ApprovalDialog
      v-if="activeApproval"
      :approval="activeApproval"
      @resolve="resolveApproval"
    />
    <ProviderRecoveryDialog
      v-if="showProviderRecovery"
      :current-provider="currentProvider"
      :providers="configuredProviders"
      @close="closeProviderRecovery"
      @configure="configureProvider"
      @switch="switchProviderAndResume"
    />

    <AlertDialog
      :open="Boolean(pendingDeleteId)"
      @update:open="pendingDeleteId = $event ? pendingDeleteId : null"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个会话？</AlertDialogTitle>
          <AlertDialogDescription>
            会话及其本地消息记录将被永久删除，此操作无法撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="confirmDeleteConversation">
            删除会话
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
