import { writeFile } from 'node:fs/promises'
import { openAsset, type AssetHandle } from '../../core/asset'
import { KeyRing, type KeyPermission, type RunKey } from '../../core/ai/keys'
import type { ToolOutput } from '../../core/ai/tools'
import { openLibrary } from '../../core/library'
import { exportStageOf } from '../../core/stages/kinds'
import type { PixelDocument } from '../../core/methods/pixel/document'
import { StageStore } from '../../core/stage'

export type CommandArgs = { positional: string[]; options: Record<string, string> }
export type Command = (args: CommandArgs) => Promise<void>

export function need(list: string[], index: number, what: string): string {
  const value = list[index]
  if (!value) throw new Error(`${what}을(를) 적어 주세요. 쓰는 법은 aixel help`)
  return value
}

export function intOption(options: Record<string, string>, name: string): number | undefined {
  const raw = options[name]
  if (raw === undefined) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new Error(`--${name}는 정수입니다: ${raw}`)
  return n
}

/** `x,y,width,height` */
export function rectOption(options: Record<string, string>, name: string): { x: number; y: number; width: number; height: number } | undefined {
  const raw = options[name]
  if (raw === undefined) return undefined
  const parts = raw.split(',').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) throw new Error(`--${name}는 x,y,너비,높이 꼴입니다: ${raw}`)
  const [x, y, width, height] = parts
  return { x, y, width, height }
}

/** The library, asset and stage a headless command works on. Stage defaults to the method's export stage (04). */
export async function openStage(args: CommandArgs): Promise<{ asset: AssetHandle; stage: StageStore<PixelDocument> }> {
  const lib = await openLibrary(need(args.positional, 0, '라이브러리 폴더'))
  const asset = await openAsset(lib, need(args.positional, 1, 'assetId'))
  const stageId = args.options.stage ?? await exportStageOf(asset)
  return { asset, stage: new StageStore<PixelDocument>(asset, stageId) }
}

/** A key for one headless call: the same tools and the same limits as an AI run, made and used in this process. */
export async function localKey(args: CommandArgs, permission: KeyPermission, target?: Awaited<ReturnType<typeof openStage>>): Promise<RunKey> {
  const { asset, stage } = target ?? await openStage(args)
  return new KeyRing().issue({ runId: args.options.run ?? 'cli', libraryRoot: asset.lib.root, assets: [asset.meta.assetId], stageId: stage.stageId, permission })
}

/** Prints a tool's text; writes its pictures next to `--png <path>` (`a.png` → `a-1.png`, `a-2.png`…). */
export async function printOutput(out: ToolOutput, pngPath: string | undefined): Promise<void> {
  console.log(out.text)
  if (!pngPath) return
  for (const [i, image] of out.images.entries()) {
    const path = out.images.length === 1 ? pngPath : pngPath.replace(/(\.png)?$/i, `-${i + 1}.png`)
    await writeFile(path, image.png)
    console.log(`그림 ${image.label}: ${path}`)
  }
}
