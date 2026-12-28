/** W209: one part of the set painted by the AI on its own 1× grid, as a first picture from words is (`stillDraw.ts`). */
import { z } from 'zod'
import {
  basicUiParts, changedParts, fillPlace, packPicture, pictureName, pictureOf, sliceOf, UI_LETTERS, UI_METHOD, UI_PARTS, UI_PART_LABELS, UI_PART_PICTURES,
  edgesFit, unpackPicture, withPicture, withSlice,
  type UiChange, type UiDocument, type UiEdges, type UiPart, type UiParts, type UiPicture, type UiPictureKey, type UiRunDetail
} from '../../../shared/ui'
import { aiDraftStageId } from '../../aiDraft'
import { author, save } from '../../ai/toolBase'
import { methodDraftTarget } from '../../ai/methodAccess'
import type { AssetHandle } from '../../asset'
import { canonicalJson } from '../../hash'
import type { MethodRunComparisonContext, MethodRuns } from '../../method'
import { readAssetPalette } from '../../palette'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../png'
import { documentHash, StageStore } from '../../stage'
import { drawsWithCode } from '../../stages/drawCode'
import { pngUrl } from '../../stages/pictures'
import { prepareStills, readStills, stillZoom, writeLook, type Still, type StillJob } from '../../stages/stillDraw'
import { resize } from '../paint/runPixels'
import { partsBefore, uiEdit } from './change'
import { cellsImage, uiPreview } from './picture'

const payload = z.object({ kind: z.literal('ui-draw'), part: z.enum(UI_PARTS), request: z.string().trim().min(1).max(300) }).strict()
type Scope = z.infer<typeof payload>

/** Colours one picture takes when the asset has no palette. */
const OWN_COLORS = 16
const RULES: Readonly<Record<UiPart, string>> = { window: 'UI 창', dialog: 'UI 대화 상자', bar: 'UI 막대', button: 'UI 단추', bubble: 'UI 말풍선', pointer: 'UI 고른 단추 표시' }

/** The part drawn on: the one in the set, or the built-in one's sizes when the set has none. */
const sizedParts = (parts: UiParts, part: UiPart): UiParts => parts[part] ? parts : { ...parts, [part]: basicUiParts(null)[part] }

/** Where a picture goes on the part's board: a bar's fill lies inside its frame, the rest take the board whole. */
function placeOf(parts: UiParts, key: UiPictureKey) {
  const board = pictureOf(parts, key === 'bar-fill' ? 'bar-frame' : key)!
  return key === 'bar-fill' ? fillPlace(parts.bar!.inset, board.width, board.height) : { x: 0, y: 0, width: board.width, height: board.height }
}

/** The corners that keep their shape, dark on the place of the picture. */
function guide(board: { width: number; height: number }, { x, y, width, height }: ReturnType<typeof placeOf>, [left, top, right, bottom]: UiEdges, zoom: number): Rgba {
  const image = blankImage(board.width, board.height)
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const corner = (column < left || column >= width - right) && (row < top || row >= height - bottom)
    setPixel(image, x + column, y + row, corner ? '#4a5a78' : '#9fb0cc')
  }
  return resize(image, board.width * zoom, board.height * zoom, true)
}

function sidesProblem(image: Rgba, { x, y, width, height }: ReturnType<typeof placeOf>, key: UiPictureKey): string[] {
  if (key === 'pointer' || key === 'bubble-tail') return []
  const some = (cells: [number, number][]): boolean => cells.some(([cx, cy]) => pixelAt(image, cx, cy))
  const column = (at: number): [number, number][] => Array.from({ length: height }, (_, i) => [at, y + i])
  const row = (at: number): [number, number][] => Array.from({ length: width }, (_, i) => [x + i, at])
  // A pressed button sits lower: its top rows are empty.
  const sides = [['왼쪽', column(x)], ['오른쪽', column(x + width - 1)], ['아래', row(y + height - 1)], ...(key === 'button-pressed' ? [] : [['위', row(y)] as const])] as const
  const open = sides.filter(([, cells]) => !some([...cells])).map(([side]) => side)
  return open.length ? [`자리의 ${open.join(', ')} 끝 줄이 비어 있음(자리를 끝까지 채워야 함)`] : []
}

