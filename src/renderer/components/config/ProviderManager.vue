<script setup lang="ts">
import { ref } from 'vue'
import { PlusIcon, Trash2Icon } from '@lucide/vue'
import {
  agentDefinitionSchema,
  providerConfigurationResultSchema,
  providerProfileSchema,
  type SecretCleanupSummary,
  type ProviderProfile,
} from '@shared/contracts'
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
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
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
const selectedId = ref('')
const apiKey = ref('')
const discoveredModels = ref<string[]>([])
const showDeleteConfirmation = ref(false)
const pendingDefaultBinding = ref<{
  agentId: string
  agentName: string
  providerId: string
  providerName: string
  defaultModel: string
} | null>(null)

function blankProvider(): ProviderProfile {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: 'OpenAI 兼容服务',
    kind: 'openai-compatible',
    apiMode: 'responses',
    defaultModel: 'gpt-5.4-mini',
    capabilities: {
      responses: true,
      streaming: true,
      hostedTools: false,
      hostedMcp: false,
      tracing: false,
      websocket: false,
    },
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

function copyProvider(provider: ProviderProfile): ProviderProfile {
  return providerProfileSchema.parse(provider)
}

const form = ref<ProviderProfile>(blankProvider())

function create(): void {
  selectedId.value = ''
  form.value = blankProvider()
  apiKey.value = ''
  discoveredModels.value = []
}

function select(id: string): void {
  const provider = appStore.providers.find((candidate) => candidate.id === id)
  if (!provider) return
  selectedId.value = id
  form.value = copyProvider(provider)
  apiKey.value = ''
  discoveredModels.value = []
}

function applyKindDefaults(): void {
  if (form.value.kind === 'openai') {
    form.value.name = form.value.name || 'OpenAI'
    delete form.value.baseUrl
    form.value.capabilities = {
      responses: true,
      streaming: true,
      hostedTools: true,
      hostedMcp: true,
      tracing: true,
      websocket: true,
    }
  }
}

function offerDefaultAgentBinding(provider: ProviderProfile): void {
  if (!provider.enabled || !provider.secretRef) return
  const defaultAgent = appStore.agents.find((agent) => agent.id === 'assistant-default')
  if (!defaultAgent || defaultAgent.providerId === provider.id) return
  const currentProvider = appStore.providers.find(
    (candidate) => candidate.id === defaultAgent.providerId,
  )
  if (currentProvider?.enabled && currentProvider.secretRef) return

  pendingDefaultBinding.value = {
    agentId: defaultAgent.id,
    agentName: defaultAgent.name,
    providerId: provider.id,
    providerName: provider.name,
    defaultModel: provider.defaultModel,
  }
}

async function confirmDefaultAgentBinding(): Promise<void> {
  const binding = pendingDefaultBinding.value
  if (!binding) return
  const defaultAgent = appStore.agents.find((agent) => agent.id === binding.agentId)
  if (!defaultAgent) {
    pendingDefaultBinding.value = null
    return
  }
  const agent = agentDefinitionSchema.parse({
    ...defaultAgent,
    providerId: binding.providerId,
    model: binding.defaultModel,
    updatedAt: new Date().toISOString(),
  })
  const result = await invoke(
    { type: 'agent.save', agent },
    `已将 ${binding.agentName} 切换到 ${binding.providerName}`,
  )
  pendingDefaultBinding.value = null
  if (result) await appStore.refresh()
}

async function save(): Promise<void> {
  try {
    const providerData: ProviderProfile = {
      ...form.value,
      capabilities: { ...form.value.capabilities },
      ...(form.value.baseUrl ? { baseUrl: form.value.baseUrl } : {}),
      ...(form.value.websocketBaseUrl
        ? { websocketBaseUrl: form.value.websocketBaseUrl }
        : {}),
      updatedAt: new Date().toISOString(),
    }
    if (!providerData.baseUrl) delete providerData.baseUrl
    if (!providerData.websocketBaseUrl) delete providerData.websocketBaseUrl
    const provider = copyProvider(providerData)
    const result = await execute(
      () =>
        window.desktop.configuration.saveProvider({
          provider,
          ...(apiKey.value.trim() ? { secret: apiKey.value.trim() } : {}),
        }),
      'Provider 已保存',
    )
    if (!result) return
    const saved = providerConfigurationResultSchema.parse(result)
    notifyCleanupIssue(saved.secretCleanup)
    apiKey.value = ''
    await appStore.refresh()
    offerDefaultAgentBinding(saved.value)
    select(saved.value.id)
  } catch (error) {
    appStore.notify(error instanceof Error ? error.message : String(error), 'error')
  }
}

async function test(): Promise<void> {
  if (!selectedId.value) {
    appStore.notify('请先保存 Provider', 'error')
    return
  }
  const result = await invoke<{ ok: true; models: string[] }>({
    type: 'provider.test',
    id: selectedId.value,
  })
  if (result) {
    discoveredModels.value = result.models
    appStore.notify('Provider 连接成功', 'success')
  }
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await execute(
    () => window.desktop.configuration.deleteProvider(selectedId.value),
    'Provider 已删除',
  )
  if (!result) return
  showDeleteConfirmation.value = false
  notifyCleanupIssue(result.secretCleanup)
  await appStore.refresh()
  create()
}

function notifyCleanupIssue(summary: SecretCleanupSummary): void {
  if (summary.failed > 0 || summary.deferred) {
    appStore.notify(
      summary.deferred
        ? '配置已保存，未使用密钥将在 Runtime 恢复后清理'
        : `配置已保存，但有 ${summary.failed} 个未使用密钥清理失败`,
      'error',
    )
  }
}
</script>

<template>
  <section class="settings-section provider-settings">
    <div class="settings-heading">
      <div><span class="eyebrow">BYOK</span><h2>API Provider</h2></div>
      <Button variant="outline" @click="create">
        <PlusIcon data-icon="inline-start" />
        新建
      </Button>
    </div>
    <div class="provider-layout">
      <div class="provider-tabs">
        <Button
          v-for="provider in appStore.providers"
          :key="provider.id"
          variant="ghost"
          class="h-auto w-full flex-col items-start gap-1 px-3 py-2.5"
          :class="{ 'bg-accent text-accent-foreground': selectedId === provider.id }"
          @click="select(provider.id)"
        >
          <strong>{{ provider.name }}</strong>
          <span class="text-xs font-normal text-muted-foreground">{{ provider.apiMode }}</span>
        </Button>
        <Empty v-if="appStore.providers.length === 0" class="border-0 px-3 py-8">
          <EmptyHeader>
            <EmptyTitle>还没有 Provider</EmptyTitle>
            <EmptyDescription>添加服务并安全保存 API Key。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{{ form.name }}</CardTitle>
          <CardDescription>配置服务地址、密钥与运行能力。</CardDescription>
        </CardHeader>
        <CardContent class="flex flex-col gap-6">
          <FieldGroup class="grid md:grid-cols-2">
            <Field>
              <FieldLabel for="provider-name">名称</FieldLabel>
              <Input id="provider-name" v-model="form.name" />
            </Field>
            <Field>
              <FieldLabel>类型</FieldLabel>
              <Select v-model="form.kind" @update:model-value="applyKindDefaults">
                <SelectTrigger class="w-full"><SelectValue placeholder="选择类型" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="openai">OpenAI 官方</SelectItem>
                    <SelectItem value="openai-compatible">OpenAI 兼容</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>API 模式</FieldLabel>
              <Select v-model="form.apiMode">
                <SelectTrigger class="w-full"><SelectValue placeholder="选择 API 模式" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="responses">Responses</SelectItem>
                    <SelectItem value="chat_completions">Chat Completions</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel for="provider-model">默认模型</FieldLabel>
              <Input id="provider-model" v-model="form.defaultModel" />
            </Field>
            <Field v-if="form.kind === 'openai-compatible'" class="md:col-span-2">
              <FieldLabel for="provider-base-url">Base URL</FieldLabel>
              <Input
                id="provider-base-url"
                v-model="form.baseUrl"
                placeholder="https://example.com/v1"
              />
            </Field>
            <Field class="md:col-span-2">
              <FieldLabel for="provider-api-key">API Key</FieldLabel>
              <Input
                id="provider-api-key"
                v-model="apiKey"
                type="password"
                :placeholder="form.secretRef ? '已安全保存；留空保持不变' : 'sk-…'"
              />
              <FieldDescription>密钥由 Electron 安全存储加密，界面不会回显。</FieldDescription>
            </Field>
            <Field orientation="horizontal" class="md:col-span-2">
              <Switch id="provider-enabled" v-model="form.enabled" />
              <FieldLabel for="provider-enabled">启用 Provider</FieldLabel>
            </Field>
          </FieldGroup>

          <FieldSet>
            <FieldLegend>能力声明</FieldLegend>
            <FieldDescription>仅开启服务端实际支持的能力。</FieldDescription>
            <FieldGroup class="grid md:grid-cols-3">
              <Field
                v-for="(_, capability) in form.capabilities"
                :key="capability"
                orientation="horizontal"
                class="rounded-lg border p-3"
              >
                <Checkbox
                  :id="`provider-capability-${capability}`"
                  v-model="form.capabilities[capability]"
                />
                <FieldLabel :for="`provider-capability-${capability}`">
                  {{ capability }}
                </FieldLabel>
              </Field>
            </FieldGroup>
          </FieldSet>

          <FieldSet v-if="discoveredModels.length">
            <FieldLegend>连接测试结果</FieldLegend>
            <FieldDescription>
              模型端点返回 {{ discoveredModels.length }} 个模型（最多显示 50 个）。
            </FieldDescription>
            <div class="flex flex-wrap gap-2">
              <Badge v-for="model in discoveredModels" :key="model" variant="secondary">
                {{ model }}
              </Badge>
            </div>
          </FieldSet>
        </CardContent>
        <CardFooter class="justify-between">
          <Button
            v-if="selectedId"
            variant="destructive"
            @click="showDeleteConfirmation = true"
          >
            <Trash2Icon data-icon="inline-start" />
            删除
          </Button>
          <span v-else></span>
          <div class="flex gap-2">
            <Button v-if="selectedId" variant="outline" :disabled="pending" @click="test">
              测试
            </Button>
            <Button :disabled="pending" @click="save">
              <Spinner v-if="pending" data-icon="inline-start" />
              保存 Provider
            </Button>
          </div>
        </CardFooter>
      </Card>
    </div>

    <AlertDialog v-model:open="showDeleteConfirmation">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个 Provider？</AlertDialogTitle>
          <AlertDialogDescription>
            Provider 配置及不再使用的密钥将被删除，依赖它的 Agent 可能无法运行。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">删除 Provider</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog
      :open="Boolean(pendingDefaultBinding)"
      @update:open="pendingDefaultBinding = $event ? pendingDefaultBinding : null"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>切换默认 Agent 的 Provider？</AlertDialogTitle>
          <AlertDialogDescription>
            {{ pendingDefaultBinding?.agentName }} 当前使用的 Provider 尚未配置可用 API Key。
            是否切换到 {{ pendingDefaultBinding?.providerName }}，并使用模型
            {{ pendingDefaultBinding?.defaultModel }}？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel @click="pendingDefaultBinding = null">暂不切换</AlertDialogCancel>
          <AlertDialogAction @click="confirmDefaultAgentBinding">确认切换</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>
