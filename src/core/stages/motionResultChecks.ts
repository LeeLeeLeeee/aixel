import type { Point } from '../methods/pixel/document'
import { blankImage, paste, pixelAt, type Rgba } from '../png'
import { opaque, overdrawMotion, type MotionPart } from './motionLocks'

export interface MotionTargets {
  feet: Record<string, Point>
  support: string[]
  anchors?: Point[]
  projected?: Point
}

export function foreignCells(image: Rgba, allowed: Set<string>) {
  const cells = []
  for (let i = 0; i < image.width * image.height; i++) {
    if (!image.data[i * 4 + 3]) continue
    const x = i % image.width
    const y = Math.floor(i / image.width)
    const before = pixelAt(image, x, y)!
    if (!allowed.has(before)) cells.push({ x, y, before })
  }
  return cells
}

function holes(owner: string[], width: number, height: number) {
  const outside = new Set<number>()
  const visit = (i: number) => {
    if (!owner[i]) outside.add(i)
  }
  for (let x = 0; x < width; x++) {
    visit(x)
    visit(width * (height - 1) + x)
  }
  for (let i = 0; i < owner.length; i += width) {
    visit(i)
    visit(i + width - 1)
  }
  // Set iteration also visits cells reached while flooding.
  for (const i of outside) {
    if (i % width) visit(i - 1)
    if ((i + 1) % width) visit(i + 1)
    if (i >= width) visit(i - width)
    if (i + width < owner.length) visit(i + width)
  }
  let count = 0
  for (let i = 0; i < owner.length; i++) if (!owner[i] && !outside.has(i)) count++
  return count
}

/** A strict majority of original pelvis cells must match at zero displacement.
 * A competing translation with the same score makes the centre indeterminate. */
function centered(base: Rgba, now: Rgba) {
  const { width, height } = base
  const groups = new Map<string, number[]>()
  let count = 0
  let matches = 0
  for (let i = 0; i < width * height; i++) {
    const x = i % width
    const y = Math.floor(i / width)
    if (opaque(now, i)) {
      const color = pixelAt(now, x, y)!
      if (!groups.has(color)) groups.set(color, [])
      groups.get(color)!.push(i)
    }
    if (!opaque(base, i)) continue
    count++
    if (pixelAt(base, x, y) === pixelAt(now, x, y)) matches++
  }
  if (matches <= count / 2) return false
  if (matches === count && groups.size && [...groups.values()].reduce((n, g) => n + g.length, 0) === count) return true
  const votes = new Map<number, number>()
  for (let i = 0; i < width * height; i++) {
    if (!opaque(base, i)) continue
    const x = i % width
    const y = Math.floor(i / width)
    for (const j of groups.get(pixelAt(base, x, y)!) ?? []) {
      if (i === j) continue
      const shift = (Math.floor(j / width) - y) * width * 2 + j % width - x
      const score = (votes.get(shift) ?? 0) + 1
      if (score >= matches) return false
      votes.set(shift, score)
    }
  }
  return true
}

/** Each part with the layers split from it drawn as one picture. */
function wholeParts(parts: MotionPart[]): MotionPart[] {
  const whole = new Map<string, MotionPart>()
  for (const part of parts) {
    const id = part.partOf ?? part.id
    const before = whole.get(id)
    if (!before) {
      whole.set(id, { ...part, id })
      continue
    }
    const image = { ...before.image, data: before.image.data.slice() }
    paste(image, part.image, 0, 0, undefined, true)
    whole.set(id, { ...before, image })
  }
  return [...whole.values()]
}

/** Parts ordered back to front. A covered shoe still counts for floor and support. */
export function motionResultChecks(parts: MotionPart[], target: MotionTargets, pelvis: Rgba, palette: string[]) {
  const { width, height } = pelvis
  const owners = new Array<string>(width * height)
  const visible: Record<string, number> = {}
  const sole: Record<string, Point> = {}
  const allowed = new Set(palette)
  let foreign = 0
  for (const part of parts) {
    const { bone, image } = part
    foreign += foreignCells(image, allowed).length
    visible[bone] = 0
    for (let i = 0; i < owners.length; i++) if (opaque(image, i)) owners[i] = bone
    overdrawMotion(parts, part, (source, cell) => { owners[cell] = source.bone })
  }
  const whole = wholeParts(parts)
  for (const { bone, image } of whole) {
    if (!target.feet[bone]) continue
    const bottom: number[] = []
    for (let i = 0; i < owners.length; i++) {
      if (!opaque(image, i)) continue
      const x = i % width
      const y = Math.floor(i / width)
      if (sole[bone]?.y !== y) bottom.length = 0
      bottom.push(x)
      sole[bone] = { x: bottom[Math.floor(bottom.length / 2)], y }
    }
  }
  const last: Record<string, number> = {}
  let legBottom: number | null = null
  owners.forEach((id, i) => {
    visible[id]++
    last[id] = Math.floor(i / width)
    if (id.startsWith('leg_')) legBottom = last[id]
  })
  const feet = Object.keys(target.feet)
  const support = target.support
  const hiddenContacts = support.filter(id => {
    const p = target.feet[id]
    return p && owners[p.y * width + p.x] !== id
  })
  const hiddenProps = whole.filter(p => p.prop && !visible[p.bone]).map(p => p.id)
  const visibleSoles = feet.filter(id => sole[id]?.y === target.feet[id].y && visible[id] && last[id] !== sole[id].y)
    .map(id => ({ id, difference: sole[id].y - last[id] }))
  const summary = { visible, feet, support, hands: Object.keys(visible).filter(id => id.startsWith('hand_')), legBottom,
    soleBottom: feet.length ? Math.max(...feet.map(id => target.feet[id].y)) : null }
  const center = whole.find(p => p.center || p.bone === 'pelvis')
  const aligned = !!center && centered(pelvis, center.image)
  const placed = target.anchors?.[0]
  const projected = target.projected
  let projectionMismatch = false
  if (placed && projected) {
    const dx = projected.x - placed.x
    const dy = projected.y - placed.y
    const expected = dx || dy ? blankImage(width, height) : pelvis
    if (dx || dy) paste(expected, pelvis, dx, dy)
    projectionMismatch = dx || dy ? !center || !centered(expected, center.image) : !aligned
  }
  const checks = {
    빈칸: holes(owners, width, height),
    중심: aligned ? 0 : 1,
    바닥: feet.filter(id => sole[id]?.y !== target.feet[id].y).length,
    디딤: support.filter(id => !sole[id] || sole[id].x !== target.feet[id].x || sole[id].y !== target.feet[id].y).length,
    '골반 투영': Number(projectionMismatch)
  }
  const supportRows = support.flatMap(id => sole[id] ? [sole[id].y] : [])
  const supportBottom = supportRows.length ? Math.max(...supportRows) : null
  return { checks, foreign, hiddenContacts, hiddenProps, visibleSoles, summary, supportBottom }
}
