import type { EffectStageHostProps, EffectStageProps } from '../../shared/effectStage'

/** M33b 미리 보기 무대. 약속(props)은 `src/shared/effectStage.ts`. 이 커밋은 자리만 둡니다. */
export function EffectStage(props: EffectStageProps): React.JSX.Element {
  return <section className="card effect-stage" aria-label="미리 보기">{props.effect ? '미리 보기' : '이펙트가 아직 없습니다'}</section>
}

/** 에셋 하나에 붙은 무대: `preview.json`, 캐릭터, 타일셋을 읽어 `EffectStage`를 그립니다. */
export function EffectStageHost(props: EffectStageHostProps): React.JSX.Element {
  return <section className="card effect-stage" aria-label="미리 보기">{props.effect ? '미리 보기' : '이펙트가 아직 없습니다'}</section>
}
