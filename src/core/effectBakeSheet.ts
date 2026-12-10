import { effectLife, paintEffect, pixelOpacity } from '../shared/effects/draw'
import type { EffectFile } from '../shared/effects/types'
import { effectPaletteProblems } from '../shared/effects/validate'
import { KIND_BUNDLE_FILES, type EffectJson } from '../shared/kinds'
import type { EffectSendIssue } from '../shared/api'
import { blankImage, isHexColor, parseHex, type Rgba } from './png'

interface BakeOptions {
  sourcePalette?: readonly string[] | null
  gamePalette?: readonly string[] | null
  libraryPalette?: readonly string[] | null
  referenceHeight?: number | null
}

function paletteColors(colors: readonly string[] | null | undefined): string[] {
  return [...new Set(colors?.map((color) => color.toLowerCase()).filter(isHexColor))]
}

export function effectSheetSizeIssue(
  { frameWidth, frameHeight }: Pick<EffectJson['sheet'], 'frameWidth' | 'frameHeight'>, referenceHeight?: number | null
): EffectSendIssue | null {
  if (!referenceHeight) return null
  const ratio = Math.max(frameWidth, frameHeight) / referenceHeight
  if (ratio > 0.1 && ratio < 4) return null
  return { level: 'warn', text: `이펙트 크기는 검사 기준 캐릭터 키의 ${Number(ratio.toPrecision(2))}배입니다.` }
}

