<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleAlertIcon } from '@lucide/vue'
import type { ProviderProfile } from '@shared/contracts'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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

const props = defineProps<{
  currentProvider: ProviderProfile | undefined
  providers: ProviderProfile[]
}>()

const emit = defineEmits<{
  close: []
  configure: []
  switch: [value: { providerId: string; model: string }]
}>()

const providerId = ref(props.providers[0]?.id ?? '')
const selectedProvider = computed(() =>
  props.providers.find((provider) => provider.id === providerId.value),
)
const model = ref(selectedProvider.value?.defaultModel ?? '')

function switchProvider(): void {
  model.value = selectedProvider.value?.defaultModel ?? ''
}

function apply(): void {
  const normalizedModel = model.value.trim()
  if (!providerId.value || !normalizedModel) return
  emit('switch', { providerId: providerId.value, model: normalizedModel })
}

function handleOpenChange(open: boolean): void {
  if (!open) emit('close')
}
</script>

<template>
  <Dialog :open="true" @update:open="handleOpenChange">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>当前 Provider 无法运行</DialogTitle>
        <DialogDescription>
        {{
          currentProvider
            ? `${currentProvider.name} 尚未配置可用的 API Key。`
            : '当前会话引用的 Provider 不存在或已停用。'
        }}
        你可以切换到已配置的 Provider，并继续发送刚才的任务。
        </DialogDescription>
      </DialogHeader>

      <FieldGroup v-if="providers.length">
        <Field>
          <FieldLabel>切换到</FieldLabel>
          <Select v-model="providerId" @update:model-value="switchProvider">
            <SelectTrigger class="w-full">
              <SelectValue placeholder="选择 Provider" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="provider in providers" :key="provider.id" :value="provider.id">
                  {{ provider.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel for="recovery-model">模型</FieldLabel>
          <Input
            id="recovery-model"
            v-model="model"
            placeholder="输入模型名称"
            @keydown.enter="apply"
          />
        </Field>
      </FieldGroup>
      <Alert v-else variant="destructive">
        <CircleAlertIcon />
        <AlertTitle>没有可切换的 Provider</AlertTitle>
        <AlertDescription>
          暂无已保存 API Key 的 Provider，请先前往设置完成配置。
        </AlertDescription>
      </Alert>

      <DialogFooter>
        <Button variant="outline" @click="emit('close')">取消</Button>
        <Button variant="secondary" @click="emit('configure')">前往设置</Button>
        <Button
          v-if="providers.length"
          :disabled="!providerId || !model.trim()"
          @click="apply"
        >
          切换并发送
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
