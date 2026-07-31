import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/
const RELEASE_TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/
const LOG_RECORD_SEPARATOR = '\x1e'
const LOG_FIELD_SEPARATOR = '\x1f'

export type ReleaseBump = 'major' | 'minor' | 'patch'

export interface ReleaseCommit {
  sha: string
  subject: string
  body: string
}

export interface ReleaseMetadata {
  version: string
  tag: string
  previousTag: string
  bump: ReleaseBump | 'none'
  commitCount: number
  shouldRelease: boolean
}

function parseVersion(version: string): [number, number, number] {
  const match = VERSION_PATTERN.exec(version)
  if (!match) {
    throw new Error(`版本号必须符合 SemVer x.y.z：${version}`)
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function bumpVersion(
  version: string,
  bump: ReleaseBump,
): string {
  const [major, minor, patch] = parseVersion(version)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

function isBreakingCommit(
  commit: Pick<ReleaseCommit, 'subject' | 'body'>,
): boolean {
  return (
    /^[a-z][\w-]*(?:\([^)]*\))?!:/.test(commit.subject) ||
    /^BREAKING(?: CHANGE|-CHANGE):/m.test(commit.body)
  )
}

export function requiredBump(
  commits: ReadonlyArray<Pick<ReleaseCommit, 'subject' | 'body'>>,
): ReleaseBump {
  if (commits.some(isBreakingCommit)) return 'major'
  if (commits.some((commit) => /^feat(?:\([^)]*\))?:/.test(commit.subject))) {
    return 'minor'
  }
  return 'patch'
}

function git(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
}

function packageManifest(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync('package.json', 'utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('package.json 必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function packageVersion(): string {
  const version = packageManifest().version
  if (typeof version !== 'string') {
    throw new Error('package.json 缺少字符串类型的 version')
  }
  parseVersion(version)
  return version
}

function latestReleaseTag(): string {
  const tags = git([
    'tag',
    '--merged',
    'HEAD',
    '--list',
    'v*',
    '--sort=-v:refname',
  ])
  return tags
    .split('\n')
    .map((tag) => tag.trim())
    .find((tag) => RELEASE_TAG_PATTERN.test(tag)) ?? ''
}

function releaseCommits(previousTag: string): ReleaseCommit[] {
  const range = previousTag ? [`${previousTag}..HEAD`] : []
  const output = git([
    'log',
    ...range,
    `--format=%H%x1f%s%x1f%b%x1e`,
  ])
  if (!output) return []

  return output
    .split(LOG_RECORD_SEPARATOR)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [sha = '', subject = '', ...body] = record.split(LOG_FIELD_SEPARATOR)
      return {
        sha,
        subject,
        body: body.join(LOG_FIELD_SEPARATOR).trim(),
      }
    })
    .filter((commit) => commit.sha && commit.subject)
}

export function calculateReleaseMetadata(): ReleaseMetadata {
  const previousTag = latestReleaseTag()
  const baseVersion = previousTag
    ? previousTag.slice(1)
    : packageVersion()
  parseVersion(baseVersion)

  const commits = releaseCommits(previousTag)
  if (commits.length === 0) {
    return {
      version: baseVersion,
      tag: `v${baseVersion}`,
      previousTag,
      bump: 'none',
      commitCount: 0,
      shouldRelease: false,
    }
  }

  const bump = requiredBump(commits)
  const version = bumpVersion(baseVersion, bump)
  return {
    version,
    tag: `v${version}`,
    previousTag,
    bump,
    commitCount: commits.length,
    shouldRelease: true,
  }
}

export function setPackageVersion(version: string): void {
  parseVersion(version)
  const manifest = packageManifest()
  manifest.version = version
  writeFileSync('package.json', `${JSON.stringify(manifest, null, 2)}\n`)
}

function writeMetadata(metadata: ReleaseMetadata): void {
  const values = {
    version: metadata.version,
    tag: metadata.tag,
    previous_tag: metadata.previousTag,
    bump: metadata.bump,
    commit_count: String(metadata.commitCount),
    should_release: String(metadata.shouldRelease),
  }
  const output = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')

  const githubOutput = process.env.GITHUB_OUTPUT
  if (githubOutput) {
    appendFileSync(githubOutput, `${output}\n`)
  } else {
    console.log(output)
  }
}

function main(): void {
  const command = process.argv[2]
  if (command === 'metadata') {
    writeMetadata(calculateReleaseMetadata())
    return
  }
  if (command === 'set') {
    const version = process.argv[3]
    if (!version) throw new Error('缺少要写入 package.json 的版本号')
    setPackageVersion(version)
    return
  }
  throw new Error('用法：bun scripts/release-version.ts <metadata|set VERSION>')
}

if (import.meta.main) {
  main()
}