export function bakeEffectSheet(
  doc: EffectFile, options: BakeOptions = {}, makeImage = false
): { spec: EffectJson['sheet'] | null; issues: EffectSendIssue[]; palette: string[]; image: Rgba | null } {
  const issues: EffectSendIssue[] = []
  const failed = (text: string) => ({ spec: null, issues: [...issues, { level: 'block' as const, text }], palette: [], image: null })
  const layers = doc.layers.filter((layer) => !layer.hidden && layer.style !== 'trail')
  if (!layers.length) return failed('구울 층이 없습니다. 표시할 층을 값 편집기에서 골라 주세요.')
  if (layers.some(({ order }) => order < 0) && layers.some(({ order }) => order >= 0)) {
    issues.push({ level: 'warn', text: '캐릭터 뒤 층과 앞 층이 한 장으로 합쳐집니다. 게임에서는 모두 캐릭터 앞에 나옵니다.' })
  }
  if (layers.some(({ follow }) => follow === 'anchor')) {
    issues.push({ level: 'warn', text: '붙은 곳을 따라가는 층이 있습니다. 한 장으로 구우면 층마다 따라가기 설정을 유지할 수 없습니다.' })
  }

  // Keep profile indices intact for color ramps. A palette for bundle metadata instead needs distinct colors.
  const palettes = { game: (options.sourcePalette ?? options.gamePalette)?.map((color) => color.toLowerCase()) }
  const problems = effectPaletteProblems({ ...doc, layers }, palettes)
  if (problems.length) return failed(problems.join(' · '))
  const gamePalette = paletteColors(options.gamePalette)
  const libraryPalette = paletteColors(options.libraryPalette)
  const loop = layers.every(({ style }) => style === 'orb' || style === 'streak')
  const orbs = layers.filter((layer) => layer.style === 'orb')
  const period = orbs.length ? Math.max(...orbs.map(({ params }) => params.pulseMs)) : 0
  const duration = loop && period ? period : effectLife({ ...doc, layers })
  const frameMs = Math.max(20, Math.ceil(duration / 64))
  if (frameMs > 60_000) return failed('한 컷의 시간이 60000ms를 넘습니다. 값 편집기에서 층의 지연을 줄여 주세요.')
  const frameCount = Math.ceil(duration / frameMs)

  // Project each orb's pulse onto one common loop, so the last-to-first step advances the same phase.
  // Projectile layers stay visible through the cycle, even if their original one-shot lifespan was shorter.
  const paintDoc: EffectFile = { ...doc, layers: loop ? layers.map((layer) => {
    const { style } = layer
    if (style === 'orb') return { ...layer, delayMs: 0, params: { ...layer.params, lifeMs: duration, pulseMs: duration } }
    if (style === 'streak') return { ...layer, delayMs: 0, params: { ...layer.params, lifeMs: duration } }
    return layer
  }) : layers }
  const frameAge = (frame: number) => loop ? frame * duration / frameCount : frame * frameMs
  const paintFrame = (frame: number, paint: Parameters<typeof paintEffect>[4]) =>
    paintEffect(paintDoc, frameAge(frame), { x: 0, y: 0 }, { palettes }, paint)

  let left = 0, top = 0, right = 1, bottom = 1
  const oversized = new Error('시트의 한 컷이 1024px를 넘습니다. 값 편집기에서 층 크기나 위치를 줄여 주세요.')
  try {
    for (let frame = 0; frame < frameCount; frame++) {
      paintFrame(frame, (x, y, width, height, _color, alpha) => {
        if (Math.round(pixelOpacity(alpha) * 255) === 0) return
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + width)
        bottom = Math.max(bottom, y + height)
        if (right - left > 1024 || bottom - top > 1024) throw oversized
      })
    }
  } catch (error) {
    if (error !== oversized) throw error
    return failed(oversized.message)
  }

  const frameWidth = right - left, frameHeight = bottom - top
  const spec: EffectJson['sheet'] = {
    file: KIND_BUNDLE_FILES.effect.sheet,
    frameWidth, frameHeight, frameCount, durations: Array<number>(frameCount).fill(frameMs),
    anchor: { x: -left || 0, y: -top || 0 }, loop
  }
  const sizeIssue = effectSheetSizeIssue(spec, options.referenceHeight)
  if (sizeIssue) issues.push(sizeIssue)

  const image = makeImage ? blankImage(frameWidth * frameCount, frameHeight) : null
  const pixels = blankImage(frameWidth, frameHeight).data
  const colors = new Set<number>()
  const rgb = new Map<string, ReturnType<typeof parseHex>>()
  for (let frame = 0; frame < frameCount; frame++) {
    pixels.fill(0)
    paintFrame(frame, (x, y, width, height, color, alpha) => {
      const opacity = pixelOpacity(alpha)
      if (Math.round(opacity * 255) === 0) return
      const ink = rgb.get(color) ?? parseHex(color)
      rgb.set(color, ink)
      for (let row = y - top; row < y - top + height; row++) {
        for (let col = x - left; col < x - left + width; col++) {
          const i = (row * frameWidth + col) * 4
          const rest = pixels[i + 3] / 255 * (1 - opacity)
          const out = opacity + rest
          for (let channel = 0; channel < 3; channel++) {
            pixels[i + channel] = Math.round((ink[channel] * opacity + pixels[i + channel] * rest) / out)
          }
          pixels[i + 3] = Math.round(out * 255)
        }
      }
    })
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]) colors.add(pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2])
      if (colors.size > 256) {
        return { spec, issues: [...issues, { level: 'block', text: '시트에 256색이 넘게 쓰였습니다. 값 편집기에서 색 변화나 겹친 층의 진하기를 조정해 주세요.' }], palette: [], image: null }
      }
    }
    if (image) {
      for (let row = 0; row < frameHeight; row++) {
        image.data.set(pixels.subarray(row * frameWidth * 4, (row + 1) * frameWidth * 4), (row * image.width + frame * frameWidth) * 4)
      }
    }
  }

  const used = [...colors].map((color) => '#' + color.toString(16).padStart(6, '0'))
  if (!used.length) issues.push({ level: 'block', text: '시트에 보이는 그림이 없습니다. 층의 표시와 진하기를 확인해 주세요.' })
  const allowed = gamePalette.length ? gamePalette : libraryPalette
  const outside = allowed.length ? used.filter((color) => !allowed.includes(color)) : []
  if (outside.length) {
    issues.push({ level: 'block', text: `팔레트 밖 색 ${outside.length}개(${outside.slice(0, 5).join(', ')})가 있습니다. 값 편집기에서 색을 고쳐 주세요.` })
  }
  const palette = used.length === 1 ? allowed : used
  if (used.length === 1 && (palette.length < 2 || palette.length > 256)) {
    issues.push({ level: 'block', text: '한 색 시트를 보내려면 2–256색이 있는 검사 기준 게임이나 라이브러리 팔레트를 골라 주세요.' })
  }
  return { spec, issues, palette, image }
}
