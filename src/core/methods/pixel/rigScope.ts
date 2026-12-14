import type { MannequinFit } from '../../../shared/mannequin'
import type { RigPose } from '../../../shared/rig'
import { canonicalJson, hashJson } from '../../hash'
import type { MethodContext } from '../../method'
import type { PixelDocument, RigPartLayer } from './document'
import { BODY_KINDS, renderFrame } from './render'
import { cutNumbers } from './rigChanges'

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)

/**
 * The parts and cuts whose drawing differs between two versions of a document's rig layers: what the run key's
 * `parts` and `cuts` are checked against. A changed shape counts for every cut that shows it.
 */
export function rigScope(before: PixelDocument, after: PixelDocument): { parts: Set<string>; cuts: Set<string>; whole: boolean; unknown: Set<string>; mannequin: string[] } {
  /** M10c: the kinds of 3D model value that changed, in plain words (체형, 기준 자세, 보는 방향…). */
  const mannequin: string[] = []
  const parts = new Set<string>()
  const cuts = new Set<string>()
  /** Pose ids (bones, IK chains, parts) whose part could not be found. */
  const unknown = new Set<string>()
  let whole = !same(before.ramps ?? null, after.ramps ?? null) || !same(before.palette, after.palette)
  const layers = new Set([...before.layers, ...after.layers].filter((l) => l.kind === 'rig-part').map((l) => l.id))
  for (const id of layers) {
    const a = before.layers.find((l): l is RigPartLayer => l.id === id && l.kind === 'rig-part')
    const b = after.layers.find((l): l is RigPartLayer => l.id === id && l.kind === 'rig-part')
    if (!a || !b) {
      whole = true
      continue
    }
    if (!same(a.parts.map((p) => p.id), b.parts.map((p) => p.id))) whole = true
    if (!same(a.skeleton ?? null, b.skeleton ?? null)) whole = true
    if (!same(a.guides ?? null, b.guides ?? null)) whole = true
    if (a.mannequin && b.mannequin) mannequin.push(...mannequinWords(a.mannequin, b.mannequin))
    else if (!same(a.mannequin ?? null, b.mannequin ?? null)) mannequin.push('모형')
    for (const part of b.parts) {
      if (!same(a.parts.find((p) => p.id === part.id) ?? null, part)) parts.add(part.id)
    }
    const shapeA = new Map(a.shapes.map((s) => [s.id, s]))
    const changedShapes = new Set(b.shapes.filter((s) => !same(shapeA.get(s.id) ?? null, s)).map((s) => s.id))
    for (const s of a.shapes) {
      if (!b.shapes.some((t) => t.id === s.id)) changedShapes.add(s.id)
    }
    for (const id of changedShapes) parts.add((b.shapes.find((s) => s.id === id) ?? shapeA.get(id))?.partId ?? id)
    const cutIds = new Set([...Object.keys(a.frames), ...Object.keys(b.frames), ...Object.keys(a.poses ?? {}), ...Object.keys(b.poses ?? {})])
    for (const cut of cutIds) {
      const pa = a.frames[cut] ?? []
      const pb = b.frames[cut] ?? []
      const moved = [...pa, ...pb].filter((p) => !same(pa.find((q) => q.partId === p.partId) ?? null, pb.find((q) => q.partId === p.partId) ?? null))
      for (const p of moved) parts.add(p.partId)
      const usesChanged = pb.some((p) => changedShapes.has(p.shapeId)) || pa.some((p) => changedShapes.has(p.shapeId))
      const poseChanged = !same(a.poses?.[cut] ?? null, b.poses?.[cut] ?? null)
      // A pose value counts for its parts even when the build gives the same cells (the saved pose drives later rebuilds).
      if (poseChanged) poseParts(b, a.poses?.[cut] ?? null, b.poses?.[cut] ?? null, parts, unknown)
      const partChanged = pb.some((p) => parts.has(p.partId) && !same(a.parts.find((q) => q.id === p.partId) ?? null, b.parts.find((q) => q.id === p.partId) ?? null))
      if (moved.length > 0 || usesChanged || poseChanged || partChanged || !same(a.cutCleanup?.[cut], b.cutCleanup?.[cut])) cuts.add(cut)
    }
    if (!same(a.parts.map((p) => p.id), b.parts.map((p) => p.id))) for (const cut of Object.keys(b.frames)) cuts.add(cut)
  }
  return { parts, cuts, whole, unknown, mannequin: [...new Set(mannequin)] }
}

