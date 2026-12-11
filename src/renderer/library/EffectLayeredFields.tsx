import { useEffect, useState } from 'react'
import type { EffectTemplate, EffectTemplateReply } from '../../shared/effectLayerTemplates'
import type { EffectLayeredRequest, LoopLayer } from '../../shared/layered/types'
import { lastsLabel } from '../layers/effectLayerModel'

/** What the person picked for a layered effect: an empty document or a template (m38 3-1, 시안 v2 1판). */
export interface EffectLayeredChoice {
  start: 'empty' | 'template'
  templateId: string | null
}

export const EFFECT_LAYERED_START: EffectLayeredChoice = { start: 'template', templateId: null }

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '프레임', scroll: '흐르는 그림', values: '값' }

const layerWords = (layer: LoopLayer): string =>
  `${KIND_WORDS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''} · ${layer.play?.behind ? '뒤' : '앞'} · ${layer.play ? lastsLabel(layer.play.lasts) : ''}`

/** `layered` of the new effect request, or why it cannot be made yet. */
export function effectLayeredRequestFor(choice: EffectLayeredChoice, template: EffectTemplate | null): { layered?: EffectLayeredRequest; why: string | null } {
  if (choice.start === 'empty') return { layered: { template: 'empty' }, why: null }
  if (!template) return { why: '템플릿을 골라 주세요.' }
  if (template.builtin) return { layered: { template: template.template }, why: null }
  return { layered: { template: 'empty', own: { id: template.id, name: template.name, anchor: template.anchor, canvas: template.canvas, layers: template.layers } }, why: null }
}

/**
 * 새 이펙트 「레이어로 만들기」: 빈 레이어 문서로 / 템플릿에서 → 마법진, 폭발, 내가 만든 템플릿. 캔버스 가로·세로만 묻고,
 * 고른 템플릿이 캔버스와 요청 글을 채웁니다(`onTemplate`). 만들면 바로 레이어 편집으로 갑니다.
 */
