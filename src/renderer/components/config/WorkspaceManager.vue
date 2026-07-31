<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  FolderInputIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from '@lucide/vue'
import type { Workspace } from '@shared/contracts'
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
  CardAction,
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
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'

interface DiffEntry {
  path: string
  status: 'added' | 'modified' | 'deleted'
  beforeHash?: string
  afterHash?: string
}

const appStore = useAppStore()
const { pending, invoke } = useRuntimeAction()
const selectedId = ref('')
const changes = ref<DiffEntry[]>([])
const selectedPaths = ref<string[]>([])
const lastSyncId = ref('')
const confirmation = ref<'sync' | 'revert' | 'delete' | null>(null)
const confirmationDetails = computed(() => {
  if (confirmation.value === 'sync') {
    return {
      title: '同步选中的文件？',
      description: `将 ${selectedPaths.value.length} 个文件写回源目录。写回前会自动创建备份。`,
      action: '确认同步',
      destructive: false,
    }
  }
  if (confirmation.value === 'revert') {
    return {
      title: '撤销上一次同步？',
      description: '源目录将恢复为同步前备份，之后产生的同名改动可能被覆盖。',
      action: '撤销并恢复',
      destructive: true,
    }
  }
  return {
    title: '删除这个工作副本？',
    description: '只会删除 AgentOS 中的隔离副本，源目录不会被删除。',
    action: '删除副本',
    destructive: true,
  }
})

function blankWorkspace(): Workspace {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: '新工作区',
    sourcePath: '',
    sandboxImage: 'node:24-bookworm-slim',
    status: 'ready',
    createdAt,
    updatedAt: createdAt,
  }
}

const form = ref<Workspace>(blankWorkspace())

function create(): void {
  selectedId.value = ''
  form.value = blankWorkspace()
  changes.value = []
  selectedPaths.value = []
}

function select(id: string): void {
  const workspace = appStore.workspaces.find((candidate) => candidate.id === id)
  if (!workspace) return
  selectedId.value = id
  form.value = structuredClone(workspace)
  changes.value = []
  selectedPaths.value = []
}

async function chooseDirectory(): Promise<void> {
  const directory = await window.desktop.dialogs.selectWorkspace()
  if (directory) {
    form.value.sourcePath = directory
    if (form.value.name === '新工作区') form.value.name = directory.split(/[\\/]/).at(-1) ?? '工作区'
  }
}

async function save(): Promise<void> {
  const workspace = { ...form.value, updatedAt: new Date().toISOString() }
  const result = await invoke({ type: 'workspace.save', workspace }, '工作区副本已准备')
  if (!result) return
  await appStore.refresh()
  select(workspace.id)
}

async function loadDiff(): Promise<void> {
  if (!selectedId.value) return
  const result = await invoke<DiffEntry[]>({ type: 'workspace.diff', id: selectedId.value })
  if (!result) return
  changes.value = result
  selectedPaths.value = result.map((item) => item.path)
}

function togglePath(relativePath: string): void {
  selectedPaths.value = selectedPaths.value.includes(relativePath)
    ? selectedPaths.value.filter((item) => item !== relativePath)
    : [...selectedPaths.value, relativePath]
}

function statusLetter(status: DiffEntry['status']): string {
  return status === 'added' ? 'A' : status === 'modified' ? 'M' : 'D'
}

async function sync(): Promise<void> {
  if (!selectedId.value || selectedPaths.value.length === 0) return
  const result = await invoke<{ syncId: string }>({
    type: 'workspace.sync',
    id: selectedId.value,
    paths: selectedPaths.value,
  }, '选中的变更已同步')
  if (!result) return
  lastSyncId.value = result.syncId
  await loadDiff()
}

async function revert(): Promise<void> {
  if (!lastSyncId.value) return
  const result = await invoke({
    type: 'workspace.revert',
    syncId: lastSyncId.value,
  }, '已恢复同步前备份')
  if (result) lastSyncId.value = ''
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await invoke({ type: 'workspace.delete', id: selectedId.value }, '工作副本已删除')
  if (!result) return
  await appStore.refresh()
  create()
}

async function confirmAction(): Promise<void> {
  const action = confirmation.value
  confirmation.value = null
  if (action === 'sync') await sync()
  else if (action === 'revert') await revert()
  else if (action === 'delete') await remove()
}
</script>

