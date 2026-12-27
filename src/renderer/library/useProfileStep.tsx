import { useState } from 'react'
import type { KindAssetRequest } from '../../shared/kinds'
import { assetViewpoint } from '../../shared/mannequin'
import type { DrawingProfile, StageDefaults } from '../../shared/stages'
import '../stage/kinds/tilePalette.css'

type Source = Pick<KindAssetRequest, 'gameId' | 'profileVersion' | 'palette'>
export type ProfileUpdate = Pick<KindAssetRequest, 'profileVersion' | 'palette' | 'styleRef' | 'viewpoint'>
type Review = { title: string; lines: string[]; blocked: boolean; finish: (ok: boolean) => void }
const views = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }
const size = (p?: DrawingProfile) => p?.tileSize ? `${p.tileSize.width}×${p.tileSize.height}px` : '지정 안 함'
const colors = (p: DrawingProfile) => [
  p.paletteRef && `${p.paletteRef.paletteId} ${p.paletteRef.version}판`,
  ...new Set(p.palette?.map(c => c.toLowerCase()))
].filter(Boolean).join(' ') || '지정 안 함'
const style = (p: DrawingProfile) => [
  p.styleRef && `${p.styleRef.styleId} ${p.styleRef.version}판`, p.style
].filter(Boolean).join(' · ') || '지정 안 함'

export function profileChanges(source: Source, before: DrawingProfile | undefined, current: StageDefaults, tile?: number) {
  const update: ProfileUpdate = { profileVersion: current.profileVersion }
  const lines: string[] = []
  const resized = tile !== undefined && size(before) !== size(current)
  const blocked = resized && !!current.tileSize && (current.tileSize.width !== tile || current.tileSize.height !== tile)
  if (resized) lines.push(`칸 크기 · ${size(before)} → ${size(current)}`)
  if (blocked) lines.push(`이미 만든 재질은 ${tile}×${tile}px여서 새 칸에 맞지 않습니다. 새 크기로 재질을 다시 만들거나 게임의 칸 크기를 되돌려 주세요.`)
  if (!before) lines.push('예전 프로필 기록이 없어 지금 값과 비교할 수 없습니다.')
  if (!before || assetViewpoint(before) !== assetViewpoint(current)) {
    update.viewpoint = assetViewpoint(current)
    lines.push(`시점 · ${before ? views[assetViewpoint(before)] : '?'} → ${views[update.viewpoint]}`)
  }
  const inherited = source.palette === undefined || (source.palette && source.palette.paletteId === before?.paletteRef?.paletteId && source.palette.version === before.paletteRef.version)
  if (inherited && (!before || colors(before) !== colors(current))) {
    update.palette = current.paletteRef ?? undefined
    lines.push(`팔레트 · ${before ? colors(before) : '?'} → ${colors(current)}`)
  }
  if (tile && (!before || style(before) !== style(current))) {
    update.styleRef = current.styleRef
    lines.push(`화풍 · ${before ? style(before) : '?'} → ${style(current)}`)
  }
  return { lines, blocked, update }
}

export function useProfileStep(root: string) {
  const [pending, setPending] = useState<Review | null>(null)
  const review = async (source: Source, before?: DrawingProfile, tile?: number): Promise<ProfileUpdate | null> => {
    if (!source.gameId || source.profileVersion === undefined) return {}
    const result = await window.aixelStageSetup.listProfiles(root)
    const current = result.ok && result.profiles.find(p => p.gameId === source.gameId)
    if (!current) {
      setPending({ title: '게임 프로필을 확인해 주세요', lines: [result.ok ? '게임 프로필이 없습니다. 게임에서 다시 보내 주세요.' : result.error], blocked: true, finish: () => setPending(null) })
      return null
    }
    if (current.profileVersion === source.profileVersion) return {}
    const { lines, blocked, update } = profileChanges(source, before, current, tile)
    if (!lines.length) return update
    const title = `게임 프로필 ${source.profileVersion}판 → ${current.profileVersion}판`
    return new Promise(resolve => setPending({ title, lines, blocked, finish: ok => {
      setPending(null)
      resolve(ok ? update : null)
    } }))
  }
  const dialog = pending && <dialog className="tile-palette-dialog" style={{ maxWidth: 490, overflowWrap: 'anywhere' }}
    ref={node => { if (node && !node.open) node.showModal() }} onCancel={() => pending.finish(false)}>
    <h2>{pending.title}</h2>
    {pending.lines.map(line => <p key={line}>{line}</p>)}
    <div style={{ display: 'flex', justifyContent: 'end', gap: 8, marginTop: 16 }}>
      <button type="button" className="btn" onClick={() => pending.finish(false)}>{pending.blocked ? '닫기' : '취소'}</button>
      {!pending.blocked && <button type="button" className="btn btn-primary" onClick={() => pending.finish(true)}>새 값으로 이어 가기</button>}
    </div>
  </dialog>
  return { review, dialog }
}
