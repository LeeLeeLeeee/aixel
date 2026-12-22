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

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '컷', scroll: '흐르는 그림', values: '값' }

const layerWords = (layer: LoopLayer): string =>
  `${KIND_WORDS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''} · ${layer.play?.behind ? '뒤' : '앞'} · ${layer.play ? lastsLabel(layer.play.lasts) : ''}`

/** `layered` of the new effect request, or why it cannot be made yet. */
export function effectLayeredRequestFor(choice: EffectLayeredChoice, template: EffectTemplate | null): { layered?: EffectLayeredRequest; why: string | null } {
  if (choice.start === 'empty') return { layered: { template: 'empty' }, why: null }
  if (!template) return { why: '템플릿 선택 필요' }
  if (template.builtin) return { layered: { template: template.template }, why: null }
  return { layered: { template: 'empty', own: { id: template.id, name: template.name, anchor: template.anchor, canvas: template.canvas, layers: template.layers } }, why: null }
}

/** 이펙트 템플릿 목록과 고른 것. `onChange`에는 이름이 바뀌었거나 지워진 고른 템플릿이 옵니다. */
export function useEffectTemplates(root: string, choice: EffectLayeredChoice, shown: boolean, onChange: (template: EffectTemplate | null) => void) {
  const [list, setList] = useState<EffectTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!shown) return
    let active = true
    void window.aixelEffectTemplates.list(root).then((reply) => {
      if (!active) return
      if (!reply.ok) return setError(reply.error)
      setError(null)
      setList(reply.value)
    })
    return () => { active = false }
  }, [root, shown])
  const picked = list?.find((t) => t.id === choice.templateId) ?? null
  const act = async (work: Promise<EffectTemplateReply<EffectTemplate[]>>): Promise<void> => {
    setBusy(true)
    const reply = await work
    setBusy(false)
    if (!reply.ok) return setError(reply.error)
    setError(null)
    setList(reply.value)
    if (choice.templateId) onChange(reply.value.find((t) => t.id === choice.templateId) ?? null)
  }
  return { list, error, busy, picked, act }
}
type Templates = ReturnType<typeof useEffectTemplates>

/** 새 레이어 이펙트의 아래 띠: 빈 레이어와 템플릿. 템플릿은 캔버스와 요청 글을 그 값으로 채웁니다. */
export function EffectTemplateStrip({ choice, templates: { list, error }, disabled, open, onPick, onOpen }: {
  choice: EffectLayeredChoice
  templates: Templates
  disabled: boolean
  open: boolean
  onPick: (choice: EffectLayeredChoice, template: EffectTemplate | null) => void
  onOpen: () => void
}): React.JSX.Element {
  return <div className="new-strip" role="group" aria-label="시작 방식">
    <button type="button" aria-pressed={choice.start === 'empty'} title="레이어 없음" disabled={disabled}
      onClick={() => onPick({ start: 'empty', templateId: null }, null)}><b aria-hidden="true">▱</b><span>빈 레이어</span></button>
    {list === null ? <span>{error ?? '템플릿 읽는 중…'}</span> : <div role="group" aria-label="이펙트 템플릿">
      {list.map((template) => <button key={template.id} type="button" aria-pressed={template.id === choice.templateId} disabled={disabled}
        title={`레이어 ${template.layers.length}개 · ${template.canvas.width}×${template.canvas.height} · ${template.builtin ? '기본' : '내가 만듦'}`}
        onClick={() => onPick({ start: 'template', templateId: template.id }, template)}><b aria-hidden="true">▤</b><span>{template.name}</span></button>)}
    </div>}
    <button type="button" aria-pressed={open} onClick={onOpen}><b aria-hidden="true">⋯</b><span>템플릿 관리</span></button>
  </div>
}

/** 고른 템플릿의 레이어와, 내가 만든 템플릿의 이름과 차례 관리. 기본 템플릿은 맨 위에 그대로 있습니다. */
export function EffectTemplatePanel({ root, templates: { list, error, busy, picked, act } }: { root: string; templates: Templates }): React.JSX.Element {
  const [name, setName] = useState('')
  useEffect(() => setName(picked?.name ?? ''), [picked?.id, picked?.name])
  const own = list?.filter((t) => !t.builtin) ?? []
  const index = picked ? own.indexOf(picked) : -1
  const mine = index >= 0
  return <div className="prop-template-manage" role="group" aria-label="템플릿 관리">
    {picked ? <div role="group" aria-label="고른 템플릿의 레이어 (위가 앞)" className="new-layers">
      <span className="hint">{picked.name} · 레이어 {picked.layers.length}개 · 위가 앞{picked.builtin ? ' · 기본 · 이름과 순서 고정' : ''}</span>
      <ol>{picked.layers.map((layer) => <li key={layer.id}><span className="chip chip-wait">{layerWords(layer)}</span> {layer.name}</li>)}</ol>
    </div> : <p className="hint">아래 띠에서 템플릿을 고르세요.</p>}
    <label className="hint">고른 템플릿 이름
      <input className="input input-sm" aria-label="템플릿 이름" maxLength={40} disabled={!mine} value={name} onChange={(e) => setName(e.target.value)} />
    </label>
    <div className="pill-row">
      <button type="button" className="btn" disabled={busy || !mine || !name.trim() || name.trim() === picked?.name}
        onClick={() => picked && void act(window.aixelEffectTemplates.rename(root, picked.id, name))}>이름 바꾸기</button>
      <button type="button" className="btn" disabled={busy || !mine}
        onClick={() => {
          if (picked && window.confirm(`「${picked.name}」 이펙트 템플릿을 지울까요?`)) void act(window.aixelEffectTemplates.remove(root, picked.id))
        }}>지우기</button>
      <button type="button" className="btn" disabled={busy || !mine || index <= 0}
        onClick={() => picked && void act(window.aixelEffectTemplates.move(root, picked.id, -1))}>위로</button>
      <button type="button" className="btn" disabled={busy || !mine || index >= own.length - 1}
        onClick={() => picked && void act(window.aixelEffectTemplates.move(root, picked.id, 1))}>아래로</button>
    </div>
    {error ? <p className="hint hint-warn" role="status">{error}</p> : null}
  </div>
}
