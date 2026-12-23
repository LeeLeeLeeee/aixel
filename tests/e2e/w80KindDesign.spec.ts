import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { StageStore } from '../../src/core/stage'
import { registerBuiltinMethods } from '../../src/core/methods'
import { appendDesignCandidates } from '../../src/core/stages'
import { createCharacter } from '../../src/core/stages/character'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { KindSettings } from '../../src/shared/kinds'
import type { DesignRedrawView } from '../../src/shared/stages'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, pythonPath, shot, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

// W80 묶음 2 · 아이템 · 소품 · 그림 이펙트의 디자인 단계에 캐릭터의 한 시안 흐름(시안 고르기 → 남길 특징 → 이미지 개선 → 픽셀화 →
// 받기)이 붙는다: 목표는 종류의 설정에서 온 글자(바꾸기 없음), 받기는 픽셀화 결과로 시안을 확정하고 픽셀 단계로, 결과 없이
// 확정하면 예전처럼 픽셀 단계로. 재질에는 아직 없다. 픽셀화는 실제 처리기와 가짜 Codex.

const PROP: KindSettings = { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'side', light: null, exitFrame: false } }
const ITEM: KindSettings = { kind: 'item', item: { size: 16, held: false, madeFor: null } }
const EFFECT: KindSettings = { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: true } }
const MATERIAL: KindSettings = { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }

/** A pixel asset of `settings`' kind with two 시안 from the fixtures. */
async function kindAsset(lib: Library, name: string, settings: KindSettings): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root: lib.root, name, request: `작은 ${name}`, gameId: null, settings })
  await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId: 'design-run', tool: 'codex' },
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId: 'design-run', tool: 'codex' }
  ])
  return asset
}

import { currentStage, expectStepStatus, openStage } from './w82Tabs'

const design = (page: Page) => page.locator('[data-workspace-design]')
const next = (page: Page) => page.locator('.ws-next')
const target = (page: Page) => page.locator('.ws-bar-tools')

async function pick(page: Page, number: number): Promise<void> {
  const candidate = button(page, `시안 ${number}`)
  await candidate.click()
  await expect(candidate).toHaveAttribute('aria-pressed', 'true')
}

async function redrawView(page: Page, root: string, assetId: string): Promise<DesignRedrawView> {
  const r = await page.evaluate((target) => window.aixelDesignRedraw.read(target), { root, assetId, stageId: '01-design' })
  if (!r.ok) throw new Error(r.error)
  return r.view
}

