/** W245: the AI steps of an expression: reading a face's lines, its 시안, and painting its pictures on the game's grid. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { FACE_LIMITS, FACE_PART_LABELS, takesFaces, type FaceJob, type FacePart, type FacePoint, type FaceValues } from '../../shared/face'
import { changedParts, faceArea, faceCells, fillShape, growArea, insetEar, tiltHead } from '../../shared/faceShape'
import { exists, writeJsonAtomic } from '../fsx'
import { resize } from '../methods/paint/runPixels'
import { decodePng, encodePng, type Rgba } from '../png'
import { asLetters, onGrey } from './directDraw'
import { drawsWithCode, fill, lookCommand, readWords } from './drawCode'
import { areaPicture, faceColors, faceProblems, movedPicture, pictureArea, sameLines } from './facePicture'
import { calmOf, changeBook, expressionOf, MOST_PUFF, openPicture, parseValues, putPicture, readBook, readPicture, type BookExpression, type Calm, type DrawnFace, type FaceBook } from './faceStore'
import type { PreparedStageRun } from './runs'

/** One picture to paint: over `start`, inside `area`, to the lines of `values`. */
interface Painting { id: string; start: Rgba; area: Uint8Array; values: FaceValues }
interface Painted { paintings: Painting[]; palette: string[]; more: number }
/** What a run is about, kept from its start to its end: the book may change meanwhile, the pictures were asked from this. */
interface FaceWork { calm: Calm; painted?: Painted }
const works = new WeakMap<PreparedStageRun, FaceWork>()

const jobOf = ({ task }: PreparedStageRun): FaceJob => {
  if (task.kind !== 'face') throw new Error('표정 실행이 아닙니다')
  return task.job
}

/** Why the job cannot start, checked before it waits in the queue. */
export async function assertFaceJob({ asset, worker, ...prepared }: Pick<PreparedStageRun, 'asset' | 'worker' | 'task'>): Promise<void> {
  const { task } = prepared
  if (task.kind !== 'face') return
  const { job } = task
  if (!takesFaces(asset.meta.composition)) throw new Error('표정은 얼굴이 보이는 상반신이나 얼굴 그림에서 만듭니다')
  if (worker.type !== 'cli') throw new Error('표정을 만들 AI를 골라 주세요')
  if (job.type === 'concept' ? worker.choice.tool !== 'codex' : !drawsWithCode(worker)) throw new Error(job.type === 'concept' ? '표정 시안은 Codex로 받습니다' : '표정은 Claude나 Codex로 그립니다')
  if (!await calmOf(asset)) throw new Error('손질을 먼저 확정해 주세요')
  if (job.type === 'rest') return
  const book = await readBook(asset)
  if (!book.rest?.confirmed) throw new Error('얼굴 자리를 먼저 확정해 주세요')
  const { concept, peak, motion } = expressionOf(book, job.id)
  if (job.type === 'peak' && !concept) throw new Error('시안을 먼저 받아 주세요')
  if (job.type === 'redraw' && !peak?.edited) throw new Error('바꾼 선이 없습니다')
  if (job.type === 'word' && (!job.text.trim() || job.text.length > 200)) throw new Error('고칠 것을 1~200자로 적어 주세요')
  if (job.type === 'word' && !(job.cut ? motion?.drawn[job.cut] : peak)) throw new Error('고칠 그림이 없습니다')
  if (job.type === 'cuts' && (!motion || !waitingCuts(motion, job.cuts).length)) throw new Error('그릴 컷이 없습니다')
}

/** The drawn cuts without a picture of their lines, or the asked ones. 평온 and the peak are never drawn here. */
export function waitingCuts({ values, drawn, cuts, peak }: NonNullable<BookExpression['motion']>, asked?: readonly string[]): string[] {
  return Object.keys(values).filter((id) => id !== cuts[0].id && id !== peak &&
    (asked ? asked.includes(id) : !drawn[id] || !sameLines(drawn[id].values, values[id])))
}

// ── 그릴 것 ─────────────────────────────────────────────────