const cornerWords = ([left, top, right, bottom]: UiEdges): string => `왼쪽 ${left}칸, 위 ${top}줄, 오른쪽 ${right}칸, 아래 ${bottom}줄`

async function jobOf(parts: UiParts, part: UiPart, asset: AssetHandle): Promise<StillJob> {
  const first = pictureOf(parts, UI_PART_PICTURES[part][0])!
  const tail = part === 'bubble' ? parts.bubble?.tail : null
  const width = Math.max(first.width, tail?.width ?? 0)
  const height = Math.max(first.height, tail?.height ?? 0)
  const palette = (await readAssetPalette(asset))?.colors ?? null
  const zoom = stillZoom({ width, height })
  return {
    base: blankImage(width, height), palette, maxColors: Math.min(palette?.length ?? OWN_COLORS, UI_LETTERS.length), zoom,
    stills: UI_PART_PICTURES[part].map((key): Still => {
      const place = placeOf(parts, key)
      return {
        id: key, name: pictureName(key), floats: true,
        limit: { left: place.x, top: place.y, right: place.x + place.width - 1, bottom: place.y + place.height - 1 },
        guide: guide({ width, height }, place, fitted(sliceOf(parts, key)!, place), zoom),
        check: (image) => sidesProblem(image, place, key)
      }
    })
  }
}

/** A slice kept on a picture of another size; edges that no longer leave a pixel between them are drawn in. */
function fitted(slice: UiEdges, size: { width: number; height: number }): UiEdges {
  if (edgesFit(slice, size)) return slice
  const [left, top] = [Math.min(slice[0], Math.floor((size.width - 1) / 2)), Math.min(slice[1], Math.floor((size.height - 1) / 2))]
  return [left, top, Math.min(slice[2], size.width - 1 - left), Math.min(slice[3], size.height - 1 - top)]
}

function pictureIn(image: Rgba, place: ReturnType<typeof placeOf>): UiPicture {
  const cells = Array.from({ length: place.width * place.height }, (_, i) =>
    pixelAt(image, place.x + i % place.width, place.y + Math.floor(i / place.width))?.toLowerCase() ?? null)
  return packPicture({ width: place.width, height: place.height, cells })
}

function onlyPart(scope: Scope, base: UiDocument, ai: UiDocument): UiChange {
  const value = ai.parts[scope.part]
  if (!value) throw new Error('AI가 그린 부분을 찾을 수 없습니다. 다시 요청해 주세요.')
  if (UI_PARTS.some((part) => part !== scope.part && canonicalJson(base.parts[part] ?? null) !== canonicalJson(ai.parts[part] ?? null))) {
    throw new Error('AI 그림이 요청하지 않은 부분을 바꿨습니다.')
  }
  return { [scope.part]: value }
}

const detailOf = (base: UiDocument, ai: UiDocument, mine: UiDocument, ctx: MethodRunComparisonContext): UiRunDetail => {
  const scope = payload.parse(ctx.scope)
  onlyPart(scope, base, ai)
  const { part } = scope
  return { part, value: ai.parts[part]!, changedSince: canonicalJson(base.parts[part] ?? null) !== canonicalJson(mine.parts[part] ?? null) }
}