// K02 소품 and 그림 이펙트: each says its own target (가로×세로 · 바닥선, 프레임 · 첫 컷). 소품: 건너뛰기, 픽셀화, 버리기, then
// 확정 without a result goes on as before. 이펙트: 픽셀화 받기 opens 픽셀. 재질: no flow yet.
test('K02 소품 · 이펙트 목표 글, 버리고 그대로 확정, 재질에는 흐름 없음', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('K02')
  try {
    const lib = fixture.library
    const prop = await kindAsset(lib, '나무 통', PROP)
    const effect = await kindAsset(lib, '불꽃', EFFECT)
    await kindAsset(lib, '작은 열쇠', ITEM)
    await kindAsset(lib, '돌바닥', MATERIAL)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: { waitMs: 1000 } } })
    const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)

      // 소품: 건너뛰기 → 픽셀화 from the 시안 → 버리기 → plain 확정.
      await button(page, '나무 통').click()
      await expect(design(page)).toBeVisible()
      await pick(page, 2)
      await openStage(page, /^이미지 개선$/)
      await button(page, '건너뛰기').click()
      await expectStepStatus(page, '이미지 개선', '건너뜀')
      await expect(target(page)).toContainText(/\d+×\d+px · 바닥선 맨 아래 줄/)
      await target(page).getByRole('button', { name: /바닥선/ }).click()
      const size = page.getByRole('dialog', { name: '크기' })
      await expect(size).toContainText('캔버스 32×32px')
      await expect(size.getByLabel('캔버스 가로 (px)')).toHaveCount(0)
      await expect(size.getByLabel('초안 방식')).toHaveCount(0)
      await size.getByRole('button', { name: '취소' }).click()
      await expect(page.getByLabel('픽셀화 원본')).toHaveValue('design')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 90_000 })
      // W174: 소품과 아이템은 시안을 줄이지 않고 격자에 바로 그린다. 기본 AI는 Codex.
      const propCall = (await ai.styleCalls()).at(-1)!
      expect(propCall).toMatchObject({ kind: 'pixelize', tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' })
      expect(propCall.prompt).toContain('바닥에 닿는 부분은 판의 맨 아랫줄')
      await expect(button(page, '초안')).toHaveCount(0)
      await shot(page, 'k02-prop-pixelize')
      await button(page, '결과 더').click()
      await button(page, '결과 버리기').click()
      await expect(next(page)).toHaveText('픽셀화 요청')
      await button(page, '현재 그림으로 디자인 확정').click()
      await expect.poll(() => new StageStore(prop, '01-design').latestVersion()).toMatchObject({ version: 1 })
      expect(Object.values((await redrawView(page, lib.root, prop.meta.assetId)).candidates).every(({ pixelization }) => pixelization.received === null)).toBe(true)

      // 이펙트: 프레임 · 첫 컷; 받기 · 픽셀 단계로.
      await button(page, '라이브러리').click()
      const effectTarget = { root: lib.root, assetId: effect.meta.assetId, stageId: '01-design' }
      for (const candidateId of Object.keys((await redrawView(page, lib.root, effect.meta.assetId)).candidates)) {
        expect(await page.evaluate(({ target, candidateId }) => window.aixelDesignRedraw.act(target, {
          kind: 'features', candidateId, features: [{ id: 'f1', name: '푸른 속불', note: '가운데 한 줄', box: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 } }], removed: []
        }), { target: effectTarget, candidateId })).toMatchObject({ ok: true })
      }
      await button(page, '불꽃').click()
      await pick(page, 1)
      await openStage(page, /^픽셀화$/)
      await expect(target(page)).toContainText('프레임 32×32px · 첫 컷')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 90_000 })
      const effectPrompt = (await ai.styleCalls()).at(-1)!.prompt
      expect(effectPrompt).toContain('먼저 흐름을 정하세요')
      expect(effectPrompt).toContain('밝은 속, 중간 띠, 어두운 가장자리의 차례')
      expect(effectPrompt).toContain('남길 특징\n- 푸른 속불 — 가운데 한 줄')
      expect(effectPrompt).not.toMatch(/벽 조각|이웃 조각|아이템 긴 변|소품이 맨 아랫줄|화풍 픽셀화 값\n외곽선/)
      await next(page).click()
      await expect(design(page)).toHaveCount(0, { timeout: 60_000 })
      const received = Object.values((await redrawView(page, lib.root, effect.meta.assetId)).candidates)[0].pixelization.received
      expect(received?.targetSize).toMatchObject({ kind: 'effect', width: 32, height: 32 })

      await button(page, '라이브러리').click()
      await button(page, '작은 열쇠').click()
      await pick(page, 1)
      await openStage(page, /^픽셀화$/)
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 90_000 })
      const itemPrompt = (await ai.styleCalls()).at(-1)!.prompt
      expect(itemPrompt).toContain('윤곽과 알아볼 특징 한두 개')

      // 재질: the 시안 list as before.
      await button(page, '라이브러리').click()
      await button(page, '돌바닥').click()
      await expect(currentStage(page)).toHaveText('디자인')
      await pick(page, 1)
      await expect(design(page)).toHaveCount(0)
      await expect(page.getByRole('navigation', { name: '고른 시안 흐름' })).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('상반신과 얼굴만 시안을 픽셀화해 받아 손질을 거쳐 PNG로 내보낸다', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('portrait')
  try {
    const lib = fixture.library
    const cases = [
      { name: '넓은 상반신', composition: { range: 'upper', face: 'covered', view: 'side' } },
      { name: '무표식 얼굴', composition: { range: 'face', face: 'absent', view: 'front' } }
    ] as const
    const source = blankImage(320, 80)
    for (let y = 12; y < 68; y++) {
      for (let x = 12; x < 308; x++) setPixel(source, x, y, x < 160 ? '#8a3850' : '#355e76')
    }
    const sourcePng = encodePng(source)
    const assets = await Promise.all(cases.map(async ({ name, composition }) => {
      const { asset } = await createCharacter(lib.root, { name, composition, request: name, gameId: null })
      await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [
        { bytes: sourcePng, runId: 'design-run', tool: 'codex' }
      ])
      return asset
    }))
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)
      for (const [index, { name, composition }] of cases.entries()) {
        const asset = assets[index]
        await button(page, name).click()
        await pick(page, 1)
        await openStage(page, /^픽셀화$/)
        await expect(target(page)).toContainText('캔버스 64×64px')
        const [candidateId] = Object.keys((await redrawView(page, lib.root, asset.meta.assetId)).candidates)
        const preview = await page.evaluate(({ root, assetId, candidateId }) => window.aixelDesignRedraw.preview(
          { root, assetId, stageId: '01-design' }, { candidateId, source: 'design' }
        ), { root: lib.root, assetId: asset.meta.assetId, candidateId })
        expect(preview).toMatchObject({ ok: true, view: { targetSize: { width: 64, height: 64 } } })
        await next(page).click()
        await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 60_000 })
        const prompt = (await ai.styleCalls()).at(-1)!.prompt
        expect(prompt).toContain('시안에 담긴 범위만 그립니다. 시안 밖의 몸이나 장비를 이어 그리지 않습니다.')
        expect(prompt).toContain('한계 x 1~62, y 1~62')
        expect(prompt).toContain(composition.face === 'covered' ? '가림' : '그리지 않습니다')
        expect(prompt).not.toMatch(/기준 키|발 위치|눈꺼풀|표정/)
        await next(page).click()
        await expect(design(page)).toHaveCount(0, { timeout: 30_000 })
        const received = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.received
        expect(received?.targetSize).toMatchObject({ kind: 'character', width: 64, height: 64 })
        await expect.poll(() => new StageStore(asset, '01-design').listVersions()).toEqual([1])

        await button(page, '받기').click({ timeout: 60_000 })
        await button(page, '1판으로 확정').click()
        await expect.poll(() => new StageStore(asset, '02-pixel').listVersions()).toEqual([1])
        await page.getByRole('button', { name: /^정리/ }).click()
        await button(page, '정리 없이 넘기기').click()
        await button(page, '1판으로 확정').click()
        await expect.poll(() => new StageStore(asset, '04-touch').listVersions()).toEqual([1])
        const destination = join(workDir(fixture), `portrait-${index}.png`)
        await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, destination)
        await button(page, 'PNG 내보내기').click()
        await expect.poll(async () => (await readFile(destination).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0)
        const output = decodePng(await readFile(destination))
        const accepted = decodePng(await asset.blobs.get({ hash: received!.resultHash, ext: 'png' }))
        expect(output).toMatchObject({ width: 64, height: 64 })
        expect(output.data).toEqual(accepted.data)
        if (index === 0) await button(page, '라이브러리').click()
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
