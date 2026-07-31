<script setup lang="ts">
import { computed, ref } from 'vue'
import { PlusIcon, Trash2Icon } from '@lucide/vue'
import {
  agentDefinitionSchema,
  type AgentDefinition,
} from '@shared/contracts'
import { useAppStore } from '@/stores/app'
import { useRuntimeAction } from '@/composables/useRuntimeAction'
import AgentSkillSelector from '@/components/config/AgentSkillSelector.vue'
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
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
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
import { Textarea } from '@/components/ui/textarea'

const appStore = useAppStore()
const { pending, invoke } = useRuntimeAction()
const selectedId = ref('')
const showDeleteConfirmation = ref(false)
const modelSettingsJson = ref('{}')

function blankAgent(): AgentDefinition {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: '新 Agent',
    description: '',
    instructions: '你是一个专业、可靠的 AI Agent。请使用中文回答。',
    providerId: appStore.providers[0]?.id ?? '',
    model: appStore.providers[0]?.defaultModel ?? 'gpt-5.4-mini',
    modelSettings: {},
    hostedTools: [],
    mcpServerIds: [],
    skillIds: [],
    maxTurns: 20,
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

const form = ref<AgentDefinition>(blankAgent())
const selectedProvider = computed(() =>
  appStore.providers.find((provider) => provider.id === form.value.providerId),
)

function copyAgent(agent: AgentDefinition): AgentDefinition {
  return agentDefinitionSchema.parse(agent)
}

function select(id: string): void {
  const agent = appStore.agents.find((candidate) => candidate.id === id)
  if (!agent) return
  selectedId.value = id
  form.value = copyAgent(agent)
  modelSettingsJson.value = JSON.stringify(agent.modelSettings, null, 2)
}

function create(): void {
  selectedId.value = ''
  form.value = blankAgent()
  modelSettingsJson.value = '{}'
}

function switchProvider(): void {
  if (selectedProvider.value) form.value.model = selectedProvider.value.defaultModel
}

function toggleHostedTool(value: AgentDefinition['hostedTools'][number]): void {
  const tools = form.value.hostedTools
  form.value.hostedTools = tools.includes(value)
    ? tools.filter((tool) => tool !== value)
    : [...tools, value]
}

function toggleMcp(id: string): void {
  const ids = form.value.mcpServerIds
  form.value.mcpServerIds = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]
}

async function save(): Promise<void> {
  let agent: AgentDefinition
  try {
    const settings = JSON.parse(modelSettingsJson.value) as unknown
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('模型参数必须是 JSON 对象')
    }
    agent = agentDefinitionSchema.parse({
      ...form.value,
      modelSettings: settings,
      hostedTools: [...form.value.hostedTools],
      mcpServerIds: [...form.value.mcpServerIds],
      skillIds: [...form.value.skillIds],
      updatedAt: new Date().toISOString(),
    })
  } catch (error) {
    appStore.notify(
      error instanceof SyntaxError
        ? '模型参数必须是有效 JSON'
        : error instanceof Error
          ? error.message
          : String(error),
      'error',
    )
    return
  }
  const result = await invoke({ type: 'agent.save', agent }, 'Agent 已保存')
  if (!result) return
  await appStore.refresh()
  select(agent.id)
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await invoke({ type: 'agent.delete', id: selectedId.value }, 'Agent 已删除')
  if (!result) return
  showDeleteConfirmation.value = false
  await appStore.refresh()
  create()
}
</script>

