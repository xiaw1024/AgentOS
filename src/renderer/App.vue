<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import AppShell from '@/components/AppShell.vue'
import { Toaster } from '@/components/ui/sonner'
import { useAppStore } from '@/stores/app'

const appStore = useAppStore()
const colorScheme = window.matchMedia('(prefers-color-scheme: light)')
const resolvedTheme = shallowRef<'light' | 'dark'>('dark')

function applyTheme(): void {
  const theme = appStore.settings?.theme ?? 'system'
  resolvedTheme.value =
    theme === 'system' ? (colorScheme.matches ? 'light' : 'dark') : theme
  document.documentElement.dataset.theme = resolvedTheme.value
}

onMounted(() => {
  colorScheme.addEventListener('change', applyTheme)
  void appStore.initialize()
})

onBeforeUnmount(() => {
  colorScheme.removeEventListener('change', applyTheme)
  appStore.dispose()
})

watch(() => appStore.settings?.theme, applyTheme, { immediate: true })
</script>

<template>
  <AppShell />
  <Toaster
    :theme="resolvedTheme"
    position="top-right"
    close-button
    rich-colors
  />
</template>
