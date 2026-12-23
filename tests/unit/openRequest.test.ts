import { describe, expect, it } from 'vitest'
import { parseOpenRequest } from '../../src/shared/openRequest'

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