const keepInside = (values: FaceValues, size: Rgba): FaceValues =>
  values.ears.length ? { ...values, ears: [insetEar(values.ears[0], size), insetEar(values.ears[1], size)] } : values

/** Every colour in use: 평온, the peaks and the cuts drawn so far. `but` is being drawn again. */
export async function usedColors(asset: PreparedStageRun['asset'], calm: Rgba, book: FaceBook, but?: string): Promise<string[]> {
  const files = book.expressions.flatMap(({ id, peak, motion }) => id === but ? [] : [peak, ...Object.values(motion?.drawn ?? {})].flatMap((one) => one ? [one.file] : []))
  return faceColors([calm, ...await Promise.all([...new Set(files)].map((file) => openPicture(asset, file)))])
}

/** New colours one more expression may add, so that all of them together stay within the limit. */
function moreColors(book: FaceBook, used: number, id: string): number {
  const left = book.expressions.filter((one) => one.use && (one.id === id || !one.peak)).length
  return Math.max(0, Math.min(5, Math.floor((FACE_LIMITS.colors - used) / left)))
}

function paintPeak(calm: Rgba, rest: FaceValues, values: FaceValues): Painting {
  const { image, seam } = movedPicture(calm, rest, values)
  const area = pictureArea(calm, [{ image: calm, values: rest }], [rest, values])
  seam.forEach((on, i) => { if (on) area[i] = 1 })
  return { id: 'peak', start: image, area, values }
}

/** Paints again only where the moved lines were and are. */
function paintChange(picture: Rgba, from: FaceValues, to: FaceValues): Painting & { parts: FacePart[] } {
  const parts = changedParts(from, to), { image, seam } = movedPicture(picture, from, to)
  const own = parts.filter((part) => part !== 'head')
  const area = own.length ? pictureArea(picture, [{ image: picture, values: from }], [from, to], own) : new Uint8Array(seam.length)
  seam.forEach((on, i) => { if (on) area[i] = 1 })
  return { id: 'peak', start: image, area, values: to, parts }
}

/** The part at the spot, or the cells around it when no part is there. */
function spotArea(size: Rgba, values: FaceValues, at: FacePoint): Uint8Array {
  const cell = Math.round(at[1]) * size.width + Math.round(at[0])
  const parts = (Object.keys(FACE_PART_LABELS) as FacePart[]).filter((part) => part !== 'head')
  const found = parts.map((part) => faceArea(size, [values], [part])).filter((area) => area[cell])
    .sort((a, b) => a.reduce((sum, on) => sum + on, 0) - b.reduce((sum, on) => sum + on, 0))[0]
  if (found) return found
  const spot = new Uint8Array(size.width * size.height)
  fillShape(spot, size, [at])
  return growArea(spot, size, faceCells(14, size))
}

/** A cut starts as 평온 or the peak, whichever its lines are nearer to, with the head already where it goes. */
export function paintCut(id: string, values: FaceValues, rest: { image: Rgba; values: FaceValues }, peak: { image: Rgba; values: FaceValues }): Painting {
  const far = (from: FaceValues): number => {
    const flat = ({ eyes, mouth, ears }: FaceValues): number[] => [...eyes.map(({ upper }) => upper[Math.floor(upper.length / 2)][1]), mouth[0][0][1], ...ears.flatMap((ear) => ear[Math.floor(ear.length / 2)])]
    const [a, b] = [flat(from), flat(values)]
    return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0)
  }
  const from = far(peak.values) < far(rest.values) ? peak : rest
  const moved = [rest, peak].map((one) => {
    const to = { ...tiltHead(one.values, values.head), shoulder: values.shoulder }
    return { values: to, ...movedPicture(one.image, one.values, to), from: one }
  })
  const start = moved.find((one) => one.from === from)!
  const area = pictureArea(start.image, moved, [...moved.map((one) => one.values), values])
  start.seam.forEach((on, i) => { if (on) area[i] = 1 })
  return { id, start: start.image, area, values }
}

