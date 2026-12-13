import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { EMPTY_TILE, TileFields } from '../../src/renderer/library/TileFields'

const diagrams = (options: Partial<typeof EMPTY_TILE>) => {
  const html = renderToStaticMarkup(createElement(TileFields, {
    kind: 'material', form: { ...EMPTY_TILE, ...options }, profile: null, outputs: [], onChange: () => {}
  }))
  return [...html.matchAll(/<svg[^>]*>(.*?)<\/svg>/g)].map(([, drawing]) => drawing)
}

it('재질의 네 선택지를 바꾸면 각각의 예시 그림이 바뀜', () => {
  const initial = diagrams({})
  expect(initial).toHaveLength(4)
  expect(diagrams({ size: '64' })[0]).not.toBe(initial[0])
  const views = [initial[1], diagrams({ view: 'top-down' })[1], diagrams({ view: 'quarter' })[1]]
  expect(new Set(views).size).toBe(3)
  const repeats = [initial[2], diagrams({ repeat: 'horizontal' })[2], diagrams({ repeat: 'vertical' })[2]]
  expect(new Set(repeats).size).toBe(3)
  const variants = [1, 2, 3, 4].map((count) => diagrams({ variants: count })[3])
  expect(new Set(variants).size).toBe(4)
})