<template>
  <div class="resource-page">
    <aside class="resource-list">
      <div class="sidebar-heading">
        <div><span class="eyebrow">DEFINITIONS</span><h1>Agents</h1></div>
        <Button size="icon" aria-label="新建 Agent" @click="create"><PlusIcon /></Button>
      </div>
      <Button
        v-for="agent in appStore.agents"
        :key="agent.id"
        variant="ghost"
        class="mx-3 mt-1.5 h-auto w-[calc(100%-1.5rem)] flex-col items-start gap-1 p-3.5"
        :class="{ 'bg-accent text-accent-foreground': selectedId === agent.id }"
        @click="select(agent.id)"
      >
        <strong>{{ agent.name }}</strong>
        <span class="text-xs font-normal text-muted-foreground">{{ agent.model }}</span>
      </Button>
      <Empty v-if="appStore.agents.length === 0" class="border-0 px-4 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有 Agent</EmptyTitle>
          <EmptyDescription>新建 Agent 后即可配置模型与工具。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </aside>

    <section class="editor-page">
      <header class="page-header">
        <div><span class="eyebrow">AGENT PROFILE</span><h2>{{ form.name }}</h2></div>
        <div class="header-actions">
          <Button
            v-if="selectedId"
            variant="destructive"
            @click="showDeleteConfirmation = true"
          >
            <Trash2Icon data-icon="inline-start" />
            删除
          </Button>
          <Button :disabled="pending" @click="save">
            <Spinner v-if="pending" data-icon="inline-start" />
            保存 Agent
          </Button>
        </div>
      </header>

      <div class="form-sections">
        <Card>
          <CardHeader>
            <CardTitle>基础信息</CardTitle>
            <CardDescription>定义 Agent 的身份、模型和运行上限。</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="agent-name">名称</FieldLabel>
                <Input id="agent-name" v-model="form.name" />
              </Field>
              <Field>
                <FieldLabel>Provider</FieldLabel>
                <Select v-model="form.providerId" @update:model-value="switchProvider">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择 Provider" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem
                        v-for="provider in appStore.providers"
                        :key="provider.id"
                        :value="provider.id"
                      >
                        {{ provider.name }}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field class="md:col-span-2">
                <FieldLabel for="agent-description">用途描述</FieldLabel>
                <Input id="agent-description" v-model="form.description" />
              </Field>
              <Field>
                <FieldLabel for="agent-model">模型</FieldLabel>
                <Input
                  id="agent-model"
                  v-model="form.model"
                  :placeholder="selectedProvider?.defaultModel"
                />
              </Field>
              <Field>
                <FieldLabel for="agent-max-turns">最大轮次</FieldLabel>
                <Input
                  id="agent-max-turns"
                  v-model="form.maxTurns"
                  type="number"
                  min="1"
                  max="100"
                />
              </Field>
              <Field orientation="horizontal" class="md:col-span-2">
                <Switch id="agent-enabled" v-model="form.enabled" />
                <FieldLabel for="agent-enabled">启用 Agent</FieldLabel>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>系统指令</CardTitle>
            <CardDescription>描述角色、任务边界和期望的输出方式。</CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel for="agent-instructions">指令内容</FieldLabel>
              <Textarea id="agent-instructions" v-model="form.instructions" rows="12" />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>能力与工具</CardTitle>
            <CardDescription>
              兼容服务会按 Provider 能力自动降级；不支持的 Hosted Tool 会在运行前明确报错。
            </CardDescription>
          </CardHeader>
          <CardContent class="flex flex-col gap-6">
            <AgentSkillSelector
              v-model="form.skillIds"
              :skills="appStore.skills"
            />
            <FieldSet>
              <FieldLegend>Hosted Tools</FieldLegend>
              <FieldGroup class="grid md:grid-cols-3">
                <Field
              v-for="tool in ['web_search', 'code_interpreter', 'image_generation'] as const"
              :key="tool"
                  orientation="horizontal"
                  class="rounded-lg border p-3"
                >
                  <Checkbox
                    :id="`hosted-tool-${tool}`"
                    :model-value="form.hostedTools.includes(tool)"
                    @update:model-value="toggleHostedTool(tool)"
                  />
                  <FieldLabel :for="`hosted-tool-${tool}`">{{ tool }}</FieldLabel>
                </Field>
              </FieldGroup>
            </FieldSet>
            <FieldSet>
              <FieldLegend>MCP 服务</FieldLegend>
              <FieldDescription>只向此 Agent 暴露已勾选的 MCP 服务。</FieldDescription>
              <FieldGroup v-if="appStore.mcpServers.length" class="grid md:grid-cols-3">
                <Field
                  v-for="server in appStore.mcpServers"
                  :key="server.id"
                  orientation="horizontal"
                  class="rounded-lg border p-3"
                >
                  <Checkbox
                    :id="`agent-mcp-${server.id}`"
                    :model-value="form.mcpServerIds.includes(server.id)"
                    @update:model-value="toggleMcp(server.id)"
                  />
                  <FieldLabel :for="`agent-mcp-${server.id}`">{{ server.name }}</FieldLabel>
                </Field>
              </FieldGroup>
              <Empty v-else class="py-8">
                <EmptyHeader>
                  <EmptyTitle>尚未配置 MCP 服务</EmptyTitle>
                  <EmptyDescription>前往 MCP 页面添加服务后即可授权。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </FieldSet>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>模型参数 JSON</CardTitle>
            <CardDescription>仅接受 JSON 对象；保存时会进行结构校验。</CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel for="agent-model-settings">参数</FieldLabel>
              <Textarea id="agent-model-settings" v-model="modelSettingsJson" rows="6" class="font-mono" />
            </Field>
          </CardContent>
        </Card>
      </div>
    </section>

    <AlertDialog v-model:open="showDeleteConfirmation">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个 Agent？</AlertDialogTitle>
          <AlertDialogDescription>
            依赖此 Agent 的团队或计划任务可能无法继续运行，此操作不可撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">删除 Agent</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