/** A cut whose lines are 평온 or the peak moved whole: the app makes it, no AI. */
function movedCut(values: FaceValues, rest: { image: Rgba; values: FaceValues }, peak: { image: Rgba; values: FaceValues }): Rgba | null {
  const from = [rest, peak].find((one) => sameLines({ ...tiltHead(one.values, values.head), shoulder: values.shoulder }, values))
  return from ? movedPicture(from.image, from.values, values).image : null
}

// ── 실행 준비 ───────────────────────────────────────────────

/** The enlarged picture Codex is given with the request. */
const writeBig = (folder: string, image: Rgba): Promise<void> => {
  const zoom = Math.max(1, Math.floor(960 / Math.max(image.width, image.height)))
  return writeFile(join(folder, 'base-big.png'), encodePng(onGrey(resize(image, image.width * zoom, image.height * zoom, true))))
}
const whole = ({ width, height }: Rgba) => ({ left: 0, top: 0, right: width - 1, bottom: height - 1 })
const bullets = (lines: readonly string[]): string => lines.map((line) => `- ${line}`).join('\n')

async function readRead(folder: string, size: Rgba, rest?: FaceValues): Promise<{ values: FaceValues } | { stop: string } | { wrong: string }> {
  const file = join(folder, 'values.json')
  if (!await exists(file)) return { wrong: 'values.json이 없음' }
  try {
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!rest && raw && typeof raw === 'object' && 'stop' in raw && typeof raw.stop === 'string') return { stop: raw.stop.trim().slice(0, 40) || '알 수 없음' }
    const values = parseValues(raw, size, rest)
    // An expression is read with the head and shoulders where 평온 has them.
    return { values: rest ? keepInside({ ...values, head: rest.head, shoulder: rest.shoulder, jaw: rest.jaw }, size) : { ...values, blush: 1, puff: [0, 0], head: [0, 0, 0], shoulder: 0 } }
  } catch (error) {
    return { wrong: error instanceof Error ? error.message : String(error) }
  }
}

