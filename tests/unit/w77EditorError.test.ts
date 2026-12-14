import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ErrorDetail, errorDetailOf } from '../../src/renderer/editor/ErrorDetail'

describe('W77 Z4: an editor failure is a short line with the original error folded under 자세한 오류', () => {
  it('folds the main process errorDetail and shows nothing without one', () => {
    const failed = { ok: false, error: '컷 정보가 겹침', errorDetail: '픽셀 문서: 프레임 id가 겹칩니다 (f1)', view: null }
    const markup = renderToStaticMarkup(createElement(ErrorDetail, { detail: errorDetailOf(failed), className: 'ed-open-detail' }))
    expect(markup).toContain('<details class="ed-open-detail"><summary>자세한 오류</summary>')
    expect(markup).toContain('픽셀 문서: 프레임 id가 겹칩니다 (f1)')
    expect(markup).not.toContain('<details open')
    expect(errorDetailOf({ ok: false, error: '저장 실패', view: null })).toBeUndefined()
    expect(errorDetailOf({ ok: false, error: '저장 실패', errorDetail: '  ', view: null })).toBeUndefined()
    expect(renderToStaticMarkup(createElement(ErrorDetail, { detail: undefined, className: 'ed-msg-detail' }))).toBe('')
  })
})
