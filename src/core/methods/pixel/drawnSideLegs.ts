import { Vector3 } from 'three'
import type { MannequinFit } from '../../../shared/mannequin'
import { opaqueBox } from '../../../shared/mannequinHandles'
import { cameraFor, toScreen, type PosedModel, type ScreenPoint } from '../../../shared/mannequinModel'
import type { Rgba } from '../../png'
import type { Point, RigSkeleton } from './document'

type Leg = { name: string; bones: [string, string]; hip: ScreenPoint; knee: Point; end: Point }
type Span = { y: number; left: number; right: number; x: number }

/** A row of paired legs can project to a single row of joints, even when the art shows both sides. */
function overlappingPairs(fit: MannequinFit, model: PosedModel): [Leg, Leg][] {
  const camera = cameraFor(fit.view)
  const { parts, chains, contacts, contactWays, sidePairs, slots } = model.template
  if (Math.abs(camera.d.x) <= 0.999 || contacts.length <= 4 || parts.length !== 2 * contacts.length + 1 ||
      Object.keys(chains).length !== contacts.length || Object.keys(slots).length) return []
  const root = parts.find(({ parent }) => parent === null)?.id
  const legs = new Map<string, Leg>()
  const joint = (id: string) => toScreen(fit, camera, new Vector3().setFromMatrixPosition(model.world.get(id)!))
  for (const [name, bones] of Object.entries(chains)) {
    const [upper, lower] = bones
    if (!contacts.includes(lower) || (contactWays && contactWays[lower] !== 'plant') ||
        parts.find(({ id }) => id === upper)?.parent !== root ||
        parts.find(({ id }) => id === lower)?.parent !== upper || legs.has(upper)) return []
    const tip = model.parts.find(({ id }) => id === lower)!.tip.clone().applyMatrix4(model.world.get(lower)!)
    legs.set(upper, { name, bones, hip: joint(upper), knee: joint(lower), end: toScreen(fit, camera, tip) })
  }
  const pairs: [Leg, Leg][] = []
  const close = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 2
  for (const { left, right } of sidePairs) {
    const a = legs.get(left)
    const b = legs.get(right)
    if (!a || !b) continue
    if (!close(a.hip, b.hip) || !close(a.knee, b.knee) || !close(a.end, b.end)) return []
    pairs.push(a.hip.depth > b.hip.depth ? [a, b] : [b, a])
    legs.delete(left)
    legs.delete(right)
  }
  return legs.size ? [] : pairs.sort(([a], [b]) => a.hip.x - b.hip.x)
}

function tracks(picture: Rgba, count: number): Span[][] {
  const box = opaqueBox(picture)
  if (!box) return []
  const height = box.bottom - box.top + 1
  let best: Span[][] = []
  let run: Span[][] = []
  for (let y = box.top + Math.floor(height / 4); y <= box.bottom; y++) {
    const spans: Span[] = []
    for (let x = box.left; x <= box.right; x++) {
      if (!picture.data[(y * picture.width + x) * 4 + 3]) continue
      const left = x
      while (x < box.right && picture.data[(y * picture.width + x + 1) * 4 + 3]) x++
      spans.push({ left, right: x, x: (left + x) / 2, y })
    }
    if (spans.length !== count) continue
    const last = run.at(-1)
    if (last && (y - last[0].y > 2 || spans.some((s, i) => s.left > last[i].right + 2 || s.right < last[i].left - 2))) {
      run = []
    }
    run.push(spans)
    if (run.length > best.length) best = run
  }
  if (best.length < Math.max(5, Math.ceil(height / 8)) || (best.at(-1)?.[0].y ?? 0) < box.bottom - height / 4) return []
  return Array.from({ length: count }, (_, i) => best.map((row) => row[i]))
}

/** Read the drawn way round the bend, and extend the track a few cells into its hip and toe. */
function fitTrack(track: Span[], groundY: number, width: number, left: number, right: number) {
  const first = track[0], last = track[track.length - 1]
  const radius = (s: Span) => Math.max(1, Math.round((s.right - s.left + 1) / 2))
  const at = (a: Point, b: Point, y: number): Point => ({
    x: Math.round(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)), y
  })
  const hip = at(first, track[4], Math.max(0, first.y - radius(first) - 1))
  hip.x = Math.max(0, Math.min(width - 1, hip.x))
  const end = at(last, track[track.length - 5], groundY - 2)
  end.x = Math.max(left, Math.min(right, end.x))
  const side = (p: Point) => (p.x - hip.x) * (end.y - hip.y) - (p.y - hip.y) * (end.x - hip.x)
  const interior = track.filter(({ y }) => y - hip.y > 4 && end.y - y > 4)
  const knee = interior.reduce((best, p) => Math.abs(side(p)) > Math.abs(side(best)) ? p : best, interior[0] ?? track[2])
  const bend: 1 | -1 = side(knee) < 0 ? -1 : 1
  return { hip, end, knee: { x: Math.round(knee.x), y: knee.y }, radius: radius(knee), bend }
}