export async function prepareFaceCli(prepared: PreparedStageRun, workDir: string) {
  const job = jobOf(prepared), { asset, resourceRoot, worker } = prepared
  const folder = resolve(workDir), words = await readWords(resourceRoot, 'face.md')
  const book = await readBook(asset), calm = await calmOf(asset, job.type === 'rest' ? null : book.source)
  if (!calm) throw new Error('손질을 먼저 확정해 주세요')
  const { picture } = calm, size = { width: String(picture.width), height: String(picture.height), last: String(picture.width - 1) }
  const work: FaceWork = { calm }
  works.set(prepared, work)
  await mkdir(join(folder, 'out'), { recursive: true })
  await writeFile(join(folder, 'base.png'), encodePng(picture))
  await writeBig(folder, picture)
  const command = lookCommand({ resourceRoot, pythonPath: prepared.pythonPath ?? 'python3' }, folder, 'face_look', worker)
  const look = command.map((word) => `"${word}"`).join(' ')
  const images = worker.type === 'cli' && worker.choice.tool === 'codex' ? [join(folder, 'base-big.png')] : undefined
  const direct = { direct: true as const, write: true, command, images }
  const readJob = { mode: 'read', size: [picture.width, picture.height] }
  const save = async (prompt: string, name = 'prompt.txt'): Promise<string> => {
    await writeFile(join(folder, name), prompt)
    return prompt
  }
  if (job.type === 'rest') {
    await writeFile(join(folder, 'base.txt'), asLetters(picture, whole(picture)))
    await writeJsonAtomic(join(folder, 'job.json'), readJob)
    return {
      ...direct, prompt: await save(fill(words['얼굴 자리'], { ...size, look, keys: words['값의 열쇠'] })),
      async followUp() {
        const read = await readRead(folder, picture)
        return 'wrong' in read ? fill(words['고쳐 읽기'], { wrong: bullets([read.wrong]) }) : null
      }
    }
  }
  const expression = expressionOf(book, job.id), rest = book.rest!.values
  const { name } = expression, request = expression.request.trim().replace(/[.。]?$/, '.')
  if (job.type === 'concept') {
    const reason = job.reason?.trim()
    return {
      prompt: await save(fill(words['시안 그리기'], { name, request, reason: reason ? ` 이번에는 이렇게 고칩니다: ${reason}` : '', ears: rest.ears.length ? `${words['시안의 귀']}\n` : '',
        out: join(folder, 'out', 'candidate-1.png') })),
      images: [join(folder, 'base-big.png')], write: true, draws: 1, design: true as const
    }
  }
  /** Writes what the pictures are painted from, and the request that goes with it. */
  const paint = async (painted: Painted, what: string, { start, concept, peak }: { start: boolean; concept?: boolean; peak?: { image: Rgba; values: FaceValues } }): Promise<string> => {
    work.painted = painted
    const { paintings, palette, more } = painted, { width, height } = picture
    const cells = [...new Set(paintings.flatMap(({ area }) => [...area.entries()].flatMap(([i, on]) => on ? [i] : [])))]
    if (!cells.length) throw new Error('다시 그릴 곳이 없습니다')
    const xs = cells.map((i) => i % width), ys = cells.map((i) => Math.floor(i / width))
    const low = (list: number[]): number => Math.max(0, list.reduce((a, b) => Math.min(a, b)) - 4), high = (list: number[], end: number): number => Math.min(end - 1, list.reduce((a, b) => Math.max(a, b)) + 4)
    const box = { left: low(xs), top: low(ys), right: high(xs, width), bottom: high(ys, height) }
    for (const { id, start: over, area } of paintings) {
      await writeFile(join(folder, `start-${id}.png`), encodePng(over))
      await writeFile(join(folder, `area-${id}.png`), encodePng(areaPicture(area, picture)))
    }
    if (faceColors([picture]).length > 52) throw new Error('색이 52개를 넘어 칸을 글자로 적을 수 없습니다')
    await writeFile(join(folder, 'base.txt'), asLetters(picture, box))
    if (peak) {
      await writeFile(join(folder, 'peak.png'), encodePng(peak.image))
      await writeFile(join(folder, 'peak.txt'), asLetters(peak.image, box))
    }
    await writeJsonAtomic(join(folder, 'palette.json'), palette)
    await writeJsonAtomic(join(folder, 'model.json'), { rest, ...(peak && { peak: peak.values }), cuts: Object.fromEntries(paintings.map(({ id, values }) => [id, values])) })
    await writeJsonAtomic(join(folder, 'job.json'), { mode: 'draw', size: [width, height], box: [box.left, box.top, box.right + 1, box.bottom + 1], more, cuts: paintings.map(({ id }) => id) })
    const eared = rest.ears.length > 0
    return save(`${fill(words[start ? '처음부터 그리기' : '이어서 그리기'], { what })}\n\n${fill(words['그리는 법'], {
      ...size, name, request, look, cuts: bullets(paintings.map(({ id }) => `${id}: start-${id}.png 위에 그려 out/${id}.png로`)),
      given: [concept && words['시안'], peak && words['정점']].filter(Boolean).map((line) => `${line}\n`).join(''),
      colors: more ? fill(words['새 색'], { more: String(more) }) : words['정한 색'], rowPeak: peak ? ', 정점' : '',
      brow: eared ? '눈썹이나 눈 위 털의 경계' : '눈썹', earLine: eared ? ', 보라가 귀의 윤곽' : '', conceptRule: concept ? `${words['시안 따르기']} ` : '',
      browRule: eared ? `${words['눈썹']} ${words['털 눈썹']}` : words['눈썹'], earRule: eared ? `${words['귀']}\n` : ''
    })}`, 'paint.txt')
  }
  const followUp = async (): Promise<string | null> => {
    const wrong = (await measurePaintings(folder, work.painted!)).flatMap(({ id, problems }) => problems.map((text) => `out/${id}.png: ${text}`))
    return wrong.length ? fill(words['고쳐 그리기'], { wrong: bullets(wrong) }) : null
  }
  const giveConcept = async (): Promise<boolean> => {
    const picked = expression.concepts.find(({ id }) => id === expression.concept)
    if (picked) await writeFile(join(folder, 'concept.png'), await readPicture(asset, picked.file))
    return !!picked
  }
  const used = await usedColors(asset, picture, book)
  if (job.type === 'peak') {
    await giveConcept()
    await writeFile(join(folder, 'base.txt'), asLetters(picture, whole(picture)))
    await writeJsonAtomic(join(folder, 'rest.json'), rest)
    await writeJsonAtomic(join(folder, 'job.json'), readJob)
    let mended = false
    return {
      ...direct, prompt: await save(fill(words['표정 읽기'], { ...size, name, request, look, keys: words['값의 열쇠'], puff: String(MOST_PUFF), ears: rest.ears.length ? `${words['표정의 귀']}\n` : '' })),
      /** The lines are read first; then the same conversation paints to them. */
      async next() {
        if (work.painted) return null
        const read = await readRead(folder, picture, rest)
        if (!('values' in read)) {
          const wrong = 'wrong' in read ? read.wrong : '평온에서 멈출 수 없음'
          if (mended) throw new Error(`시안에서 읽은 값을 쓸 수 없습니다. ${wrong}`)
          mended = true
          return fill(words['고쳐 읽기'], { wrong: bullets([wrong]) })
        }
        // Peaks drawn meanwhile lend their colours to this one.
        const now = await readBook(asset), palette = await usedColors(asset, picture, now, job.id)
        return paint({ paintings: [paintPeak(picture, rest, read.values)], palette, more: moreColors(now, palette.length, job.id) },
          fill(words['정점 그리기'], { name }), { start: false, concept: true })
      },
      followUp
    }
  }
  const { peak, motion } = expression
  const peakNow = peak && { image: await openPicture(asset, peak.file), values: peak.values }
  if (!peakNow) throw new Error('정점을 먼저 그려 주세요')
  if (job.type === 'cuts') {
    const from = { image: picture, values: rest }
    const paintings = waitingCuts(motion!, job.cuts).map((id) => paintCut(id, motion!.values[id], from, peakNow))
    const times = new Map(motion!.cuts.flatMap((cut, i) => cut.same ? [] : [[cut.id, `${i + 1}번째 컷, ${cut.ms}ms`]]))
    const what = `${fill(words['사이 컷 그리기'], { name, count: String(paintings.length) })} 재생 순서: ${paintings.map(({ id }) => `${id}는 ${times.get(id) ?? ''}`).join(' · ')}${rest.ears.length ? `\n${words['귀 잇기']}` : ''}`
    return { ...direct, prompt: await paint({ paintings, palette: faceColors([picture, peakNow.image]), more: 0 }, what, { start: true, peak: peakNow }), followUp }
  }
  if (job.type === 'redraw') {
    const { parts, ...painting } = paintChange(peakNow.image, peakNow.values, peak!.edited!)
    const what = fill(words['부위 고치기'], { name, parts: parts.map((part) => FACE_PART_LABELS[part]).join(', ') })
    return { ...direct, prompt: await paint({ paintings: [painting], palette: used, more: 0 }, what, { start: true, concept: await giveConcept() }), followUp }
  }
  const drawn: DrawnFace = job.cut ? motion!.drawn[job.cut] : peak!
  const image = await openPicture(asset, drawn.file)
  const what = fill(words['말로 고치기'], { name, x: String(Math.round(job.at[0])), y: String(Math.round(job.at[1])), text: job.text.trim() })
  const painting = { id: job.cut ?? 'peak', start: image, area: spotArea(image, drawn.values, job.at), values: drawn.values }
  return { ...direct, prompt: await paint({ paintings: [painting], palette: used, more: 0 }, what, { start: true, concept: await giveConcept(), ...(job.cut && { peak: peakNow }) }), followUp }
}

