// What the runner needs from the stages (M2-stages, `src/core/stages/`): getting a run ready, 01 design
// pictures, Python stage scripts, and taking a result in. The runner only knows this shape; the stages module
// is wired in one place (service.ts). `defaultBridge` works without it for stages that already have a draft
// (04 손질, and 이유만/칠한 곳 redo on any stage with a draft).
import type { SkippedCuts } from '../../shared/motionPlan'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunResult, RunStartRequest, RunTarget, RunTask, RunWorker } from '../../shared/runs'
import type { CellPoint, StageCheck } from '../../shared/stages'
import { KIND_STAGE_LABELS, type RunScope } from '../../shared/kinds'
import { openAsset, type AssetHandle } from '../../core/asset'
import { openLibrary } from '../../core/library'
import type { BlobStore } from '../../core/blobs'
import type { TileRunOptions } from '../../core/kinds/tileRun'
import type { LookAt } from '../../core/stages/jointCheck'
import type { PolishOptions } from '../../core/stages/motionPolish'
import type { KindArtifacts } from '../../core/stages/kinds'
import type { MethodScriptResult } from '../../core/stages/methodScript'
import type { PixelDocument } from '../../core/methods/pixel/document'
import { StageStore, type DraftFile, type InputRef } from '../../core/stage'

/** Where the run's AI draft starts: the stage draft now, a given document (restart from the input), or none. */
export type AiDraftStart = { from: 'draft' } | { from: 'document'; document: PixelDocument; inputs: InputRef[] } | null

export interface PreparedRun {
  pythonPath?: string
  resourceRoot?: string
  poseRun?: import('../../core/ai/motionPoseRun').PoseRun
  asset: AssetHandle
  target: RunTarget
  task: RunTask
  /** The stage guide and the task, for a CLI run. */
  prompt: string
  /** The stage draft as it was when the run was made ready (null: none yet). */
  draft: DraftFile<PixelDocument> | null
  /** The document this stage script starts from, which may be a pinned input. */
  baseDocument?: PixelDocument | null
  aiDraft: AiDraftStart
  /** Input versions the run uses, pinned at start (stages fill it in). */
  inputs?: InputRef[]
  scope?: RunScope
  editableCuts?: string[]
  workerOverride?: RunWorker
  /** M12d: the library 몸 틀 a `body` run edits (its key reaches that plan through the body tools, no AI draft). */
  bodyPlan?: string
}

export interface DesignOutput {
  directMaterial?: true
  inputs?: InputRef[]
  file: string
  note?: string
  /** The candidate this picture redraws (the stage fills it in when the screen left it out). */
  fromCandidate?: string
  /** M54: drawn by 「경계 다듬기」, so 02 puts the joined materials back outside the band. */
  band?: true
  /** W107: the one-cell tiles a tileset 시안 was joined from, for the sides this run drew. */
  materials?: Partial<Record<'upper' | 'lower', Uint8Array>>
}

export type ScriptResult = { methodScript?: false; keptDraft?: boolean; document: PixelDocument; checks?: StageCheck[]; kind?: KindArtifacts } | (MethodScriptResult & { keptDraft?: false })

export interface ScriptOptions {
  pythonPath?: string
  tileRepair?: PixelDocument
  signal: AbortSignal
  progress(line: string, done: number | null, total: number | null): void
}

