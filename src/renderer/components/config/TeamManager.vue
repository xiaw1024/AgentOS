<script setup lang="ts">
import { ref } from 'vue'
import { ArrowRightIcon, PlusIcon, Trash2Icon } from '@lucide/vue'
import type { TeamDefinition, TeamDefinition as Team, } from '@shared/contracts'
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
  CardAction,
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

const appStore = useAppStore()
const { pending, invoke } = useRuntimeAction()
const selectedId = ref('')
const showDeleteConfirmation = ref(false)

function blankTeam(): TeamDefinition {
  const createdAt = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    name: '新团队',
    description: '',
    rootAgentId: appStore.agents[0]?.id ?? '',
    edges: [],
    maxTurns: 30,
    enabled: true,
    createdAt,
    updatedAt: createdAt,
  }
}

const form = ref<Team>(blankTeam())

function create(): void {
  selectedId.value = ''
  form.value = blankTeam()
}

function select(id: string): void {
  const team = appStore.teams.find((candidate) => candidate.id === id)
  if (!team) return
  selectedId.value = id
  form.value = structuredClone(team)
}

function addEdge(): void {
  const first = appStore.agents[0]?.id ?? ''
  const second = appStore.agents[1]?.id ?? first
  form.value.edges.push({
    fromAgentId: form.value.rootAgentId || first,
    toAgentId: second,
    kind: 'agent_tool',
    description: '',
  })
}

async function save(): Promise<void> {
  const team = { ...form.value, updatedAt: new Date().toISOString() }
  const result = await invoke({ type: 'team.save', team }, '团队已保存')
  if (!result) return
  await appStore.refresh()
  select(team.id)
}

async function remove(): Promise<void> {
  if (!selectedId.value) return
  const result = await invoke({ type: 'team.delete', id: selectedId.value }, '团队已删除')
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
        <div><span class="eyebrow">ORCHESTRATION</span><h1>团队</h1></div>
        <Button size="icon" aria-label="新建团队" @click="create"><PlusIcon /></Button>
      </div>
      <Button
        v-for="team in appStore.teams"
        :key="team.id"
        variant="ghost"
        class="mx-3 mt-1.5 h-auto w-[calc(100%-1.5rem)] flex-col items-start gap-1 p-3.5"
        :class="{ 'bg-accent text-accent-foreground': selectedId === team.id }"
        @click="select(team.id)"
      >
        <strong>{{ team.name }}</strong>
        <span class="text-xs font-normal text-muted-foreground">
          {{ team.edges.length }} 条委派关系
        </span>
      </Button>
      <Empty v-if="appStore.teams.length === 0" class="border-0 px-4 py-10">
        <EmptyHeader>
          <EmptyTitle>还没有团队</EmptyTitle>
          <EmptyDescription>创建团队以编排多个 Agent 的协作关系。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </aside>

    <section class="editor-page">
      <header class="page-header">
        <div><span class="eyebrow">TEAM PROFILE</span><h2>{{ form.name }}</h2></div>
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
            保存团队
          </Button>
        </div>
      </header>
      <div class="form-sections">
        <Card>
          <CardHeader>
            <CardTitle>基本设置</CardTitle>
            <CardDescription>指定团队入口、运行上限和展示信息。</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup class="grid md:grid-cols-2">
              <Field>
                <FieldLabel for="team-name">名称</FieldLabel>
                <Input id="team-name" v-model="form.name" />
              </Field>
              <Field>
                <FieldLabel>入口 Agent</FieldLabel>
                <Select v-model="form.rootAgentId">
                  <SelectTrigger class="w-full"><SelectValue placeholder="选择入口 Agent" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem v-for="agent in appStore.agents" :key="agent.id" :value="agent.id">
                        {{ agent.name }}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field class="md:col-span-2">
                <FieldLabel for="team-description">描述</FieldLabel>
                <Input id="team-description" v-model="form.description" />
              </Field>
              <Field>
                <FieldLabel for="team-max-turns">最大轮次</FieldLabel>
                <Input
                  id="team-max-turns"
                  v-model="form.maxTurns"
                  type="number"
                  min="1"
                  max="100"
                />
              </Field>
              <Field orientation="horizontal">
                <Switch id="team-enabled" v-model="form.enabled" />
                <FieldLabel for="team-enabled">启用团队</FieldLabel>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>委派关系</CardTitle>
            <CardDescription>
              Agent Tool 返回结果给调用者；Handoff 会将当前会话控制权转交目标 Agent。
            </CardDescription>
            <CardAction>
              <Button variant="outline" size="sm" @click="addEdge">
                <PlusIcon data-icon="inline-start" />
                添加关系
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent class="flex flex-col gap-3">
            <div
              v-for="(edge, index) in form.edges"
              :key="index"
              class="grid items-center gap-2 rounded-lg border p-3 xl:grid-cols-[1fr_auto_1fr_140px_minmax(160px,1fr)_auto]"
            >
              <Select v-model="edge.fromAgentId">
                <SelectTrigger class="w-full"><SelectValue placeholder="来源 Agent" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem v-for="agent in appStore.agents" :key="agent.id" :value="agent.id">
                      {{ agent.name }}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <ArrowRightIcon class="hidden text-muted-foreground xl:block" />
              <Select v-model="edge.toAgentId">
                <SelectTrigger class="w-full"><SelectValue placeholder="目标 Agent" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem v-for="agent in appStore.agents" :key="agent.id" :value="agent.id">
                      {{ agent.name }}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select v-model="edge.kind">
                <SelectTrigger class="w-full"><SelectValue placeholder="委派方式" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="agent_tool">Agent Tool</SelectItem>
                    <SelectItem value="handoff">Handoff</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Input v-model="edge.description" placeholder="何时委派（可选）" />
              <Button
                variant="ghost"
                size="icon"
                aria-label="删除委派关系"
                @click="form.edges.splice(index, 1)"
              >
                <Trash2Icon />
              </Button>
            </div>
            <Empty v-if="form.edges.length === 0" class="py-8">
              <EmptyHeader>
                <EmptyTitle>当前是单 Agent 团队</EmptyTitle>
                <EmptyDescription>添加委派关系后即可启用多 Agent 协作。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
        </Card>
      </div>
    </section>

    <AlertDialog v-model:open="showDeleteConfirmation">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这个团队？</AlertDialogTitle>
          <AlertDialogDescription>
            使用此团队的会话或计划任务将无法继续运行，此操作不可撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" @click="remove">删除团队</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
