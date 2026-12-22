import { useEffect, useMemo, useState } from 'react'
import type { CleanupAdviceRequest, PixelTaskAction, PixelTaskView } from '../../../shared/characterTasks'
import { cleanCellSpans, modelProblem, type CleanupOption, type CleanupOverrides, type CleanupReview } from '../../../shared/runs'
import { loadImage, pixels } from '../../common/images'
import { CleanRulesCard, CleanupReviewCard } from '../Cards'
import { useCleanupColorSpans, type Mark } from '../Picture'
import { cleanupGaps, cleanupGroups, type CleanupFocus } from '../stageModel'
import { cleanupAdviceRequest, cleanupChangedRules, explicitCleanupOverrides, keepCleanup } from './cleanupSelection'

export type PixelCleanupFocus = CleanupFocus | { kind: 'changed'; key: string }

export function usePixelCleanupMarks(review: CleanupReview | null, source: string | null, focus: PixelCleanupFocus | null): Mark[] {
  const colorSpans = useCleanupColorSpans(source, focus?.kind === 'color' ? focus.color : null)
  return useMemo(() => {
    if (!review || !focus) return []
    const { plan } = review
    const spans = (() => {
      switch (focus.kind) {
        case 'color': return colorSpans
        case 'gap': return cleanupGaps(plan)[focus.index] ?? []
        case 'candidate': return cleanCellSpans(plan.candidates.find(({ id }) => id === focus.id)?.cells ?? '')
        case 'rule': return plan.candidates.flatMap(({ options }) => options
          .filter(({ rule }) => rule === focus.rule).flatMap(({ cells }) => cleanCellSpans(cells)))
        case 'changed': return cleanupChangedRules(review).find(({ key }) => key === focus.key)?.cells.flatMap(cleanCellSpans) ?? []
      }
    })()
    return spans.length ? [{
      key: 'cleanup-location', cell: spans[0], spans, strong: true, outline: true, location: true,
      label: focus.kind === 'gap' ? '빈 틈' : null
    }] : []
  }, [review, focus, colorSpans])
}

function optionDetail(option: CleanupOption, source: ImageData | null): React.JSX.Element | null {
  const spans = cleanCellSpans(option.cells)
  const first = spans[0]
  if (!first) return null
  const count = spans.reduce((sum, { width }) => sum + width, 0)
  const original = new Set<string>()
  if (source) {
    for (const { x, y, width } of spans) {
      for (let i = (y * source.width + x) * 4, end = i + width * 4; i < end; i += 4) {
        original.add(source.data[i + 3] ? `#${[source.data[i], source.data[i + 1], source.data[i + 2]]
          .map((value) => value.toString(16).padStart(2, '0')).join('')}` : '투명')
      }
    }
  }
  return <p className="hint">
    ({first.x}, {first.y}){count > 1 ? '부터' : ''} · {count.toLocaleString()}칸
    {original.size > 0 ? ` · 원본 ${[...original].join(', ')} → ${option.color ?? '지움'}` : ''}
  </p>
}

