import { STROKE_LIMITS } from './stroke'
import type { EffectBody, EffectLayer, EffectStyle, ProceduralStyle } from './types'

export interface NumSpec { key: string; label: string; unit: string; min: number; max: number; step: number }

export function parameterBounds(layer: EffectLayer, { key, min, max }: NumSpec): { min: number; max: number } {
  if (layer.style !== 'ring') return { min, max }
  if (key === 'startRadius') return { min, max: Math.min(max, layer.params.endRadius - 1) }
  if (key === 'endRadius') return { min: Math.max(min, layer.params.startRadius + 1), max }
  return { min, max }
}

export const STYLE_LABEL: Record<EffectStyle, string> = { ring: '충격파 고리', dust: '바닥 먼지', sparks: '반짝임·접촉 파편', trail: '이동 잔상',
  slash: '휘두르기 궤적', lines: '충격선', orb: '투사체 몸통', streak: '투사체 꼬리', stroke: '경로 선' }
/** 종류 고르기의 한 줄 설명. */
export const STYLE_HINT: Record<EffectStyle, string> = {
  ring: '타격 지점의 퍼지는 고리', dust: '착지·밀림 때 바닥에서 이는 먼지', sparks: '접촉점에서 튀는 반짝임·파편', trail: '빠르게 움직이는 캐릭터 뒤의 잔상',
  slash: '무기 끝이 지나간 호. 무기 그림과 다른 층(fx.<이름>)에 둡니다', lines: '맞은 자리에서 바깥으로 뻗는 짧은 선',
  orb: '날아가는 공격 물체의 몸통. 스킬의 날아가는 몸통 이펙트로 씁니다', streak: '날아가는 공격 물체 뒤로 끌리는 꼬리. 몸통과 같은 이펙트의 다른 층으로 둡니다',
  stroke: '그린 경로를 따라 나타나는 선'
}

export const PARAM_SPECS: Record<EffectStyle, NumSpec[]> = {
  ring: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 40, max: 2000, step: 10 },
    { key: 'startRadius', label: '시작 크기', unit: 'px', min: 0, max: 32, step: 1 },
    { key: 'endRadius', label: '끝 크기', unit: 'px', min: 2, max: 64, step: 1 },
    { key: 'thickness', label: '두께', unit: 'px', min: 1, max: 4, step: 1 },
    { key: 'squash', label: '세로 비율', unit: '%', min: 20, max: 100, step: 5 }
  ],
  dust: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 80, max: 2000, step: 10 },
    { key: 'count', label: '덩어리 수', unit: '개', min: 1, max: 24, step: 1 },
    { key: 'spread', label: '퍼짐', unit: 'px', min: 2, max: 64, step: 1 },
    { key: 'rise', label: '떠오름', unit: 'px', min: 0, max: 32, step: 1 },
    { key: 'size', label: '크기', unit: 'px', min: 1, max: 6, step: 1 }
  ],
  sparks: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 60, max: 2000, step: 10 },
    { key: 'count', label: '입자 수', unit: '개', min: 1, max: 40, step: 1 },
    { key: 'speed', label: '속도', unit: 'px/s', min: 10, max: 300, step: 5 },
    { key: 'gravity', label: '중력', unit: 'px/s²', min: 0, max: 800, step: 10 },
    { key: 'spreadDeg', label: '퍼짐 각도', unit: '°', min: 10, max: 360, step: 5 },
    { key: 'size', label: '크기', unit: 'px', min: 1, max: 4, step: 1 }
  ],
  trail: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 60, max: 2000, step: 10 },
    { key: 'count', label: '잔상 수', unit: '개', min: 1, max: 6, step: 1 },
    { key: 'gapMs', label: '간격', unit: 'ms', min: 10, max: 160, step: 5 },
    { key: 'alpha', label: '진하기', unit: '%', min: 5, max: 80, step: 5 },
    { key: 'tintAmount', label: '색 입힘', unit: '%', min: 0, max: 100, step: 5 }
  ],
  slash: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 60, max: 1000, step: 10 },
    { key: 'radius', label: '반지름', unit: 'px', min: 4, max: 64, step: 1 },
    { key: 'thickness', label: '두께', unit: 'px', min: 1, max: 6, step: 1 },
    { key: 'fromDeg', label: '시작 각도', unit: '°', min: -180, max: 180, step: 5 },
    { key: 'toDeg', label: '끝 각도', unit: '°', min: -180, max: 180, step: 5 },
    { key: 'sweep', label: '쓸고 가는 시간', unit: '%', min: 10, max: 100, step: 5 },
    { key: 'squash', label: '세로 비율', unit: '%', min: 20, max: 100, step: 5 }
  ],
  lines: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 60, max: 1000, step: 10 },
    { key: 'count', label: '선 수', unit: '개', min: 2, max: 16, step: 1 },
    { key: 'inner', label: '안쪽 빈 곳', unit: 'px', min: 0, max: 32, step: 1 },
    { key: 'length', label: '선 길이', unit: 'px', min: 2, max: 48, step: 1 },
    { key: 'speed', label: '뻗는 속도', unit: 'px/s', min: 0, max: 300, step: 5 },
    { key: 'spreadDeg', label: '퍼짐 각도', unit: '°', min: 20, max: 360, step: 5 }
  ],
  orb: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 100, max: 6000, step: 50 },
    { key: 'radius', label: '반지름', unit: 'px', min: 1, max: 12, step: 1 },
    { key: 'pulse', label: '맥동', unit: '%', min: 0, max: 100, step: 5 },
    { key: 'pulseMs', label: '맥동 주기', unit: 'ms', min: 40, max: 1000, step: 10 }
  ],
  streak: [
    { key: 'lifeMs', label: '수명', unit: 'ms', min: 100, max: 6000, step: 50 },
    { key: 'length', label: '길이', unit: 'px', min: 2, max: 64, step: 1 },
    { key: 'thickness', label: '두께', unit: 'px', min: 1, max: 4, step: 1 },
    { key: 'fade', label: '끝 옅어짐', unit: '%', min: 0, max: 100, step: 5 }
  ],
  stroke: [
    { key: 'width', label: '굵기', unit: 'px', ...STROKE_LIMITS.width, step: 1 },
    { key: 'tailMs', label: '꼬리', unit: 'ms', ...STROKE_LIMITS.tailMs, step: 1 }
  ]
}