<template>
  <div class="resource-page">
    <aside class="resource-list">
      <div class="sidebar-heading">
        <div><span class="eyebrow">SANDBOX</span><h1>工作区</h1></div>
        <Button size="icon" aria-label="新建工作区" @click="create"><PlusIcon /></Button>
      </div>
      <Button
        v-for="workspace in appStore.workspaces"
        :key="workspace.id"
        variant="ghost"
        class="mx-3 mt-1.5 h-auto w-[calc(100%-1.5rem)] flex-col items-start gap-1 p-3.5"
        :class="{ 'bg-accent text-accent-foreground': selectedId === workspace.id }"
        @click="select(workspace.id)"
      >
        <strong>{{ workspace.name }}</strong>
        <span class="text-xs font-normal text-muted-foreground">{{ workspace.status }}</span>
      </Button>
      <Empty v-if="appStore.workspaces.length === 0" class="border-0 px-4 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有工作区</EmptyTitle>
          <EmptyDescription>创建隔离副本后可安全运行代码任务。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </aside>
    <section class="editor-page">
      <header class="page-header">
        <div><span class="eyebrow">DOCKER WORKSPACE</span><h2>{{ form.name }}</h2></div>
        <div class="header-actions">
          <Button v-if="lastSyncId" variant="outline" @click="confirmation = 'revert'">
            <RotateCcwIcon data-icon="inline-start" />
            撤销上次同步
          </Button>
          <Button
            v-if="selectedId"
            variant="destructive"
            @click="confirmation = 'delete'"
          >
            <Trash2Icon data-icon="inline-start" />
            删除副本
          </Button>
          <Button :disabled="pending || !form.sourcePath" @click="save">
            <Spinner v-if="pending" data-icon="inline-start" />
            准备工作副本
          </Button>
        </div>
      </header>
      <div class="form-sections">
        <Card>
          <CardHeader>
            <CardTitle>隔离设置</CardTitle>
            <CardDescription>
              Docker 不直接挂载源目录；已有副本不能更换源目录。
            </CardDescription>
          </CardHeader>
          <CardContent class="flex flex-col gap-5">
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="workspace-name">名称</FieldLabel>
                <Input id="workspace-name" v-model="form.name" />
              </Field>
              <Field>
                <FieldLabel for="workspace-image">Docker 镜像</FieldLabel>
                <Input id="workspace-image" v-model="form.sandboxImage" />
              </Field>
              <Field class="md:col-span-2">
                <FieldLabel for="workspace-source">源目录</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="workspace-source"
                    v-model="form.sourcePath"
                    readonly
                    placeholder="选择本地项目目录"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      variant="secondary"
                      :disabled="Boolean(selectedId)"
                      @click="chooseDirectory"
                    >
                      选择目录
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </FieldGroup>
            <Alert>
              <FolderInputIcon />
              <AlertTitle>隔离流程</AlertTitle>
              <AlertDescription>
                源目录 → AgentOS 工作副本 → Docker /workspace/repo。运行结束后先查看差异，再明确选择要写回的文件。
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>

        <Card v-if="selectedId">
          <CardHeader>
            <CardTitle>待同步差异</CardTitle>
            <CardDescription>
              若源文件自创建副本后被外部修改，同步会停止并报告冲突。
            </CardDescription>
            <CardAction>
              <Button variant="outline" size="sm" :disabled="pending" @click="loadDiff">
                刷新差异
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ScrollArea v-if="changes.length" class="max-h-96 rounded-lg border">
              <FieldGroup class="gap-0">
                <Field
                  v-for="entry in changes"
                  :key="entry.path"
                  orientation="horizontal"
                  class="gap-3 border-b px-3 py-2 last:border-b-0"
                >
                  <Checkbox
                    :id="`workspace-diff-${entry.path}`"
                    :model-value="selectedPaths.includes(entry.path)"
                    @update:model-value="togglePath(entry.path)"
                  />
                  <Badge
                    :variant="entry.status === 'deleted' ? 'destructive' : 'secondary'"
                  >
                    {{ statusLetter(entry.status) }}
                  </Badge>
                  <FieldLabel :for="`workspace-diff-${entry.path}`" class="min-w-0">
                    <code class="break-all font-mono text-xs">{{ entry.path }}</code>
                  </FieldLabel>
                </Field>
              </FieldGroup>
            </ScrollArea>
            <Empty v-else class="py-8">
              <EmptyHeader>
                <EmptyTitle>没有已加载的变更</EmptyTitle>
                <EmptyDescription>点击“刷新差异”检查工作副本状态。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
          <CardFooter class="justify-end">
            <Button
              :disabled="selectedPaths.length === 0 || pending"
              @click="confirmation = 'sync'"
            >
              同步选中的 {{ selectedPaths.length }} 项
            </Button>
          </CardFooter>
        </Card>
      </div>
    </section>

    <AlertDialog
      :open="Boolean(confirmation)"
      @update:open="confirmation = $event ? confirmation : null"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ confirmationDetails.title }}</AlertDialogTitle>
          <AlertDialogDescription>{{ confirmationDetails.description }}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            :variant="confirmationDetails.destructive ? 'destructive' : 'default'"
            @click="confirmAction"
          >
            {{ confirmationDetails.action }}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
