import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import {
  Manifest,
  dir,
  localDir,
  skills,
  type SandboxPathGrantInit,
  type SkillIndexEntry,
  type Skills,
} from '@openai/agents/sandbox'
import { localDirLazySkillSource } from '@openai/agents/sandbox/local'
import {
  skillMetadataSchema,
  type SkillMetadata,
} from '@shared/contracts'

export interface SkillRuntimeBundle {
  capability: Skills
  pathGrants: SandboxPathGrantInit[]
}

export function defaultSkillsDirectory(): string {
  return path.join(os.homedir(), '.agents', 'skills')
}

function hasRequiredFrontmatter(skillMarkdownPath: string): boolean {
  try {
    const lines = readFileSync(skillMarkdownPath, 'utf8').split(/\r?\n/)
    if (lines[0]?.trim() !== '---') return false
    const endIndex = lines.findIndex(
      (line, index) => index > 0 && line.trim() === '---',
    )
    if (endIndex === -1) return false
    const frontmatter = lines.slice(1, endIndex)
    return ['name', 'description'].every((key) =>
      frontmatter.some((line) => {
        const [candidate, ...value] = line.split(':')
        return candidate?.trim() === key && value.join(':').trim().length > 0
      }),
    )
  } catch {
    return false
  }
}

export class SkillService {
  readonly #skillsDirectory: string

  constructor(skillsDirectory = defaultSkillsDirectory()) {
    this.#skillsDirectory = path.resolve(skillsDirectory)
  }

  get skillsDirectory(): string {
    return this.#skillsDirectory
  }

  listSkills(): SkillMetadata[] {
    const source = localDirLazySkillSource({
      src: this.#skillsDirectory,
      baseDir: this.#skillsDirectory,
    })
    const index = source.getIndex?.(new Manifest(), '.agents/skills') ?? []
    return index.flatMap((entry) => {
      const id = entry.path ?? entry.name
      const sourcePath = path.join(this.#skillsDirectory, id)
      if (!hasRequiredFrontmatter(path.join(sourcePath, 'SKILL.md'))) return []
      const parsed = skillMetadataSchema.safeParse({
        id,
        name: entry.name,
        description: entry.description,
        sourcePath,
      })
      return parsed.success ? [parsed.data] : []
    })
  }

  requireSkills(skillIds: string[]): SkillMetadata[] {
    if (skillIds.length === 0) return []
    const available = new Map(
      this.listSkills().map((skill) => [skill.id, skill]),
    )
    const requested = [...new Set(skillIds)]
    const missing = requested.filter((id) => !available.has(id))
    if (missing.length > 0) {
      throw new Error(`Skills 不存在或不可用：${missing.join('、')}`)
    }
    return requested.map((id) => available.get(id)!)
  }

  createRuntimeBundle(skillIds: string[]): SkillRuntimeBundle | null {
    const selected = this.requireSkills(skillIds)
    if (selected.length === 0) return null

    const index: SkillIndexEntry[] = selected.map((skill) => ({
      name: skill.name,
      description: skill.description,
      path: skill.id,
    }))
    const children = Object.fromEntries(
      selected.map((skill) => [
        skill.id,
        localDir({
          src: skill.sourcePath,
          description: skill.description,
        }),
      ]),
    )

    return {
      capability: skills({
        lazyFrom: {
          source: dir({ children }),
          index,
        },
        skillsPath: '.agents/skills',
      }),
      pathGrants: selected.map((skill) => ({
        path: `/agentos-skill-sources/${skill.id}`,
        hostPath: skill.sourcePath,
        readOnly: true,
        description: `AgentOS Skill：${skill.name}`,
      })),
    }
  }
}
