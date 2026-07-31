<script setup lang="ts">
import { computed, ref } from 'vue'
import { PlayIcon, PlusIcon, Trash2Icon } from '@lucide/vue'
import type { ScheduledTask } from '@shared/contracts'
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
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const appStore = useAppStore()
const { pending, invoke } = useRuntimeAction()
const selectedId = ref('')
const scheduleType = ref<'once' | 'cron'>('cron')
const runAtLocal = ref('')
const cronExpression = ref('0 9 * * 1-5')
const showDeleteConfirmation = ref(false)

function localDateValue(date = new Date(Date.now() + 60 * 60 * 1000)): string {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return shifted.toISOString().slice(0, 16)
}

function blankTask(): ScheduledTask {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: '新计划任务',
    targetType: 'agent',
    targetId: appStore.agents[0]?.id ?? '',
    prompt: '',
    schedule: { type: 'cron', expression: '0 9 * * 1-5' },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

const form = ref<ScheduledTask>(blankTask())
const targets = computed(() =>
  form.value.targetType === 'agent' ? appStore.agents : appStore.teams,
)
const workspaceSelection = computed({
  get: () => form.value.workspaceId ?? 'none',
  set: (value: string) => {
    form.value.workspaceId = value === 'none' ? undefined : value
  },
})

function create(): void {
  selectedId.value = ''
  form.value = blankTask()
  scheduleType.value = 'cron'
  cronExpression.value = '0 9 * * 1-5'
  runAtLocal.value = localDateValue()
}

function select(id: string): void {
  const task = appStore.tasks.find((candidate) => candidate.id === id)
  if (!task) return
  selectedId.value = id
  form.value = structuredClone(task)
  scheduleType.value = task.schedule.type
  if (task.schedule.type === 'cron') cronExpression.value = task.schedule.expression
  else runAtLocal.value = localDateValue(new Date(task.schedule.runAt))
}

function switchTargetType(value?: unknown): void {
  if (value !== undefined) {
    if (value !== 'agent' && value !== 'team') return
    form.value.targetType = value
  }
  form.value.targetId = targets.value[0]?.id ?? ''
}

async function save(): Promise<void> {
  const schedule: ScheduledTask['schedule'] =
    scheduleType.value === 'cron'
      ? { type: 'cron', expression: cronExpression.value }
      : { type: 'once', runAt: new Date(runAtLocal.value).toISOString() }
  const task: ScheduledTask = {
    ...form.value,
    schedule,
    updatedAt: new Date().toISOString(),
  }
  const result = await invoke({ type: 'task.save', task }, '计划任务已保存')
  if (!result) return
  await appStore.refresh()
  select(task.id)
}

async function runNow(): Promise<void> {
  if (!selectedId.value) return
  await invoke({ type: 'task.runNow', id: selectedId.value }, '计划任务已开始运行')
  await appStore.refresh()
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await invoke({ type: 'task.delete', id: selectedId.value }, '计划任务已删除')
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
        <div><span class="eyebrow">SCHEDULER</span><h1>计划任务</h1></div>
        <Button size="icon" aria-label="新建计划任务" @click="create"><PlusIcon /></Button>
      </div>
      <Button
        v-for="task in appStore.tasks"
        :key="task.id"
        variant="ghost"
        class="mx-3 mt-1.5 h-auto w-[calc(100%-1.5rem)] flex-col items-start gap-1 p-3.5"
        :class="{ 'bg-accent text-accent-foreground': selectedId === task.id }"
        @click="select(task.id)"
      >
        <strong>{{ task.name }}</strong>
        <span class="text-left text-xs font-normal text-muted-foreground">
          {{ task.nextRunAt ? new Date(task.nextRunAt).toLocaleString('zh-CN') : task.lastStatus ?? '未调度' }}
        </span>
      </Button>
      <Empty v-if="appStore.tasks.length === 0" class="border-0 px-4 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有计划任务</EmptyTitle>
          <EmptyDescription>创建任务后可按 Cron 或指定时间自动运行。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </aside>
    <section class="editor-page">
      <header class="page-header">
        <div><span class="eyebrow">BACKGROUND TASK</span><h2>{{ form.name }}</h2></div>
        <div class="header-actions">
          <Button v-if="selectedId" variant="outline" :disabled="pending" @click="runNow">
            <PlayIcon data-icon="inline-start" />
            立即运行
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
            保存任务
          </Button>
        </div>
      </header>
      <div class="form-sections">
        <Card>
          <CardHeader>
            <CardTitle>任务目标</CardTitle>
            <CardDescription>选择运行目标、隔离范围和调度状态。</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="task-name">名称</FieldLabel>
                <Input id="task-name" v-model="form.name" />
              </Field>
              <Field>
                <FieldLabel for="task-timezone">时区</FieldLabel>
                <Input id="task-timezone" v-model="form.timezone" />
              </Field>
              <Field>
                <FieldLabel>目标类型</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  class="w-full"
                  :model-value="form.targetType"
                  @update:model-value="switchTargetType"
                >
                  <ToggleGroupItem value="agent" class="flex-1">Agent</ToggleGroupItem>
                  <ToggleGroupItem value="team" class="flex-1">团队</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              <Field>
                <FieldLabel>运行目标</FieldLabel>
                <Select v-model="form.targetId">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择运行目标" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem v-for="target in targets" :key="target.id" :value="target.id">
                        {{ target.name }}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field class="md:col-span-2">
                <FieldLabel>隔离工作区（可选）</FieldLabel>
                <Select v-model="workspaceSelection">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择工作区" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">纯文本运行</SelectItem>
                      <SelectItem
                        v-for="workspace in appStore.workspaces"
                        :key="workspace.id"
                        :value="workspace.id"
                      >
                        {{ workspace.name }}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field orientation="horizontal" class="md:col-span-2">
                <Switch id="task-enabled" v-model="form.enabled" />
                <FieldLabel for="task-enabled">启用调度</FieldLabel>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>提示词</CardTitle>
            <CardDescription>计划触发时发送给目标的完整任务内容。</CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel for="task-prompt">任务内容</FieldLabel>
              <Textarea
                id="task-prompt"
                v-model="form.prompt"
                rows="10"
                placeholder="计划执行时发送给 Agent 的完整任务"
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>触发时间</CardTitle>
            <CardDescription>
              应用完全退出后不会运行任务；错过的单次任务会标记为 missed，不会启动补跑。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel>调度类型</FieldLabel>
                <ToggleGroup v-model="scheduleType" type="single" variant="outline">
                  <ToggleGroupItem value="cron">Cron</ToggleGroupItem>
                  <ToggleGroupItem value="once">单次</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              <Field v-if="scheduleType === 'cron'">
                <FieldLabel for="task-cron">Cron 表达式</FieldLabel>
                <Input id="task-cron" v-model="cronExpression" class="font-mono" />
              </Field>
              <Field v-else>
                <FieldLabel for="task-run-at">运行时间</FieldLabel>
                <Input id="task-run-at" v-model="runAtLocal" type="datetime-local" />
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>
      </div>
    </section>

    <AlertDialog v-model:open="showDeleteConfirmation">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个计划任务？</AlertDialogTitle>
          <AlertDialogDescription>
            删除后将停止后续调度，历史运行记录不会因此自动清除。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">删除任务</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
