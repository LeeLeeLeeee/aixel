import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { propFromItemPlan, type ItemForProp } from '../../../shared/propFromItem'
import '../../common/pixelSize.css'

/** 「이 판으로 소품 만들기」: shows how the item stands on the prop's canvas before the copy is made. */
export function PropFromItemDialog({ root, assetId, onClose, onMade }: {
  root: string
  assetId: string
  onClose: () => void
  onMade: (made: { assetId: string; stageId: string; note: string }) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [item, setItem] = useState<ItemForProp | null>(null)
  const [name, setName] = useState('')
  const [tile, setTile] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    let reading = true
    void window.aixelStages.itemForProp({ root, assetId }).then((reply) => {
      if (!reading) return
      if (!reply.ok) return setError(reply.error)
      setItem(reply.item)
      setName(`${reply.item.name} 소품`)
      setTile(String(reply.item.tileSize))
    })
    return () => { reading = false }
  }, [root, assetId])
  const plan = item && propFromItemPlan(item, Number(tile))
  const why = typeof plan === 'string' ? plan : !name.trim() ? '새 소품 이름을 적어 주세요.' : null
  const make = async (): Promise<void> => {
    if (!item) return
    setSaving(true)
    setError(null)
    const reply = await window.aixelStages.propFromItem({ root, assetId }, { version: item.version, name, tileSize: Number(tile) })
    setSaving(false)
    if (!reply.ok) return setError(reply.error)
    onMade({ assetId: reply.assetId, stageId: reply.stageId, note: `「${item.name}」 ${item.version}판의 그림으로 소품을 만들었습니다.` })
  }
  const at = (x: number, y: number): CSSProperties =>
    plan && typeof plan !== 'string' ? { left: `${100 * x / plan.canvas.width}%`, top: `${100 * y / plan.canvas.height}%` } : {}
  return <dialog className="card pixel-size-dialog" ref={dialog} aria-label="이 판으로 소품 만들기" onCancel={(event) => {
    event.preventDefault()
    if (!saving) onClose()
  }}>
    <div>
      {item && plan && typeof plan !== 'string' && <div role="img" aria-label="소품 그림판 미리보기" style={{
        position: 'relative', width: 'min(100%, 320px)', aspectRatio: `${plan.canvas.width} / ${plan.canvas.height}`, outline: '1px solid #777',
        backgroundImage: 'linear-gradient(to right, #7776 1px, transparent 1px), linear-gradient(to bottom, #7776 1px, transparent 1px)',
        backgroundSize: `${100 * plan.settings.tileSize / plan.canvas.width}% ${100 * plan.settings.tileSize / plan.canvas.height}%`
      }}>
        <img src={item.png} alt="" draggable={false} style={{ position: 'absolute', ...at(plan.shift.x, plan.shift.y), width: `${100 * item.size / plan.canvas.width}%`, imageRendering: 'pixelated' }} />
        <span className="f3-mark f3-mark-anchor" title="기준점" style={at(plan.anchor.x, plan.anchor.y)} />
      </div>}
    </div>
    <div>
      <h2>이 판으로 소품 만들기</h2>
      <label>새 소품 이름 <input className="input" value={name} maxLength={100} disabled={!item || saving} onChange={(event) => setName(event.target.value)} /></label>
      <label>한 칸(px) <input className="input" type="number" min={8} max={64} value={tile} disabled={!item || saving} onChange={(event) => setTile(event.target.value)} /></label>
      {item && plan && typeof plan !== 'string' && <p>그림판 {plan.canvas.width}×{plan.canvas.height}px · 기준점 {plan.anchor.x}, {plan.anchor.y}</p>}
      {item && <p>{item.version}판의 그림을 그대로 복사합니다. 만든 소품을 고쳐도 아이템은 바뀌지 않습니다.</p>}
      {(error ?? (item && why)) && <p role="alert" className="hint-warn">{error ?? why}</p>}
      <div className="pixel-size-actions">
        <button type="button" className="btn" disabled={saving} onClick={onClose}>닫기</button>
        <button type="button" className="btn btn-primary" disabled={!item || !!why || saving} onClick={() => void make()}>{saving ? '만드는 중' : '소품 만들기'}</button>
      </div>
    </div>
  </dialog>
}
