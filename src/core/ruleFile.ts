import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function readRuleFile(resourceRoot: string, file: string, label: string): { text: string } | { error: string } {
  try {
    return { text: readFileSync(join(resourceRoot, 'resources', 'rules', file), 'utf8') }
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { error: label + (missing ? ' 파일이 없습니다.' : ' 파일을 읽을 수 없습니다.') }
  }
}
