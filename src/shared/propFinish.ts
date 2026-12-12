import { PROP_LIGHT_COLORS, type EdgeBox, type KindFinish } from './kinds'
import type { CellPoint } from './stages'

type PropFinish = Extract<KindFinish, { kind: 'prop' }>

const point = ({ x, y }: CellPoint): string => `(${x}, ${y})`
const box = ({ x, y, width, height }: EdgeBox): string => `(${x}, ${y}) ${width}×${height}`
const color = (hex: string): string =>
  hex === PROP_LIGHT_COLORS.warm ? '따뜻한 색' : hex === PROP_LIGHT_COLORS.white ? '흰색' : hex

export function propFinishChanges(before: PropFinish, after: PropFinish): string[] {
  const fields = [
    ['기준점', point(before.anchor), point(after.anchor)],
    ['부딪히는 영역', box(before.collision), box(after.collision)],
    ['빛', before.light ? '켬' : '끔', after.light ? '켬' : '끔']
  ]
  if (before.light && after.light) {
    fields.push(
      ['빛 자리', point(before.light.at), point(after.light.at)],
      ['빛 색', color(before.light.color), color(after.light.color)],
      ['빛 반지름', `${before.light.radius}px`, `${after.light.radius}px`]
    )
  }
  return fields.flatMap(([label, from, to]) => from === to ? [] : [`${label} ${from} → ${to}`])
}
