import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { listBodyPlans, openBodyPlan, readBodyPlanSketchSource } from '../../src/core/bodyPlanLibrary'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, listAssetIds, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readBodySketchStructure } from '../../src/shared/bodySketch'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { toStageScreen, waitForTaskScreen } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

test('L12 몸 그림 후보를 읽고 폭을 고친 몸 틀로 캐릭터의 모형 열기', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m28-'))
  const gate = join(temp, 'hold-sketch')
  try {
    const root = join(temp, 'lib')
    const bin = join(temp, 'bin')
    const userData = join(temp, 'user')
    const shots = process.env.AIXEL_M28_SHOTS
    await createLibrary(root, '그림으로 몸 틀 만들기')
    await mkdir(bin)
    await mkdir(userData)
    if (shots) await mkdir(shots, { recursive: true })
    const sketchPng = resolve('tests/fixtures/body-sketch/run1.png')
    const sketchJson = resolve('tests/fixtures/body-sketch/run1.json')
    const variantJson = join(temp, 'no-head.json')
    const variantPng = join(temp, 'second.png')
    const unreadableJson = join(temp, 'far-side.json')
    const structure = readBodySketchStructure(JSON.parse(await readFile(sketchJson, 'utf8')))
    await writeJsonAtomic(variantJson, {
      ...structure,
      parts: structure.parts.filter((p) => p.id !== 'head')
        .map((p) => p.id === 'body' ? { ...p, tip: [p.tip[0] - 120, p.tip[1]] } : p)
    })
    const secondImage = decodePng(await readFile(sketchPng))
    for (let i = 0; i < secondImage.data.length; i += 4) secondImage.data[i + 2] = Math.round(secondImage.data[i + 2] * 0.75)
    const secondPng = encodePng(secondImage)
    await writeFile(variantPng, secondPng)
    await writeJsonAtomic(unreadableJson, { ...structure, parts: structure.parts.filter((p) => p.id.includes('_far_')).map((p) => ({ ...p, parent: null })) })
    // M31 등고선 그림: only the first candidate has one (a darkened copy is enough to tell the two apart).
    const volumePng = join(temp, 'volume.png')
    const volumeImage = decodePng(await readFile(sketchPng))
    for (let i = 0; i < volumeImage.data.length; i += 4) for (let k = 0; k < 3; k++) volumeImage.data[i + k] = Math.round(volumeImage.data[i + k] * 0.6)
    await writeFile(volumePng, encodePng(volumeImage))
    const planFile = join(temp, 'fake-plan.json')
    await writeJsonAtomic(planFile, { sketch: [{ png: sketchPng, json: sketchJson, volume: volumePng }, { png: variantPng, json: variantJson }] })
    await writeFile(gate, '')
    await writeFile(join(bin, 'codex'), [
      '#!/bin/sh',
      'while [ -f "$AIXEL_SKETCH_TEST_HOLD" ]; do sleep 0.1; done',
      'FAKE_PLAN="$(cat "$AIXEL_SKETCH_TEST_PLAN")" exec node "$AIXEL_SKETCH_TEST_CLI" "$@"',
      ''
    ].join('\n'), { mode: 0o755 })
    await writeJsonAtomic(join(userData, 'stage-settings.json'), { pythonPath: process.env.AIXEL_TEST_PYTHON ?? null, agyDraw: false })
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData],
      env: {
        ...Object.fromEntries(inherited), AIXEL_LIBRARY: root, PATH: bin + ':' + (process.env.PATH ?? ''),
        AIXEL_SKETCH_TEST_HOLD: gate, AIXEL_SKETCH_TEST_PLAN: planFile, AIXEL_SKETCH_TEST_CLI: resolve('tests/fixtures/fake-cli.mjs')
      }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const shot = async (name: string): Promise<void> => {
        if (shots) await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const label = '거미 로봇'
      const editedName = '넓은 거미 로봇'
      const request = '다리가 여섯 개인 거미 로봇. 몸통은 납작한 원반.'
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const openRequest = button('그림으로 새 몸 틀')
      await openRequest.scrollIntoViewIfNeeded()
      await page.locator('.mannequin-card').evaluate((card) => card.scrollIntoView({ block: 'start' }))
      await shot('4-1-card')
      await openRequest.click()
      const form = page.getByRole('form', { name: '몸 그림 요청' })
      await form.getByLabel('몸 틀 이름').fill(label)
      await form.getByLabel('몸 설명').fill(request)
      await expect(button('2장')).toHaveAttribute('aria-pressed', 'true')
      await shot('4-2-request')
      await button('몸 그림 요청').click()

      const choices = page.getByRole('region', { name: '몸 그림 후보' })
      await expect(choices.getByRole('heading')).toHaveText(label + ' · 그림 후보')
      await choices.getByRole('button', { name: '닫기' }).click()
      await expect(choices).toHaveCount(0)
      await page.locator('.top-runs > button').click()
      await page.getByRole('list', { name: '도는 실행' }).getByRole('button', { name: '그 화면으로' }).click()
      await expect(choices.getByRole('heading')).toHaveText(label + ' · 그림 후보')
      await rm(gate)

      const pick = (run: number, candidate: number) =>
        choices.getByRole('radio', { name: '실행 ' + run + ' 후보 ' + candidate + ' 고르기', exact: true })
      const first = choices.getByRole('group', { name: '실행 1 후보 1' })
      await expect(pick(1, 2)).toBeEnabled({ timeout: 20_000 })
      await expect(first).toContainText('부위 8개 · 다리 3쌍')
      await expect(choices.getByRole('group', { name: '실행 1 후보 2' })).toContainText('부위 7개 · 다리 3쌍')
      await expect(first).toContainText(/선으로 대신 \d+개/)
      await first.getByRole('button', { name: '읽은 부위 보기 · 끔' }).click()
      await expect(first.getByRole('img', { name: '읽은 부위 색' })).toBeVisible()
      await expect(first.locator('.body-sketch-bones line')).toHaveCount(8)
      const second = choices.getByRole('group', { name: '실행 1 후보 2' })
      await expect(second.getByRole('group', { name: '후보 2 보일 그림' })).toBeHidden()
      await second.getByRole('button', { name: '읽은 부위 보기 · 끔' }).click()
      const secondBones = second.locator('.body-sketch-bones line')
      await expect(secondBones).toHaveCount(7)
      expect(await secondBones.first().getAttribute('x2')).not.toBe(await first.locator('.body-sketch-bones line').first().getAttribute('x2'))
      const firstBox = await first.boundingBox()
      await first.getByRole('button', { name: '등고선', exact: true }).click()
      await expect(first.getByRole('img', { name: '후보 1 등고선 그림' })).toBeVisible()
      await expect(first.getByRole('img', { name: '후보 1 그림' })).toHaveCount(0)
      expect(await first.boundingBox()).toEqual(firstBox)
      await first.getByRole('button', { name: '단색', exact: true }).click()
      await expect(first.getByRole('img', { name: '후보 1 그림' })).toBeVisible()
      await pick(1, 1).check()
      await choices.evaluate((section) => section.scrollIntoView({ block: 'start' }))
      await shot('4-3-candidates')

      await writeJsonAtomic(planFile, { sketch: [{ png: sketchPng, json: unreadableJson }] })
      const reason = '다리 간격을 더 넓혀 주세요.'
      await choices.getByLabel('다시 요청 이유').fill(reason)
      await button('다시 요청').click()
      await expect(pick(2, 1)).toBeDisabled({ timeout: 20_000 })
      await expect(choices).toContainText('다시 요청한 이유 · ' + reason)
      await expect(choices.getByRole('group', { name: '실행 2 후보 1' })).toContainText('가까운 쪽에서 읽을 부위가 없습니다')
      const recent = page.getByRole('list', { name: '최근 몸 그림' }).getByRole('button', { name: label })
      await expect(recent).toHaveAttribute('aria-current', 'true')
      await choices.getByRole('button', { name: '닫기' }).click()
      await recent.click()
      await expect(pick(2, 1)).toBeDisabled()
      await expect(button('이 그림으로 몸 틀 초안')).toBeDisabled()
      await pick(1, 1).check()
      await button('이 그림으로 몸 틀 초안').click()

      await expect(page.getByRole('heading', { name: '몸 틀 · 편집기' })).toBeVisible()
      await button('후보 다시 고르기').click()
      await expect(choices.getByRole('heading')).toHaveText(label + ' · 그림 후보')
      const lib = await openLibrary(root)
      const firstPlan = (await listBodyPlans(lib)).items.find((item) => !item.builtIn)!
      await test.step('둘째 후보의 뼈와 원본을 그대로 열고 폭을 바꾼다', async () => {
        await pick(1, 2).check()
        await button('이 그림으로 몸 틀 초안').click()
        await expect(page.locator('.bp-sketch-bar')).toContainText('후보 2')
        const secondPlan = (await listBodyPlans(lib)).items.find((item) => !item.builtIn && item.id !== firstPlan.id)!
        const before = await openBodyPlan(lib, secondPlan.id)
        expect(before.fromSketch?.candidateId).toMatch(/-2$/)
        const parts = page.getByRole('navigation', { name: '부위 나무' })
        await expect(parts.getByRole('button', { name: /머리/ })).toHaveCount(0)
        await parts.getByRole('button', { name: /몸통/ }).click()
        await button('그림과 겹쳐 보기').click()
        const overlay = page.getByRole('img', { name: '겹쳐 본 원본 그림', exact: true })
        const source = 'data:image/png;base64,' + secondPng.toString('base64')
        await expect(overlay).toHaveAttribute('src', source)
        expect((await readBodyPlanSketchSource(lib, secondPlan.id)).png).toBe(source)
        const preview = page.locator('.bp-four-box')
        const position = await preview.boundingBox()
        const slider = page.getByRole('slider', { name: '투명도' })
        await slider.press('ArrowLeft')
        await expect(slider).toHaveValue('49')
        await page.getByLabel('폭', { exact: true }).fill('1.25')
        await page.getByLabel('폭', { exact: true }).press('Enter')
        await expect(page.locator('.bp-message')).toContainText('몸통 깊이 ×1.25')
        const widened = await openBodyPlan(lib, secondPlan.id)
        expect(widened.hash).not.toBe(before.hash)
        await page.getByRole('navigation', { name: '부위 나무' }).getByRole('button', { name: /다리 1 아래/ }).click()
        await page.locator('.bp-part-details summary').click()
        await page.getByRole('group', { name: '다리 1 아래 붙는 자리', exact: true }).getByRole('button', { name: '가운데', exact: true }).click()
        await expect(page.getByRole('group', { name: '다리 1 아래 붙는 자리', exact: true }).getByRole('button', { name: '가운데', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(async () => (await openBodyPlan(lib, secondPlan.id)).hash).not.toBe(widened.hash)
        await expect(overlay).toHaveAttribute('src', source)
        expect(await preview.boundingBox()).toEqual(position)
      })
      await button('후보 다시 고르기').click()
      await pick(1, 1).check()
      await button('이 그림으로 몸 틀 초안').click()
      const planId = firstPlan.id
      const before = await openBodyPlan(lib, planId)
      expect(before.draft.parts.some((part) => part.id === 'head')).toBe(true)
      await expect(page.locator('.bp-sketch-bar')).toContainText('후보 1')
      const parts = page.getByRole('navigation', { name: '부위 나무' })
      const structure = page.locator('.bp-structure')
      await expect(structure).not.toHaveAttribute('open', '')
      await parts.getByRole('button', { name: /다리 1 위/ }).click()
      await page.locator('.bp-part-details summary').click()
      await expect(page.getByRole('group', { name: '다리 1 위 벌림', exact: true })).toBeVisible()
      await expect.soft(page.getByRole('group', { name: '다리 1 위 붙는 자리', exact: true })).toHaveCount(0)
      await parts.getByRole('button', { name: /다리 1 아래/ }).click()
      await page.locator('.bp-part-details summary').click()
      const attach = page.getByRole('group', { name: '다리 1 아래 붙는 자리', exact: true })
      await attach.getByRole('button', { name: '가운데', exact: true }).click()
      await expect(attach.getByRole('button', { name: '가운데', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await button('되돌리기').click()
      await expect(attach.getByRole('button', { name: '끝', exact: true })).toHaveAttribute('aria-pressed', 'true')

      await button('그림 보기').click()
      await expect(page.getByRole('img', { name: '원본 그림', exact: true })).toBeVisible()
      const sheet = page.getByRole('group', { name: '보일 그림', exact: true })
      await expect(sheet).toBeVisible()
      await sheet.getByRole('button', { name: '등고선', exact: true }).click()
      await expect(page.getByRole('img', { name: '원본 등고선 그림', exact: true })).toBeVisible()
      await shot('4-4-volume')
      await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '위', exact: true }).click()
      await expect(page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '위', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect.configure({ soft: true }).poll(async () => {
        return page.getByLabel('가이드 1배').evaluate((canvas: HTMLCanvasElement) => {
          const { width, height } = canvas
          const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
          let top = height
          let bottom = -1
          for (let alpha = 3; alpha < pixels.length; alpha += 4) {
            if (pixels[alpha] === 0) continue
            const y = Math.floor(alpha / (width * 4))
            top = Math.min(top, y)
            bottom = y
          }
          return bottom < top ? Infinity : Math.abs((top + bottom + 1) / 2 - height / 2)
        })
      }, { message: '위에서 본 모형의 세로 중심이 캔버스 중심에 맞아야 합니다' }).toBeLessThanOrEqual(2)
      await button('그림과 겹쳐 보기').click()
      await expect(page.getByLabel('시험 자세', { exact: true })).toHaveValue('sketch')
      await expect(page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '옆', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('img', { name: '겹쳐 본 등고선 그림' })).toBeVisible()
      await sheet.getByRole('button', { name: '단색', exact: true }).click()
      await expect(page.getByRole('img', { name: '겹쳐 본 원본 그림' })).toBeVisible()
      const slider = page.getByRole('slider', { name: '투명도' })
      await slider.press('ArrowLeft')
      await expect(slider).toHaveValue('49')
      await page.getByRole('navigation', { name: '부위 나무' }).getByRole('button', { name: /몸통/ }).click()
      await page.getByLabel('폭', { exact: true }).fill('1.25')
      await page.getByLabel('폭', { exact: true }).press('Enter')
      await expect(page.locator('.bp-message')).toContainText('몸통 깊이 ×1.25')
      expect((await openBodyPlan(lib, planId)).hash).not.toBe(before.hash)
      await page.locator('#bp-label').fill(editedName)
      await page.locator('#bp-label').press('Enter')
      await expect(page.locator('.bp-message')).toContainText(editedName)
      await shot('4-4-editor')
      await button('확정하고 새 캐릭터 만들기').click()

      const body = page.getByRole('group', { name: '몸 틀 선택' }).getByRole('button', { name: `${editedName} 1판 (라이브러리)` })
      await expect(body).toHaveAttribute('aria-pressed', 'true')
      await expect(body.locator('canvas')).toHaveAttribute('data-plan', planId + '@1')
      await expect(page.locator('#new-request')).toHaveValue(request)
      await expect(page.getByLabel('이 캐릭터의 목표')).toHaveValue('move')
      await page.locator('#new-create-settings > summary').click()
      await page.locator('#new-size > summary').click()
      await expect(page.locator('#new-name')).toHaveValue(editedName)
      await writeJsonAtomic(planFile, { designFile: resolve('tests/fixtures/m2-design/cand1.png') })
      await page.getByRole('button', { name: '시안 요청 · AI' }).click()
      await waitForTaskScreen(page, '디자인 고르기')

      const assets = await listAssetIds(lib)
      expect(assets).toHaveLength(1)
      const asset = await openAsset(lib, assets[0])
      expect(asset.meta.name).toBe(editedName)
      expect(asset.meta.bodyPlan).toEqual({ id: planId, version: 1 })
      await listBodyPlans(lib)

      // Give the model stage a confirmed 04 picture. The character itself comes from the UI above.
      const size = 128
      const ref = { template: planId, templateVersion: 1 }
      const base = initialFit(ref, { azimuth: 270, elevation: 0 }, blankImage(size, size))
      const fit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: size - 11, bottom: size - 9 }) }
      const picture = guideImage(fit, fit.rest, size, size, { joints: false })
      const palette = new Set<string>()
      for (let i = 0; i < picture.data.length; i += 4) {
        if (picture.data[i + 3]) palette.add('#' + [0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join(''))
      }
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      const blob = await asset.blobs.put(encodePng(picture), 'png')
      await touch.createDraft(pixelDocument(size, size, [...palette], blob), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      await page.reload()
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: editedName, exact: true }).click()
      await button('새 캐릭터 만들기').click()
      await expect(body).toHaveAttribute('aria-pressed', 'true')
      expect((await openBodyPlan(lib, planId)).version).toBe(1)
      await button('그만두기').click()
      await page.locator('.lib-main').getByRole('button', { name: editedName, exact: true }).click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await expect(page.getByRole('heading', { name: '모형 맞추기' })).toBeVisible()
      await expect(page.locator('.mq-parts')).toContainText('몸통')
      await expect(page.locator('.mq-parts')).toContainText(/다리 3 아래/)
      await page.getByRole('button', { name: /^더 보기/ }).click()
      await expect(page.getByRole('group', { name: '몸 틀 바꾸기' })).toContainText(editedName + ' 1판')
      const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()
      expect(mannequinLayer(model.document)?.layer.mannequin).toMatchObject(ref)
    } finally {
      await rm(gate, { force: true })
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('실제 정면 몸 그림의 뒤바뀐 좌우 이름으로 몸 틀을 열어도 부위 이름이 맞는다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-front-sketch-'))
  try {
    const root = join(temp, 'lib'), bin = join(temp, 'bin'), userData = join(temp, 'user')
    await createLibrary(root, '정면 몸 틀')
    await mkdir(bin)
    await mkdir(userData)
    await writeJsonAtomic(join(userData, 'stage-settings.json'), { pythonPath: process.env.AIXEL_TEST_PYTHON ?? null, agyDraw: false })
    await writeFile(join(bin, 'codex'), '#!/bin/sh\nexec node "$AIXEL_SKETCH_TEST_CLI" "$@"\n', { mode: 0o755 })
    const fixture = resolve('tests/fixtures/body-sketch/human-front')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
        AIXEL_LIBRARY: root, PATH: bin + ':' + (process.env.PATH ?? ''),
        AIXEL_SKETCH_TEST_CLI: resolve('tests/fixtures/fake-cli.mjs'),
        FAKE_PLAN: JSON.stringify({ sketch: [{ png: fixture + '.png', json: fixture + '.json' }] })
      }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await button('그림으로 새 몸 틀').click()
      const form = page.getByRole('form', { name: '몸 그림 요청' })
      await form.getByLabel('몸 틀 이름').fill('사람형 우체부')
      await form.getByLabel('몸 설명').fill('정면에서 보는 우체부')
      await button('사람형 · 정면 T자').click()
      await button('1장').click()
      await button('몸 그림 요청').click()
      const choices = page.getByRole('region', { name: '몸 그림 후보' })
      const candidate = choices.getByRole('radio', { name: '실행 1 후보 1 고르기', exact: true })
      await expect(candidate).toBeEnabled({ timeout: 20_000 })
      await candidate.check()
      await button('이 그림으로 몸 틀 초안').click()
      await expect(page.getByRole('heading', { name: '몸 틀 · 편집기' })).toBeVisible()
      const parts = page.getByRole('navigation', { name: '부위 나무' })
      for (const label of ['위팔', '아래팔', '손', '위다리', '아래다리', '발']) {
        await expect(parts.getByRole('button', { name: label + ' (좌우)', exact: true })).toBeVisible()
      }
      await expect(parts).not.toContainText(/왼쪽|오른쪽/)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
