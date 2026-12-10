import type { EffectFile } from '../../../shared/effects/types'
import type { DrawingMethod } from '../../method'

export const exportEffectValues: DrawingMethod<EffectFile>['exportFiles'] = async () => {
  throw new Error('값 이펙트 시트 굽기가 아직 연결되지 않았습니다.')
}
