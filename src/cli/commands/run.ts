import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { OverlapPick, RunChoice, RunStartRequest, RunTask, RunView } from '../../shared/runs'
import type { CellPoint } from '../../shared/stages'
import { openAiDraft } from '../../core/aiDraft'
import { KeyRing } from '../../core/ai/keys'
import { startAiHttpServer } from '../../core/ai/mcp'
import { openAsset } from '../../core/asset'
import { openLibrary } from '../../core/library'
import type { CellsChange } from '../../core/methods/pixel/cells'
import type { PixelDocument } from '../../core/methods/pixel/document'
import { layerGrid } from '../../core/methods/pixel/grid'
import { documentHash, StageStore } from '../../core/stage'
import { createRunner } from '../../main/runner/runner'
import { defaultBridge } from '../../main/runner/stageBridge'
import { intOption, need, type Command } from './aiCommon'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** `x,y x,y …` */
function paintedOption(raw: string): CellPoint[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(',').map(Number)
      if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error(`--painted는 "x,y x,y" 꼴입니다: ${pair}`)
      return { x, y }
    })
}

function jsonOption(name: string, raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new Error(`--${name}에 올바른 JSON을 넣어 주세요.`)
  }
}

function taskOf(options: Record<string, string>): RunTask {
  if (options['method-payload'] !== undefined) {
    if (options.check || options.painted || options.reason) throw new Error('--method-payload는 --check, --painted, --reason과 함께 쓸 수 없습니다.')
    return { kind: 'method', payload: jsonOption('method-payload', options['method-payload']) }
  }
  if (options.check) return { kind: 'check', question: options.check }
  if (options.painted) return { kind: 'redo', redo: { kind: 'painted', reason: options.reason ?? '칠한 곳을 다시', cells: paintedOption(options.painted) } }
  if (options.reason) return { kind: 'redo', redo: { kind: 'reason', reason: options.reason } }
  return { kind: 'stage' }
}

/** `layer,x,y,#rrggbb`: one cell a person paints in the stage draft once the AI's first edit lands. */
function humanEditOption(raw: string): { layer: string; x: number; y: number; color: string | null } {
  const [layer, x, y, color] = raw.split(',')
  if (!layer || !Number.isInteger(Number(x)) || !Number.isInteger(Number(y)) || !color) throw new Error(`--human-after-edit는 레이어,x,y,#색 꼴입니다: ${raw}`)
  return { layer, x: Number(x), y: Number(y), color: color === 'clear' ? null : color.toLowerCase() }
}

/**
 * `aixel run`: one AI run without the window, through the same queue, key and AI draft as the app. For checking
 * the run rules with a real Claude or Codex: a person's edit to the same cell while the run works
 * (`--human-after-edit`), and cancel with a late result (`--cancel-on-edit` with `--cut-delay`).
 */
