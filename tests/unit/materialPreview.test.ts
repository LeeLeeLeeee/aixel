import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { EMPTY_TILE, TileFields } from '../../src/renderer/library/TileFields'

const render = (options: Partial<typeof EMPTY_TILE>): string => renderToStaticMarkup(createElement(TileFields, { root: '/test', onRedoMaterial: () => {},
  kind: 'material', form: { ...EMPTY_TILE, ...options }, profile: null, profiles: [], outputs: [], onChange: () => {}
})).replaceAll('<!-- -->', '')

/** One pick's cards: each card's name, picture and whether it is the picked one, and the 「지금」 line. */
const group = (html: string, label: string) => {
  const at = html.indexOf(`aria-label="${label}"`)
  const part = html.slice(at, html.indexOf('mat-pick-now', at) + 400)
  const cards = [...part.matchAll(/<(?:button|label)[^>]*class="mat-card[^"]*"[^>]*>.*?<svg[^>]*>(.*?)<\/svg>.*?<span class="mat-card-name">(.*?)<\/span>/g)]
    .map(([whole, drawing, name]) => ({ name: name.replace(/<[^>]+>/g, ''), drawing, picked: /aria-pressed="true"|mat-card-on/.test(whole.slice(0, whole.indexOf('>'))) }))
  const now = part.match(/<p class="hint mat-pick-now">(.*?)<\/p>/)?.[1] ?? ''
  return { cards, now }
}

it('W66g 리뷰 8: 재질의 네 선택지는 선택지마다 예시 그림이 붙은 카드이고, 고른 카드와 「지금」 글이 값을 따른다', () => {
  const html = render({})
  const size = group(html, '한 칸 크기')
  expect(size.cards.map((c) => c.name)).toEqual(['게임 기본 16px', '24px', '32px', '48px', '64px', '직접 px'])
  expect(size.cards.filter((c) => c.picked).map((c) => c.name)).toEqual(['게임 기본 16px'])
  expect(size.now).toContain('한 칸 16×16px')
  const view = group(html, '시점')
  expect(view.cards.map((c) => c.name)).toEqual(['옆모습 · 게임 시점', '탑다운', '쿼터뷰'])
  const repeat = group(html, '반복 방향')
  expect(repeat.cards.map((c) => c.name)).toEqual(['가로', '세로', '모두'])
  expect(repeat.cards.find((c) => c.picked)?.name).toBe('모두')
  const variants = group(html, '변형 수')
  expect(variants.cards.map((c) => c.name)).toEqual(['1가지', '2가지', '3가지', '4가지'])
  // Every choice shows its own picture, so the choices can be compared side by side.
  for (const pick of [view, repeat, variants]) expect(new Set(pick.cards.map((c) => c.drawing)).size).toBe(pick.cards.length)
  expect(new Set(size.cards.slice(0, 5).map((c) => c.drawing)).size).toBe(5)

  const picked = render({ size: '32', view: 'quarter', repeat: 'vertical', variants: 3 })
  expect(group(picked, '한 칸 크기').cards.find((c) => c.picked)?.name).toBe('32px')
  expect(group(picked, '한 칸 크기').now).toContain('한 칸 32×32px')
  expect(group(picked, '시점').cards.find((c) => c.picked)?.name).toBe('쿼터뷰')
  expect(group(picked, '시점').now).toContain('게임 시점과 다름')
  expect(group(picked, '반복 방향').cards.find((c) => c.picked)?.name).toBe('세로')
  expect(group(picked, '변형 수').cards.find((c) => c.picked)?.name).toBe('3가지')
  // A size off the cards is the 「직접」 card's.
  expect(group(render({ size: '20' }), '한 칸 크기').cards.find((c) => c.picked)?.name).toBe('직접 px')
})
