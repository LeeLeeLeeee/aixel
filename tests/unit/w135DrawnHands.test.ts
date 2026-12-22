import { describe, expect, it } from 'vitest'
import { blankImage, setPixel } from '../../src/core/png'
import { behindDrawing, drawnHands } from '../../src/core/stages/poseHands'

const at = (x: number, y: number) => ({ x, y })
const cut = (left: [number, number], right: [number, number], found?: [number, number][], nearer: 'hand_l' | 'hand_r' = 'hand_r') =>
  ({ model: { hand_l: at(...left), hand_r: at(...right) }, shoulders: { hand_l: 20, hand_r: 20 }, nearer, ...(found && { found: found.map(([x, y]) => at(x, y)) }) })

describe('W135 그림에서 찾은 손을 캐릭터의 손에 잇는다', () => {
  it('찾은 순서와 상관없이 정면은 화면 반대쪽, 뒤는 같은 쪽 손이 된다', () => {
    const found: [number, number][] = [[20, 34], [34, 40]]
    for (const order of [found, [...found].reverse()]) {
      expect(drawnHands([cut([37, 36], [17, 43], order)], 52)).toEqual([{ hand_l: at(34, 40), hand_r: at(20, 34) }])
      expect(drawnHands([cut([18, 38], [36, 44], order)], 52)).toEqual([{ hand_l: at(20, 34), hand_r: at(34, 40) }])
    }
  })

  it('W146: 팔이 모형과 다르게 그려진 컷은 다른 컷과 같은 순서의 손을 따른다', () => {
    // 서리의 뒷면 공격: 4컷의 모형은 왼손이 몸 앞을 가로질러 가고, 그림의 왼손은 왼쪽에 남아 있다.
    const cuts = [cut([14, 21], [34, 17], [[15, 27], [39, 32]]), cut([15, 5], [41, 38], [[9, 19], [43, 34]]),
      cut([35, 21], [38, 39], [[15, 37], [43, 33]]), cut([18, 22], [40, 30], [[14, 32], [38, 33]])]
    expect(drawnHands(cuts, 62)[2]).toEqual({ hand_l: at(15, 37), hand_r: at(43, 33) })
  })

  it('W146: 순서가 뒤집힌 채 다시 받은 컷은 모형을 따른다', () => {
    const cuts = [cut([37, 36], [17, 43], [[34, 40], [20, 41]]), cut([37, 40], [17, 36], [[20, 37], [34, 40]]), cut([37, 41], [17, 37], [[34, 40], [20, 38]])]
    expect(drawnHands(cuts, 52)[1]).toEqual({ hand_l: at(34, 40), hand_r: at(20, 37) })
  })

  it('W146: 끝까지 안 보인 먼 손은 어깨 높이 차만큼 내려온다', () => {
    const side = { ...cut([28, 23], [28, 40], [[28, 35]]), shoulders: { hand_l: 5, hand_r: 20 } }
    expect(drawnHands([side], 62)).toEqual([{ hand_l: at(28, 33), hand_r: at(28, 35) }])
  })

  it('못 찾은 손은 다른 컷에서 그 손이 어긋난 만큼 옮긴다', () => {
    const hands = drawnHands([cut([37, 36], [17, 40], [[34, 38], [20, 41]]), cut([37, 40], [17, 36], [[20, 37]]), cut([37, 41], [17, 37], [])], 52)
    expect(hands[1]).toEqual({ hand_l: at(34, 42), hand_r: at(20, 37) })
    expect(hands[2]).toEqual({ hand_l: at(34, 43), hand_r: at(20, 38) })
  })

  it('모형의 두 손이 모인 컷에서 하나만 보이면 앞에 있는 손이다', () => {
    const [hands] = drawnHands([cut([30, 31], [31, 36], [[30, 32]])], 52)
    expect(hands.hand_r).toEqual(at(30, 32))
    expect(hands.hand_l).toEqual(at(30, 27))
  })

  it('가려진 손이 빈 곳에 놓이면 가장 가까운 칠한 칸으로 옮긴다', () => {
    const image = blankImage(10, 10)
    for (const [x, y] of [[2, 2], [5, 5], [6, 5]]) setPixel(image, x, y, '#112233')
    expect(behindDrawing(image, at(9, 5))).toEqual(at(6, 5))
    expect(behindDrawing(image, at(5, 5))).toEqual(at(5, 5))
  })

  it('손을 남기기 전에 받은 컷은 모형 값 그대로다', () => {
    const cuts = [cut([37, 36], [17, 43]), cut([37, 40], [17, 36], [[34, 38], [20, 41]])]
    expect(drawnHands(cuts, 52)[0]).toEqual(cuts[0].model)
  })
})