export function PixelChoices({ pixel, focus, onFocus, onAction, onAdvice, busy, adviceBusy, error, adviceError }: {
  pixel: PixelTaskView
  focus: PixelCleanupFocus | null
  onFocus: (focus: PixelCleanupFocus | null) => void
  onAction: (action: Extract<PixelTaskAction, { kind: 'select' | 'applyAdvice' }>) => void
  onAdvice: (request: CleanupAdviceRequest) => void
  busy: boolean
  adviceBusy: boolean
  error?: string | null
  adviceError?: string | null
}): React.JSX.Element {
  const { sourceHash, sourcePreview, review, clash } = pixel
  const { plan, ai, previewRevision } = review
  const [scope, setScope] = useState<CleanupOption['rule'] | null>(null)
  const [model, setModel] = useState('')
  const [optionsSource, setOptionsSource] = useState<{ src: string; image: ImageData } | null>(null)
  const candidateOpen = focus?.kind === 'candidate'
  useEffect(() => {
    if (!candidateOpen || !sourcePreview) return
    let live = true
    void loadImage(sourcePreview).then((image) => {
      if (live) setOptionsSource({ src: sourcePreview, image: pixels(image) })
    }).catch(() => { if (live) setOptionsSource(null) })
    return () => { live = false }
  }, [candidateOpen, sourcePreview])

  const groups = useMemo(() => cleanupGroups(plan), [plan])
  const gaps = useMemo(() => cleanupGaps(plan), [plan])
  const rules = useMemo(() => cleanupChangedRules(review), [review])
  const overrides = explicitCleanupOverrides(review)
  const changedCount = rules.reduce((sum, { count }) => sum + count, 0)
  const chosenRule = rules.find(({ key }) => focus?.kind === 'changed' && focus.key === key) ?? null
  const effectiveScope = groups.find(({ rule }) => rule === scope)?.rule ?? null
  const adviceRequest = cleanupAdviceRequest(sourceHash, review, model, effectiveScope)
  const adviceWhy = modelProblem(adviceRequest.choice.model)
  const hasAdvice = Boolean(ai.outline) || Object.keys(ai.recommendations).length > 0
  const canAsk = plan.candidates.length > 0 || plan.outline !== null
  const blocked = busy || clash !== null
  const controlSize = { minHeight: 36 }
  const select = (next: CleanupOverrides): void => onAction({ kind: 'select', sourceHash, previewRevision, overrides: next })

  return <>
    <CleanupReviewCard review={{ ...review, overrides }} groups={groups} gaps={gaps}
      focus={focus?.kind === 'changed' ? null : focus} onFocus={onFocus}
      busy={blocked} error={error ?? null} onPreview={select}
      task={{
        clearFocus: () => onFocus(null),
        describeOption: (option) => optionDetail(option, optionsSource?.src === sourcePreview ? optionsSource.image : null)
      }} />
    <section className="card" aria-label="정리 선택과 AI 추천">
      <p className="hint">이어 쓸 그림 · 게임 크기로 바꾼 원본 · 직접 칠한 작업본 유지</p>
      <p className="hint" role="status">
        {Object.keys(review.selection.options).length.toLocaleString()}개 후보 고침 · 바뀐 픽셀 {changedCount.toLocaleString()}개
      </p>
      <div className="run-actions">
        <button type="button" className="btn" style={controlSize} disabled={blocked} onClick={() => select(keepCleanup(plan))}>
          모두 그대로 두기
        </button>
        <span className="hint">후보 선택만 초기화합니다.</span>
      </div>
      {canAsk ? (
        <details>
          <summary style={{ lineHeight: '36px' }}>{ai.requested ? 'AI 추천 다시 받기' : 'AI 추천 받기'}</summary>
          <form onSubmit={(event) => {
            event.preventDefault()
            if (blocked || adviceBusy || adviceWhy) return
            onAdvice(adviceRequest)
          }}>
            <div className="run-actions">
              <label className="run-pick">
                <span className="hint">추천 범위</span>
                <select className="input input-sm" style={controlSize} value={effectiveScope ?? ''} disabled={blocked || adviceBusy}
                  onChange={({ currentTarget }) => setScope(groups.find(({ rule }) => rule === currentTarget.value)?.rule ?? null)}>
                  <option value="">정리 후보 전체</option>
                  {groups.map(({ rule, label, entries }) => <option key={rule} value={rule}>{label} · {entries.length.toLocaleString()}개</option>)}
                </select>
              </label>
              <label className="run-pick">
                <span className="hint">Codex 모델</span>
                <input className="input input-sm" style={controlSize} value={model} placeholder="CLI 기본 모델" disabled={blocked || adviceBusy}
                  onChange={({ currentTarget }) => setModel(currentTarget.value)} />
              </label>
              <button type="submit" className="btn" style={controlSize} disabled={blocked || adviceBusy || adviceWhy !== null}>AI 추천 보내기</button>
            </div>
            {adviceWhy ? <p className="hint" role="status">{adviceWhy}</p> : null}
          </form>
        </details>
      ) : null}
      <p className="hint" role="status">
        {adviceBusy ? 'AI 추천 받는 중' : ai.status === 'completed' ? 'AI 추천 도착 · 현재 선택 유지'
          : ai.status === 'unavailable' ? 'AI 추천 실패' : canAsk ? '' : '추천받을 후보 없음'}
      </p>
      {ai.warnings?.map((warning, index) => <p key={index} className="hint hint-warn">{warning}</p>)}
      {adviceError ? <p className="hint hint-warn" role="alert">{adviceError}</p> : null}
      <div className="run-actions">
        <button type="button" className="btn" style={controlSize} disabled={blocked || adviceBusy || !hasAdvice}
          onClick={() => onAction({ kind: 'applyAdvice', sourceHash, previewRevision })}>AI 추천 적용</button>
      </div>
    </section>
    <CleanRulesCard rules={rules} selected={chosenRule} onSelect={(key) => onFocus(key ? { kind: 'changed', key } : null)}
      waiting={false} firstRun={false} skippable={false} candidateReview />
  </>
}