export const uiRuns: MethodRuns<UiDocument> = {
  async prepare(task, doc, ctx) {
    const parsed = payload.safeParse(task.payload)
    if (!parsed.success) throw new Error('그릴 부분과 요청 글(300자까지)을 확인해 주세요.')
    if (!doc) throw new Error('그림을 넣을 작업본이 없습니다.')
    if (!drawsWithCode(ctx.run.worker)) throw new Error('UI 그림은 Codex나 Claude가 그릴 수 있습니다.')
    return { scope: parsed.data, permission: 'edit', direct: true, prompt: '' }
  },
  tools: () => [],
  async direct(ctx) {
    const { part, request } = payload.parse(ctx.scope)
    const { asset } = ctx.stage!
    const { document } = await new StageStore<UiDocument>(asset, aiDraftStageId(ctx.stage!.id, ctx.run.runId)).readDraft()
    const parts = sizedParts(document.parts, part)
    const job = await jobOf(parts, part, asset)
    const { width, height } = job.base
    const given: string[] = [job.palette ? 'palette.json: 쓸 수 있는 색 전부입니다. 다른 색은 쓰지 않습니다.' : `색: 직접 고릅니다. 그림마다 ${OWN_COLORS}색까지 씁니다.`]
    const now = document.parts[part] && UI_PART_PICTURES[part].filter((key) => pictureOf(parts, key)!.colors.length)
    if (now?.length) {
      const strip = blankImage((width + 2) * now.length - 2, height)
      now.forEach((key, i) => {
        const place = placeOf(parts, key)
        paste(strip, cellsImage(unpackPicture(pictureOf(parts, key)!)), i * (width + 2) + place.x, place.y)
      })
      await writeLook(ctx.directory, 'now.png', strip, job.zoom)
      given.push(`now.png: 지금 있는 ${UI_PART_LABELS[part]} 그림(${now.map(pictureName).join(', ')})입니다. 요청이 고쳐 달라는 말이면 이 모양에서 고치고, 새로 그려 달라는 말이면 보기만 합니다.`)
    }
    const { [part]: _, ...others } = document.parts
    const set = uiPreview(others)
    if (set) {
      await writeLook(ctx.directory, 'set.png', set, 4)
      given.push('set.png: 같은 한 벌의 다른 그림입니다. 요청에 다른 말이 없으면 재질, 외곽선, 빛의 방향을 여기에 맞춥니다.')
    }
    for (const key of UI_PART_PICTURES[part]) {
      if (key === 'pointer') continue
      if (key === 'bubble-tail') {
        given.push(`꼬리의 위 ${parts.bubble!.slice[3]}줄이 몸통의 아래 테두리에 겹칩니다.`)
        continue
      }
      given.push(`${pictureName(key)}의 모서리: ${cornerWords(fitted(sliceOf(parts, key)!, placeOf(parts, key)))}. view 그림의 왼쪽에 짙게 보이는 네 곳입니다.`)
    }
    return prepareStills(ctx.directory, job, { ...ctx, worker: ctx.run.worker }, {
      words: 'UI 그림', rules: [RULES[part]], request: `그릴 것 · 「${asset.meta.name}」의 ${UI_PART_LABELS[part]}\n\n${request}`, given,
      compare: '되풀이하면 끊기는 변, 모서리와 이어지지 않는 변, 글자가 묻힐 만큼 어수선한 가운데, 네 모서리의 빛 방향이 다른 곳, 뜻 없는 한 칸'
    })
  },
  async complete(ctx) {
    const { part, request } = payload.parse(ctx.scope)
    const { stage, asset } = await methodDraftTarget<UiDocument>(ctx.tool, UI_METHOD)
    const draft = await stage.readDraft()
    const parts = sizedParts(draft.document.parts, part)
    const warnings: string[] = []
    const pngs = await readStills(ctx.directory, await jobOf(parts, part, asset), ctx, (text) => warnings.push(text))
    const drawn = UI_PART_PICTURES[part].reduce((now, key, i) => {
      const place = placeOf(parts, key)
      return withSlice(withPicture(now, key, pictureIn(decodePng(pngs[i]), place)), key, fitted(sliceOf(parts, key)!, place))
    }, parts)
    const after: UiChange = { [part]: drawn[part] }
    await ctx.beforePublish()
    await save(ctx.tool, () => stage.saveEdit({
      author: author(ctx.tool.key), reason: request, baseHash: documentHash(draft.document),
      changes: [uiEdit(partsBefore(draft.document.parts, after), after)]
    }))
    return { message: warnings.join('\n') || undefined }
  },
  async compare(base, ai, mine, ctx) {
    const detail = detailOf(base, ai, mine, ctx)
    const picture = (parts: UiParts): string | null => {
      const image = uiPreview(parts)
      return image && pngUrl(encodePng(image))
    }
    return { summary: { beforePreview: picture(mine.parts), afterPreview: picture(changedParts(mine.parts, { [detail.part]: detail.value })) }, detail }
  },
  async take(base, ai, mine, _detail, ctx) {
    if (ctx.blockedWhy) throw new Error(ctx.blockedWhy)
    const after = onlyPart(payload.parse(ctx.scope), base, ai)
    return [uiEdit(partsBefore(mine.parts, after), after)]
  }
}
