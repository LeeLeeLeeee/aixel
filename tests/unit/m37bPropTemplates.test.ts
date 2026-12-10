import { describe, expect, it } from 'vitest'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import {
  listPropTemplates, movePropTemplate, removePropTemplate, renamePropTemplate, restorePropTemplateDefaults, savePropTemplateFrom
} from '../../src/core/propTemplates'
import { StageStore } from '../../src/core/stage'
import { openStage, setLayered } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { KindSettings } from '../../src/shared/kinds'
import { DARK, RED, tempLibrary } from './helpers'

const torch: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, shadow: false, view: 'side', light: { color: 'warm', range: 'medium' }, exitFrame: false }
}

describe('M37b 소품 템플릿 관리', () => {
  it('기본 5종이 순서대로 있고, 기본은 이름만 바꾸며 지우지 못하고, 되살리기로 이름과 순서가 돌아옵니다', async () => {
    const lib = await tempLibrary()
    const first = await listPropTemplates(lib)
    expect(first.map(({ id, name, builtin }) => [id, name, builtin])).toEqual([
      ['builtin-waterfall', '폭포', true], ['builtin-torch', '횃불', true], ['builtin-campfire', '모닥불', true],
      ['builtin-fountain', '분수', true], ['builtin-flag', '깃발', true]
    ])
    expect(first[1].settings).toEqual({ cols: 1, rows: 1, heightAllowance: 1, light: { color: 'warm', range: 'medium' } })
    expect(first[0].layers.at(-1)?.base).toBe(true)
    expect(first[3].settings).toEqual({ cols: 2, rows: 2, heightAllowance: 2, light: null })
    expect(first[4].settings).toEqual({ cols: 1, rows: 1, heightAllowance: 2, light: null })
    expect(first[3].layers.map(({ name, body }) => [name, body.kind])).toEqual([
      ['물방울', 'values'], ['물보라', 'frames'], ['받침', 'still']
    ])
    expect(first[4].layers.map(({ name, body }) => [name, body.kind])).toEqual([
      ['깃발 펄럭임', 'frames'], ['깃대', 'still']
    ])
    for (const template of first.slice(3)) {
      expect(template.baseRequest.length).toBeGreaterThan(0)
      expect(template.layers.at(-1)?.base).toBe(true)
      expect(template.layers.every(({ prompt }) => prompt.length > 0)).toBe(true)
    }

    const renamed = await renamePropTemplate(lib, 'builtin-torch', '벽 횃불')
    expect(renamed[1].name).toBe('벽 횃불')
    await expect(removePropTemplate(lib, 'builtin-torch')).rejects.toThrow('기본 템플릿은 지우지 못합니다')
    const moved = await movePropTemplate(lib, 'builtin-campfire', -1)
    expect(moved.map(({ id }) => id)).toEqual(['builtin-waterfall', 'builtin-campfire', 'builtin-torch', 'builtin-fountain', 'builtin-flag'])
    const restored = await restorePropTemplateDefaults(lib)
    expect(restored.map(({ name }) => name)).toEqual(['폭포', '횃불', '모닥불', '분수', '깃발'])
  })

  it('내 소품을 템플릿으로 저장하면 그림을 뺀 레이어와 설정이 들어가고, 새 소품에 own으로 쓸 수 있습니다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '내 횃불', request: '벽 횃불', gameId: null, settings: torch, layered: { template: 'torch' } })
    await expect(savePropTemplateFrom(lib, { assetId: asset.meta.assetId, name: '내 횃불' })).rejects.toThrow('레이어 편집을 먼저 열어 주세요')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const base = blankImage(16, 32)
    setPixel(base, 8, 31, DARK)
    await touch.createDraft(pixelDocument(16, 32, [DARK, RED], await asset.blobs.put(encodePng(base), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-layers' }
    const opened = await openStage(target)
    const doc = opened.kindPanel!.layered!.doc
    const flame = doc.layers.find(({ body }) => body.kind === 'frames')!
    if (flame.body.kind !== 'frames') throw new Error('불꽃은 프레임 레이어여야 합니다')
    const cut = await asset.blobs.put(encodePng(blankImage(flame.body.width, flame.body.height)), 'png')
    await setLayered(target, opened.draft!.documentHash, {
      ...doc, layers: doc.layers.map((layer) => layer.id === flame.id && layer.body.kind === 'frames'
        ? { ...layer, name: '푸른 불꽃', body: { ...layer.body, cuts: [{ image: { hash: cut.hash, ext: 'png' }, durationMs: 120 }] } } : layer)
    }, '불꽃 한 컷')

    const saved = await savePropTemplateFrom(lib, { assetId: asset.meta.assetId, name: '  내 횃불  ' })
    expect(saved).toMatchObject({ name: '내 횃불', builtin: false, template: 'empty', settings: { cols: 1, rows: 1, heightAllowance: 1 }, from: { name: '내 횃불', version: null } })
    const mine = saved.layers.find(({ id }) => id === flame.id)
    expect(mine).toMatchObject({ name: '푸른 불꽃', body: { kind: 'frames', cuts: [] } })
    const list = await listPropTemplates(lib)
    expect(list.at(-1)?.id).toBe(saved.id)

    const { asset: made } = await createKindAsset({
      root: lib.root, name: '두 번째 횃불', request: '횃불', gameId: null,
      settings: { kind: 'prop', prop: { ...torch.prop, footprint: { cols: 3, rows: 2 }, heightAllowance: 2 } },
      layered: { template: 'torch', own: { id: saved.id, name: saved.name, layers: saved.layers } }
    })
    const second = new StageStore<PixelDocument>(made, '04-touch')
    await second.createDraft(pixelDocument(48, 64, [DARK, RED], await made.blobs.put(encodePng(blankImage(48, 64)), 'png')), 'human', { inputs: [], startedFrom: null })
    await second.commitVersion('human')
    const started = await openStage({ root: lib.root, assetId: made.meta.assetId, stageId: '04-layers' })
    expect(started.kindPanel?.layered?.doc.layers.map(({ name }) => name)).toEqual(doc.layers.map(({ id, name }) => id === flame.id ? '푸른 불꽃' : name))
    const newLayers = started.kindPanel!.layered!.doc.layers
    expect(newLayers.find(({ id }) => id === flame.id)).toMatchObject({
      x: flame.x * 3, y: flame.y * 2, body: { width: flame.body.width * 3, height: flame.body.height * 2, cuts: [] }
    })
    expect(newLayers.find(({ id }) => id === 'embers')).toMatchObject({ x: 24, y: 12 })
    expect(newLayers.find(({ base }) => base)).toMatchObject({ x: 0, y: 0, body: { width: 48, height: 64 } })

    expect((await removePropTemplate(lib, saved.id)).map(({ id }) => id)).not.toContain(saved.id)
  })
})