export interface StageBridge<P extends PreparedRun = PreparedRun, S extends ScriptResult = ScriptResult> {
  tileWorkspaceOptions?(): Promise<TileRunOptions>
  methodResourceRoot?(): Promise<string>
  prepare(request: RunStartRequest): Promise<P>
  /**
   * The prepared run as JSON (inputs, the latest input at start, the draft copy), written to
   * `<run folder>/prepared.json` at start. After an app restart `restorePreparedRun` reads it back, so accepting
   * compares against what the run was really made from instead of preparing anew.
   */
  serializePreparedRun?(prepared: P): unknown
  restorePreparedRun?(raw: unknown): Promise<P>
  /**
   * 01: the prompt with where to put the pictures (`<runDir>/out/candidate-N.png`) and how many. `command` is the
   * one shell command (argv) the prompt tells a Claude run to call, the picture script; it is allowed exactly.
   */
  prepareDesignRun?(prepared: P, runDir: string): Promise<{ prompt: string; count: number; draws?: number; command?: string[]; images?: string[]; notice?: string; direct?: true; followUp?(): Promise<string | null> }>
  polishMotion?(prepared: P, options: Pick<PolishOptions, 'keys' | 'signal' | 'runId' | 'folder' | 'edit' | 'progress'>): Promise<PixelDocument>
  regionReferenceImages?(prepared: P, runDir: string): Promise<string[]>
  prepareStageCli?(prepared: P, runDir: string): Promise<{
    prompt: string; write?: boolean; imagesOnly?: boolean; textOnly?: boolean; images?: string[]; command?: string[]; repeatOnce?: boolean; reviewGroups?: { prompt: string; images: string[] }[]; withMcp?: boolean
    reviewRetry?: 1 | 2
    /** W166: the AI draws with its own code and looks at it with `command`. */
    direct?: true
    /** W245: asked after each answer until null: the next part of the work, sent into the same conversation before `followUp`. */
    next?(): Promise<string | null>
    /** Asked once after the first answer: what to mend, sent into the same conversation; null when nothing is off. */
    followUp?(): Promise<string | null>
    saveFirstReview?(answer: string | null, guard: () => void): Promise<void>
    /** A drawing run: how many PNGs it leaves as `out/candidate-1.png` … (an agy run's pictures are copied there). */
    draws?: number
    generationLimit?: number
    /** W228: the AI draws with its own picture tool, outside 01. */
    design?: true
  } | null>
  completeStageCli?(prepared: P, runDir: string, message: string | null, guard: () => void, first?: string | null, runId?: string, note?: (text: string) => void,
    /** The run's stop and a progress line, for work done after the CLI answered (W99 k4: the shared pixel step). */
    live?: { signal: AbortSignal; progress: (text: string) => void; look?: LookAt }): Promise<PixelDocument | null>
  motionPreview?(document: PixelDocument, ctx: { blobs: BlobStore }): Promise<string>
  /** W71 리뷰 6: a drawn motion run's 「적용 후」 document, on the newest draft as accepting makes it. */
  motionAfterDocument?(asset: AssetHandle, stageId: string, runId: string, result: PixelDocument): Promise<PixelDocument>
  motionFitWarnings?(stage: StageStore<PixelDocument>, runId: string): Promise<string[]>
  /** 01: the pictures the run left, checked for count and size. */
  readDesignOutputs?(prepared: P, runDir: string, onUnreadableDesign?: (file: string) => void): Promise<DesignOutput[]>
  verifyStageInputs?(prepared: P): Promise<void>
  /** 01: records the pictures as new candidates; `guard` runs under the stage lock before writing. */
  appendDesignCandidates?(
    target: RunTarget,
    candidates: { file: string; runId: string; tool?: string; fromCandidate?: string; band?: true; directMaterial?: true; note?: string; inputs?: InputRef[] }[],
    guard?: () => void,
    verify?: () => Promise<void>
  ): Promise<{ id: string }[]>
  /** `app` worker with job `script`: the Python stage script, results not saved yet. */
  runPixelStage?(prepared: P, runDir: string, options: ScriptOptions): Promise<S>
  /** Reads a script result back from its JSON (`<runDir>/result.json`) after an app restart. */
  parseScriptResult?(raw: unknown): S
  scriptPreview?(prepared: P, result: MethodScriptResult): Promise<Pick<RunResult, 'beforePreview' | 'afterPreview'>>
  /** Takes a script result into the stage draft (checks the input version and the person's draft again). */
  acceptPixelStage?(prepared: P, result: S, runId: string, guard?: () => void, cleanupToTouch?: true): Promise<void>
  /**
   * Takes a fresh document into the stage draft: the result of a run whose AI draft started from a given
   * document (처음부터 다시). The stage keeps the old draft (its history, a reference layer); no cell merge.
   */
  acceptFreshDocument?(prepared: P, document: PixelDocument, runId: string, guard?: () => void): Promise<void | SkippedCuts>
  /** Wraps taking a CLI result in: input version check, the runner's own accept, and the stage's records. */
  withStageAcceptance<T>(prepared: P, runId: string, accept: (linked?: import('../../core/aiDraft').TakeRunInput['linked']) => Promise<T>, guard?: () => void): Promise<T>
  /** A run of this stage changed state (the stage screen reloads). */
  notifyStageChanged?(target: RunTarget): void
}

// ---------- the bridge used without the stages module ----------

const STAGE_LABELS: Record<string, string> = { '01-design': '디자인', '02-pixel': '픽셀', '03-clean': '정리', '04-touch': '손질', ...KIND_STAGE_LABELS }

