/**
 * W174: 06 자세 「AI로 새로 그리기」. The AI paints each weapon pose on the item's own grid beside the confirmed icon. The app
 * says where the grip and the far end go, checks that they are there, and marks them as the pose's two points.
 */
import { posesTooBig, WEAPON_POSE_ANGLES, WEAPON_POSE_LABELS, type WeaponPose } from '../../shared/kinds'
import type { CellPoint } from '../../shared/stages'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, setPixel, type Rgba } from '../png'
import type { PreparedStageRun } from '../stages/runs'
import { insideCanvas, prepareStills, readStills, stillZoom, writeLook, type StillJob } from '../stages/stillDraw'
import { itemGrip, itemTip, opaque } from './rotateItem'
import { framePng } from './run'

const near = (a: CellPoint, b: CellPoint): number => Math.hypot(a.x - b.x, a.y - b.y)

interface PosePlace { grip: CellPoint; tip: CellPoint; length: number }

/** The painted cell closest to where the far end belongs. */
function endNear(image: Rgba, { grip, tip }: PosePlace): CellPoint | null {
  let best: CellPoint | null = null
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    if (!opaque(image, x, y) || (x === grip.x && y === grip.y)) continue
    if (!best || near({ x, y }, tip) < near(best, tip)) best = { x, y }
  }
  return best
}

/** How far the end may be off: the pose check allows 2 cells and 10 degrees, and a short item turns 10 degrees in fewer cells. */
const endOff = (length: number): number => Math.min(2, length * 0.15)

function poseProblems(image: Rgba, place: PosePlace): string[] {
  const { grip, tip, length } = place
  let far = 0
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (opaque(image, x, y)) far = Math.max(far, near({ x, y }, grip))
  const end = endNear(image, place)
  return [
    ...(opaque(image, grip.x, grip.y) ? [] : [`잡는 점 (${grip.x}, ${grip.y})이 비어 있음`]),
    ...(end && near(end, tip) <= endOff(length) ? [] : [`끝이 (${tip.x}, ${tip.y})에 닿지 않음${end ? ` · 가장 가까운 칸 (${end.x}, ${end.y})` : ''}`]),
    ...(far > length + 2 ? [`잡는 점에서 가장 먼 칸까지 ${far.toFixed(1)}칸(아이콘은 ${length.toFixed(1)}칸)`] : [])
  ]
}

/** The icon turned about its grip and centred: where its cells, grip and far end come, for the guide only. */
function posePlace(icon: Rgba, grip: CellPoint, tip: CellPoint, pose: WeaponPose) {
  const turn = -WEAPON_POSE_ANGLES[pose] * Math.PI / 180 - Math.atan2(tip.y - grip.y, tip.x - grip.x)
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
  const turned = ({ x, y }: CellPoint) => ({ x: (x - grip.x) * cos - (y - grip.y) * sin, y: (x - grip.x) * sin + (y - grip.y) * cos })
  const cells: CellPoint[] = []
  for (let y = 0; y < icon.height; y++) for (let x = 0; x < icon.width; x++) if (opaque(icon, x, y)) cells.push(turned({ x, y }))
  const [left, right, top, bottom] = [Math.min(...cells.map(({ x }) => x)), Math.max(...cells.map(({ x }) => x)), Math.min(...cells.map(({ y }) => y)), Math.max(...cells.map(({ y }) => y))]
  const span = Math.round(Math.max(right - left, bottom - top)) + 1
  if (span > icon.width) throw new Error(posesTooBig(icon.width, span))
  const at = { x: Math.round((icon.width - 1 - left - right) / 2), y: Math.round((icon.height - 1 - top - bottom) / 2) }
  const end = turned(tip)
  const inside = (value: number, size: number): number => Math.max(0, Math.min(size - 1, Math.round(value)))
  const place: PosePlace = { grip: at, tip: { x: inside(at.x + end.x, icon.width), y: inside(at.y + end.y, icon.height) }, length: near(grip, tip) }
  const box = {
    left: inside(at.x + left, icon.width), right: inside(at.x + right, icon.width),
    top: inside(at.y + top, icon.height), bottom: inside(at.y + bottom, icon.height)
  }
  const shape = (x: number, y: number): boolean => {
    const [dx, dy] = [x - at.x, y - at.y]
    return opaque(icon, Math.round(grip.x + dx * cos + dy * sin), Math.round(grip.y - dx * sin + dy * cos))
  }
  return { place, box, shape }
}

