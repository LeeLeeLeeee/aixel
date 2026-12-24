import type { KindSettings } from './kinds'
import { wordJosa } from './korean'
import type { StageDefaults } from './stages'

const views = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }
const kinds = { prop: '소품', material: '재질', tileset: '타일셋', wall: '벽 세트', door: '문틀 벌' }

export function roomCompatibilityWarning(profile: Pick<StageDefaults, 'view' | 'camera' | 'tileSize'> | null, settings: KindSettings): string | null {
  if (!profile) return null
  const kind = settings.kind
  if (kind === 'item' || kind === 'effect' || kind === 'background' || kind === 'ui') return null
  const spec = settings.kind === 'prop' ? settings.prop : settings.kind === 'material' ? settings.material
    : settings.kind === 'tileset' ? settings.tileset : settings.kind === 'door' ? settings.door : settings.wall
  const name = `이 ${kinds[kind]}${wordJosa(kinds[kind], '은', '는')}`
  const gameView = profile.camera ?? (profile.view === 'top' ? 'top-down' : 'side')
  const notes: string[] = []
  const tile = profile.tileSize
  if (tile && Number.isInteger(spec.tileSize) && spec.tileSize > 0 && (tile.width !== spec.tileSize || tile.height !== spec.tileSize)) {
    // Quarter-view pictures can be half as tall; compare the logical cell size.
    const size = tile.width === tile.height ? tile.width : `${tile.width}×${tile.height}`
    notes.push(`한 칸 크기는 게임이 ${size}px, ${name} ${spec.tileSize}px입니다.`)
  }
  if (gameView !== spec.view) notes.push(`시점은 게임이 ${views[gameView]}, ${name} ${views[spec.view]}입니다.`)
  return notes.length ? `${notes.join(' ')} 새 방의 기본 설정과 맞지 않을 수 있습니다.` : null
}
