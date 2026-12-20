import { expect, test } from 'vitest'
import { EFFECT_VALUES_METHOD } from '../../src/shared/effects/editor'
import { getMethod } from '../../src/core/method'
import { exportEffectValues } from '../../src/core/methods/effectValues/export'
import { registerBuiltinMethods } from '../../src/core/methods'

test('묶음 보내기가 값 이펙트 내보내기를 먼저 읽어도 같은 함수가 등록된다', () => {
  registerBuiltinMethods()
  expect(getMethod(EFFECT_VALUES_METHOD).exportFiles).toBe(exportEffectValues)
})
