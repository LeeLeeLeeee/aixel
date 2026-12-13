import { useState } from 'react'
import { SET_PHASE_LABELS, SET_TEMPLATE_LABELS, SET_TEMPLATES, type SetTemplateId } from '../../shared/effectSets'
import { templateSummary } from '../../shared/effectTemplates'
import { useEffectSetNav } from './effectSetNav'

/**
 * 새 이펙트 → 「스킬 그림 묶음」(설계 3-1절): 템플릿 고르기, 만들어질 것, [묶음 만들기]. 만들면 묶음 화면을 엽니다.
 * KindFields(M33a)가 이름 칸과 검사 기준 게임을 그대로 넘깁니다.
 */
export function EffectSetTemplateFields({ root, name, gameId }: { root: string; name: string; gameId: string | null }): React.JSX.Element {
  const nav = useEffectSetNav()
  const [template, setTemplate] = useState<SetTemplateId>('fireball')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const summary = templateSummary(template)
  const setName = name.trim() || SET_TEMPLATE_LABELS[template]

  const create = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const made = await window.aixelEffectSets.create(root, { template, name: setName, gameId })
    setBusy(false)
    if (!made.ok) return setError(made.error)
    nav?.openSet(made.value.file.setId)
  }

  return (
    <div className="kind-fields effect-set-template">
      <div className="field-label">템플릿</div>
      <div className="pill-row" role="radiogroup" aria-label="템플릿">
        {SET_TEMPLATES.map((id) => (
          <button key={id} type="button" className="pill" role="radio" aria-checked={template === id} aria-pressed={template === id} onClick={() => setTemplate(id)}>
            {SET_TEMPLATE_LABELS[id]}
          </button>
        ))}
      </div>
      <p className="hint" aria-label="만들어질 것">
        만들어질 것: {summary.length ? summary.map((s) => `${SET_PHASE_LABELS[s.phase]}: ${s.name}`).join(' · ') : '빈 칸 넷(시전 → 날아감 → 맞음 → 사라짐)'}
        <br />
        {summary.length ? `값 이펙트 ${summary.length}개와 묶음 1개` : '묶음 1개'} · 이름 「{setName}」
      </p>
      <div className="new-asset-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>{busy ? '만드는 중…' : '묶음 만들기'}</button>
      </div>
      <p className="hint" role="status">{error ?? ''}</p>
    </div>
  )
}
