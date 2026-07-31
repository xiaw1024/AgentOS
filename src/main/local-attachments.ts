import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  localAttachmentSchema,
  type LocalAttachment,
} from '../shared/contracts'

const MAX_ATTACHMENT_FILES = 5
const MAX_ATTACHMENT_FILE_BYTES = 64 * 1_024
const MAX_ATTACHMENT_TOTAL_CHARS = 40_000

function decodeText(contents: Buffer, fileName: string): string {
  let value: string
  try {
    value = new TextDecoder('utf-8', { fatal: true }).decode(contents)
  } catch {
    throw new Error(`附件不是有效的 UTF-8 文本：${fileName}`)
  }
  const disallowedControlCharacters = [...value].filter((character) => {
    const code = character.charCodeAt(0)
    return (
      code < 32 &&
      character !== '\n' &&
      character !== '\r' &&
      character !== '\t'
    )
  }).length
  if (
    value.includes('\0') ||
    (value.length > 0 &&
      disallowedControlCharacters / value.length > 0.01)
  ) {
    throw new Error(`附件疑似二进制文件：${fileName}`)
  }
  return value
}

export async function loadLocalAttachments(
  filePaths: string[],
): Promise<LocalAttachment[]> {
  const uniquePaths = [...new Set(filePaths)]
  if (uniquePaths.length > MAX_ATTACHMENT_FILES) {
    throw new Error(`单次最多选择 ${MAX_ATTACHMENT_FILES} 个附件`)
  }

  const attachments: LocalAttachment[] = []
  let totalCharacters = 0
  for (const filePath of uniquePaths) {
    const fileStats = await stat(filePath)
    const fileName = path.basename(filePath)
    if (!fileStats.isFile()) throw new Error(`附件必须是普通文件：${fileName}`)
    if (fileStats.size > MAX_ATTACHMENT_FILE_BYTES) {
      throw new Error(`附件超过 64 KB 限制：${fileName}`)
    }
    const content = decodeText(await readFile(filePath), fileName)
    totalCharacters += content.length
    if (totalCharacters > MAX_ATTACHMENT_TOTAL_CHARS) {
      throw new Error('附件文本总长度不能超过 40000 个字符')
    }
    attachments.push(
      localAttachmentSchema.parse({
        name: fileName,
        content,
        sizeBytes: fileStats.size,
      }),
    )
  }
  return attachments
}
