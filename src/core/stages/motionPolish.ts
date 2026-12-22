import { preserveCharacterComposition } from '../../shared/initialPose'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import rules from '../../../resources/rules/motionPolish.json'
import locks from '../../../resources/rules/motionLocks.json'
import type { PolishJob } from '../../shared/runs'
import type { KeyRing } from '../ai/keys'
import { createAiDraft, openAiDraft, removeAiDraft } from '../aiDraft'
import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { parsePixelDocument, type PixelDocument, type Point } from '../methods/pixel/document'
import { renderFrame } from '../methods/pixel/render'
import { encodePng } from '../png'
import { motionLocks } from './motionLocks'
import { copyMotionCut, motionParts, onlyMotionCut, type PartInfo } from './motionLayers'
import type { MotionTargets } from './motionResultChecks'

export interface PolishCut extends MotionTargets {
  id: string
  key: boolean
  pose: BlobRef
  poseHash: string
  anchors: Point[]
  rear: string[]
  footShift?: number
  shadeSkipped?: number
}

export interface PolishPlan {
  action: string
  direction: string
  loop: boolean
  cuts: PolishCut[]
  reference: BlobRef
  raw: PixelDocument
  shaded: PixelDocument
  info: Record<string, PartInfo>
  allowed: Record<string, string[]>
}

export interface PolishOptions {
  asset: AssetHandle
  stageId: string
  runId: string
  folder: string
  resourceRoot: string
  readyKeys?: string[]
  tool?: 'claude' | 'codex'
  keys: KeyRing
  signal: AbortSignal
  edit: (request: { token: string; cwd: string; prompt: string; images: string[] }) => Promise<void>
  shade: (doc: PixelDocument, cut: PolishCut) => Promise<number>
  progress: (done: number, total: number) => void
}

// Shared by direction runs. A cancelled waiter never starts a CLI.
const active = new Set<Promise<void>>()
async function withSlot(signal: AbortSignal, start: () => Promise<void>) {
  while (active.size >= rules.maxConcurrent) {
    signal.throwIfAborted()
    let abort: () => void
    const cancelled = new Promise<void>(resolve => {
      abort = resolve
      signal.addEventListener('abort', abort, { once: true })
    })
    await Promise.race([...active, cancelled])
    signal.removeEventListener('abort', abort!)
  }
  signal.throwIfAborted()
  const work = start()
  const slot = work.catch(() => undefined)
  active.add(slot)
  try {
    await work
  } finally {
    active.delete(slot)
  }
}

export function adjacentKeys(plan: Pick<PolishPlan, 'cuts' | 'loop'>, i: number): PolishCut[] {
  const { cuts, loop } = plan
  if (cuts[i].key) return []
  const before = cuts.slice(0, i).findLast(c => c.key)
  const after = cuts.slice(i + 1).find(c => c.key)
  if (!before) throw new Error('첫 컷의 주요 자세가 없습니다.')
  return [before, after ?? (loop ? cuts[0] : before)]
}

async function editCut(plan: PolishPlan, i: number, neighbors: PixelDocument[], guide: string, reason: string, options: PolishOptions) {
  const { asset, stageId, runId, keys, signal, folder } = options
  const cut = plan.cuts[i]
  const frame = cut.id
  const cwd = join(folder, `cut-${i + 1}`)
  await mkdir(cwd, { recursive: true })
  const base = onlyMotionCut(plan.raw, frame)
  const parts = await motionParts(asset, base, frame, plan.info)
  const png = async (doc: PixelDocument) => encodePng(await renderFrame(doc, asset, doc.frames[0].id, ['pixel']))
  const pictures = [asset.blobs.get(plan.reference), asset.blobs.get(cut.pose), png(base), png(onlyMotionCut(plan.shaded, frame)), ...neighbors.map(png)]
  const images = await Promise.all(pictures.map(async (bytes, n) => {
    const path = join(cwd, `picture-${n + 1}.png`)
    await writeFile(path, await bytes)
    return path
  }))
  const values: Record<string, string> = {
    action: plan.action, direction: plan.direction, number: String(i + 1), reason, asset: asset.meta.assetId, frame,
    phase: cut.key ? '주요 자세가 1배에서도 읽히게 그리세요.' : '마지막 두 장은 양옆 주요 컷의 완성본입니다. 두 자세 사이의 동작과 옷선을 이어 주세요.',
    order: parts.map(p => p.id).join(', '), diameter: String(2 * locks.anchorRadius + 1), anchors: JSON.stringify(cut.anchors),
    feet: JSON.stringify(cut.feet), support: JSON.stringify(cut.support), allowed: JSON.stringify(plan.allowed)
  }
  const prompt = guide.replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k])
  const privateId = `${runId}-cut-${i + 1}`
  const store = openAiDraft(asset, stageId, privateId)
  signal.throwIfAborted()
  try {
    await createAiDraft(asset, stageId, privateId, base)
    signal.throwIfAborted()
    const key = keys.issue({ runId, libraryRoot: asset.lib.root, assets: [asset.meta.assetId], stageId,
      aiDraft: store.stageId, cuts: [frame], permission: 'edit', motionLocks: motionLocks(parts, cut.anchors, cut.feet, plan.allowed),
      allowedTools: ['pixel_read', 'pixel_set_cells', 'pixel_preview', 'pixel_checks'] })
    const cancel = () => { void keys.revoke(key.token) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await options.edit({ token: key.token, cwd, images, prompt })
    } finally {
      signal.removeEventListener('abort', cancel)
      await keys.revoke(key.token)
    }
    signal.throwIfAborted()
    const raw = (await store.readDraft()).document
    const shaded = structuredClone(raw)
    const shadeSkipped = await options.shade(shaded, cut)
    return { raw, shaded, shadeSkipped, tool: options.tool }
  } finally {
    await removeAiDraft(asset, stageId, privateId)
  }
}