/** The kinds of model value that differ, in the order the editor shows them. */
function mannequinWords(a: MannequinFit, b: MannequinFit): string[] {
  const kinds: [string, (f: MannequinFit) => unknown][] = [
    ['틀', (f) => [f.template, f.templateVersion]], ['체형', (f) => f.body], ['관절 위치 보정', (f) => f.joints], ['붙임 부위', (f) => f.extras],
    ['기준 자세', (f) => f.rest], ['보는 방향', (f) => f.view], ['배율', (f) => f.scale], ['바닥 기준점', (f) => f.ground]
  ]
  return kinds.filter(([, pick]) => !same(pick(a), pick(b))).map(([word]) => word)
}

/** Adds the parts a pose change reaches: the changed bones and their children, the IK chain bones, attach and order parts. */
function poseParts(layer: RigPartLayer, a: RigPose | null, b: RigPose | null, parts: Set<string>, unknown: Set<string>): void {
  const bones = layer.skeleton?.bones ?? []
  const changed = <T>(pick: (p: RigPose) => Record<string, T>): string[] => {
    const ra = a ? pick(a) : {}
    const rb = b ? pick(b) : {}
    return [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter((k) => !same(ra[k] ?? null, rb[k] ?? null))
  }
  const reached = new Set<string>()
  const addBone = (id: string): void => {
    if (reached.has(id)) return
    reached.add(id)
    for (const child of bones.filter((x) => x.parent === id)) addBone(child.id)
  }
  for (const id of [...changed((p) => p.rot), ...changed((p) => p.world), ...changed((p) => p.move)]) {
    if (bones.some((x) => x.id === id)) addBone(id)
    else unknown.add(id)
  }
  for (const chain of changed((p) => p.ik)) {
    const ik = layer.skeleton?.ik[chain]
    if (ik) ik.bones.forEach(addBone)
    else unknown.add(chain)
  }
  for (const id of reached) {
    const owners = layer.parts.filter((p) => p.joint === id || p.bones?.includes(id)).map((p) => p.id)
    const fallback = bones.find((x) => x.id === id)?.partId
    const found = owners.length > 0 ? owners : fallback && layer.parts.some((p) => p.id === fallback) ? [fallback] : []
    if (found.length === 0) unknown.add(id)
    for (const part of found) parts.add(part)
  }
  for (const id of [...changed((p) => p.attach), ...changed((p) => p.order)]) {
    if (layer.parts.some((p) => p.id === id)) parts.add(id)
    else unknown.add(id)
  }
}

/** Why an edit falls outside a run key's parts and cuts, or null when it fits. */
export function scopeProblem(doc: PixelDocument, scope: ReturnType<typeof rigScope>, grant: { parts?: string[]; cuts?: string[] }): string | null {
  if (!grant.parts && !grant.cuts) return null
  if (scope.whole) return '이 편집은 문서 전체(램프, 팔레트, 부위 목록, 관절, 울타리)를 바꿔 이 실행의 범위 안에서 할 수 없습니다'
  if (grant.parts && scope.unknown.size > 0) return `자세의 ${[...scope.unknown].join(', ')}이(가) 어느 부위를 움직이는지 알 수 없어 부위가 정해진 실행에서는 저장하지 않습니다`
  const parts = grant.parts ? [...scope.parts].filter((p) => !grant.parts?.includes(p)) : []
  if (parts.length > 0) return `범위 밖 부위가 바뀝니다: ${parts.join(', ')}`
  const cuts = grant.cuts ? [...scope.cuts].filter((c) => !grant.cuts?.includes(c)) : []
  if (cuts.length > 0) return `범위 밖 컷 ${cutNumbers(doc, cuts)}도 바뀝니다. 모양을 복제해 범위 안의 컷에만 쓰세요`
  return null
}

/** A parts run must stay within its grant and preserve both the rest of the document and the rest-pose drawing. */
export async function rigOnlyProblem(base: PixelDocument, ai: PixelDocument, parts: string[], ctx: MethodContext): Promise<string | null> {
  const problem = scopeProblem(base, rigScope(base, ai), { parts })
  if (problem) return problem
  const ordinary = ({ layers, ...doc }: PixelDocument) => ({ ...doc, layers: layers.filter(({ kind }) => kind !== 'rig-part') })
  if (hashJson(ordinary(base)) !== hashJson(ordinary(ai))) return '부위 작업에서 다른 레이어나 문서 설정이 바뀌었습니다'
  const [before, after] = await Promise.all([
    renderFrame(base, ctx, base.frames[0].id, BODY_KINDS),
    renderFrame(ai, ctx, ai.frames[0].id, BODY_KINDS)
  ])
  if (!Buffer.from(before.data).equals(after.data)) return '부위 작업에서 기준 자세의 합친 그림이 바뀌었습니다'
  return null
}