export function EffectLayeredFields({ root, choice, width, height, onChange, onTemplate, onSize }: {
  root: string
  choice: EffectLayeredChoice
  width: string
  height: string
  onChange: (choice: EffectLayeredChoice) => void
  /** `refresh`: the picked template was renamed or removed in 템플릿 관리; keep the form as it is. */
  onTemplate: (template: EffectTemplate | null, options?: { refresh: boolean }) => void
  onSize: (size: { width: string; height: string }) => void
}): React.JSX.Element {
  const [list, setList] = useState<EffectTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [manage, setManage] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void window.aixelEffectTemplates.list(root).then((reply) => {
      if (!active) return
      if (!reply.ok) return setError(reply.error)
      setError(null)
      setList(reply.value)
    })
    return () => { active = false }
  }, [root])
  const picked = list?.find((t) => t.id === choice.templateId) ?? null
  useEffect(() => setName(picked?.name ?? ''), [picked?.id, picked?.name])
  const pick = (template: EffectTemplate): void => {
    onChange({ ...choice, templateId: template.id })
    onTemplate(template)
  }
  // M45 템플릿 관리 (소품 템플릿과 같은 모양): 내가 만든 템플릿만 이름, 순서, 지우기. 기본 템플릿은 맨 위에 그대로.
  const act = async (work: Promise<EffectTemplateReply<EffectTemplate[]>>): Promise<void> => {
    setBusy(true)
    const reply = await work
    setBusy(false)
    if (!reply.ok) return setError(reply.error)
    setError(null)
    setList(reply.value)
    if (!choice.templateId) return
    const still = reply.value.find((t) => t.id === choice.templateId) ?? null
    if (!still) onChange({ ...choice, templateId: null })
    // Only the held template changes (a new name goes into the request); the canvas and request text stay as typed.
    onTemplate(still, { refresh: true })
  }
  const own = list?.filter((t) => !t.builtin) ?? []
  const ownIndex = picked && !picked.builtin ? own.indexOf(picked) : -1
  const mine = ownIndex >= 0
  return (
    <div className="prop-layered">
      <div className="field-label">어디서 시작할까요</div>
      <div className="pill-row">
        <button type="button" className="pill" aria-pressed={choice.start === 'empty'} onClick={() => { onChange({ start: 'empty', templateId: null }); onTemplate(null) }}>빈 레이어 문서로</button>
        <button type="button" className="pill" aria-pressed={choice.start === 'template'} onClick={() => onChange({ ...choice, start: 'template' })}>템플릿에서</button>
      </div>
      <p className="hint">{choice.start === 'empty'
        ? '레이어 없이 시작합니다. 레이어 편집에서 하나씩 더하고 그림을 채웁니다.'
        : '레이어 이름, 종류, 앞뒤, 얼마나 트나가 채워진 채로 시작합니다. 그림 칸은 비어 있습니다.'}</p>
      {choice.start === 'template' ? <>
        <div className="prop-template-head">
          <div className="field-label">템플릿</div>
          <button type="button" className="btn btn-sm" aria-expanded={manage} onClick={() => setManage(!manage)}>{manage ? '템플릿 관리 접기' : '템플릿 관리'}</button>
        </div>
        <div className="prop-templates" aria-label="이펙트 템플릿">
          {list === null ? <p className="hint">{error ?? '읽는 중입니다…'}</p> : list.map((template) => (
            <button key={template.id} type="button" className="pill" aria-pressed={template.id === choice.templateId} onClick={() => pick(template)}>
              <strong>{template.name}</strong>
              <span className="hint">레이어 {template.layers.length}개 · {template.canvas.width}×{template.canvas.height} · {template.builtin ? '기본' : '내가 만듦'}</span>
            </button>
          ))}
        </div>
        {picked ? <div className="prop-template-layers" aria-label="고른 템플릿의 레이어 (위가 앞)">
          <span className="hint">{picked.name} · 레이어 {picked.layers.length}개 · 위가 앞</span>
          <ol>{picked.layers.map((layer) => <li key={layer.id}><span className="chip chip-wait">{layerWords(layer)}</span> {layer.name}</li>)}</ol>
        </div> : <p className="hint">템플릿을 누르면 레이어 구성이 여기 나옵니다.</p>}
        {manage ? <div className="prop-template-manage" aria-label="템플릿 관리">
          <label className="hint">고른 템플릿 이름
            <input className="input input-sm" aria-label="템플릿 이름" maxLength={40} disabled={!mine} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="pill-row">
            <button type="button" className="btn btn-sm" disabled={busy || !mine || !name.trim() || name.trim() === picked?.name}
              onClick={() => picked && void act(window.aixelEffectTemplates.rename(root, picked.id, name))}>이름 바꾸기</button>
            <button type="button" className="btn btn-sm" disabled={busy || !mine}
              onClick={() => picked && void act(window.aixelEffectTemplates.remove(root, picked.id))}>지우기</button>
            <button type="button" className="btn btn-sm" disabled={busy || !mine || ownIndex <= 0}
              onClick={() => picked && void act(window.aixelEffectTemplates.move(root, picked.id, -1))}>위로</button>
            <button type="button" className="btn btn-sm" disabled={busy || !mine || ownIndex >= own.length - 1}
              onClick={() => picked && void act(window.aixelEffectTemplates.move(root, picked.id, 1))}>아래로</button>
          </div>
          <p className="hint" role="status">{error ?? (picked?.builtin
            ? '기본 템플릿은 이름과 순서를 바꾸지 않습니다. 내가 만든 템플릿을 고르면 바꿀 수 있습니다.'
            : '내 이펙트를 템플릿으로: 레이어 편집의 [템플릿으로 저장]. 그림은 빼고 레이어 구성과 요청 글만 저장합니다.')}</p>
        </div> : null}
      </> : null}
      <div className="field-label">캔버스</div>
      <div className="size-row">
        <label className="size-field"><span className="hint">가로</span>
          <input className="input input-sm" inputMode="numeric" aria-label="캔버스 가로" value={width} onChange={(e) => onSize({ width: e.target.value.replace(/[^0-9]/g, ''), height })} /></label>
        <label className="size-field"><span className="hint">세로</span>
          <input className="input input-sm" inputMode="numeric" aria-label="캔버스 세로" value={height} onChange={(e) => onSize({ width, height: e.target.value.replace(/[^0-9]/g, '') })} /></label>
      </div>
      <p className="hint">{picked && (String(picked.canvas.width) !== width || String(picked.canvas.height) !== height)
        ? `템플릿 크기(${picked.canvas.width}×${picked.canvas.height})와 다릅니다. 기준점은 가운데로 가고 레이어는 같이 옮겨집니다.`
        : '기준점과 레이어 위치는 레이어 편집에서 고칩니다.'}</p>
    </div>
  )
}
