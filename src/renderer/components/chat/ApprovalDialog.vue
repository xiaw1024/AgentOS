<script setup lang="ts">
import { computed, ref } from 'vue'
import { ShieldAlertIcon } from '@lucide/vue'
import type { ApprovalRequest } from '@shared/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'

const props = defineProps<{
  approval: ApprovalRequest
}>()

const emit = defineEmits<{
  resolve: [decision: 'approve' | 'reject', remember: boolean, message?: string]
}>()

const remember = ref(false)
const rejectionMessage = ref('')
const riskVariant = computed(() =>
  props.approval.risk === 'read' ? 'secondary' : 'destructive',
)
</script>

<template>
  <AlertDialog :open="true">
    <AlertDialogContent class="sm:max-w-lg">
      <AlertDialogHeader>
        <AlertDialogMedia><ShieldAlertIcon /></AlertDialogMedia>
        <AlertDialogTitle>工具调用需要确认</AlertDialogTitle>
        <AlertDialogDescription>{{ approval.summary }}</AlertDialogDescription>
      </AlertDialogHeader>

      <div class="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
        <strong class="truncate">{{ approval.toolName }}</strong>
        <Badge :variant="riskVariant">{{ approval.risk }}</Badge>
      </div>

      <ScrollArea class="max-h-48 rounded-lg border bg-background p-3">
        <pre class="whitespace-pre-wrap break-all text-xs">{{ JSON.stringify(approval.arguments, null, 2) }}</pre>
      </ScrollArea>

      <Field>
        <FieldLabel for="approval-rejection">拒绝原因（可选）</FieldLabel>
        <Input id="approval-rejection" v-model="rejectionMessage" placeholder="会反馈给模型" />
      </Field>

      <Field orientation="horizontal">
        <Checkbox id="approval-remember" v-model="remember" />
        <FieldLabel for="approval-remember">
          本次运行中对同类调用沿用此决定
        </FieldLabel>
      </Field>

      <AlertDialogFooter>
        <AlertDialogAction
          variant="destructive"
          @click="emit('resolve', 'reject', remember, rejectionMessage || undefined)"
        >
          拒绝
        </AlertDialogAction>
        <AlertDialogAction @click="emit('resolve', 'approve', remember)">
          批准并继续
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
