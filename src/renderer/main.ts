import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { useAppStore } from './stores/app'
import './styles/globals.css'
import 'virtual:uno.css'

const app = createApp(App)
const pinia = createPinia()
app.use(pinia).use(router)

const appStore = useAppStore(pinia)

function reportRendererError(error: unknown, context: string): void {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, 2_000)
  appStore.notify(`界面发生异常：${message}`, 'error')
  void window.desktop.logs
    .capture({
      level: 'error',
      message: message || '未知渲染错误',
      context: context.slice(0, 500),
    })
    .catch(() => undefined)
}

app.config.errorHandler = (error, _instance, info) => {
  reportRendererError(error, `Vue: ${info}`)
}

window.addEventListener('unhandledrejection', (event) => {
  reportRendererError(event.reason, 'Unhandled promise rejection')
})

window.addEventListener('error', (event) => {
  reportRendererError(event.error ?? event.message, 'Window error')
})

app.mount('#app')
