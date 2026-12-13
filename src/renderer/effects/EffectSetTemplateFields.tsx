import { SET_PHASE_LABELS, SET_TEMPLATE_LABELS, SET_TEMPLATES, type SetTemplateId } from '../../shared/effectSets'
import { templateSummary } from '../../shared/effectTemplates'

/** The set's name: the one typed, else the template's. */
export const setNameFor = (name: string, template: SetTemplateId): string => name.trim() || SET_TEMPLATE_LABELS[template]

/**
 * 새 이펙트 → 「스킬 그림 묶음」(설계 3-1절): 템플릿 고르기와 만들어질 것. KindFields(M33a)가 이름 칸을 그대로 넘깁니다.
 * W66g 리뷰 7: 「묶음 만들기」는 새 에셋 만들기 화면 아래 고정 줄의 주 단추입니다(`NewAssetScreen`이 만들고 묶음 화면을 엽니다).
 */
export function EffectSetTemplateFields({ name, template, onTemplate }: {
  name: string; template: SetTemplateId; onTemplate: (template: SetTemplateId) => void
}): React.JSX.Element {
  const summary = templateSummary(template)
  return (
    <div className="kind-fields effect-set-template">
      <div className="field-label">템플릿</div>
      <div className="pill-row" role="radiogroup" aria-label="템플릿">
        {SET_TEMPLATES.map((id) => (
          <button key={id} type="button" className="pill" role="radio" aria-checked={template === id} aria-pressed={template === id} onClick={() => onTemplate(id)}>
            {SET_TEMPLATE_LABELS[id]}
          </button>
        ))}
      </div>
      <p className="hint" aria-label="만들어질 것">
        만들어질 것: {summary.length ? summary.map((s) => `${SET_PHASE_LABELS[s.phase]}: ${s.name}`).join(' · ') : '빈 칸 넷(시전 → 날아감 → 맞음 → 사라짐)'}
        <br />
        {summary.length ? `값 이펙트 ${summary.length}개와 묶음 1개` : '묶음 1개'} · 이름 「{setNameFor(name, template)}」
      </p>
    </div>
  )
}