/** A rectangle needs four numbers. Other shapes go in a file so the CLI argument stays short. */
export async function paintedArea(cells: CellPoint[], dir: string): Promise<string> {
  const rows = new Map<number, Set<number>>()
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { x, y } of cells) {
    if (!rows.has(y)) rows.set(y, new Set())
    rows.get(y)!.add(x)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  const width = right - left + 1
  const height = bottom - top + 1
  if ([...rows.values()].reduce((sum, row) => sum + row.size, 0) === width * height) {
    return `왼쪽 위가 (x=${left}, y=${top})이고 너비 ${width}칸, 높이 ${height}칸인 사각형 안에서만 고칩니다.`
  }
  const lines = [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([y, xs]) => {
      const sorted = [...xs].sort((a, b) => a - b)
      const spans: string[] = []
      for (let i = 0; i < sorted.length; i++) {
        let j = i
        while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
        spans.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`)
        i = j
      }
      return `y ${y}: x ${spans.join(', ')}`
    })
    .join('\n')
  const file = 'painted-cells.txt'
  await writeFile(join(dir, file), `${lines}\n`)
  return `실행 폴더의 ${file}을 열고, 각 줄에 지정한 y에서 x 칸과 시작·끝을 포함하는 x 범위 안만 고칩니다.`
}

/** What the run is asked to do, in words (the stage guide goes before it). */
export function taskText(task: RunTask): string {
  if (task.kind === 'check') return `읽기만 하고 답합니다. 질문: ${task.question}\n그림을 고치지 않습니다.`
  if (task.kind === 'stage') return '이 단계의 지침대로 작업본을 고칩니다.'
  if (task.kind === 'body') return '부위로 몸 틀 초안을 짓습니다. 부위 작업본은 고치지 않습니다.'
  if (task.kind === 'blocks') return '덩어리에서 관절과 부위로'
  if (task.kind === 'bodySketch') throw new Error('몸 그림 실행은 단계 실행이 아닙니다.')
  if (task.kind === 'valueCandidates') throw new Error('값 후보 실행은 단계 실행이 아닙니다.')
  if (task.kind === 'motionDraft') return `동작 「${task.name}」의 모형 자세 초안을 씁니다. 그림은 고치지 않습니다.`
  if (task.kind === 'motionSketch') return `동작 「${task.name}」의 8컷 시안 한 장을 그립니다.`
  if (task.kind === 'face') return '상반신의 표정을 만듭니다. 손질 작업본은 고치지 않습니다.'
  if (task.kind === 'poseNote') return '지은 동작의 자세 그림을 보고 답합니다. 작업본은 고치지 않습니다.'
  if (task.kind === 'motionPlan') return '동작의 컷 계획만 답합니다. 그림은 그리지 않습니다.'
  // Method-owned tasks get their prompt from DrawingMethod.runs.prepare.
  if (task.kind === 'method') throw new Error('이 방식의 실행은 아직 연결되지 않았습니다.')
  const { redo } = task
  if (redo.kind === 'reason') return `사람이 다시 요청했습니다. 이유: ${redo.reason}\n그림 전체를 보고 이 이유에 맞게 고칩니다.`
  if (redo.kind === 'painted') {
    return `사람이 고칠 곳을 골라 다시 요청했습니다. 이유: ${redo.reason}`
  }
  if (redo.kind === 'restart') return `처음부터 다시 합니다.${redo.reason ? ` 이유: ${redo.reason}` : ''}`
  return redo.reason.trim() ? `정한 컷만 다시: ${redo.reason}` : '정한 컷만 그립니다.'
}

export const defaultBridge: StageBridge = {
  async prepare(request) {
    const { target, task } = request
    const asset = await openAsset(await openLibrary(target.root), target.assetId)
    const stage = new StageStore<PixelDocument>(asset, target.stageId)
    const draft = (await stage.hasDraft()) ? await stage.readDraft() : null
    const label = STAGE_LABELS[target.stageId] ?? target.stageId
    const head = `에셋 「${asset.meta.name}」(${asset.meta.assetId})의 ${label} 단계입니다.`
    if (task.kind === 'check') return { asset, target, task, draft, aiDraft: null, prompt: `${head}\n${taskText(task)}` }
    if (task.kind === 'redo' && task.redo.kind === 'restart') throw new Error('처음부터 다시는 단계 정보가 있어야 합니다(입력 판에서 새 작업본)')
    if (!draft) throw new Error(`${label} 단계에 아직 작업본이 없어 AI가 고칠 사본을 만들 수 없습니다`)
    const prompt = [
      head,
      '이 실행은 단계 작업본의 사본(AI 작업본)만 고칩니다. 끝나면 사람이 전후를 보고 받아들이거나 버립니다.',
      'pixel_read로 읽고, 칸마다 지금 색(before)과 직전 해시(baseHash), 이유(reason)를 붙여 고칩니다.',
      taskText(task),
      '끝나면 무엇을 왜 고쳤는지 한국어로 짧게 남깁니다.'
    ].join('\n')
    return { asset, target, task, draft, aiDraft: { from: 'draft' }, prompt }
  },
  withStageAcceptance: (_prepared, _runId, accept, guard) => {
    guard?.()
    return accept()
  }
}
