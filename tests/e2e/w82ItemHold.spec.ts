import { expect, test, type Page } from '@playwright/test'
import { openAsset } from '../../src/core/asset'
import { exportRigFields } from '../../src/core/exportRig'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { quarterBiped } from '../fixtures/quarterBiped'
import { button, lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

test('keeps the chosen hand, layer and reference direction after reopening the item', async () => {
  const fixture = await lnFixture('아이템 장착 시험')
  const pythonPath = process.env.AIXEL_TEST_PYTHON!
  try {
    await fixture.settings({ pythonPath })
    const { library } = fixture
    const root = library.root
    const { assetId: madeFor } = await quarterBiped(library, pythonPath)
    const holder = await openAsset(library, madeFor)
    const back = new StageStore<PixelDocument>(holder, '08-parts-ne')
    const previous = (await back.latestVersion())!
    const rig = previous.document.layers.find(layer => layer.kind === 'rig-part')!
    const frameId = previous.document.frames[0].id
    const partId = rig.skeleton?.bones.find(bone => bone.id === rig.skeleton?.ik.arm_l.bones[1])?.partId
    const leftParts = new Set([partId, ...rig.parts.filter(part => part.id.startsWith('hand_l')).map(part => part.id)])
    rig.frames[frameId] = rig.frames[frameId].filter(part => !leftParts.has(part.partId))
    const torso = rig.frames[frameId].find(part => /^(torso|chest|trunk|body)(?:_|$)/.test(part.partId))!
    torso.z = Math.max(...rig.frames[frameId].map(part => part.z)) + rig.parts.length
    const referenceHand = (await exportRigFields(previous.document, [frameId], holder.blobs)).hand
    const sides = referenceHand?.hands
    expect(referenceHand?.frames[0]?.layer).toBe('back')
    expect(sides?.left).toBeUndefined()
    expect(sides?.right?.[0]).toBeTruthy()
    await back.replaceDraft(previous.document, 'human', { inputs: previous.inputs, startedFrom: null }, await back.readDraft())
    await back.commitVersion('human')

    const { asset } = await createKindAsset({ root, name: '장착 시험 막대', request: '빨간 막대', gameId: 'q',
      settings: { kind: 'item', item: { size: 16, held: true, madeFor } } })
    const image = blankImage(16, 16)
    setPixel(image, 7, 10, '#c0602e')
    setPixel(image, 7, 9, '#14121a')
    const doc = pixelDocument(16, 16, ['#14121a', '#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const item = new StageStore<PixelDocument>(asset, '05-item')
    const initial = { kind: 'item', grip: { x: 7, y: 10 } } as const
    await item.createDraft({ ...doc, finish: initial }, 'human', { inputs: [pin], startedFrom: pin })
    const draftFinish = async () => (await item.readDraft()).document.finish
    const reference = async (page: Page) => {
      await button(page, '장착 시험 막대').click()
      if (!(await currentStage(page).textContent())?.startsWith('마무리')) await openStage(page, '마무리')
      await button(page, '손에 쥔 참고').click()
    }
    const picked = { ...initial, hold: { hand: 'right', layer: 'back' } }
    await fixture.run(async page => {
      await reference(page)
      const hand = page.getByRole('combobox', { name: '쥐는 손' })
      const layer = page.getByRole('combobox', { name: '그리는 순서' })
      await expect(hand).toHaveValue('')
      await expect(layer).toHaveValue('')
      await expect(button(page, '정면')).toHaveAttribute('aria-pressed', 'true')
      await expect(hand.locator('option[value="left"]')).toHaveJSProperty('disabled', false)
      await button(page, '뒷면').click()
      await expect(page.locator('.f3-held-item')).toHaveCSS('z-index', '0')
      await button(page, '정면').click()
      await hand.selectOption('left')
      await expect.poll(draftFinish).toEqual({ ...initial, hold: { hand: 'left' } })
      await button(page, '뒷면').click()
      await expect(page.locator('.f3-held-item')).toHaveCount(0)
      await button(page, '정면').click()
      await hand.selectOption('right')
      await expect.poll(draftFinish).toEqual({ ...initial, hold: { hand: 'right' } })
      await layer.selectOption('back')
      await expect.poll(draftFinish).toEqual(picked)
      await button(page, '뒷면').click()
      await expect(hand.locator('option[value="left"]')).toHaveJSProperty('disabled', true)
      await expect(page.getByText('이 그림에는 오른손 자리만 있음')).toBeVisible()
      await expect(page.locator('.f3-held-item')).toHaveCSS('z-index', '0')
    })
    await fixture.run(async page => {
      await reference(page)
      await expect(page.getByRole('combobox', { name: '쥐는 손' })).toHaveValue('right')
      await expect(page.getByRole('combobox', { name: '그리는 순서' })).toHaveValue('back')
      await expect(button(page, '뒷면')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('이 그림에는 오른손 자리만 있음')).toBeVisible()
      expect(await draftFinish()).toEqual(picked)
    })

    const palm = blankImage(2, 2)
    setPixel(palm, 0, 0, previous.document.palette[0])
    const palmImage = await holder.blobs.put(encodePng(palm), 'png')
    const pivot = { x: 0, y: 0 }
    previous.document.layers = [{
      id: 'unknown-hand', kind: 'rig-part', visible: true, name: '부위',
      parts: [{ id: 'hand_near', name: '가까운 손', parent: null, pivot, anchor: pivot }],
      shapes: [{ id: 'palm', partId: 'hand_near', name: '손', image: palmImage, pivot }],
      frames: { [frameId]: [{ partId: 'hand_near', shapeId: 'palm', x: 5, y: 5, z: 0, swap: {} }] }
    }]
    await back.replaceDraft(previous.document, 'human', { inputs: previous.inputs, startedFrom: null }, await back.readDraft())
    await back.commitVersion('human')
    await fixture.run(async page => {
      await reference(page)
      await expect(button(page, '뒷면')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('이 캐릭터는 좌우를 알 수 없어 기본 손으로 그림')).toBeVisible()
      await expect(page.getByRole('combobox', { name: '쥐는 손' })).toHaveValue('right')
      await expect(page.getByRole('combobox', { name: '쥐는 손' }).locator('option[value="left"]')).toHaveJSProperty('disabled', false)
      await expect(page.locator('.f3-held-item')).toBeVisible()
      await expect(page.locator('.f3-held-item')).toHaveCSS('z-index', '0')
    })
  } finally {
    await fixture.dispose()
  }
})
