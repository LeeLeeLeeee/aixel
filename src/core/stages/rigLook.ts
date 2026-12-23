import { POSE_GUIDE_RECUT, poseGuidesChanged, resolvePoseRigInputs } from './taskInputs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RigLookAccepted, RigLookProblem } from '../../shared/rig'
import { checkIsOff, skipPatterns } from '../../shared/checkSettings'
import type { PassRigLookRequest, StageCheck, StageTarget, StageView } from '../../shared/stages'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { asArray, asRecord, asString } from '../../shared/json'
import { writeRigFolder } from '../methods/pixel/rigFolderIo'
import { rigDrawOrder } from '../methods/pixel/render'
import type { RigLookJson } from '../methods/pixel/rigFolder'
import type { PixelDocument, RigPartLayer } from '../methods/pixel/document'
import { encodePng } from '../png'
import { rigCutModel } from '../methods/pixel/mannequinRig'
import { documentHash } from '../stage'
import { body } from './pictures'
import { PARTS, stageContext } from './character'
import { runRigPython, writeRigInputs } from './rigPython'
import { readRigCheckReport, rigCheck, rigLayer, setupInputs } from './rigStages'
import { assertStageInputs, type PreparedStageRun } from './runs'
import { graphLock, readDraft, saveStageArtifacts, store, viewStage } from './state'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'

export async function prepareRigLook(prepared: PreparedStageRun, dir: string) {
  const { asset, baseDocument, resourceRoot, pythonPath } = prepared
  const off = await readCheckSettings(asset)
  const trial = checkTrial()
  if (checkIsOff(PARTS, { id: 'look', level: 'notice' }, off, trial)) throw new Error('다른 모델의 검토 꺼 둠')
  const skip = skipPatterns(PARTS, off, trial)
  const layer = baseDocument && rigLayer(baseDocument)
  if (!baseDocument || !layer?.parts.length) throw new Error('검토할 부위 작업본을 먼저 만들어 주세요')
  if (prepared.ctx.id === PARTS && prepared.draft && poseGuidesChanged(baseDocument, prepared.draft.origin?.pose)) {
    throw new Error(POSE_GUIDE_RECUT)
  }
  const { setup, model } = await (prepared.pose ? resolvePoseRigInputs(asset, prepared.ctx.id, prepared.pose.source) : setupInputs(prepared))
  const picture = await body(asset, setup)
  const files = await writeRigFolder(baseDocument, layer, { blobs: asset.blobs }, {
    char: asset.meta.name, frameId: baseDocument.frames[0].id, moves: layer.moves ?? []
  })
  const names = files.rig.slots.flatMap(({ part, fx }) => part && !fx && files.parts[part] ? [part] : [])
  const groups: string[][] = []
  // Each file group contains at most four drawn parts. This also bounds the number of different limbs.
  for (let i = 0; i < names.length; i += 4) groups.push(names.slice(i, i + 4))
  if (!groups.length) throw new Error('그림을 검토할 부위가 없습니다')
  const sourceHash = documentHash(baseDocument)
  const reviewGroups = []
  for (const [i, group] of groups.entries()) {
    const folder = join(dir, `review-${i + 1}`)
    await writeRigInputs(folder, files, prepared.ctx.id === PARTS ? files.guides : undefined)
    await writeFile(join(folder, 'base.png'), encodePng(picture))
    // W75 리뷰: these checks replace the stage's, so 「모형보다 넓은 부위」 needs the model here too.
    if (model) await writeJsonAtomic(join(folder, 'model.json'), rigCutModel(model, picture, layer.skeleton))
    const result = await runRigPython(folder, 'look-input', sourceHash, { resourceRoot, pythonPath }, { parts: group, skip })
    const prompt = (await readFile(await result.path('look/prompt.txt'), 'utf8')) +
      '\n답은 설명 없이 {"problems":[{"part":"부위","kind":"종류","pose":"rest","severity":"visible","note":"보인 문제"}]} 형식의 JSON으로 반환하세요.'
    const images = await Promise.all(result.files.filter((name) => /^look\/(figure|parts|flex-4x)\.png$/.test(name)).sort((a, b) =>
      ['look/figure.png', 'look/parts.png', 'look/flex-4x.png'].indexOf(a) - ['look/figure.png', 'look/parts.png', 'look/flex-4x.png'].indexOf(b)
    ).map(result.path))
    reviewGroups.push({ prompt, images })
    if (i === 0) await writeJsonAtomic(join(dir, 'look-checks.json'), await result.json('checks.json'))
  }
  await writeJsonAtomic(join(dir, 'look-groups.json'), groups)
  return { prompt: reviewGroups[0].prompt, imagesOnly: true, reviewGroups }
}

