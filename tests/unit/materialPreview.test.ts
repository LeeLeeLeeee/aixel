import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { MaterialStage } from '../../src/renderer/library/direct/MaterialStage'
import { EMPTY_TILE } from '../../src/renderer/library/TileFields'

const render = (sel: string | null, options: Partial<typeof EMPTY_TILE> = {}): string => renderToStaticMarkup(createElement(MaterialStage, {
  value: { ...EMPTY_TILE, ...options }, onChange: () => {}, sel, onSel: () => {}, busy: false, game: null, startPicture: null
})).replaceAll('<!-- -->', '')

/** 오른쪽 칸의 고르기 단추: 이름과 고른 것. */
const group = (html: string, label: string): { names: string[]; picked: string[] } => {
  const panel = html.slice(html.indexOf('<aside')), at = panel.indexOf(`role="group" aria-label="${label}"`)
  const pills = [...panel.slice(at, panel.indexOf('</div>', at)).matchAll(/<button([^>]*)>([^<]*)<\/button>/g)]
  return { names: pills.map(([, , name]) => name), picked: pills.filter(([, rest]) => rest.includes('aria-pressed="true"')).map(([, , name]) => name) }
}
/** 이어 붙인 견본의 칸 색(변형마다 다른 색). */
const cells = (html: string): string[] => [...html.matchAll(/class="new-variant" style="fill:([^"]+)" d=/g)].map(([, fill]) => fill)

it('W66g 리뷰 8 (W112): 재질의 네 선택은 고른 부분의 칸에 나오고, 그림과 이름표가 고른 값을 따른다', () => {
  const size = render('tile')
  expect(group(size, '한 칸 크기')).toEqual({ names: ['게임 기본 16px', '24px', '32px', '48px', '64px'], picked: ['게임 기본 16px'] })
  expect(size).toContain('한 칸 16×16px')
  expect(size).toContain('aria-label="한 칸 크기 직접 (px)"')
  expect(group(render('view'), '시점')).toEqual({ names: ['옆모습', '쿼터뷰', '탑다운'], picked: ['옆모습'] })
  expect(group(render('repeat'), '반복 방향')).toEqual({ names: ['가로', '세로', '모두'], picked: ['모두'] })
  expect(group(render('variants'), '변형 수')).toEqual({ names: ['1가지', '2가지', '3가지', '4가지', '5가지'], picked: ['1가지'] })

  const picked = { size: '32', view: 'quarter', repeat: 'vertical', variants: 3 } as const
  expect(group(render('tile', picked), '한 칸 크기').picked).toEqual(['32px'])
  expect(render('tile', picked)).toContain('한 칸 32×32px')
  expect(group(render('view', picked), '시점').picked).toEqual(['쿼터뷰'])
  expect(group(render('repeat', picked), '반복 방향').picked).toEqual(['세로'])
  expect(group(render('variants', picked), '변형 수').picked).toEqual(['3가지'])
  // 고르기 단추에 없는 크기는 「직접」 칸이 보입니다.
  expect(group(render('tile', { size: '20' }), '한 칸 크기').picked).toEqual([])
  expect(render('tile', { size: '20' })).toMatch(/aria-label="한 칸 크기 직접 \(px\)"[^>]*value="20"|value="20"[^>]*aria-label="한 칸 크기 직접 \(px\)"/)
})

it('고르지 않아도 견본이 반복 방향과 변형 수를 보인다', () => {
  expect(cells(render(null))).toHaveLength(9)
  expect(cells(render(null, { repeat: 'horizontal' }))).toHaveLength(3)
  expect(cells(render(null, { repeat: 'vertical' }))).toHaveLength(3)
  for (const variants of [1, 2, 3, 4]) expect(new Set(cells(render(null, { variants }))).size).toBe(variants)
})
