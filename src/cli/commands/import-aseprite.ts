import { basename, extname } from 'node:path'
import { isAssetKind } from '../../core/asset'
import { importAseprite } from '../../core/importAseprite'
import { openLibrary } from '../../core/library'

export async function runImportAseprite(positional: string[], options: Record<string, string>): Promise<void> {
  const [root, path] = positional
  if (!root || !path) throw new Error('사용법: aixel import-aseprite <라이브러리> <그림.aseprite> [--name 이름] [--kind character]')
  const kind = options.kind ?? 'character'
  if (!isAssetKind(kind)) throw new Error(`모르는 종류: ${kind}`)
  const name = options.name ?? basename(path, extname(path))
  const result = await importAseprite(await openLibrary(root), path, { name, kind })
  console.log(`들여왔습니다: ${name}\nassetId ${result.assetId}\n프레임 ${result.frames}개 · 레이어 ${result.layers}개 · 04 손질 작업본 · 확정 전`)
}
