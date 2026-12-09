/**
 * M14b: the asset's 「마무리」 (meta.json `finish`), drawn over every picture the asset sends to the game. The confirmed
 * pictures stay as drawn; checks, cleanups and rebuilds use them, and the finished picture is derived from them.
 * Same shape as `FinishSettings` in core/methods/pixel/tools/finish.ts.
 */
export interface FinishSettings {
  outline: false | { neighbors: 4 | 8; color: 'auto' | string }
  shade: false | { light: 'top-left' | 'top-right' }
  antialias: false | { minRun: number }
}

export const FINISH_OFF: FinishSettings = { outline: false, shade: false, antialias: false }

/** Defaults a step takes when it is turned on. */
export const FINISH_STEP_ON = {
  outline: { neighbors: 4, color: 'auto' },
  shade: { light: 'top-left' },
  antialias: { minRun: 2 }
} as const satisfies { [K in keyof FinishSettings]: Exclude<FinishSettings[K], false> }

export function finishOn(settings: FinishSettings | null | undefined): settings is FinishSettings {
  return !!settings && (settings.outline !== false || settings.shade !== false || settings.antialias !== false)
}

/** 「외곽선 · 그늘색」, or 「꺼짐」. */
export function finishWords(settings: FinishSettings | null | undefined): string {
  if (!finishOn(settings)) return '꺼짐'
  return [settings.outline && '외곽선', settings.shade && '그늘색', settings.antialias && '안티에일리어싱'].filter(Boolean).join(' · ')
}

const HEX = /^#[0-9a-f]{6}$/

/** Reads `finish` from meta.json or an IPC call; throws on anything else. */
export function parseFinishSettings(value: unknown, where = 'finish'): FinishSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where}: 외곽선 효과 설정이 아닙니다`)
  const raw = value as Record<string, unknown>
  const step = (key: keyof FinishSettings): Record<string, unknown> | false => {
    const v = raw[key]
    if (v === false || v === undefined) return false
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${where}.${key}: 켜기나 끄기가 아닙니다`)
    return v as Record<string, unknown>
  }
  const outline = step('outline')
  const shade = step('shade')
  const antialias = step('antialias')
  if (outline && (![4, 8].includes(outline.neighbors as number) || !(outline.color === 'auto' || (typeof outline.color === 'string' && HEX.test(outline.color))))) {
    throw new Error(`${where}.outline: 모서리(4나 8)와 색(auto나 #rrggbb)을 확인해 주세요`)
  }
  if (shade && !['top-left', 'top-right'].includes(shade.light as string)) throw new Error(`${where}.shade: 빛 방향은 top-left나 top-right입니다`)
  if (antialias && !(Number.isInteger(antialias.minRun) && (antialias.minRun as number) >= 1 && (antialias.minRun as number) <= 8)) {
    throw new Error(`${where}.antialias: minRun은 1–8입니다`)
  }
  return {
    outline: outline && { neighbors: outline.neighbors as 4 | 8, color: outline.color as string },
    shade: shade && { light: shade.light as 'top-left' | 'top-right' },
    antialias: antialias && { minRun: antialias.minRun as number }
  }
}

/** Same settings, written the same way (key order fixed), for comparing with a sent bundle. */
export function sameFinish(a: FinishSettings | null | undefined, b: FinishSettings | null | undefined): boolean {
  const key = (s: FinishSettings | null | undefined) => finishOn(s) ? JSON.stringify(parseFinishSettings(s)) : 'off'
  return key(a) === key(b)
}
