import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeCheckSettings } from '../../src/core/checkSettings'
import { writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { writeHold } from '../../src/core/migrationHold'
import { documentHash, StageStore } from '../../src/core/stage'
import { addDirections, createCharacter, listStages } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun, type PrepareStageOptions } from '../../src/core/stages/runs'
import { versionRef } from '../../src/core/stages/state'
import type { RunStartRequest } from '../../src/shared/runs'
import { DARK, RED, tempLibrary } from './helpers'

/**
 * M23 C pin: what prepareStageRun answers for each kind of request on each stage — the refusal it shows first, or the
 * main values of the prepared run. Recorded on main 0238a9e before prepareStageRun was split.
 * Update the snapshot only when stage preparation intentionally changes.
 */

type Worker = RunStartRequest['worker']
type Task = RunStartRequest['task']
const cli = (tool: 'codex' | 'agy'): Worker => ({ type: 'cli', choice: { tool, account: null, model: null, effort: null } })
const codex = cli('codex')
const agy = cli('agy')
const script: Worker = { type: 'app', job: 'script', name: '스크립트' }
const render: Worker = { type: 'app', job: 'render', name: '그리기' }
const stage: Task = { kind: 'stage' }
const check: Task = { kind: 'check', question: '이상한 곳이 있나요' }
const reason = (why = '눈을 키워 주세요'): Task => ({ kind: 'redo', redo: { kind: 'reason', reason: why } })
const painted = (cells = [{ x: 1, y: 1 }]): Extract<Task, { kind: 'redo' }> => ({ kind: 'redo', redo: { kind: 'painted', reason: '여기', cells } })
const cuts = (frameIds: string[]): Task => ({ kind: 'redo', redo: { kind: 'cuts', reason: '컷', frameIds } })
const restart: Task = { kind: 'redo', redo: { kind: 'restart', reason: null } }

type Outcome = { refused: string } | Record<string, unknown>

/** A document's hash with new cut and layer IDs (random UUIDs) numbered in the order they appear. */
function docHash(document: PixelDocument): string {
  const seen = new Map<string, string>()
  const text = JSON.stringify(document).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
    if (!seen.has(id)) seen.set(id, `id${seen.size}`)
    return seen.get(id)!
  })
  return hashJson(text).slice(0, 12)
}

async function outcome(request: RunStartRequest, options: PrepareStageOptions = {}): Promise<Outcome> {
  try {
    const p = await prepareStageRun(request, options)
    const { root, assetId } = request.target
    return {
      worker: p.worker.type === 'app' ? `app:${p.worker.job}:${p.worker.name}` : `cli:${p.worker.choice.tool}`,
      workerOverride: p.workerOverride?.type === 'app' ? p.workerOverride.name : null,
      inputs: p.inputs.map(({ stageId, version }) => `${stageId}@${version}`),
      latestAtStart: p.latestAtStart.map(({ stageId, version }) => `${stageId}@${version}`),
      draft: p.draft ? docHash(p.draft.document) : null,
      baseDocument: p.baseDocument ? docHash(p.baseDocument) : null,
      aiDraft: p.aiDraft?.from ?? null,
      aiDocument: p.aiDraft?.from === 'document' ? docHash(p.aiDraft.document) : null,
      scope: p.scope ?? null,
      // Cut IDs as their place in the base document (new cuts get random IDs).
      editableCuts: p.editableCuts?.map((id) => {
        const at = p.baseDocument?.frames.findIndex((frame) => frame.id === id) ?? -1
        return at < 0 ? id : `컷 ${at + 1}`
      }) ?? null,
      design: p.design,
      prompt: hashJson(p.prompt.split(root).join('<root>').split(assetId).join('<asset>')).slice(0, 12)
    }
  } catch (error) {
    return { refused: (error as Error).message.split(request.target.root).join('<root>') }
  }
}

