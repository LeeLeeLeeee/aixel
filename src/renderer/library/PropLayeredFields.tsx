import { useEffect, useState } from 'react'
import type { LayeredRequest, LoopLayer } from '../../shared/layered/types'
import type { PropTemplate, PropTemplateReply } from '../../shared/propTemplates'

/** What the person picked for a prop: one picture, or layers from an empty document or a template. */
export interface PropLayeredChoice {
  layered: boolean
  start: 'empty' | 'template'
  templateId: string | null
}

export const ONE_PICTURE: PropLayeredChoice = { layered: false, start: 'template', templateId: null }

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '컷', scroll: '흐르는 그림', values: '값' }

const layerWords = (layer: LoopLayer): string => `${KIND_WORDS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''}${layer.base ? ' · 바탕' : ''}`

/** `layered` of the new prop request, or why it cannot be made yet (m37-layers.md 3-1). */
export function layeredRequestFor(choice: PropLayeredChoice, template: PropTemplate | null, exitFrame: boolean): { layered?: LayeredRequest; why: string | null } {
  if (!choice.layered) return { why: null }
  if (exitFrame) return { why: '문틀 · 한 장 그림만' }
  if (choice.start === 'empty') return { layered: { template: 'empty' }, why: null }
  if (!template) return { why: '템플릿 선택 필요' }
  if (template.builtin) return { layered: { template: template.template }, why: null }
  return { layered: { template: 'empty', own: { id: template.id, name: template.name, layers: template.layers } }, why: null }
}

/**
 * 새 소품 「그림 구성」(시안 v2 새 소품 시작): 한 장 그림 / 레이어로 만들기 → 빈 레이어 문서로 / 템플릿에서 →
 * 템플릿 목록(누른 뒤에만). 템플릿을 고르면 `onTemplate`이 소품 설정과 바탕 요청을 그 값으로 채웁니다. 템플릿 관리는 접어 둡니다.
 */
export function PropLayeredFields({ root, choice, onChange, onTemplate }: {
  root: string
  choice: PropLayeredChoice
  onChange: (choice: PropLayeredChoice) => void
  onTemplate: (template: PropTemplate | null) => void
}): React.JSX.Element {
  const [list, setList] = useState<PropTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const showList = choice.layered && choice.start === 'template'

  useEffect(() => {
    if (!showList) return
    let active = true
    void window.aixelPropTemplates.list(root).then((reply) => {
      if (!active) return
      if (!reply.ok) return setError(reply.error)
      setError(null)
      setList(reply.value)
    })
    return () => { active = false }
  }, [root, showList])

  const picked = list?.find((t) => t.id === choice.templateId) ?? null
  useEffect(() => setName(picked?.name ?? ''), [picked?.id, picked?.name])
  // The settings follow the picked template; a template gone from the list unpicks it.
  useEffect(() => {
    if (!showList || !list) return
    if (choice.templateId && !picked) onChange({ ...choice, templateId: null })
  }, [showList, list, choice, picked, onChange])

  const pick = (template: PropTemplate): void => {
    onChange({ ...choice, templateId: template.id })
    onTemplate(template)
  }
  const act = async (work: Promise<PropTemplateReply<PropTemplate[]>>): Promise<void> => {
    setBusy(true)
    const reply = await work
    setBusy(false)
    if (!reply.ok) return setError(reply.error)
    setError(null)
    setList(reply.value)
  }
  const index = picked && list ? list.indexOf(picked) : -1

  return (
    <div className="prop-layered">
      <div className="field-label">그림 구성</div>
      <div className="pill-row">
        <button type="button" className="pill" aria-pressed={!choice.layered} onClick={() => { onChange({ ...choice, layered: false, templateId: null }); onTemplate(null) }}>한 장 그림</button>
        <button type="button" className="pill" aria-pressed={choice.layered} onClick={() => onChange({ ...choice, layered: true })}>레이어로 만들기</button>
      </div>
      <p className="hint">{choice.layered ? '바탕 + 레이어 · 움직임' : '한 장 · 움직임 없음'}</p>
      {choice.layered ? <>
        <div className="field-label">시작 방식</div>
        <div className="pill-row">
          <button type="button" className="pill" aria-pressed={choice.start === 'empty'} onClick={() => { onChange({ ...choice, start: 'empty', templateId: null }); onTemplate(null) }}>빈 레이어 문서로</button>
          <button type="button" className="pill" aria-pressed={choice.start === 'template'} onClick={() => onChange({ ...choice, start: 'template' })}>템플릿에서</button>
        </div>
        <p className="hint">{choice.start === 'empty' ? '바탕부터' : '레이어 구성 · 그림 비어 있음'}</p>
      </> : null}
      {showList ? <>
        <div className="field-label">템플릿</div>
        <div className="prop-templates" aria-label="소품 템플릿">
          {list === null ? <p className="hint">{error ?? '템플릿 읽는 중…'}</p> : list.map((template) => (
            <button key={template.id} type="button" className="pill" aria-pressed={template.id === choice.templateId} onClick={() => pick(template)}>
              <strong>{template.name}</strong>
              <span className="hint">레이어 {template.layers.length}개{template.settings.light ? ' · 빛 켬' : ''} · {template.builtin ? '기본' : '내가 만듦'}</span>
            </button>
          ))}
        </div>
        <div className="prop-template-layers" tabIndex={picked ? 0 : undefined}>
          {picked ? <div role="group" aria-label="고른 템플릿의 레이어 (위가 앞)">
            <span className="hint">{picked.name} · 레이어 {picked.layers.length}개 · 위가 앞{picked.builtin ? ' · 기본 · 지우기 불가' : ''}</span>
            <ol>{picked.layers.map((layer) => <li key={layer.id}><span className="chip chip-wait">{layerWords(layer)}</span> {layer.name}</li>)}</ol>
          </div> : null}
        </div>
        {list !== null && error ? <p className="hint hint-warn" role="status">{error}</p> : null}
        <details className="prop-template-more">
          <summary>더 보기 <span className="hint">템플릿 관리</span></summary>
          <div className="prop-template-manage" aria-label="템플릿 관리">
            <label className="hint">고른 템플릿 이름
              <input className="input input-sm" aria-label="템플릿 이름" maxLength={40} disabled={!picked} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="pill-row">
              <button type="button" className="btn" disabled={busy || !picked || !name.trim() || name.trim() === picked.name}
                onClick={() => picked && void act(window.aixelPropTemplates.rename(root, picked.id, name))}>이름 바꾸기</button>
              <button type="button" className="btn" disabled={busy || !picked || picked.builtin}
                onClick={() => {
                  if (picked && window.confirm(`「${picked.name}」 소품 템플릿을 지울까요?`)) void act(window.aixelPropTemplates.remove(root, picked.id))
                }}>지우기</button>
              <button type="button" className="btn" disabled={busy || !picked || index <= 0}
                onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, -1))}>위로</button>
              <button type="button" className="btn" disabled={busy || !picked || !list || index >= list.length - 1}
                onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, 1))}>아래로</button>
              <button type="button" className="btn" disabled={busy} onClick={() => void act(window.aixelPropTemplates.restoreDefaults(root))}>기본 템플릿 되살리기</button>
            </div>
          </div>
        </details>
      </> : null}
    </div>
  )
}
