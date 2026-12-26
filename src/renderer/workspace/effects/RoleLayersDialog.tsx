import { useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_ROLE_RULES, EFFECT_ROLE_LABELS, EFFECT_ROLES, effectRoles, ROLE_RULE_LIMITS, type EffectRole, type RoleRules } from '../../../shared/effectRoles'
import type { EffectFramesView } from '../../../shared/effectStage'
import { useLoadedImages } from '../../effects/EffectThumb'
import './roleLayers.css'

const RULE_LABELS: Readonly<Record<keyof RoleRules, { name: string; tells: (value: number) => string }>> = {
  flash: { name: '번쩍임', tells: (value) => `밝기 ${value} 이상` },
  smoke: { name: '연기', tells: (value) => `색 차이 ${value} 미만` },
  shard: { name: '파편', tells: (value) => `이어진 칸 ${value}개 미만` }
}

/** W231 「역할별로 나누기」: 기준값을 끌며 네 역할로 나뉜 컷을 보고, 고른 역할로 새 레이어 이펙트를 만듭니다. */
export function RoleLayersDialog({ root, assetId, assetName, cuts, draftHash, onClose, onMade }: {
  root: string
  assetId: string
  assetName: string
  cuts: EffectFramesView['frames']
  draftHash: string
  onClose: () => void
  onMade: (made: { assetId: string; stageId: string; note: string }) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [rules, setRules] = useState(DEFAULT_ROLE_RULES)
  const [chosen, setChosen] = useState<readonly EffectRole[]>(EFFECT_ROLES)
  const [name, setName] = useState(`${assetName} 레이어`)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const images = useLoadedImages(useMemo(() => cuts.map(({ preview }) => preview), [cuts]))
  const pictures = useMemo(() => cuts.map(({ preview }) => pixelsOf(images.get(preview))), [cuts, images])
  const split = useMemo(() => pictures.map((picture) => picture && effectRoles(picture, rules)), [pictures, rules])
  const counts = EFFECT_ROLES.map((_, role) => split.reduce((sum, roles) => sum + (roles?.filter((at) => at === role).length ?? 0), 0))
  const ready = pictures.every(Boolean)
  const why = !ready ? '컷을 읽는 중입니다.' : !name.trim() ? '새 이펙트 이름을 적어 주세요.'
    : !EFFECT_ROLES.some((role, i) => chosen.includes(role) && counts[i]) ? '옮길 역할을 골라 주세요.' : null

  async function make(): Promise<void> {
    setSaving(true)
    setError(null)
    const reply = await window.aixelStages.effectRoleLayers({ root, assetId }, { name: name.trim(), rules, roles: [...chosen], draftHash })
    setSaving(false)
    if (!reply.ok) return setError(reply.error)
    onMade({ assetId: reply.assetId, stageId: reply.stageId, note: `「${assetName}」의 컷을 역할별 레이어로 나눴습니다.` })
  }

  return <dialog className="fx-between fx-roles" ref={dialog} aria-label="역할별로 나누기" onCancel={(event) => {
    event.preventDefault()
    if (!saving) onClose()
  }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!why && !saving) void make()
    }}>
      <h2>역할별로 나누기</h2>
      <div className="fx-roles-cuts">
        <table>
          <thead><tr><th scope="row">원본</th>{pictures.map((picture, i) => <td key={cuts[i].id}><CutPicture picture={picture} /></td>)}</tr></thead>
          <tbody>{EFFECT_ROLES.map((role, index) => <tr key={role} data-off={!chosen.includes(role) || undefined}>
            <th scope="row"><label><input type="checkbox" checked={chosen.includes(role)} disabled={saving} onChange={(event) => {
              setChosen(event.target.checked ? [...chosen, role] : chosen.filter((other) => other !== role))
            }} /> {EFFECT_ROLE_LABELS[role]}</label><span data-testid={`role-count-${role}`}>{counts[index]}칸</span></th>
            {pictures.map((picture, i) => <td key={cuts[i].id}><CutPicture picture={picture} roles={split[i]} role={index} /></td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="fx-roles-rules">{(['flash', 'smoke', 'shard'] as const).map((key) => <label key={key}>
        <span>{RULE_LABELS[key].name}</span>
        <input type="range" aria-label={`${RULE_LABELS[key].name} 기준`} {...ROLE_RULE_LIMITS[key]} value={rules[key]} disabled={saving}
          onChange={(event) => setRules({ ...rules, [key]: event.target.valueAsNumber })} />
        <span>{RULE_LABELS[key].tells(rules[key])}</span>
      </label>)}</div>
      <div className="fx-roles-end">
        <label>새 이펙트 이름 <input className="input input-sm" value={name} maxLength={100} disabled={saving} onChange={(event) => setName(event.target.value)} /></label>
        <span role={error ? 'alert' : 'status'}>{error ?? why ?? '고른 역할만 새 이펙트로 만듭니다. 원래 이펙트는 그대로입니다.'}</span>
        <div className="fx-dialog-actions">
          <button type="button" className="ws-btn" disabled={saving} onClick={onClose}>닫기</button>
          <button type="submit" className="ws-btn" disabled={!!why || saving}>{saving ? '만드는 중' : '레이어 이펙트 만들기'}</button>
        </div>
      </div>
    </form>
  </dialog>
}

function pixelsOf(image: HTMLImageElement | undefined): ImageData | null {
  if (!image) return null
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

/** 한 컷. `roles`를 주면 `role`인 칸만 그립니다. */
function CutPicture({ picture, roles, role }: { picture: ImageData | null; roles?: Int8Array | null; role?: number }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!picture) return
    const shown = new ImageData(new Uint8ClampedArray(picture.data), picture.width, picture.height)
    roles?.forEach((at, i) => { if (at !== role) shown.data[i * 4 + 3] = 0 })
    canvas.current?.getContext('2d')?.putImageData(shown, 0, 0)
  }, [picture, roles, role])
  return <canvas ref={canvas} width={picture?.width ?? 1} height={picture?.height ?? 1} />
}
