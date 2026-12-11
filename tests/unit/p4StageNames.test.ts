// 4판 4-1: 단계 이름표에는 번호가 없습니다(「04 손질」이 아니라 「손질」). 캐릭터의 관절과 소품의 마무리가 같은 번호를 쓰던 혼동도 없어집니다.
import { expect, test } from 'vitest'
import '../../src/core/stages'
import type { AssetHandle } from '../../src/core/asset'
import { base } from '../../src/core/kinds/registry'
import { paintMethod } from '../../src/core/methods/paint'
import { pictureSetMethod } from '../../src/core/methods/pictureSet'
import { sceneMethod } from '../../src/core/methods/scene'
import { KIND_STAGE_LABELS } from '../../src/shared/kinds'
import { directionPartsLabel, RIG_STAGE_LABELS } from '../../src/shared/rig'
import { TILE_KIND_STAGE_LABELS } from '../../src/shared/tileKinds'

test('단계 이름표는 숫자로 시작하지 않습니다', () => {
  const fake = { meta: { kind: 'prop' } } as unknown as AssetHandle
  const labels = [
    ...(['item', 'prop', 'effect', 'material', 'tileset', 'wall'] as const).flatMap((kind) => base(kind).map(({ label }) => label)),
    ...[paintMethod, sceneMethod, pictureSetMethod].flatMap((method) => method.graph!(fake).stages.map(({ label }) => label)),
    ...Object.values(KIND_STAGE_LABELS), ...Object.values(TILE_KIND_STAGE_LABELS), ...Object.values(RIG_STAGE_LABELS),
    directionPartsLabel('ne')
  ]
  expect(labels.length).toBeGreaterThan(20)
  expect(labels.filter((label) => /^\d/.test(label))).toEqual([])
  expect(directionPartsLabel('ne')).toMatch(/^부위\(/)
})
