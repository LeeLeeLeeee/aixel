import { describe, expect, it } from 'vitest'
import { newAssetProblem, parseOpenRequest } from '../../src/shared/openRequest'

describe('parseOpenRequest (M36a 「aixel에서 열기」)', () => {
  it('reads the JSON game-workbench sends', () => {
    expect(parseOpenRequest('{"library":"/lib","screen":"motions","assetId":"a1","motion":"attack"}'))
      .toEqual({ library: '/lib', screen: 'motions', assetId: 'a1', motion: 'attack' })
    expect(parseOpenRequest({ library: '/lib', screen: 'asset', assetId: 'a1', sendTo: 'g2' })).toEqual({ library: '/lib', screen: 'asset', assetId: 'a1', sendTo: 'g2' })
    expect(parseOpenRequest({ library: '/lib', screen: 'path' })).toEqual({ library: '/lib', screen: 'path' })
  })

  it('refuses a request it cannot open', () => {
    expect(parseOpenRequest(undefined)).toBeNull()
    expect(parseOpenRequest('not json')).toBeNull()
    expect(parseOpenRequest({ library: '/lib', screen: 'asset' })).toBeNull()
    expect(parseOpenRequest({ library: '', screen: 'path' })).toBeNull()
    expect(parseOpenRequest({ library: '/lib', screen: 'settings' })).toBeNull()
  })
})

describe('W208 「aixel에서 만들기」', () => {
  const good = { library: '/lib', screen: 'new-asset', kind: 'character', name: ' 등불지기 ', request: '낡은 외투를 입은 사람\n등불을 든다', gameId: 'g-1', plan: { id: 'plan-1', piece: 'person-1' } }

  it('takes room props with a footprint and headroom independently of game plans', () => {
    const form = { cols: 5, rows: 2, heightAllowance: 1, view: 'top-down', tileSize: 16 }
    const room = { game: '물길', name: '나루', form }
    const idea = { library: '/lib', screen: 'new-asset', kind: 'prop', gameId: 'g', name: '갈대', request: '연두색', room }
    expect(parseOpenRequest(idea)).toEqual(idea)
    expect(parseOpenRequest({ ...idea, plan: good.plan })).toBeNull()
    expect(parseOpenRequest({ ...idea, kind: 'item' })).toBeNull()
    for (const bad of [{ cols: 9 }, { rows: 0 }, { heightAllowance: -1 }, { view: 'front' }, { tileSize: 0 }]) {
      expect(parseOpenRequest({ ...idea, room: { ...room, form: { ...form, ...bad } } })).toBeNull()
    }
  })

  it('takes a filled-in new asset and keeps only the agreed fields', () => {
    expect(parseOpenRequest(JSON.stringify({ ...good, extra: 1 }))).toEqual({ ...good, name: '등불지기' })
    expect(newAssetProblem(good)).toBeNull()
    const { gameId: _, ...noGame } = good
    expect(parseOpenRequest({ ...noGame, request: '' })).toEqual({ ...noGame, name: '등불지기', request: '' })
  })

  it.each([
    ['library', 'lib'], ['kind', 'tileset'], ['name', ' '], ['name', '가'.repeat(41)], ['name', '두\n줄'], ['request', undefined],
    ['request', '가'.repeat(2001)], ['gameId', '../g'], ['plan', undefined], ['plan', { id: 'plan-1' }], ['plan', { id: 'plan-1', piece: '' }]
  ])('refuses a wrong %s (%j) and says why', (field, value) => {
    const wrong = { ...good, [field]: value }
    expect(parseOpenRequest(wrong)).toBeNull()
    expect(newAssetProblem(wrong)).toMatch(/^새 에셋 요청을 열지 않음 · /)
  })

  it('leaves other unreadable requests without words, as before', () => {
    expect(newAssetProblem({ library: '/lib', screen: 'settings' })).toBeNull()
    expect(newAssetProblem('not json')).toBeNull()
  })
})