export function bindDrawnSideLegs(fit: MannequinFit, model: PosedModel, picture: Rgba, skeleton: RigSkeleton): void {
  if (skeleton.body !== 'custom') return
  const pairs = overlappingPairs(fit, model)
  if (!pairs.length) return
  const lanes = tracks(picture, pairs.length * 2)
  if (!lanes.length) return
  const last = lanes.map((lane) => lane[lane.length - 1].x)
  // Leave at least two cells between tracked toes when the drawing's legs merge again near the bottom.
  const gaps = last.slice(1).map((x, i) => Math.floor((x + last[i]) / 2))
  if (gaps.some((x, i) => i > 0 && x - gaps[i - 1] < 3)) return
  const fits = lanes.map((lane, i) => {
    const left = i > 0 ? gaps[i - 1] + 2 : 0
    const right = i < gaps.length ? gaps[i] - 1 : picture.width - 1
    return fitTrack(lane, skeleton.groundY, picture.width, left, right)
  })
  pairs.forEach(([near, far], i) => {
    const a = fits[i * 2], b = fits[i * 2 + 1]
    const ordered = Math.abs(a.end.x - near.end.x) <= Math.abs(b.end.x - near.end.x) ? [a, b] : [b, a]
    for (const [index, leg] of [near, far].entries()) {
      const { hip, knee, end, bend, radius } = ordered[index]
      const upper = skeleton.bones.find(({ id }) => id === leg.bones[0])!
      const lower = skeleton.bones.find(({ id }) => id === leg.bones[1])!
      Object.assign(upper, { pivot: hip, radius })
      Object.assign(lower, { pivot: knee, radius })
      Object.assign(skeleton.ik[leg.name], { end, bend })
    }
  })
}

/** The saved 2D rig has located both feet where the model projection put them together. */
export function separatedSideLegs(fit: MannequinFit, model: PosedModel, skeleton: RigSkeleton): Leg[] {
  if (skeleton.body !== 'custom') return []
  const pairs = overlappingPairs(fit, model)
  if (!pairs.length || skeleton.bones.length !== model.parts.length) return []
  const bones = new Map(skeleton.bones.map((bone) => [bone.id, bone]))
  const end = (leg: Leg) => {
    const chain = skeleton.ik[leg.name]
    return chain?.bones.every((id, i) => id === leg.bones[i] && bones.get(id)?.partId === id) ? chain.end : null
  }
  return pairs.every(([a, b]) => {
    const ea = end(a), eb = end(b)
    return ea && eb && Math.abs(ea.x - eb.x) >= 3
  }) ? pairs.flat() : []
}

function cutTracks(fit: MannequinFit, model: PosedModel, picture: Rgba, skeleton: RigSkeleton) {
  const legs = separatedSideLegs(fit, model, skeleton)
  const lanes = legs.length ? tracks(picture, legs.length) : []
  return lanes.length ? { legs, lanes } : null
}

export function canCutDrawnSideLegs(fit: MannequinFit, model: PosedModel, picture: Rgba, skeleton: RigSkeleton): boolean {
  return cutTracks(fit, model, picture, skeleton) !== null
}

/** Use the painted tracks for initial ownership, and the saved 05 knees for the upper/lower cuts. */
export function drawnSideLegMask(fit: MannequinFit, model: PosedModel, picture: Rgba, skeleton: RigSkeleton) {
  const cut = cutTracks(fit, model, picture, skeleton)
  if (!cut) return null
  const { legs, lanes } = cut
  const parts = skeleton.bones.map(({ id }) => id)
  const rootIndex = skeleton.bones.findIndex(({ parent }) => parent === null)
  const feet = legs.sort((a, b) => skeleton.ik[a.name].end.x - skeleton.ik[b.name].end.x)
  const paths = feet.map(({ name, bones }, i) => {
    const upper = skeleton.bones.find(({ id }) => id === bones[0])!
    const lower = skeleton.bones.find(({ id }) => id === bones[1])!
    return { lane: lanes[i], upper, lower, end: skeleton.ik[name].end, slots: bones.map((id) => parts.indexOf(id)) }
  })
  const mask = Array.from({ length: picture.height }, (_, y) => {
    const owners = paths.map(({ lane, upper, lower, end, slots }) => {
      const first = lane[0], last = lane[lane.length - 1]
      const span = lane.find((s) => s.y === y)
      const [a, b] = y < first.y ? [upper.pivot, first] : y > last.y ? [last, end] : [
        lane.findLast((s) => s.y < y) ?? first, lane.find((s) => s.y > y) ?? last
      ]
      const t = a.y === b.y ? 0 : Math.max(0, Math.min(1, (y - a.y) / (b.y - a.y)))
      const halfWidth = y >= first.y ? Infinity : y >= upper.pivot.y ? upper.radius + 1 : -1
      return { x: span?.x ?? a.x + (b.x - a.x) * t, halfWidth, slot: slots[y < lower.pivot.y ? 0 : 1] }
    })
    return Array.from({ length: picture.width }, (_, x) => {
      if (!picture.data[(y * picture.width + x) * 4 + 3]) return -1
      let slot = rootIndex, distance = Infinity
      for (const owner of owners) {
        const dx = Math.abs(owner.x - x)
        if (dx > owner.halfWidth || dx >= distance) continue
        slot = owner.slot
        distance = dx
      }
      return slot
    })
  })
  return { parts, mask, silhouettes: {} }
}