interface Receipt {
  tool?: PolishOptions['tool']
  shadeSkipped: number
  raw: PixelDocument
  shaded: PixelDocument
}

/** Persist only complete cuts. A continuation never reads an interrupted private draft. */
export async function runMotionPolish(plan: PolishPlan, current: PixelDocument, job: PolishJob, options: PolishOptions) {
  const { folder, asset, signal, progress } = options
  const guide = [await readFile(join(options.resourceRoot, 'resources/stages/motion-pixel-draw.md'), 'utf8'),
    preserveCharacterComposition(asset.meta.composition)].filter(Boolean).join('\n\n')
  const selected = plan.cuts.filter(c => job.cuts.includes(c.id))
  if (!selected.length || selected.length !== job.cuts.length) throw new Error('다듬을 컷을 다시 골라 주세요.')
  for (const cut of selected) {
    const keys = adjacentKeys(plan, plan.cuts.indexOf(cut))
    if (keys.some(key => !selected.includes(key) && !options.readyKeys?.includes(key.id))) {
      throw new Error('사이 컷에 필요한 주요 컷을 먼저 다듬고 받아 주세요.')
    }
  }
  const fingerprint = hashJson({ plan, current, reason: job.reason, cuts: job.cuts, guide })
  const completed = new Map<string, Receipt>()
  const result = structuredClone(current)
  const raw = structuredClone(plan.raw)
  const errors: string[] = []
  const resume = job.resume
  if (resume && !/^[\w-]+$/.test(resume)) throw new Error('이전 실행 번호를 확인해 주세요.')
  const old = resume && join(asset.dir, 'runs', resume, 'work')
  if (old && await readJson(join(old, 'polish.json')) !== fingerprint) throw new Error('다듬기 기준이 바뀌었습니다. 새로 요청해 주세요.')
  await writeJsonAtomic(join(folder, 'polish.json'), fingerprint)
  const save = async (i: number, receipt: Receipt) => {
    const id = plan.cuts[i].id
    copyMotionCut(result, receipt.shaded, id)
    copyMotionCut(raw, receipt.raw, id)
    await writeJsonAtomic(join(folder, `complete-${i + 1}.json`), receipt)
    completed.set(id, receipt)
    progress(completed.size, selected.length)
  }
  progress(0, selected.length)
  // Carry over even the in-betweens before another interruption can occur during the key pass.
  if (old) for (const cut of selected) {
    const i = plan.cuts.indexOf(cut)
    const previous = join(old, `complete-${i + 1}.json`)
    if (!await exists(previous)) continue
    const saved = await readJson(previous) as Receipt
    await save(i, { tool: saved.tool, shadeSkipped: saved.shadeSkipped, raw: parsePixelDocument(saved.raw), shaded: parsePixelDocument(saved.shaded) })
  }
  for (const key of [true, false]) {
    await Promise.all(selected.filter(c => c.key === key && !completed.has(c.id)).map(async cut => {
      const i = plan.cuts.indexOf(cut)
      try {
        const adjacent = adjacentKeys(plan, i)
        if (adjacent.some(c => selected.includes(c) && !completed.has(c.id))) return
        const neighbors = adjacent.map(c => completed.get(c.id)?.shaded ?? onlyMotionCut(current, c.id))
        await withSlot(signal, async () => {
          await save(i, await editCut(plan, i, neighbors, guide, job.reason ?? '', options))
        })
      } catch (error) {
        errors.push(`${i + 1}번 · ${error instanceof Error ? error.message : String(error)}`)
      }
    }))
    signal.throwIfAborted()
  }
  if (errors.length) throw new Error(`${completed.size}/${selected.length}컷 다듬음. ${errors.join('\n')}`)
  const shadeSkipped = Object.fromEntries([...completed].map(([id, receipt]) => [id, receipt.shadeSkipped]))
  const producers = Object.fromEntries([...completed].flatMap(([id, receipt]) => receipt.tool ? [[id, receipt.tool]] : []))
  return { result, raw, shadeSkipped, producers }
}