export const TEMPLATES: { [S in ProceduralStyle]: Extract<EffectBody, { style: S }> } = {
  ring: { style: 'ring', params: { color: '#ffffff', lifeMs: 220, startRadius: 2, endRadius: 14, thickness: 1, squash: 80 } },
  dust: { style: 'dust', params: { color: '#c4bcb0', lifeMs: 420, count: 6, spread: 18, rise: 6, size: 2 } },
  sparks: { style: 'sparks', params: { colorSource: 'fixed', colors: ['#ffd27a', '#ffffff'], lifeMs: 380, count: 12, speed: 90, gravity: 300, spreadDeg: 160, size: 1, shape: 'star' } },
  trail: { style: 'trail', params: { lifeMs: 420, count: 3, gapMs: 40, alpha: 35, tint: '#9fb4ff', tintAmount: 30 } },
  slash: { style: 'slash', params: { color: '#ffffff', lifeMs: 220, radius: 20, thickness: 3, fromDeg: -70, toDeg: 70, sweep: 40, squash: 100 } },
  lines: { style: 'lines', params: { color: '#ffffff', lifeMs: 240, count: 8, inner: 6, length: 10, speed: 60, spreadDeg: 360 } },
  orb: { style: 'orb', params: { color: '#f4b56c', core: '#ffffff', lifeMs: 1600, radius: 3, pulse: 30, pulseMs: 200 } },
  streak: { style: 'streak', params: { color: '#f4b56c', lifeMs: 1600, length: 14, thickness: 2, fade: 80 } }
}

export const START_SHAPES = ['ring', 'dust', 'sparks', 'slash', 'lines', 'orb', 'streak'] as const
export type StartShape = typeof START_SHAPES[number]

export function newEffectLayer(id: string, material: EffectBody): EffectLayer {
  return { ...structuredClone(material), id, trigger: 'inherit', delayMs: 0, follow: 'world',
    order: material.style === 'trail' ? -1 : 0, offsetX: 0, offsetY: 0, scale: 1 }
}
