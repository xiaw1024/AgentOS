import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SkillService } from '../src/runtime/skill-service'

const temporaryDirectories: string[] = []

async function createSkillsDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agentos-skills-test-'))
  temporaryDirectories.push(directory)
  return directory
}

async function createSkill(
  root: string,
  id: string,
  name: string,
  description: string,
): Promise<void> {
  const directory = path.join(root, id)
  await mkdir(directory, { recursive: true })
  await writeFile(
    path.join(directory, 'SKILL.md'),
    `---\nname: ${name}\ndescription: "${description}"\n---\n\n# ${name}\n`,
    'utf8',
  )
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

describe('SkillService', () => {
  test('discovers valid SKILL.md packages from the configured global directory', async () => {
    const root = await createSkillsDirectory()
    await createSkill(root, 'api-review', 'api-review', '核对 API 契约')
    await mkdir(path.join(root, 'missing-frontmatter'), { recursive: true })
    await writeFile(
      path.join(root, 'missing-frontmatter', 'SKILL.md'),
      '# Missing metadata\n',
      'utf8',
    )
    await mkdir(path.join(root, 'without-skill-file'), { recursive: true })

    const skills = new SkillService(root).listSkills()

    expect(skills).toEqual([
      {
        id: 'api-review',
        name: 'api-review',
        description: '核对 API 契约',
        sourcePath: path.join(root, 'api-review'),
      },
    ])
  })

  test('builds a lazy native Sandbox capability limited to selected skills', async () => {
    const root = await createSkillsDirectory()
    await createSkill(root, 'bun', 'Bun', '使用 Bun 工具链')
    await createSkill(root, 'vue', 'vue-best-practices', '遵循 Vue 最佳实践')
    const service = new SkillService(root)

    const bundle = service.createRuntimeBundle(['vue'])

    expect(bundle?.capability.type).toBe('skills')
    expect(bundle?.capability.skillsPath).toBe('.agents/skills')
    expect(bundle?.capability.lazyFrom?.index).toEqual([
      {
        name: 'vue-best-practices',
        description: '遵循 Vue 最佳实践',
        path: 'vue',
      },
    ])
    expect(bundle?.pathGrants).toEqual([
      {
        path: '/agentos-skill-sources/vue',
        hostPath: path.join(root, 'vue'),
        readOnly: true,
        description: 'AgentOS Skill：vue-best-practices',
      },
    ])
  })

  test('rejects an Agent reference to a missing skill', async () => {
    const root = await createSkillsDirectory()
    const service = new SkillService(root)

    expect(() => service.requireSkills(['missing'])).toThrow(
      'Skills 不存在或不可用：missing',
    )
  })
})
