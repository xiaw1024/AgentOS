import { shallowRef } from 'vue'
import type { RuntimeRequest } from '@shared/contracts'
import { useAppStore } from '@/stores/app'

export function useRuntimeAction() {
  const pending = shallowRef(false)
  const appStore = useAppStore()

  async function execute<T>(
    action: () => Promise<T>,
    successMessage?: string,
  ): Promise<T | null> {
    pending.value = true
    try {
      const result = await action()
      if (successMessage) appStore.notify(successMessage, 'success')
      return result
    } catch (error) {
      appStore.notify(error instanceof Error ? error.message : String(error), 'error')
      return null
    } finally {
      pending.value = false
    }
  }

  function invoke<T = unknown>(
    request: RuntimeRequest,
    successMessage?: string,
  ): Promise<T | null> {
    return execute(
      () => window.desktop.runtime.invoke(request) as Promise<T>,
      successMessage,
    )
  }

  return { pending, execute, invoke }
}
