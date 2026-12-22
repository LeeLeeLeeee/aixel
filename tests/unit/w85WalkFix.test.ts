import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import type { StageDefaults } from '../../src/shared/stages'
import { sameEdgeRun, type TileEdgeRun } from '../../src/shared/tileEdgeAsk'
import { proposedEdge } from '../../src/shared/tileEdgeShape'
import { coverMaterialName } from '../../src/renderer/library/coverFirst'
import { EMPTY_TILE } from '../../src/renderer/library/TileFields'
import { TilesetStage } from '../../src/renderer/library/direct/TilesetStage'

const game = (gameId: string, name: string, camera: StageDefaults['camera'], palette: string[]): StageDefaults => ({
  source: 'profile', gameId, name, view: camera === 'top-down' ? 'top' : 'side', camera, canvas: { width: 64, height: 64 },
  characterHeight: 48, palette, maxColors: 32, tileSize: { width: 16, height: 16 }
})
const ember = game('ember', 'ember-miner', 'side', ['#111111', '#222222'])
const moon = game('moon', 'moonpost', 'top-down', ['#aaaaaa'])
const material = (assetId: string, name: string, gameId: string | null, view: AssetOutputChoice['view'], palette: string[]): AssetOutputChoice => ({
  assetId, name, kind: 'material', gameId, view,
  version: { assetId, stageId: '05-material', version: 1, hash: `h-${assetId}` },
  output: { shape: 'picture', picture: { hash: 'p', ext: 'png' }, width: 16, height: 16, palette }
})
const grass = material('grass', '풀밭', 'moon', 'top-down', ['#aaaaaa', '#bbbbbb', '#111111'])
const snow = material('snow', '눈', 'ember', 'side', ['#111111'])

const fields = (upperAsset: AssetOutputChoice | null) => renderToStaticMarkup(createElement(TilesetStage, {
  value: { ...EMPTY_TILE, size: '16', upperAsset }, onChange: () => {}, sel: 'upper', onSel: () => {}, busy: false, game: ember, profiles: [ember, moon],
  outputs: [grass, snow]
})).replaceAll('<!-- -->', '')

describe('W85 써 보기 고침 · aixel', () => {
  it('위 재질 목록은 게임과 시점으로 묶고, 이름은 시점과 관계없이 「위 재질」', () => {
    const html = fields(null)
    // This game's materials first, each game and view one group.
    expect(html.match(/<optgroup label="[^"]+">(<option[^>]*>[^<]+<\/option>)+/g)?.map((group) => group.replace(/<option[^>]*>/g, '|').replace(/<\/option>|<optgroup label="|">/g, ''))).toEqual([
      'ember-miner 옆모습|눈 · 1판', 'moonpost 탑다운|풀밭 · 1판'
    ])
    expect(html).not.toContain('위 재질 바꾸기')
    expect(html).not.toContain('다른 게임')
  })

  it('다른 게임 재질을 고르면 짧은 알림과 게임 팔레트 밖에서 더하는 색 수', () => {
    expect(fields(grass)).toContain('다른 게임 재질 · moonpost 탑다운 · 게임 팔레트 밖 2색 더함')
    expect(fields(snow)).not.toContain('다른 게임')
  })

  it('「재질부터 만들기」 재질 이름은 설명의 머리말', () => {
    expect(coverMaterialName('눈: 흰색과 옅은 하늘색')).toBe('눈')
    expect(coverMaterialName('푸른 물')).toBe('푸른 물')
    expect(coverMaterialName('이끼 (축축하고 짙은 초록)')).toBe('이끼')
  })

  it('옆뷰 옆면 값은 내용으로 비교: 받은 모양 그대로면 바뀜 아님', () => {
    const side = { cap: 4, capColor: null, drape: 35, brightness: 65 }
    const run = (values: TileEdgeRun['values']): TileEdgeRun => ({ values, brush: {}, band: 3 })
    const received = run({ ...proposedEdge(16), side })
    expect(sameEdgeRun(run({ ...proposedEdge(16), side: { ...side } }), received)).toBe(true)
    expect(sameEdgeRun(run({ ...proposedEdge(16), side: { ...side, capBeforeOff: 4 } }), received)).toBe(true)
    expect(sameEdgeRun(run({ ...proposedEdge(16), side: { ...side, drape: 0 } }), received)).toBe(false)
    expect(sameEdgeRun(run(proposedEdge(16)), received)).toBe(false)
    expect(sameEdgeRun(received, run(proposedEdge(16)))).toBe(false)
  })
})
