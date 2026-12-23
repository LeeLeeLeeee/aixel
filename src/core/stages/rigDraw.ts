/** W166: the cells of a part that other parts hide, painted on the character's own grid. Only those cells are taken. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'
import { opaqueBox } from '../../shared/mannequinHandles'
import { partLabel } from '../../shared/partNames'
import type { PixelDocument } from '../methods/pixel/document'
import { resize } from '../methods/paint/runPixels'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../png'
import { asLetters, onGrey } from './directDraw'
import { body } from './pictures'
import { assertRigRunGuides, coveredCells, redrawRigPicture, setupPart, shapeImage } from './rigRedraw'
import { assertStageInputs, type PreparedStageRun } from './runs'
import { measureStills, prepareStills, stillZoom, type Still, type StillJob } from './stillDraw'

/** The cells to paint, in the picture shown to the AI: `must` was a cell of the part, `may` was not. */
const FILL = { must: '#ff5fd7', may: '#5fd7ff' }

async function partsJob({ asset, baseDocument, task, ctx }: PreparedStageRun) {
  if (!baseDocument || task.kind !== 'stage' || !task.rig) throw new Error('가려진 곳을 그릴 부위 작업본이 없습니다')
  const { job, parts: ids } = task.rig
  const filled = job === 'draw-hidden'
  const names = bodyPartNames(stageBody(asset.meta))
  const zoom = stillZoom(baseDocument)
  const parts = await Promise.all(ids.map(async (id) => {
    const part = setupPart(baseDocument, id)
    const shown = blankImage(baseDocument.width, baseDocument.height)
    paste(shown, await shapeImage(asset, part), part.place.x, part.place.y)
    const guide: Rgba = structuredClone(shown)
    const fill = new Map<string, keyof typeof FILL>()
    for (const cell of await coveredCells(asset, baseDocument, part, ctx.id)) {
      const [x, y] = [part.place.x + cell.x, part.place.y + cell.y]
      const kind = pixelAt(shown, x, y) ? 'must' : 'may'
      if (filled && kind === 'may') continue
      fill.set(`${x},${y}`, kind)
      setPixel(shown, x, y, null)
      setPixel(guide, x, y, FILL[kind])
    }
    const name = partLabel(id, names)
    if (!fill.size) throw new Error(`${name}에는 채울 가려진 칸이 없습니다`)
    return { id, name, shown, fill, limit: opaqueBox(guide)!, guide: onGrey(resize(guide, guide.width * zoom, guide.height * zoom, true)) }
  }))
  const still = ({ id, name, shown, fill, limit, guide }: (typeof parts)[number]): Still => ({
    id, name, limit, guide, floats: true,
    check(image) {
      let changed = 0, empty = 0
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const kind = fill.get(`${x},${y}`), cell = pixelAt(image, x, y)
        if (!kind && cell !== pixelAt(shown, x, y)) changed++
        if (kind === 'must' && !cell) empty++
      }
      return [...(changed ? [`채울 칸이 아닌데 바뀐 칸 ${changed}개`] : []), ...(empty ? [`채우지 않은 칸 ${empty}개`] : [])]
    }
  })
  return { parts, filled, job: { base: await body(asset, baseDocument), palette: baseDocument.palette, zoom, stills: parts.map(still) } satisfies StillJob }
}

export async function prepareRigDraw(prepared: PreparedStageRun, dir: string) {
  await assertRigRunGuides(prepared)
  const { parts, job } = await partsJob(prepared)
  await mkdir(join(dir, 'out'), { recursive: true })
  const given = await Promise.all(parts.map(async ({ name, shown, fill, limit }, i) => {
    const file = `part-${i + 1}`
    await writeFile(join(dir, `${file}.png`), encodePng(shown))
    await writeFile(join(dir, `${file}.txt`), asLetters(shown, limit, (x, y) => ({ must: '#', may: '+' })[fill.get(`${x},${y}`)!]))
    const may = [...fill.values()].includes('may')
    return `${file}.png: ${name}에서 보이는 칸만 남긴 것입니다. ${file}.txt는 그것을 칸마다 글자로 적은 것이고 #이 채울 칸입니다.${
      may ? ' +는 부위가 거기까지 뻗을 때만 채우는 칸입니다.' : ''} pose-${i + 1}.png는 ${job.zoom}배로 확대한 것이고 분홍이 #${may ? ', 하늘색이 +' : ''}입니다.`
  }))
  return prepareStills(dir, job, prepared, {
    request: `「${prepared.asset.meta.name}」을 부위로 나눈 그림에서, 앞에 놓인 부위에 가려진 칸을 채웁니다.`,
    base: '부위를 모두 합친 캐릭터', rules: ['부위'], given,
    compare: '채우지 않은 칸, 바뀐 칸, 보이는 곳에서 끊긴 무늬와 명암, 앞 부위가 있던 자리에 남은 선'
  })
}

export async function completeRigDraw(prepared: PreparedStageRun, dir: string, guard: () => void, note?: (message: string) => void): Promise<PixelDocument> {
  guard()
  await assertStageInputs(prepared)
  await assertRigRunGuides(prepared)
  const { parts, filled, job } = await partsJob(prepared)
  let document = prepared.baseDocument!
  const rejected: string[] = []
  for (const [i, { png, wrong }] of (await measureStills(dir, job, prepared)).entries()) {
    guard()
    const { id, name } = parts[i]
    if (!png) {
      rejected.push(`${name} 제외. ${wrong.join(', ')}`)
      note?.(rejected.at(-1)!)
      continue
    }
    if (wrong.length) note?.(`${name} · ${wrong.join(' / ')}. 채울 칸만 받았습니다.`)
    document = await redrawRigPicture(prepared.asset, document, id, decodePng(png), prepared.ctx.id, filled)
  }
  if (rejected.length === parts.length) throw new Error(rejected.join(' '))
  await assertRigRunGuides(prepared)
  guard()
  return document
}