const kinds = ['빠진 곳', '남의 덩어리', '잘린 면', '굵기·모양', '관절 겹침', '채운 색']
const poses = ['rest', 'fwd60', 'back45', 'bend60', 'up']
const key = (problem: Pick<RigLookProblem, 'part' | 'kind'>): string => JSON.stringify([problem.part, problem.kind])
const checkId = (problem: Pick<RigLookProblem, 'part' | 'kind'>): string => `look-${hashJson(key(problem))}`

async function readAccepted(stageDir: string): Promise<RigLookAccepted[]> {
  const path = join(stageDir, 'look-accepted.json')
  return await exists(path) ? await readJson(path) as RigLookAccepted[] : []
}

export async function readRigLook(stageDir: string) {
  const path = join(stageDir, 'look.json')
  if (!(await exists(path))) return null
  const look = await readJson(path) as RigLookJson
  const accepted = await readAccepted(stageDir)
  const known = new Set(accepted.map(key))
  return { ...look, accepted, problems: look.problems.filter((item) => !known.has(key(item))) }
}

/**
 * M29: each part's own data (the part, its shapes, its places in every cut, the parts drawn under it). A finding stays
 * current while its part's hash is the one the review saw, so fixing one part leaves the other findings usable.
 */
export function lookPartHashes(layer: RigPartLayer): Record<string, string> {
  const ids = layer.parts.map(({ id }) => id)
  const frames = Object.keys(layer.frames).sort()
  const drawn = new Map(frames.map((frameId) => [frameId, rigDrawOrder(ids, layer.frames[frameId]).map(({ partId }) => partId)]))
  // 리뷰 2: the parts drawn under each of its places, so a change of front and back makes an overlap finding old.
  const under = (id: string) => frames.map((frameId) => {
    const order = drawn.get(frameId) ?? []
    return order.flatMap((partId, at) => partId === id ? [[...new Set(order.slice(0, at).filter((other) => other !== id))].sort()] : [])
  })
  return Object.fromEntries(ids.map((id) => [id, hashJson({
    part: layer.parts.find((part) => part.id === id),
    shapes: layer.shapes.filter((shape) => shape.partId === id),
    places: frames.map((frameId) => [frameId, layer.frames[frameId].filter((place) => place.partId === id)]),
    under: under(id)
  })]))
}

/** Whether a finding still speaks of the draft: its part is unchanged, or (looks from before M29) the whole rig is. */
function findingCurrent(look: RigLookJson, layer: RigPartLayer, part: string, now = lookPartHashes(layer)): boolean {
  if (!look.partHashes) return look.rigHash === hashJson(layer)
  return look.partHashes[part] !== undefined && look.partHashes[part] === now[part]
}

/** The findings that still speak of this rig layer (`fix-look` may only take these). */
export function currentLookProblems(look: RigLookJson, layer: RigPartLayer): RigLookJson['problems'] {
  const now = lookPartHashes(layer)
  return look.problems.filter((item) => findingCurrent(look, layer, item.part, now))
}

export async function rigLookChecks(stageDir: string, doc: PixelDocument): Promise<StageCheck[]> {
  const layer = rigLayer(doc)
  const look = layer && await readRigLook(stageDir)
  if (!layer || !look) return []
  const amount = look.rigHash === hashJson(layer) ? '' : '지난 결과'
  const now = lookPartHashes(layer)
  const checks = look.problems.map((item) => ({
    ...rigCheck(checkId(item), false, `${item.part} · ${item.kind} · ${item.note}`), label: '다른 모델의 부위 검토',
    amount: findingCurrent(look, layer, item.part, now) ? '' : '지난 결과'
  }))
  for (const [index, warning] of (look.warnings ?? []).entries()) {
    checks.push({ ...rigCheck(`look-ignored-${index}`, false, warning), label: '받지 못한 검토 답', amount })
  }
  if (!checks.length) checks.push({ ...rigCheck('look', true, '두 번 검토한 그림에 새로 알릴 지적이 없습니다.'), amount })
  return [...checks, ...look.accepted.map((item) => ({
    ...rigCheck(`passed-${checkId(item)}`, true, `${item.part} · ${item.kind} · ${item.reason}`), label: '넘어간 지적', amount: '넘기기 기록'
  }))]
}

export async function passRigLook(target: StageTarget, request: PassRigLookRequest): Promise<StageView> {
  const ctx = await stageContext(target)
  const reason = request.reason.trim()
  if (ctx.id !== PARTS || !reason || reason.length > 400) throw new Error('부위 검토 지적을 넘기는 까닭을 1자부터 400자까지 써 주세요')
  await graphLock(ctx.asset, async () => {
    const draft = await readDraft(ctx)
    const layer = draft && rigLayer(draft.document)
    const stageDir = store(ctx).dir
    const look = await readRigLook(stageDir)
    if (!draft || draft.origin?.pending || documentHash(draft.document) !== request.documentHash || !layer || !look) {
      throw new Error('작업본 또는 검토 결과가 바뀌었습니다. 다시 읽어 주세요')
    }
    const finding = look.problems.find((item) => checkId(item) === request.checkId)
    if (!finding || !findingCurrent(look, layer, finding.part)) throw new Error('지금 작업본에서 넘어갈 지적을 찾을 수 없습니다')
    const { part, kind } = finding
    await writeJsonAtomic(join(stageDir, 'look-accepted.json'), [...look.accepted, { part, kind, reason }])
  })
  return viewStage(ctx)
}

