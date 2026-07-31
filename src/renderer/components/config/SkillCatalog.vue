<script setup lang="ts">
import { LibraryBigIcon, RefreshCwIcon } from '@lucide/vue'
import { useAppStore } from '@/stores/app'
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
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'

const appStore = useAppStore()
</script>

<template>
  <section class="settings-page">
    <header class="page-header">
      <div>
        <span class="eyebrow">CAPABILITY CATALOG</span>
        <h1>Skills</h1>
      </div>
      <div class="header-actions">
        <Badge variant="secondary">{{ appStore.skills.length }} 个可用</Badge>
        <Button
          variant="outline"
          :disabled="appStore.loading"
          @click="appStore.refresh"
        >
          <Spinner v-if="appStore.loading" data-icon="inline-start" />
          <RefreshCwIcon v-else data-icon="inline-start" />
          刷新
        </Button>
      </div>
    </header>

    <div class="settings-section">
      <Card>
        <CardHeader>
          <CardTitle>全局技能目录</CardTitle>
          <CardDescription>
            AgentOS 自动发现 ~/.agents/skills 下包含 SKILL.md 的技能，并在 Sandbox 中按需加载。
          </CardDescription>
        </CardHeader>
      </Card>

      <div v-if="appStore.skills.length" class="grid gap-4 md:grid-cols-2">
        <Card v-for="skill in appStore.skills" :key="skill.id">
          <CardHeader>
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0">
                <CardTitle>{{ skill.name }}</CardTitle>
                <CardDescription class="mt-1">{{ skill.description }}</CardDescription>
              </div>
              <Badge variant="outline">{{ skill.id }}</Badge>
            </div>
          </CardHeader>
          <CardContent>
            <code class="block break-all text-xs text-muted-foreground">
              {{ skill.sourcePath }}
            </code>
          </CardContent>
        </Card>
      </div>

      <Empty v-else class="border border-dashed py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon"><LibraryBigIcon /></EmptyMedia>
          <EmptyTitle>未发现 Skills</EmptyTitle>
          <EmptyDescription>
            在 ~/.agents/skills/&lt;skill-name&gt;/SKILL.md 创建技能后点击刷新。
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  </section>
</template>
