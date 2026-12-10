/**
 * M33e 리그 무기 끝 따라가기(설계 3-7절): 캐릭터 동작의 컷마다 리그 뼈 끝(`RigSkeleton.tips`) 자리를 자세(`poses`)에서
 * 다시 계산해 시간 있는 길로 만듭니다. game-workbench `tipTrack.ts`는 손 위치와 무기 자세로 계산했지만, aixel에는 뼈 끝이 있습니다.
 *
 * 좌표는 미리 보기 무대와 같은 발 자리(첫 컷의 불투명한 칸 아래 가운데, `stageMotion`)를 0으로 합니다. 시각은 컷 시작 시각입니다.
 */
import type { PixelDocument, RigPartLayer, RigSkeleton } from './methods/pixel/document'
import { rotate, solveSkeleton } from './methods/pixel/rigSolve'
import { jointLabel } from '../shared/partNames'
import type { TipTrack } from '../shared/effectPaths'
import type { CellPoint } from '../shared/stages'
import type { TimedPoint } from '../shared/effects/paths'

export const TIP_NO_RIG = '이 동작에 리그가 없습니다 · 컷마다 찍기를 쓰세요'
export const TIP_NO_TIPS = '이 캐릭터 리그에 뼈 끝이 없습니다 · 컷마다 찍기를 쓰세요'
export const TIP_NO_POSES = '이 동작의 컷에 리그 자세가 없습니다(손으로 놓은 컷) · 컷마다 찍기를 쓰세요'

/** 무기처럼 보이는 뼈 끝이 먼저, 그다음 손, 나머지. */
const WEAPON = /weapon|sword|blade|staff|spear|axe|bow|tool|item/
function rank(boneId: string): number {
  if (WEAPON.test(boneId)) return 0
  if (/hand|arm/.test(boneId)) return 1
  return 2
}

export function tipLabel(boneId: string): string {
  return WEAPON.test(boneId) ? `무기 끝 (${boneId})` : jointLabel('tip', boneId)
}

/** 시작 컷(1부터)부터 컷마다 뼈 끝 자리. 순수 함수: 문서, 발 자리, 보는 쪽만 봅니다. 첫 점이 시각 0입니다. */
export function rigTipTrack(doc: PixelDocument, foot: CellPoint, facing: 'right' | 'left', heightPx: number, startCut = 1): TipTrack {
  const layer = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part')
  const skeleton: RigSkeleton | undefined = layer?.skeleton
  if (!layer || !skeleton) return { ok: false, reason: TIP_NO_RIG }
  const tipIds = Object.keys(skeleton.tips).filter((id) => skeleton.bones.some((bone) => bone.id === id))
  if (!tipIds.length) return { ok: false, reason: TIP_NO_TIPS }
  const bones = new Map(skeleton.bones.map((bone) => [bone.id, bone] as const))
  const tracks = new Map<string, TimedPoint[]>(tipIds.map((id) => [id, []]))
  let tMs = 0
  for (const frame of doc.frames.slice(Math.max(0, startCut - 1))) {
    const pose = layer.poses?.[frame.id]
    if (pose) {
      const solved = solveSkeleton(skeleton, pose)
      for (const id of tipIds) {
        const bone = bones.get(id)!
        const at = solved.get(id)!
        const tip = skeleton.tips[id]
        const turned = rotate({ x: tip.x - bone.pivot.x, y: tip.y - bone.pivot.y }, at.angle)
        const x = Math.round((at.pivot.x + turned.x - foot.x) * 100) / 100
        const y = Math.round((at.pivot.y + turned.y - foot.y) * 100) / 100
        tracks.get(id)!.push({ x: facing === 'left' ? -x : x, y, tMs })
      }
    }
    tMs += frame.durationMs
  }
  const tips = tipIds
    .map((boneId) => {
      const points = tracks.get(boneId)!
      const first = points[0]?.tMs ?? 0
      return { boneId, label: tipLabel(boneId), points: points.map((p) => ({ ...p, tMs: p.tMs - first })) }
    })
    .filter(({ points }) => points.length >= 2 && new Set(points.map((p) => p.x + ',' + p.y)).size >= 2)
    .sort((a, b) => rank(a.boneId) - rank(b.boneId) || a.boneId.localeCompare(b.boneId))
  if (!tips.length) return { ok: false, reason: TIP_NO_POSES }
  return { ok: true, tips, heightPx, cuts: doc.frames.length }
}
