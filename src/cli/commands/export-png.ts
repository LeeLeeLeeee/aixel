import { openLibrary } from '../../core/library'
import { exportPixelPng } from '../../core/methods/pixel/exportPng'

export async function runExportPng(positional: string[], options: Record<string, string>): Promise<void> {
  const [root, assetId, output] = positional
  if (!root || !assetId || !output) throw new Error('사용법: aixel export-png <라이브러리> <assetId> <PNG 또는 폴더> [--mode merged|frames|layers] [--frame 프레임ID] [--version 판]')
  const mode = options.mode ?? 'merged'
  if (mode !== 'merged' && mode !== 'frames' && mode !== 'layers') throw new Error(`모르는 PNG 내보내기 방식: ${mode}`)
  const version = options.version === undefined ? undefined : Number(options.version)
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw new Error('--version에는 1 이상의 정수를 적어 주세요')
  const count = await exportPixelPng(await openLibrary(root), assetId, output, { mode, frame: options.frame, version })
  console.log(`PNG ${count}장을 내보냈습니다: ${output}`)
}
