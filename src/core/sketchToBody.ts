import { readBodySketchStructure, type BodySketchPart } from '../shared/bodySketch'
import { planPartId, type Cell, type PartChoice, type PartsInput, type PartsPart, type PartsSkeleton } from '../shared/partsToBody'
import { decodePng, parseHex } from './png'

interface SketchPart {
  source: BodySketchPart
  id: string
  parent: string | null
  joint: Cell
  tip: Cell
  cells: Cell[]
}

const grey = (rgb: number[]): boolean => Math.max(...rgb) - Math.min(...rgb) < 25
const idOf = (id: string): string => {
  let out = id.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '')
  if (!/^[a-z]/.test(out)) out = `part_${out || 'new'}`
  if (out.startsWith('near_') || out.startsWith('far_')) out = `part_${out}`
  return out
}

function distanceToLine(p: Cell, a: Cell, b: Cell): number {
  const dx = b.x - a.x, dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

/**
 * Turn a generated PNG and its structure into the same input used for a 06 rig, and the plan choices its 단면 and
 * 두께 ask for (M31): a 납작 or 넓적 part becomes a box as wide as its depth; the top part (already a box) takes its depth.
 */
export function sketchToBody(png: Uint8Array, raw: unknown): { input: PartsInput; fallback: string[]; choices: Record<string, PartChoice> } {
  const structure = readBodySketchStructure(raw)
  const image = decodePng(png)
  const scale = Math.min(1, 256 / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale))
  const sourceWidth = structure.width ?? image.width, sourceHeight = structure.height ?? image.height
  const point = ([x, y]: [number, number]): Cell => ({
    x: Math.max(0, Math.min(width - 1, Math.round(x * width / sourceWidth))),
    y: Math.max(0, Math.min(height - 1, Math.round(y * height / sourceHeight)))
  })

  const front = structure.view === 'front'
  // A far part's children belong to the far side even if their own names omit it.
  const removed = new Set((front ? [] : structure.parts).filter((p) => /(^|_)far(?=_|$)/i.test(p.id) || grey(parseHex(p.color.toLowerCase()))).map((p) => p.id))
  for (;;) {
    const before = removed.size
    for (const p of structure.parts) if (p.parent && removed.has(p.parent)) removed.add(p.id)
    if (removed.size === before) break
  }
  const kept = structure.parts.filter((p) => !removed.has(p.id))
  if (!kept.length) throw new Error('가까운 쪽에서 읽을 부위가 없습니다')
  const sides = new Map<string, 'near' | 'far'>()
  const sideToken = /(^|_)(left|right|near|far)(?=_|$)/i
  if (front) {
    const pairs = new Map<string, (typeof kept)[number][]>()
    for (const part of kept) {
      if (!sideToken.test(part.id)) continue
      const key = part.id.toLowerCase().replace(sideToken, '$1side')
      const pair = pairs.get(key) ?? []
      pair.push(part)
      pairs.set(key, pair)
    }
    if (!pairs.size || [...pairs.values()].some((pair) => pair.length !== 2 || pair[0].id.toLowerCase() === pair[1].id.toLowerCase())) {
      throw new Error('정면 그림의 좌우 부위를 모두 적어 주세요')
    }
    const horizontal = (part: (typeof kept)[number]) => part.joint[0] + part.tip[0]
    for (const pair of pairs.values()) {
      const [left, right] = pair.sort((a, b) => horizontal(a) - horizontal(b) || a.id.localeCompare(b.id))
      sides.set(left.id, 'far')
      sides.set(right.id, 'near')
    }
  }
  const stemOf = (id: string) => idOf(sides.has(id) ? id.replace(sideToken, '$1' + sides.get(id)) : id)
  const reserved = new Set(kept.map((p) => stemOf(p.id)))
  const used = new Set<string>(), firstId = new Map<string, string>()
  const parts: SketchPart[] = kept.map((source) => {
    const stem = stemOf(source.id)
    let id = stem
    for (let n = 2; used.has(id); n++) {
      id = `${stem}_${n}`
      while (reserved.has(id) || used.has(id)) id = `${stem}_${++n}`
    }
    used.add(id)
    if (!firstId.has(source.id)) firstId.set(source.id, id)
    return { source, id, parent: null, joint: point(source.joint), tip: point(source.tip), cells: [] }
  })
  const colours = parts.map((p) => parseHex(p.source.color.toLowerCase()))
  const assigned = new Int32Array(width * height).fill(-1)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ix = (Math.min(image.height - 1, Math.floor((y + 0.5) * image.height / height)) * image.width + Math.min(image.width - 1, Math.floor((x + 0.5) * image.width / width))) * 4
      const rgb = [image.data[ix], image.data[ix + 1], image.data[ix + 2]]
      if (image.data[ix + 3] < 128 || grey(rgb)) continue
      let best = -1, distance = 140 * 140
      colours.forEach((colour, i) => {
        const d = colour.reduce((sum, value, k) => sum + (value - rgb[k]) ** 2, 0)
        if (d < distance) { distance = d; best = i }
      })
      assigned[y * width + x] = best
    }
  }
  const visited = new Uint8Array(width * height)
  for (let start = 0; start < assigned.length; start++) {
    const part = assigned[start]
    if (part < 0 || visited[start]) continue
    const queue = [start], cells: Cell[] = []
    visited[start] = 1
    let touches = false
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const index = queue[cursor], x = index % width, y = Math.floor(index / width)
      const cell = { x, y }
      cells.push(cell)
      if (distanceToLine(cell, parts[part].joint, parts[part].tip) <= 3) touches = true
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, next = ny * width + nx
        if (nx < 0 || nx >= width || ny < 0 || ny >= height || visited[next] || assigned[next] !== part) continue
        visited[next] = 1
        queue.push(next)
      }
    }
    if (touches) parts[part].cells = parts[part].cells.concat(cells)
  }
  const fallback: string[] = []
  for (const part of parts) {
    if (part.cells.length >= 4) continue
    fallback.push(part.id)
    const radius = Math.max(0.75, Math.hypot(part.tip.x - part.joint.x, part.tip.y - part.joint.y) / 8)
    part.cells = []
    for (let y = Math.max(0, Math.floor(Math.min(part.joint.y, part.tip.y) - radius)); y <= Math.min(height - 1, Math.ceil(Math.max(part.joint.y, part.tip.y) + radius)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(part.joint.x, part.tip.x) - radius)); x <= Math.min(width - 1, Math.ceil(Math.max(part.joint.x, part.tip.x) + radius)); x++) {
        if (distanceToLine({ x, y }, part.joint, part.tip) <= radius) part.cells.push({ x, y })
      }
    }
  }

  for (const part of parts) part.parent = part.source.parent ? firstId.get(part.source.parent) ?? null : null
  const declaredRoots = parts.filter((p) => p.source.parent === null)
  const roots = declaredRoots.length ? declaredRoots : parts.filter((p) => !p.parent)
  const root = [...(roots.length ? roots : parts)].sort((a, b) => b.cells.length - a.cells.length)[0]
  root.parent = null
  const byId = new Map(parts.map((p) => [p.id, p]))
  for (const part of parts) {
    if (part !== root && !part.parent) part.parent = root.id
    const seen = new Set<string>()
    let at: SketchPart | undefined = part
    while (at?.parent) {
      if (seen.has(at.id)) { at.parent = root.id; break }
      seen.add(at.id)
      at = byId.get(at.parent)
    }
  }
  const snap = Math.max(3, Math.round(Math.max(width, height) * 0.025))
  for (const part of parts) {
    const parent = part.parent ? byId.get(part.parent) : undefined
    if (parent && Math.hypot(part.joint.x - parent.tip.x, part.joint.y - parent.tip.y) <= snap) part.joint = { ...parent.tip }
  }
  let minY = height - 1, maxY = 0
  for (const part of parts) for (const cell of part.cells) {
    minY = Math.min(minY, cell.y)
    maxY = Math.max(maxY, cell.y)
  }
  const skeleton: PartsSkeleton = {
    groundY: maxY, height: maxY - minY + 1, groundTolerance: Math.max(1, Math.ceil((maxY - minY + 1) * 0.03)),
    bones: parts.map((p) => ({ id: p.id, parent: p.parent, pivot: p.joint, side: /(^|_)near(?=_|$)/.test(p.id) ? 'near' : /(^|_)far(?=_|$)/.test(p.id) ? 'far' : 'centre' })),
    ik: {}, tips: Object.fromEntries(parts.map((p) => [p.id, p.tip]))
  }
  const limb = (p: SketchPart): boolean => /leg|thigh|shin|calf|foot|paw|다리|허벅지|정강이|발/i.test(`${p.id} ${p.source.label}`)
    || (front && /arm|elbow|hand|팔|손/i.test(`${p.id} ${p.source.label}`))
  const usedBones = new Set<string>()
  const depth = (part: SketchPart): number => {
    let count = 0, parent = part.parent
    while (parent) { count++; parent = byId.get(parent)?.parent ?? null }
    return count
  }
  for (const part of [...parts].sort((a, b) => depth(a) - depth(b))) {
    if (!part.parent || !limb(part) || usedBones.has(part.id)) continue
    const children = parts.filter((p) => p.parent === part.id)
    if (children.length !== 1 || !limb(children[0])) continue
    const child = children[0]
    const grandchildren = parts.filter((p) => p.parent === child.id)
    if (grandchildren.length > 1 || (grandchildren.length === 1 && !limb(grandchildren[0]))) continue
    let name = part.id.replace(/_(up|upper|top|high)$/i, '')
    if (name === part.id) name = `${name}_chain`
    if (skeleton.ik[name]) name = `${name}_${Object.keys(skeleton.ik).length + 1}`
    skeleton.ik[name] = { bones: [part.id, child.id], end: child.tip, bend: 1 }
    usedBones.add(part.id).add(child.id)
  }
  const bodyParts: PartsPart[] = parts.map((p) => ({
    id: p.id, label: p.source.label.replace(front && sides.has(p.source.id)
      ? /^(?:(?:왼쪽|오른쪽)[\s-]*|(?:왼|오른)(?:[\s-]+|(?=팔|손|발|다리|어깨|무릎|허벅지|종아리|날개))|(?:left|right|가까운|먼)[\s-]+)/i : /^(가까운|먼)\s+/, ''), parent: p.parent, joint: p.id, bones: [p.id], cells: p.cells
  }))
  const choices: Record<string, PartChoice> = {}
  for (const p of parts) {
    const { section, depth } = p.source
    const boxed = p.parent !== null && (section === 'flat' || section === 'wide')
    if (!boxed && (p.parent !== null || depth === undefined)) continue
    choices[planPartId(p.id)] = { ...(boxed ? { shape: 'box' as const } : {}), ...(depth !== undefined ? { depth } : {}) }
  }
  return { input: { width, height, skeleton, parts: bodyParts, view: { azimuth: front ? 0 : 270, elevation: 0 }, ...(front && { front }) }, fallback, choices }
}
