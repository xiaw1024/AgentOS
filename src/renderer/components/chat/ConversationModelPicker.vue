<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  AgentDefinition,
  Conversation,
  ProviderProfile,
} from '@shared/contracts'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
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
  conversation: Conversation
  agent: AgentDefinition | undefined
  providers: ProviderProfile[]
  disabled: boolean
}>()

const emit = defineEmits<{
  update: [value: { providerId: string; model: string }]
}>()

const providerId = ref('')
const model = ref('')
const effectiveProviderId = computed(
  () => props.conversation.providerId ?? props.agent?.providerId ?? '',
)
const effectiveModel = computed(
  () => props.conversation.model ?? props.agent?.model ?? '',
)
const selectedProvider = computed(() =>
  props.providers.find((provider) => provider.id === providerId.value),
)
const changed = computed(
  () =>
    providerId.value !== effectiveProviderId.value ||
    model.value.trim() !== effectiveModel.value,
)

watch(
  [effectiveProviderId, effectiveModel],
  ([nextProviderId, nextModel]) => {
    providerId.value = nextProviderId
    model.value = nextModel
  },
  { immediate: true },
)

function switchProvider(): void {
  model.value = selectedProvider.value?.defaultModel ?? ''
}

function apply(): void {
  const normalizedModel = model.value.trim()
  if (!providerId.value || !normalizedModel || !changed.value) return
  emit('update', {
    providerId: providerId.value,
    model: normalizedModel,
  })
}
</script>

<template>
  <div class="flex items-end gap-2">
    <Field class="w-38 gap-1">
      <FieldLabel class="text-xs">Provider</FieldLabel>
      <Select
        v-model="providerId"
        :disabled="disabled"
        @update:model-value="switchProvider"
      >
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
    <Field class="w-42 gap-1">
      <FieldLabel class="text-xs">Model</FieldLabel>
      <Input
        v-model="model"
        :disabled="disabled"
        placeholder="模型名称"
        @keydown.enter="apply"
      />
    </Field>
    <Button
      variant="outline"
      :disabled="disabled || !providerId || !model.trim() || !changed"
      @click="apply"
    >
      应用
    </Button>
  </div>
</template>
