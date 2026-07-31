<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleAlertIcon } from '@lucide/vue'
import type {
  AgentDefinition,
  ProviderProfile,
  TeamDefinition,
  Workspace,
} from '@shared/contracts'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ToggleGroup,
  ToggleGroupItem,
} from '@/components/ui/toggle-group'

const props = defineProps<{
  agents: AgentDefinition[]
  providers: ProviderProfile[]
  teams: TeamDefinition[]
  workspaces: Workspace[]
}>()

const emit = defineEmits<{
  close: []
  create: [value: {
    title: string
    targetType: 'agent' | 'team'
    targetId: string
    providerId?: string
    model?: string
    workspaceId?: string
  }]
}>()

const initialAgent = props.agents[0]
const initialProvider =
  props.providers.find((provider) => provider.id === initialAgent?.providerId) ??
  props.providers[0]
const targetType = ref<'agent' | 'team'>('agent')
const targetId = ref(initialAgent?.id ?? '')
const providerId = ref(initialProvider?.id ?? '')
const model = ref(
  initialProvider?.id === initialAgent?.providerId
    ? (initialAgent?.model ?? initialProvider?.defaultModel ?? '')
    : (initialProvider?.defaultModel ?? ''),
)
const workspaceId = ref('none')
const title = ref('')
const targets = computed(() => (targetType.value === 'agent' ? props.agents : props.teams))
const selectedProvider = computed(() =>
  props.providers.find((provider) => provider.id === providerId.value),
)

function switchType(value?: unknown): void {
  if (value !== undefined) {
    if (value !== 'agent' && value !== 'team') return
    targetType.value = value
  }
  targetId.value = targets.value[0]?.id ?? ''
  syncAgentDefaults()
}

function syncAgentDefaults(): void {
  if (targetType.value !== 'agent') {
    providerId.value = ''
    model.value = ''
    return
  }
  const agent = props.agents.find((candidate) => candidate.id === targetId.value)
  const provider =
    props.providers.find((candidate) => candidate.id === agent?.providerId) ??
    props.providers[0]
  providerId.value = provider?.id ?? ''
  model.value =
    provider?.id === agent?.providerId
      ? (agent?.model ?? provider?.defaultModel ?? '')
      : (provider?.defaultModel ?? '')
}

function switchProvider(): void {
  model.value = selectedProvider.value?.defaultModel ?? ''
}

function create(): void {
  const target = targets.value.find((item) => item.id === targetId.value)
  if (!target) return
  if (
    targetType.value === 'agent' &&
    (!props.providers.some((provider) => provider.id === providerId.value) ||
      !model.value.trim())
  ) {
    return
  }
  emit('create', {
    title: title.value.trim() || target.name,
    targetType: targetType.value,
    targetId: target.id,
    ...(targetType.value === 'agent'
      ? { providerId: providerId.value, model: model.value.trim() }
      : {}),
    ...(workspaceId.value !== 'none' ? { workspaceId: workspaceId.value } : {}),
  })
}

function handleOpenChange(open: boolean): void {
  if (!open) emit('close')
}
</script>

<template>
  <Dialog :open="true" @update:open="handleOpenChange">
    <DialogContent class="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>新建会话</DialogTitle>
        <DialogDescription>
          选择运行目标、模型与可选工作区。创建后仍可在会话顶部切换模型。
        </DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <Field>
          <FieldLabel for="conversation-title">会话标题</FieldLabel>
          <Input id="conversation-title" v-model="title" placeholder="留空时使用目标名称" />
        </Field>

        <Field>
          <FieldLabel>目标类型</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            class="w-full"
            :model-value="targetType"
            @update:model-value="switchType"
          >
            <ToggleGroupItem class="flex-1" value="agent">Agent</ToggleGroupItem>
            <ToggleGroupItem class="flex-1" value="team">团队</ToggleGroupItem>
          </ToggleGroup>
        </Field>

        <Field>
          <FieldLabel>运行目标</FieldLabel>
          <Select v-model="targetId" @update:model-value="syncAgentDefaults">
            <SelectTrigger class="w-full">
              <SelectValue placeholder="选择运行目标" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="target in targets" :key="target.id" :value="target.id">
                  {{ target.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        <template v-if="targetType === 'agent'">
          <Field>
            <FieldLabel>本会话 Provider</FieldLabel>
            <Select v-model="providerId" @update:model-value="switchProvider">
              <SelectTrigger class="w-full">
                <SelectValue placeholder="选择 Provider" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem
                    v-for="provider in providers"
                    :key="provider.id"
                    :value="provider.id"
                  >
                    {{ provider.name }} · {{ provider.secretRef ? '已配置' : '未配置 Key' }}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel for="conversation-model">本会话模型</FieldLabel>
            <Input id="conversation-model" v-model="model" placeholder="输入模型名称" />
          </Field>
        </template>

        <Field>
          <FieldLabel>隔离工作区（可选）</FieldLabel>
          <Select v-model="workspaceId">
            <SelectTrigger class="w-full">
              <SelectValue placeholder="选择工作区" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="none">纯文本会话</SelectItem>
                <SelectItem
                  v-for="workspace in workspaces"
                  :key="workspace.id"
                  :value="workspace.id"
                >
                  {{ workspace.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>

      <Alert v-if="targetType === 'team' && teams.length === 0" variant="destructive">
        <CircleAlertIcon />
        <AlertTitle>暂无可用团队</AlertTitle>
        <AlertDescription>请先在“团队”页面创建并启用一个团队。</AlertDescription>
      </Alert>

      <DialogFooter>
        <Button variant="outline" @click="emit('close')">取消</Button>
        <Button
          :disabled="
            !targetId ||
            (targetType === 'agent' &&
              (!providers.some((provider) => provider.id === providerId) || !model.trim()))
          "
          @click="create"
        >
          创建会话
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
