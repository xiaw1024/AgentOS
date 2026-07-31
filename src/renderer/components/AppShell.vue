<script setup lang="ts">
import { computed } from 'vue'
import {
  BotIcon,
  Clock3Icon,
  FolderKanbanIcon,
  LibraryBigIcon,
  MessageSquareIcon,
  PlugZapIcon,
  RefreshCwIcon,
  SettingsIcon,
  SparklesIcon,
  UsersIcon,
} from '@lucide/vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useAppStore } from '@/stores/app'

const appStore = useAppStore()
const route = useRoute()

const navigation = [
  {
    path: '/chat',
    label: '会话',
    icon: MessageSquareIcon,
  },
  {
    path: '/agents',
    label: 'Agents',
    icon: BotIcon,
  },
  {
    path: '/skills',
    label: 'Skills',
    icon: LibraryBigIcon,
  },
  {
    path: '/teams',
    label: '团队',
    icon: UsersIcon,
  },
  {
    path: '/mcp',
    label: 'MCP',
    icon: PlugZapIcon,
  },
  {
    path: '/workspaces',
    label: '工作区',
    icon: FolderKanbanIcon,
  },
  {
    path: '/tasks',
    label: '计划任务',
    icon: Clock3Icon,
  },
  {
    path: '/settings',
    label: '设置',
    icon: SettingsIcon,
  },
]

const runtimeState = computed(() => {
  if (
    appStore.loading ||
    appStore.restartingRuntime ||
    appStore.runtimeStatus.state === 'starting'
  ) {
    return { label: '正在启动', variant: 'outline' as const }
  }
  if (appStore.runtimeStatus.state === 'offline') {
    return { label: '运行时离线', variant: 'destructive' as const }
  }
  return { label: '运行时就绪', variant: 'secondary' as const }
})

function active(path: string): boolean {
  return route.path === path || route.path.startsWith(`${path}/`)
}
</script>

<template>
  <TooltipProvider :delay-duration="300">
    <div class="app-frame">
      <aside class="rail">
        <div class="brand-mark" title="AgentOS"><SparklesIcon /></div>
        <nav class="rail-nav" aria-label="主导航">
          <Tooltip v-for="item in navigation" :key="item.path">
            <TooltipTrigger as-child>
              <RouterLink
                :to="item.path"
                class="rail-link group"
                :class="{ active: active(item.path) }"
                :aria-current="active(item.path) ? 'page' : undefined"
              >
                <span class="rail-icon">
                  <component :is="item.icon" />
                </span>
                <span>{{ item.label }}</span>
              </RouterLink>
            </TooltipTrigger>
            <TooltipContent side="right">{{ item.label }}</TooltipContent>
          </Tooltip>
        </nav>
        <div class="rail-footer">
          <Badge :variant="runtimeState.variant">{{ runtimeState.label }}</Badge>
          <Button
            v-if="appStore.runtimeStatus.state === 'offline'"
            variant="ghost"
            size="xs"
            :disabled="appStore.loading"
            @click="appStore.refresh"
          >
            <RefreshCwIcon data-icon="inline-start" />
            重试连接
          </Button>
        </div>
      </aside>

      <main class="app-content">
        <RouterView />
      </main>
    </div>
  </TooltipProvider>
</template>