// Fifty-odd scenes in one test: about 2 seconds alone, past the default 5 under a full parallel run.
it('단계 실행 준비: 단계와 요청별 거절 글과 준비 결과', async () => {
  const lib = await tempLibrary()
  const root = lib.root
  await writeJsonAtomic(join(root, 'profiles', 'top.json'), {
    schemaVersion: 1, gameId: 'top', version: 1, view: 'top', tileSize: { width: 16, height: 16 }, referenceHeight: 26, palette: ['#773300', '#ffffff'], style: '낮은 채도', characters: [], items: []
  })
  const { asset: hero } = await createCharacter(root, { name: '바람 정령', request: '오른쪽을 보는 빨간 정령', gameId: null })
  const { asset: wolf } = await createCharacter(root, { name: '늑대', request: '네발 늑대', gameId: 'top', partRig: 'quadruped' })
  await addDirections({ root, assetId: wolf.meta.assetId }, 'top-down')
  const { asset: doll } = await createCharacter(root, { name: '인형', request: '두발 인형', gameId: null, partRig: 'biped', mannequin: true })
  const { asset: sword } = await createKindAsset({ root, name: '칼', request: '짧은 칼', gameId: null,
    settings: { kind: 'item', item: { size: 16, held: true, madeFor: hero.meta.assetId } } })
  const { asset: spark } = await createKindAsset({ root, name: '불꽃', request: '한 장 불꽃', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 1, durationMs: 80, loop: true } } })
  const { asset: burst } = await createKindAsset({ root, name: '폭발', request: '두 장 폭발', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 80, loop: true } } })
  const { asset: stone } = await createKindAsset({ root, name: '돌바닥', request: '돌바닥', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const { asset: wall } = await createKindAsset({ root, name: '돌벽', request: '돌벽', gameId: null,
    settings: { kind: 'wall', wall: { tileSize: 16, view: 'quarter', height: 2, layout: 6, actor: null } } })
  const { asset: held } = await createCharacter(root, { name: '이전 중', request: '이전 중인 정령', gameId: null })
  await writeHold(held.dir, { planId: 'plan-1', entryId: 'e1', sourceRoot: '/게임/사본', state: 'prepared', heldAt: '2026-12-10T00:00:00.000Z', exportVersion: 1 })
  const { asset: lookOff } = await createCharacter(root, { name: '검토 끔', request: '네발', gameId: 'top', partRig: 'quadruped' })
  await addDirections({ root, assetId: lookOff.meta.assetId }, 'top-down')
  await writeCheckSettings(lookOff, ['look', 'directions'])

  const stageIds = async (assetId: string) => (await listStages({ root, assetId })).graph.stages.map(({ id }) => id)
  const ids = {
    hero: await stageIds(hero.meta.assetId), wolf: await stageIds(wolf.meta.assetId), doll: await stageIds(doll.meta.assetId),
    sword: await stageIds(sword.meta.assetId), spark: await stageIds(spark.meta.assetId), stone: await stageIds(stone.meta.assetId),
    wall: await stageIds(wall.meta.assetId)
  }

  const req = (asset: { meta: { assetId: string } }, stageId: string, task: Task, worker: Worker = codex, extra: Partial<RunStartRequest> = {}): RunStartRequest =>
    ({ target: { root, assetId: asset.meta.assetId, stageId }, task, worker, seenDraftHash: null, ...extra })

  const record: Record<string, Outcome> = {}
  const add = async (name: string, request: RunStartRequest, options?: PrepareStageOptions) => {
    if (name in record) throw new Error(`같은 이름 ${name}`)
    record[name] = await outcome(request, options)
  }

  // 요청 거절(잠금 밖), 겹친 경우는 먼저 검사한 글.
  await add('방식 실행', req(hero, '01-design', { kind: 'method', payload: null }))
  await add('방식 실행 + 없는 대상', { ...req(hero, '01-design', { kind: 'method', payload: null }), target: { root, assetId: 'nobody', stageId: '01-design' } })
  await add('없는 대상', { ...req(hero, '01-design', stage), target: { root, assetId: 'nobody', stageId: '01-design' } })
  await add('없는 단계', req(hero, '09-nothing', stage))
  await add('논리 크기: 정리 단계', req(hero, '03-clean', { kind: 'stage', logicalSize: { width: 16, height: 16 } }, script))
  await add('논리 크기: 픽셀 이유만', req(hero, '02-pixel', { kind: 'redo', redo: { kind: 'reason', reason: '크기' }, logicalSize: { width: 16, height: 16 } }, script))
  await add('논리 크기: 0칸', req(hero, '02-pixel', { kind: 'stage', logicalSize: { width: 0, height: 16 } }, script))
  await add('논리 크기: 너무 큼', req(hero, '02-pixel', { kind: 'redo', redo: { kind: 'restart', reason: null }, logicalSize: { width: 16, height: 100000 } }, script))
  await add('논리 크기: 픽셀 시작 맞음', req(hero, '02-pixel', { kind: 'stage', logicalSize: { width: 16, height: 16 } }, script))
  await add('보류 중', req(held, '01-design', stage))
  await add('보류 중 + 잘못된 논리 크기', req(held, '03-clean', { kind: 'stage', logicalSize: { width: 0, height: 0 } }, script))
  await add('보류 중 + 몸 틀', req(held, '01-design', { kind: 'body' }))
  await add('몸 틀: 손질 단계', req(hero, '04-touch', { kind: 'body' }))
  await add('모형: 단계 실행', req(doll, 'mannequin', stage))
  await add('모형: 이유만 앱', req(doll, 'mannequin', reason(), script))
  await add('모형: 검사', req(doll, 'mannequin', check))
  await add('모형: 이유만 AI', req(doll, 'mannequin', reason()))
  await add('부위 작업: 손질 단계', req(hero, '04-touch', { kind: 'stage', rig: { job: 'draw-hidden', parts: ['head'] } }))
  await add('부위 작업: 부위 단계 앱', req(wolf, '06-parts', { kind: 'stage', rig: { job: 'draw-hidden', parts: ['head'] } }, script))
  await add('부위 작업: 부위 단계 작업본 없음', req(wolf, '06-parts', { kind: 'stage', rig: { job: 'draw-hidden', parts: ['head'] } }))
  await add('부위 검토 꺼 둠: AI 검사', req(lookOff, '06-parts', check))
  await add('부위 검토 꺼 둠: 지적 고치기', req(lookOff, '06-parts', { kind: 'stage', rig: { job: 'fix-look', parts: ['head'] } }))
  await add('부위 검토 꺼 둠: 앱 검사', req(lookOff, '06-parts', check, script))
  await add('부위 검토 꺼 둠: 가려진 곳', req(lookOff, '06-parts', { kind: 'stage', rig: { job: 'draw-hidden', parts: ['head'] } }))
  await add('방향 검토 꺼 둠: AI 검사', req(lookOff, '07-directions', check))
  await add('방향 검토 꺼 둠: AI 새로', req(lookOff, '07-directions', stage))
  await add('자세: 칠한 곳만', req(sword, '06-poses', painted()))
  await add('05 아이템: 칠한 곳만', req(sword, '05-item', painted()))
  await add('재질 수: 시안', req(hero, '01-design', { kind: 'stage', material: { variants: 2 } }))
  await add('재질 수: 재질 마무리', req(stone, '05-material', { kind: 'stage', material: { variants: 2 } }, script))
  await add('정한 컷만: 손질', req(hero, '04-touch', cuts(['f1'])))
  await add('정한 컷만: 아이템 자세', req(sword, '06-poses', cuts(['f1'])))
  await add('정한 컷만: 이펙트 프레임', req(burst, '04-frames', cuts(['f1'])))
  await add('앱 그리기 작업', req(hero, '02-pixel', stage, render))
  await add('앱 스크립트: 시안', req(hero, '01-design', stage, script))
  await add('앱 스크립트: 손질 단계 실행', req(hero, '04-touch', stage, script))
  await add('앱 스크립트: 손질 검사', req(hero, '04-touch', check, script))
  await add('앱 스크립트: 관절', req(wolf, '05-joints', stage, script))
  await add('앱 스크립트: 방향 검사', req(wolf, '07-directions', check, script))
  await add('앱 스크립트: 방향 단계', req(wolf, '07-directions', stage, script))
  await add('앱 스크립트: 한 장 이펙트', req(spark, '04-frames', stage, script))
  await add('앱 스크립트: 두 장 이펙트', req(burst, '04-frames', stage, script))
  await add('AI: 벽 세트', req(wall, '05-wall', stage))
  await add('AI: 벽 세트 검사', req(wall, '05-wall', check))
  await add('AI: 픽셀 단계', req(hero, '02-pixel', stage))
  await add('AI: 정리 단계 다시', req(hero, '03-clean', reason()))
  await add('AI: 픽셀 검사', req(hero, '02-pixel', check))
  await add('agy: 설정 꺼짐', req(hero, '01-design', stage, agy))
  await add('agy: 설정 켜짐', req(hero, '01-design', stage, agy), { agyDraw: true })
  await add('한 장 이펙트: AI 새로', req(spark, '04-frames', stage))
  await add('한 장 이펙트: AI 처음부터', req(spark, '04-frames', restart))
  await add('한 장 이펙트: AI 이유만', req(spark, '04-frames', reason()))

  // 시안 단계(잠금 안).
  await add('시안: 새로', req(hero, '01-design', stage))
  await add('시안: 10장', req(hero, '01-design', { kind: 'stage', design: { count: 10 } }))
  await add('시안: 없는 시안에서', req(hero, '01-design', { kind: 'redo', redo: { kind: 'reason', reason: '다시' }, design: { count: 1, fromCandidate: 'none' } }))
  await add('시안: 칠한 곳 시안 없음', req(hero, '01-design', painted()))
  await add('시안: 이유 없음', req(hero, '01-design', { kind: 'redo', redo: { kind: 'reason', reason: '  ' } }))
  await add('시안: 처음부터', req(hero, '01-design', restart))
  await add('시안: 검사 작업본 없음', req(hero, '01-design', check))
  await add('시안: 빈 질문', req(hero, '01-design', { kind: 'check', question: ' ' }))
  await add('시안: 앞 판 번호', req(hero, '01-design', stage, codex, { inputVersion: 1 }))

  // 픽셀 단계: 앞 판 없이, 앞 판 번호.
  await add('픽셀: 앞 판 없음', req(hero, '02-pixel', stage, script))
  await add('픽셀: 앞 판 번호 0', req(hero, '02-pixel', stage, script, { inputVersion: 0 }))
  await add('픽셀: 없는 앞 판 번호', req(hero, '02-pixel', stage, script, { inputVersion: 3 }))
  await add('손질: 이어 가기 앞 판 번호', req(hero, '04-touch', reason(), codex, { inputVersion: 1 }))

  // 아이템: 04 손질 확정 → 05 작업본 → 06.
  // A draft some prepare call above may already have made is replaced.
  const put = async (store: StageStore<PixelDocument>, document: PixelDocument, origin: Parameters<StageStore<PixelDocument>['createDraft']>[2]) =>
    await store.hasDraft() ? store.replaceDraft(document, 'human', origin!, await store.readDraft()) : store.createDraft(document, 'human', origin)
  const base = pixelDocument(16, 16, [DARK])
  const touch = new StageStore<PixelDocument>(sword, '04-touch')
  await put(touch, base, { inputs: [], startedFrom: null })
  const touchRef = versionRef(sword, await touch.commitVersion('human'))
  await add('05 아이템: 작업본 없음 AI', req(sword, '05-item', stage))
  const item = new StageStore<PixelDocument>(sword, '05-item')
  await put(item, base, { inputs: [touchRef], startedFrom: touchRef })
  const itemHash = documentHash((await item.readDraft()).document)
  await add('05 아이템: 작업본 안 열어 봄', req(sword, '05-item', stage))
  await add('05 아이템: 본 작업본 다름', req(sword, '05-item', stage, codex, { seenDraftHash: 'other' }))
  await add('05 아이템: 잡는 점', req(sword, '05-item', stage, codex, { seenDraftHash: itemHash }))
  await add('05 아이템: 이유 없이 다시', req(sword, '05-item', { kind: 'redo', redo: { kind: 'reason', reason: '' } }, codex, { seenDraftHash: itemHash }))
  await add('05 아이템: 검사', req(sword, '05-item', check, codex, { seenDraftHash: itemHash }))
  await add('05 아이템: 앱 검사', req(sword, '05-item', check, script, { seenDraftHash: itemHash }))
  const itemRef = versionRef(sword, await item.commitVersion('human'))
  await add('자세: 계산', req(sword, '06-poses', stage))
  const aiPoses = { kind: 'stage', drawPoses: true } as const
  await add('자세: AI로 새로 그리기', req(sword, '06-poses', aiPoses))
  const drawn = await prepareStageRun(req(sword, '06-poses', aiPoses))
  if (drawn.aiDraft?.from !== 'document') throw new Error('자세를 그릴 문서가 필요합니다')
  const poses = new StageStore<PixelDocument>(sword, '06-poses')
  await put(poses, drawn.aiDraft.document, { inputs: [itemRef], startedFrom: itemRef })
  const posesDoc = (await poses.readDraft()).document
  const posesHash = documentHash(posesDoc)
  await add('자세: 점 찍기', req(sword, '06-poses', aiPoses, codex, { seenDraftHash: posesHash }))
  await add('자세: 이유만', req(sword, '06-poses', reason(), codex, { seenDraftHash: posesHash }))
  await add('자세: 정한 컷', req(sword, '06-poses', cuts(posesDoc.frames.slice(0, 1).map(({ id }) => id)), codex, { seenDraftHash: posesHash }))
  await add('자세: 처음부터', req(sword, '06-poses', restart))
  // A newer 05 after the 06 draft was made from v1: the person chooses first.
  await put(item, { ...base, palette: [RED] }, { inputs: [touchRef], startedFrom: touchRef })
  await item.commitVersion('human')
  await add('자세: 바뀐 앞 판', req(sword, '06-poses', reason(), codex, { seenDraftHash: posesHash }))
  await add('자세: 바뀐 앞 판 검사', req(sword, '06-poses', check, codex, { seenDraftHash: posesHash }))
  await add('자세: 바뀐 앞 판 처음부터 앞 판 1', req(sword, '06-poses', restart, codex, { inputVersion: 1 }))

  // 두 장 이펙트: 첫 컷만 있는 작업본.
  await add('프레임: 앞 판 없음', req(burst, '04-frames', stage))

  // 재질과 벽: 마무리 전.
  await add('재질: 앱 마무리', req(stone, '05-material', stage, script))
  await add('재질: AI 이유만', req(stone, '05-material', reason()))
  await add('재질: AI 한 변형만', req(stone, '05-material', { kind: 'redo', redo: { kind: 'reason', reason: '다시' }, tileCut: 'f1' }))
  await add('벽: 앱 마무리', req(wall, '05-wall', stage, script))

  // 관절과 방향(작업본 없음).
  await add('관절: AI 새로', req(wolf, '05-joints', stage))
  await add('부위: AI 새로', req(wolf, '06-parts', stage))
  await add('방향: AI 새로', req(wolf, '07-directions', stage))
  await add('방향: AI 검사', req(wolf, '07-directions', check))
  await add('방향별 부위: 앱', req(wolf, ids.wolf.at(-1)!, stage, script))
  await add('모형: 작업본 없음', req(doll, 'mannequin', reason()))

  // 앞 판을 확정한 뒤: 잠금 안의 갈래.
  const confirm = async (asset: typeof sword, stageId: string, document: PixelDocument, inputs: ReturnType<typeof versionRef>[] = []) => {
    const store = new StageStore<PixelDocument>(asset, stageId)
    await put(store, document, { inputs, startedFrom: inputs[0] ?? null })
    return versionRef(asset, await store.commitVersion('human'))
  }
  await confirm(spark, '02-pixel', base)
  await add('한 장 이펙트: 앱 확정 그림', req(spark, '04-frames', stage, script))
  await add('한 장 이펙트: AI 새로 앞 판 있음', req(spark, '04-frames', stage))
  await add('한 장 이펙트: AI 처음부터 앞 판 있음', req(spark, '04-frames', restart))
  await add('한 장 이펙트: AI 검사', req(spark, '04-frames', check))
  await add('한 장 이펙트: 앱 검사', req(spark, '04-frames', check, script))
  await confirm(burst, '02-pixel', base)
  await add('두 장 이펙트: AI 새로', req(burst, '04-frames', stage))
  const frames = new StageStore<PixelDocument>(burst, '04-frames')
  const burstHash = await frames.hasDraft() ? documentHash((await frames.readDraft()).document) : null
  await add('두 장 이펙트: 첫 컷만 이유만', req(burst, '04-frames', reason(), codex, { seenDraftHash: burstHash }))
  await add('두 장 이펙트: 정한 컷', req(burst, '04-frames', cuts(['f1']), codex, { seenDraftHash: burstHash }))
  const stoneTouch = await confirm(stone, '04-touch', base)
  await add('재질: 앱 마무리 앞 판 있음', req(stone, '05-material', stage, script))
  await add('재질: AI 새로', req(stone, '05-material', stage))
  await add('재질: AI 이유만 마무리 전', req(stone, '05-material', reason()))
  const material = new StageStore<PixelDocument>(stone, '05-material')
  await put(material, base, { inputs: [stoneTouch], startedFrom: stoneTouch })
  await add('재질: AI 칠한 곳 마무리 없는 작업본', req(stone, '05-material', painted(), codex, { seenDraftHash: documentHash((await material.readDraft()).document) }))
  await put(material, { ...base, finish: { kind: 'material', route: 'drafts', swatch: null } }, { inputs: [stoneTouch], startedFrom: stoneTouch })
  const materialHash = documentHash((await material.readDraft()).document)
  await add('재질: AI 이유만 마무리 뒤', req(stone, '05-material', reason(), codex, { seenDraftHash: materialHash }))
  await add('재질: AI 칠한 곳 마무리 뒤', req(stone, '05-material', painted(), codex, { seenDraftHash: materialHash }))
  await add('재질: AI 한 변형만 마무리 뒤', req(stone, '05-material', { ...painted(), tileCut: 'f1' }, codex, { seenDraftHash: materialHash }))
  await add('재질: 앱 이유만 마무리 뒤', req(stone, '05-material', reason(), script, { seenDraftHash: materialHash }))
  await add('재질: 앱 처음부터', req(stone, '05-material', restart, script))
  await confirm(wall, '04-touch', base)
  await add('벽: 앱 마무리 앞 판 있음', req(wall, '05-wall', stage, script))
  await confirm(wolf, '04-touch', base)
  await add('관절: 앱 앞 판 있음', req(wolf, '05-joints', stage, script))
  await add('관절: AI 앞 판 있음', req(wolf, '05-joints', stage))
  await add('관절: 앞 판 번호 1', req(wolf, '05-joints', stage, script, { inputVersion: 1 }))

  await expect(`${JSON.stringify({ ids, record }, null, 2)}\n`).toMatchFileSnapshot('./stageRunRecord.json')
}, 30_000)
