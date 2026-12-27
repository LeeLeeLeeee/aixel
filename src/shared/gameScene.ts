export const LIGHTS = ['left', 'upperLeft', 'top', 'upperRight', 'right'] as const
export type Light = typeof LIGHTS[number]
export const LIGHT_NAME: Record<Light, string> = { left: '왼쪽', upperLeft: '왼쪽 위', top: '위', upperRight: '오른쪽 위', right: '오른쪽' }
export type ScenePart = 'background' | 'floor' | 'hero'
export type SceneChoice = Record<ScenePart, string | null> & { light: Light }

/** The request keeps only the drawing cues and the sources, never the preview data URLs. */
export interface SceneSnapshot extends SceneChoice {
  height: number
  colors: string[]
  itemHeights?: { held: number; floor: number }
}
export interface ScenePicture {
  src: string
  original?: { width: number; height: number }
  width: number
  height: number
}
export interface GameScene {
  warning?: string
  snapshot: SceneSnapshot
  screen: { width: number; height: number }
  options: Record<ScenePart, { id: string; name: string }[]>
  pictures: Record<ScenePart, ScenePicture | null>
}

export const HELD_SIZE_HINT = '손에 들 때 크기에 맞춥니다. 바닥에 놓을 때는 게임에서 크기를 조절하세요.'

export function itemSnapshot(scene: SceneSnapshot, held: boolean): SceneSnapshot {
  if (!scene.itemHeights) return scene
  return { ...scene, height: held ? scene.itemHeights.held : scene.itemHeights.floor }
}

// The game scales the character and its held item together. Keep both heights for later changes in the design screen.
export function itemScene(scene: GameScene, held: boolean): GameScene {
  const hero = scene.pictures.hero
  if (!hero?.original) return scene
  const itemHeights = { held: hero.original.height, floor: hero.height }
  const snapshot = itemSnapshot({ ...scene.snapshot, itemHeights }, held)
  return { ...scene, snapshot, pictures: held ? { ...scene.pictures, hero: { ...hero, ...hero.original } } : scene.pictures }
}

export function sceneGround(height: number): number {
  return Math.round(height * 0.79)
}

export function scenePrompt(kind: string, { scene, palette }: { scene?: SceneSnapshot; palette: string[] | null }): string {
  if (!scene) return ''
  const light = kind === 'character' ? 'top' : scene.light
  const colors = scene.colors.filter((color) => palette?.some((entry) => entry.toLowerCase() === color.toLowerCase()))
  return [
    (kind === 'prop' || kind === 'item') && `크기 비교용 사람의 키는 ${scene.height}px입니다. 비교용 사람은 그리지 마세요.`,
    kind !== 'material' && `받는 빛은 ${LIGHT_NAME[light]}에서 옵니다. 물체가 스스로 내는 빛은 따로 표현하세요.`,
    colors.length && `장면에 쓰인 색 ${colors.join(' ')}을 먼저 쓰고, 필요한 강조색은 선택한 팔레트에서 고르세요.`
  ].filter(Boolean).join('\n')
}
