<script setup lang="ts">
import type { SkillMetadata } from '@shared/contracts'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'

defineProps<{
  skills: SkillMetadata[]
}>()

const selectedSkillIds = defineModel<string[]>({ required: true })

function toggle(skillId: string): void {
  selectedSkillIds.value = selectedSkillIds.value.includes(skillId)
    ? selectedSkillIds.value.filter((id) => id !== skillId)
    : [...selectedSkillIds.value, skillId]
}
</script>

<template>
  <FieldSet>
    <FieldLegend>Skills</FieldLegend>
    <FieldDescription>
      选择此 Agent 可按需加载的技能。Skills 通过 Sandbox 运行，因此会话或计划任务必须选择工作区。
    </FieldDescription>
    <FieldGroup v-if="skills.length" class="grid md:grid-cols-2">
      <Field
        v-for="skill in skills"
        :key="skill.id"
        orientation="horizontal"
        class="items-start rounded-lg border p-3"
      >
        <Checkbox
          :id="`agent-skill-${skill.id}`"
          :model-value="selectedSkillIds.includes(skill.id)"
          @update:model-value="toggle(skill.id)"
        />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <FieldLabel :for="`agent-skill-${skill.id}`">{{ skill.name }}</FieldLabel>
            <Badge variant="outline">{{ skill.id }}</Badge>
          </div>
          <FieldDescription class="mt-1 line-clamp-3">
            {{ skill.description }}
          </FieldDescription>
        </div>
      </Field>
    </FieldGroup>
    <Empty v-else class="py-8">
      <EmptyHeader>
        <EmptyTitle>未发现可用 Skill</EmptyTitle>
        <EmptyDescription>
          将符合规范的技能放入 ~/.agents/skills 后刷新应用。
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  </FieldSet>
</template>
