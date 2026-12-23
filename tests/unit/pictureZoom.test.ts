import { expect, it } from 'vitest'
import { fitZoom, gameZoom } from '../../src/renderer/common/pictureZoom'

it('게임 배율은 game-workbench가 여는 게임 창과 같은 정수배다', () => {
  expect(gameZoom({ width: 1920, height: 1080, ratio: 1 })).toEqual({ times: 3, zoom: 3 })
  expect(gameZoom({ width: 1440, height: 900, ratio: 2 })).toEqual({ times: 5, zoom: 2.5 })
  expect(gameZoom({ width: 400, height: 300, ratio: 1 }).times).toBe(1)
})

it('전체 맞춤은 작은 그림을 정수배로 키우고, 큰 그림은 전신이 들어오게 줄인다', () => {
  expect(fitZoom({ width: 16, height: 16 }, { width: 900, height: 500 })).toBe(31)
  expect(fitZoom({ width: 320, height: 264 }, { width: 600, height: 132 })).toBe(0.5)
})