// ── 결과 받기 ───────────────────────────────────────────────

async function measurePaintings(folder: string, { paintings, palette, more }: Painted): Promise<{ id: string; image: Rgba | null; problems: string[] }[]> {
  return Promise.all(paintings.map(async ({ id, start, area }) => {
    const path = join(folder, 'out', `${id}.png`)
    if (!await exists(path)) return { id, image: null, problems: ['그림이 없음'] }
    const image = decodePng(await readFile(path))
    if (image.width !== start.width || image.height !== start.height) return { id, image: null, problems: [`크기 ${image.width}×${image.height}(${start.width}×${start.height}이어야 함)`] }
    return { id, image, problems: faceProblems(image, start, area, palette, more) }
  }))
}

/** Keeps what the run made. A picture the checks stop is kept too, with why: the person sees it and it cannot be confirmed. */
export async function completeFaceRun(prepared: PreparedStageRun, workDir: string, runId: string, guard: () => void, note?: (text: string) => void): Promise<void> {
  const job = jobOf(prepared), work = works.get(prepared), { asset } = prepared, folder = resolve(workDir)
  if (!work) throw new Error('앱이 다시 켜져 이 실행의 결과를 받을 수 없습니다. 다시 요청해 주세요')
  if (job.type === 'rest') {
    const read = await readRead(folder, work.calm.picture)
    if ('wrong' in read) throw new Error(`얼굴 자리를 읽지 못했습니다. ${read.wrong}`)
    guard()
    await changeBook(asset, (book) => {
      const changed = !!book.source && book.source.hash !== work.calm.ref.hash
      book.source = work.calm.ref
      book.why = 'stop' in read ? `${read.stop} 때문에 아직 표정을 만들 수 없습니다` : null
      book.rest = 'stop' in read ? null : { values: read.values, confirmed: false }
      // Pictures of another 손질 do not fit this one. The 시안 stay.
      if (changed) for (const one of book.expressions) Object.assign(one, { peak: null, motion: null })
    })
    return
  }
  if (job.type === 'concept') {
    const path = join(folder, 'out', 'candidate-1.png')
    if (!await exists(path)) throw new Error('AI가 시안을 남기지 않았습니다. 다시 요청해 주세요')
    const file = await putPicture(asset, decodePng(await readFile(path)))
    guard()
    await changeBook(asset, (book) => {
      const one = expressionOf(book, job.id)
      one.concepts.push({ id: runId, file })
      one.concept = runId
    })
    return
  }
  const measured = await measurePaintings(folder, work.painted!)
  const kept = measured.flatMap(({ id, image, problems }) => image ? [{ id, image, problems }] : [])
  if (!kept.length) throw new Error(`그림을 받지 못했습니다. ${measured.map(({ id, problems }) => `${id}: ${problems.join(', ')}`).join(' · ')}`)
  const drawn = await Promise.all(kept.map(async ({ id, image, problems }) =>
    ({ id, picture: { file: await putPicture(asset, image), values: work.painted!.paintings.find((one) => one.id === id)!.values, wrong: problems } })))
  for (const { id, problems } of measured) if (problems.length) note?.(`${id} · ${problems.join(' / ')}`)
  guard()
  await changeBook(asset, (book) => {
    const one = expressionOf(book, job.id)
    for (const { id, picture } of drawn) {
      if (id !== 'peak') {
        if (one.motion) one.motion.drawn[id] = picture
        continue
      }
      const edited = job.type === 'peak' ? undefined : one.peak?.edited
      one.peak = { ...picture, confirmed: false, ...(edited && !sameLines(edited, picture.values) && { edited }) }
    }
  })
}

/** Makes the cuts that are 평온 or the peak moved whole. */
export async function makeMovedCuts(asset: PreparedStageRun['asset'], motion: NonNullable<BookExpression['motion']>, rest: { image: Rgba; values: FaceValues }, peak: { image: Rgba; values: FaceValues }): Promise<void> {
  for (const id of Object.keys(motion.values)) {
    if (id === motion.cuts[0].id || id === motion.peak) continue
    const image = movedCut(motion.values[id], rest, peak)
    if (image) motion.drawn[id] = { file: await putPicture(asset, image), values: motion.values[id], wrong: [] }
  }
}