/** The place the item takes in grey, the line from the grip (pink) to the far end (yellow), `zoom` times the grid. */
function poseGuide({ width, height }: Rgba, { grip, tip }: PosePlace, shape: (x: number, y: number) => boolean, zoom: number): Rgba {
  const guide = blankImage(width * zoom, height * zoom)
  const cell = (x: number, y: number, color: string): void => {
    for (let i = 0; i < zoom * zoom; i++) setPixel(guide, x * zoom + i % zoom, y * zoom + Math.floor(i / zoom), color)
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (shape(x, y)) cell(x, y, '#8f95a5')
  const steps = Math.max(Math.abs(tip.x - grip.x), Math.abs(tip.y - grip.y), 1)
  for (let i = 0; i <= steps; i++) cell(Math.round(grip.x + (tip.x - grip.x) * i / steps), Math.round(grip.y + (tip.y - grip.y) * i / steps), '#4ba3ff')
  cell(grip.x, grip.y, '#ff73bc')
  cell(tip.x, tip.y, '#ffe15e')
  return guide
}

async function posesJob({ asset }: PreparedStageRun, source: PixelDocument, poses: readonly WeaponPose[]): Promise<{ job: StillJob; places: PosePlace[] }> {
  const base = decodePng(await framePng(asset, source))
  const grip = itemGrip(base, source.finish?.kind === 'item' ? source.finish.grip : null)
  const tip = itemTip(base, grip)
  const zoom = stillZoom(base)
  const placed = poses.map((pose) => posePlace(base, grip, tip, pose))
  return {
    places: placed.map(({ place }) => place),
    job: { base, palette: source.palette, zoom, stills: placed.map(({ place, box, shape }, i) => ({
      id: poses[i], name: `${WEAPON_POSE_LABELS[poses[i]]} · 잡는 점 (${place.grip.x}, ${place.grip.y}), 끝 (${place.tip.x}, ${place.tip.y})`,
      limit: insideCanvas(base, Math.max(base.height - 2, box.bottom), box), floats: true,
      guide: poseGuide(base, place, shape, zoom), check: (image) => poseProblems(image, place)
    })) }
  }
}

/** `now`: the pictures the poses have, when they are drawn again. */
export async function preparePoseDrawing(prepared: PreparedStageRun, folder: string, source: PixelDocument, poses: readonly WeaponPose[], now: readonly Rgba[]) {
  const { job } = await posesJob(prepared, source, poses)
  for (const [i, image] of now.entries()) await writeLook(folder, `drawn-${i + 1}.png`, image, job.zoom)
  const { task } = prepared
  const reason = task.kind === 'redo' ? task.redo.reason?.trim() : null
  return prepareStills(folder, job, prepared, {
    request: [prepared.prompt, reason ? `다시 요청한 내용을 반영합니다. ${reason}` : ''].filter(Boolean).join('\n\n'),
    base: '확정한 아이템 아이콘', rules: ['무기 자세'], compare: '길이와 굵기, 잡는 점과 끝의 자리, 빠진 부분, 달라진 색, 끊기거나 울퉁불퉁한 선',
    given: [
      'pose-N.png: N번 그림의 자리 안내입니다. 분홍 칸이 잡는 점, 노랑 칸이 끝, 파랑이 둘 사이의 방향이고 회색은 물건이 차지할 자리입니다. 자리만 따르고 표시는 그리지 않습니다.',
      ...(now.length ? ['drawn-N.png: N번 자세의 지금 그림입니다. 요청한 곳을 고쳐 새로 그립니다.'] : [])
    ]
  })
}

/** The drawn poses with their two points; a point that is not on the item is left for the person to mark. */
export async function readPoseDrawing(prepared: PreparedStageRun, folder: string, source: PixelDocument, poses: readonly WeaponPose[], note?: (text: string) => void):
Promise<{ png: Buffer; grip: CellPoint | null; tip: CellPoint | null }[]> {
  const { job, places } = await posesJob(prepared, source, poses)
  const pictures = await readStills(folder, job, prepared, note)
  return pictures.map((png, i) => {
    const image = decodePng(png)
    const fits = !poseProblems(image, places[i]).length
    return { png, grip: fits ? places[i].grip : null, tip: fits ? endNear(image, places[i]) : null }
  })
}