export const runCommand: Command = async (args) => {
  const { options } = args
  const root = resolve(need(args.positional, 0, '라이브러리 폴더'))
  const assetId = need(args.positional, 1, 'assetId')
  const tool = options.tool ?? 'claude'
  if (tool !== 'claude' && tool !== 'codex' && tool !== 'agy') throw new Error(`--tool은 claude나 codex입니다: ${tool}`)
  const task = taskOf(options)
  const method = task.kind === 'method'
  const detailRaw = options.detail
  if (method && !options.stage) throw new Error('--stage에 실행할 단계 ID를 넣어 주세요.')
  if (method && (options.pick || options['human-after-edit'])) throw new Error('그림 방식 실행은 받아들이기 선택을 --detail로 받습니다. --pick과 --human-after-edit는 픽셀 단계에서만 씁니다.')
  if (!method && detailRaw !== undefined) throw new Error('--detail은 --method-payload와 함께 씁니다.')
  const detail = detailRaw === undefined ? undefined : jsonOption('detail', detailRaw)
  const asset = await openAsset(await openLibrary(root), assetId)
  const stageId = options.stage ?? '04-touch'
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const choice: RunChoice = { tool, account: options.account ?? null, model: options.model ?? null, effort: options.effort ?? null }

  const keys = new KeyRing()
  const lines: string[] = []
  let printed = ''
  const runner = createRunner({
    bridge: {
      ...defaultBridge,
      methodResourceRoot: async () => resolve(dirname(process.argv[1]), '../..')
    },
    keys,
    mcpUrl: async () => server.url,
    termDelayMs: (intOption(options, 'cut-delay') ?? 0) * 1000,
    toolPaths: options.program ? { [tool]: options.program } : undefined,
    onChanged: (run) => {
      const line = `[실행 ${run.number} ${run.state}${run.stopping ? ' 멈추는 중' : ''}] ${run.progress.lastLine}`
      if (line === printed) return
      printed = line
      lines.push(line)
      console.log(line)
    }
  })
  keys.onLateCall = (runId) => runner.noteLateCall(runId)
  const server = await startAiHttpServer(keys, { onToolError: (key, toolName, message) => runner.noteRefused(key.runId, toolName, message) })
  try {
    const seen = (await stage.hasDraft()) ? documentHash((await stage.readDraft()).document) : null
    const request: RunStartRequest = { target: { root, assetId, stageId }, task, worker: { type: 'cli', choice }, seenDraftHash: seen }
    const started = await runner.start(request)
    if (!started.ok) throw new Error(started.error)
    const runId = started.run.runId
    console.log(`실행 ${started.run.number} (${runId}) · AI 작업본 시작 해시 ${started.run.baseHash ?? '없음'}`)

    const human = options['human-after-edit'] ? humanEditOption(options['human-after-edit']) : null
    const cancelOnEdit = options['cancel-on-edit'] === 'yes'
    const watching = human || cancelOnEdit ? watchFirstEdit(runId) : Promise.resolve()
    async function watchFirstEdit(id: string): Promise<void> {
      const ai = openAiDraft(asset, stageId, id)
      while (runner.get(id)?.state !== 'done' && runner.get(id)?.state !== 'failed' && runner.get(id)?.state !== 'canceled') {
        const count = (await ai.hasDraft()) ? (await ai.readDraft()).history.done.length : 0
        if (count > 0) break
        await sleep(200)
      }
      const state = runner.get(id)?.state
      if (state !== 'running') return
      if (human) {
        const draft = await stage.readDraft()
        const layer = draft.document.layers.find((l) => l.id === human.layer)
        if (!layer) throw new Error(`없는 레이어: ${human.layer}`)
        const grid = await layerGrid(draft.document, { blobs: asset.blobs }, layer, draft.document.frames[0].id)
        const before = grid.cells[human.y * grid.width + human.x]
        const change: CellsChange = { type: 'cells', layerId: human.layer, frameId: draft.document.frames[0].id, cells: [{ x: human.x, y: human.y, before, after: human.color }] }
        await stage.applyEdit({ author: 'human', reason: '사람: AI가 고치는 사이 같은 칸을 고침', baseHash: documentHash(draft.document), changes: [change] })
        console.log(`사람 편집: (${human.x},${human.y}) ${before ?? '투명'} → ${human.color ?? '투명'} (단계 작업본)`)
      }
      if (cancelOnEdit) {
        console.log('AI의 첫 편집을 보고 취소합니다')
        const canceled = await runner.cancel(id)
        console.log(canceled.ok ? canceled.message : `취소 실패: ${canceled.error}`)
      }
    }

    await watching
    const view = (await runner.settled(runId)) as RunView
    const result = await runner.result(runId)
    let decision: unknown = null
    if (result && view.decision === 'waiting') {
      if (options.discard === 'yes') decision = await runner.discard(runId)
      else if (method && detailRaw !== undefined) decision = await runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail })
      else if (options.pick === 'mine' || options.pick === 'ai') {
        const picks: OverlapPick[] = result.overlaps.map((o) => ({ layerId: o.layerId, frameId: o.frameId, x: o.x, y: o.y, keep: options.pick as 'mine' | 'ai' }))
        decision = await runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks })
      } else if (options.pick === 'none') decision = await runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    }
    const after = runner.get(runId)
    const summary = {
      run: after,
      result: method ? result : result && { ...result, beforePreview: result.beforePreview ? '(data URL)' : null, afterPreview: result.afterPreview ? '(data URL)' : null },
      decision,
      stageDraftHash: (await stage.hasDraft()) ? documentHash((await stage.readDraft()).document) : null,
      aiDraftLeft: await openAiDraft(asset, stageId, runId).hasDraft(),
      log: (await runner.log(runId))?.lines.map((l) => `${l.at} ${l.text}`) ?? []
    }
    if (result && method) {
      if (result.candidateIds.length) console.log(`디자인 후보: ${result.candidateIds.join(', ')}`)
      if (result.detail !== undefined) console.log(`결과: ${JSON.stringify(result.detail, (_key, value: unknown) => typeof value === 'string' && value.startsWith('data:image/') ? '(data URL)' : value)}`)
    } else if (result) console.log(`결과: AI 칸 ${result.aiCells.length} · 사람만 고친 칸 ${result.mineCount} · 겹친 칸 ${result.overlaps.length}${result.overlaps.map((o) => ` (${o.x},${o.y}) 처음 ${o.base} AI ${o.ai} 사람 ${o.mine}`).join('')}`)
    console.log(`끝: ${after?.state} · 결정 ${after?.decision ?? '-'} · 늦은 결과 거절 ${after?.lateResultRefused ? '예' : '아니오'} · 거절한 호출 ${after?.refused.length ?? 0}개`)
    if (decision) console.log(`받아들이기/버리기: ${JSON.stringify(decision && typeof decision === 'object' && 'message' in decision ? decision.message : decision)}`)
    if (options.json) await writeFile(options.json, `${JSON.stringify(summary, null, 2)}\n`)
    if (after?.state === 'failed') process.exitCode = 1
    if (method && decision && typeof decision === 'object' && 'ok' in decision && decision.ok === false) process.exitCode = 1
  } finally {
    await runner.stopAll('명령을 끝내 끊음')
    await server.close()
  }
}
