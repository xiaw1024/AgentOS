<script setup lang="ts">
import { ref, watch } from 'vue'
import { CircleAlertIcon, PlusIcon, Trash2Icon } from '@lucide/vue'
import {
  mcpConfigurationResultSchema,
  type McpServerConfig,
  type SecretCleanupSummary,
} from '@shared/contracts'
import { useAppStore } from '@/stores/app'
import { useRuntimeAction } from '@/composables/useRuntimeAction'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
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
const { pending, execute, invoke } = useRuntimeAction()
const selectedId = ref('')
const argsText = ref('')
const allowedText = ref('')
const blockedText = ref('')
const environmentSecret = ref('')
const headersSecret = ref('')
const testResult = ref<string[]>([])
const showDeleteConfirmation = ref(false)

function blankServer(): McpServerConfig {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: '新 MCP 服务',
    transport: 'stdio',
    command: '',
    args: [],
    allowedTools: [],
    blockedTools: [],
    requireApproval: true,
    platform: 'any',
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

const form = ref<McpServerConfig>(blankServer())

watch(
  () => form.value.transport,
  (transport) => {
    if (transport === 'hosted') blockedText.value = ''
  },
)

function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function create(): void {
  selectedId.value = ''
  form.value = blankServer()
  argsText.value = ''
  allowedText.value = ''
  blockedText.value = ''
  environmentSecret.value = ''
  headersSecret.value = ''
  testResult.value = []
}

function select(id: string): void {
  const server = appStore.mcpServers.find((candidate) => candidate.id === id)
  if (!server) return
  selectedId.value = id
  form.value = structuredClone(server)
  argsText.value = server.args.join('\n')
  allowedText.value = server.allowedTools.join(', ')
  blockedText.value = server.blockedTools.join(', ')
  environmentSecret.value = ''
  headersSecret.value = ''
  testResult.value = []
}

async function save(): Promise<void> {
  try {
    if (form.value.transport === 'hosted' && splitList(blockedText.value).length > 0) {
      throw new Error('Hosted MCP 不支持禁止列表，请改用只允许列表')
    }
    try {
      for (const value of [environmentSecret.value, headersSecret.value]) {
        if (value.trim()) JSON.parse(value)
      }
    } catch {
      throw new Error('密钥字段必须是有效 JSON 对象')
    }
    const server: McpServerConfig = {
      ...form.value,
      args: splitList(argsText.value),
      allowedTools: splitList(allowedText.value),
      blockedTools: splitList(blockedText.value),
      ...(form.value.transport === 'stdio' && form.value.command
        ? { command: form.value.command }
        : {}),
      ...(form.value.transport !== 'stdio' && form.value.url ? { url: form.value.url } : {}),
      updatedAt: new Date().toISOString(),
    }
    if (server.transport === 'stdio') delete server.url
    else delete server.command
    const result = await execute(
      () =>
        window.desktop.configuration.saveMcp({
          server,
          ...(environmentSecret.value.trim()
            ? { environmentSecret: environmentSecret.value }
            : {}),
          ...(headersSecret.value.trim()
            ? { headersSecret: headersSecret.value }
            : {}),
        }),
      'MCP 服务已保存',
    )
    if (!result) return
    const saved = mcpConfigurationResultSchema.parse(result)
    notifyCleanupIssue(saved.secretCleanup)
    environmentSecret.value = ''
    headersSecret.value = ''
    await appStore.refresh()
    select(saved.value.id)
  } catch (error) {
    appStore.notify(error instanceof Error ? error.message : String(error), 'error')
  }
}

async function test(): Promise<void> {
  if (!selectedId.value) {
    appStore.notify('请先保存 MCP 服务', 'error')
    return
  }
  const result = await invoke<{ ok: true; tools: string[] }>({
    type: 'mcp.test',
    id: selectedId.value,
  })
  if (result) {
    testResult.value = result.tools
    appStore.notify('MCP 连接成功', 'success')
  }
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await execute(
    () => window.desktop.configuration.deleteMcp(selectedId.value),
    'MCP 服务已删除',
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
  <div class="resource-page">
    <aside class="resource-list">
      <div class="sidebar-heading">
        <div><span class="eyebrow">TOOL SERVERS</span><h1>MCP</h1></div>
        <Button size="icon" aria-label="新建 MCP 服务" @click="create"><PlusIcon /></Button>
      </div>
      <Button
        v-for="server in appStore.mcpServers"
        :key="server.id"
        variant="ghost"
        class="mx-3 mt-1.5 h-auto w-[calc(100%-1.5rem)] flex-col items-start gap-1 p-3.5"
        :class="{ 'bg-accent text-accent-foreground': selectedId === server.id }"
        @click="select(server.id)"
      >
        <strong>{{ server.name }}</strong>
        <span class="text-xs font-normal text-muted-foreground">{{ server.transport }}</span>
      </Button>
      <Empty v-if="appStore.mcpServers.length === 0" class="border-0 px-4 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有 MCP 服务</EmptyTitle>
          <EmptyDescription>添加工具服务后可授权给指定 Agent。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </aside>
    <section class="editor-page">
      <header class="page-header">
        <div><span class="eyebrow">MCP CONNECTION</span><h2>{{ form.name }}</h2></div>
        <div class="header-actions">
          <Button v-if="selectedId" variant="outline" :disabled="pending" @click="test">
            测试连接
          </Button>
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
            保存
          </Button>
        </div>
      </header>
      <div class="form-sections">
        <Card>
          <CardHeader>
            <CardTitle>连接</CardTitle>
            <CardDescription>配置 MCP 传输方式、运行平台和审批策略。</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="mcp-name">名称</FieldLabel>
                <Input id="mcp-name" v-model="form.name" />
              </Field>
              <Field>
                <FieldLabel>传输方式</FieldLabel>
                <Select v-model="form.transport">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择传输方式" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="stdio">stdio</SelectItem>
                      <SelectItem value="streamable_http">Streamable HTTP</SelectItem>
                      <SelectItem value="hosted">Hosted MCP</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field v-if="form.transport === 'stdio'" class="md:col-span-2">
                <FieldLabel for="mcp-command">命令</FieldLabel>
                <Input id="mcp-command" v-model="form.command" placeholder="例如：npx" />
              </Field>
              <Field v-if="form.transport === 'stdio'" class="md:col-span-2">
                <FieldLabel for="mcp-args">参数（每行一个）</FieldLabel>
                <Textarea id="mcp-args" v-model="argsText" rows="4" />
              </Field>
              <Field v-else class="md:col-span-2">
                <FieldLabel for="mcp-url">服务 URL</FieldLabel>
                <Input id="mcp-url" v-model="form.url" placeholder="https://…" />
              </Field>
              <Field>
                <FieldLabel>运行平台</FieldLabel>
                <Select v-model="form.platform">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择平台" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="any">任意</SelectItem>
                      <SelectItem value="windows">Windows</SelectItem>
                      <SelectItem value="linux">Linux</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <FieldGroup>
                <Field orientation="horizontal">
                  <Switch id="mcp-enabled" v-model="form.enabled" />
                  <FieldLabel for="mcp-enabled">启用服务</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <Switch id="mcp-approval" v-model="form.requireApproval" />
                  <FieldLabel for="mcp-approval">每次工具调用要求审批</FieldLabel>
                </Field>
              </FieldGroup>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>密钥与请求头</CardTitle>
            <CardDescription>
              内容由 Electron 安全存储加密；留空会保留已保存的值，界面不会回显。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="mcp-environment">环境变量 JSON</FieldLabel>
                <Textarea
                  id="mcp-environment"
                  v-model="environmentSecret"
                  rows="5"
                  class="font-mono"
                  placeholder='{"TOKEN":"..."}'
                />
              </Field>
              <Field>
                <FieldLabel for="mcp-headers">请求头 JSON</FieldLabel>
                <Textarea
                  id="mcp-headers"
                  v-model="headersSecret"
                  rows="5"
                  class="font-mono"
                  placeholder='{"Authorization":"Bearer ..."}'
                />
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>工具过滤</CardTitle>
            <CardDescription>使用允许或禁止列表收紧 Agent 可见的工具范围。</CardDescription>
          </CardHeader>
          <CardContent class="flex flex-col gap-4">
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="mcp-allowed">只允许（逗号或换行）</FieldLabel>
                <Textarea id="mcp-allowed" v-model="allowedText" rows="4" />
              </Field>
              <Field :data-disabled="form.transport === 'hosted'">
                <FieldLabel for="mcp-blocked">禁止（逗号或换行）</FieldLabel>
                <Textarea
                  id="mcp-blocked"
                  v-model="blockedText"
                  rows="4"
                  :disabled="form.transport === 'hosted'"
                  :placeholder="form.transport === 'hosted' ? 'Hosted MCP 仅支持只允许列表' : ''"
                />
              </Field>
            </FieldGroup>
            <Alert v-if="form.transport === 'hosted'">
              <CircleAlertIcon />
              <AlertTitle>Hosted MCP 的过滤方式不同</AlertTitle>
              <AlertDescription>
                Hosted MCP 由 Responses API 发现工具，只能使用“只允许”列表收紧范围。
              </AlertDescription>
            </Alert>
            <Field v-if="testResult.length">
              <FieldLabel>连接测试结果</FieldLabel>
              <FieldDescription>发现 {{ testResult.length }} 个工具。</FieldDescription>
              <div class="flex flex-wrap gap-2">
                <Badge v-for="tool in testResult" :key="tool" variant="secondary">
                  {{ tool }}
                </Badge>
              </div>
            </Field>
          </CardContent>
        </Card>
      </div>
    </section>

    <AlertDialog v-model:open="showDeleteConfirmation">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个 MCP 服务？</AlertDialogTitle>
          <AlertDialogDescription>
            服务配置及不再使用的密钥将被删除，已授权此服务的 Agent 将失去相关工具。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">删除 MCP 服务</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