export function parseRigLookAnswer(answer: string, group: string[]): { problems: RigLookProblem[]; warnings: string[]; usable: boolean } {
  const problems: RigLookProblem[] = []
  const warnings: string[] = []
  let rows: unknown[]
  try {
    const match = answer.trim().match(/^`{3}(?:json)?\s*([\s\S]*)\s*`{3}$/)
    const raw = asRecord(JSON.parse(match?.[1] ?? answer) as unknown, '부위 검토 답')
    rows = asArray(raw.problems, '부위 검토 지적')
  } catch {
    return { problems, warnings: ['검토 답을 읽을 수 없습니다.'], usable: false }
  }
  for (const [index, value] of rows.entries()) {
    let name = `${index + 1}번 지적`
    try {
      const item = asRecord(value, '부위 검토 지적')
      const part = asString(item.part, '검토 부위')
      name += `(${part})`
      const kind = asString(item.kind, '지적 종류')
      const pose = asString(item.pose, '지적 자세')
      const severity = item.severity
      if (!group.includes(part) || !kinds.includes(kind) || !poses.includes(pose) || (severity !== 'visible' && severity !== 'minor')) {
        throw new Error('범위 밖의 부위나 약속과 다른 지적입니다.')
      }
      const problem = { part, kind, pose, severity, note: asString(item.note, '지적 내용'), both: false } satisfies RigLookProblem
      if (problems.some((accepted) => key(accepted) === key(problem))) throw new Error('같은 지적이 이미 있습니다.')
      problems.push(problem)
    } catch (error) {
      warnings.push(`${name} 제외. ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { problems, warnings, usable: !rows.length || problems.length > 0 }
}

export async function completeRigLook(
  prepared: PreparedStageRun, dir: string, last: string | null, earlier: string | null | undefined, guard: () => void
): Promise<null> {
  const { asset, ctx, baseDocument } = prepared
  const layer = baseDocument && rigLayer(baseDocument)
  if (!baseDocument || !layer || !earlier || !last) throw new Error('부위 검토 답을 모두 받지 못했습니다')
  const groups = await readJson(join(dir, 'look-groups.json')) as string[][]
  const answers = [...asArray(JSON.parse(earlier) as unknown, '부위 검토 답'), last].map((value) => asString(value, '부위 검토 답'))
  if (answers.length !== 2 * groups.length) throw new Error('부위 검토 답의 수가 맞지 않습니다')
  const asks = groups.map((group, i) => ({ group, answers: [answers[2 * i], answers[2 * i + 1]] as [string, string] }))
  const warnings: string[] = []
  let usable = false
  const problems = asks.flatMap(({ group, answers }, index) => {
    const [first, second] = answers.map((answer, judge) => {
      const parsed = parseRigLookAnswer(answer, group)
      usable ||= parsed.usable
      warnings.push(...parsed.warnings.map((warning) => `${index + 1}번 부위 묶음, ${judge + 1}번째 답. ${warning}`))
      return new Map(parsed.problems.map((item) => [key(item), item]))
    })
    return [...new Set([...first.keys(), ...second.keys()])].flatMap((id) => {
      const left = first.get(id), right = second.get(id)
      const found = left?.severity === 'visible' ? left : right?.severity === 'visible' ? right : left ?? right
      const both = !!left && !!right
      return found && (found.severity === 'visible' || both) ? [{ ...found, both }] : []
    })
  })
  if (!usable) throw new Error(warnings.join(' '))
  const report = readRigCheckReport(await readJson(join(dir, 'look-checks.json')), bodyPartNames(stageBody(asset.meta)))
  await graphLock(asset, async () => {
    guard()
    await assertStageInputs(prepared)
    const current = await readDraft(ctx)
    if (!current || documentHash(current.document) !== documentHash(baseDocument)) throw new Error('검토하는 사이 부위 작업본이 바뀌었습니다')
    const stageDir = store(ctx).dir
    const accepted = await readAccepted(stageDir)
    const known = new Set(accepted.map(key))
    const shown = problems.filter((item) => !known.has(key(item)))
    const look: RigLookJson = { rigHash: hashJson(layer), partHashes: lookPartHashes(layer), asks, problems: shown, accepted, warnings }
    await writeJsonAtomic(join(stageDir, 'look.json'), look)
    await saveStageArtifacts(ctx, baseDocument, { ...report, proposals: [] })
  })
  return null
}
