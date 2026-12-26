// W228: 「AI 그림 8컷으로 시작」 from the picture to a motion another character uses, with a stand-in AI.
import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { motionLength, type MotionDoc } from '../../src/shared/mannequinMotion'
import type { PoseCopy } from '../../src/shared/motionPose'
import { confirmTestStage, seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

async function character(lib: Library, name: string, head: number): Promise<AssetHandle> {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig: 'biped', mannequin: true })
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await seedTouch(asset, image)
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  const store = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const doc = (await store.readDraft()).document
  const { body } = mannequinLayer(doc)!.layer.mannequin
  await store.applyEdit({ author: 'human', reason: '체형', baseHash: documentHash(doc), changes: mannequinChanges(doc, [{ path: ['body', 'head'], before: body.head ?? null, after: head }]) })
  await confirmTestStage(target)
  return asset
}

/** Eight cells of different colours, or a real sheet to look at (`W228_PICTURE`). */
async function sheetFile(dir: string): Promise<string> {
  if (process.env.W228_PICTURE) return process.env.W228_PICTURE
  const colours = ['#c04040', '#c08040', '#a0a040', '#40a040', '#40a0a0', '#4060c0', '#8040c0', '#c040a0']
  const sheet = blankImage(192, 128)
  for (let y = 0; y < 128; y++) for (let x = 0; x < 192; x++) setPixel(sheet, x, y, colours[Math.floor(y / 64) * 4 + Math.floor(x / 48)])
  const file = join(dir, 'sheet.png')
  await writeFile(file, encodePng(sheet))
  return file
}

const tuck = { 'arm_l_up.raise': 60, 'arm_r_up.raise': 60, 'arm_l_lo.bend': 60, 'arm_r_lo.bend': 60, 'leg_l_up.raise': 100, 'leg_r_up.raise': 100, 'leg_l_lo.bend': 120, 'leg_r_lo.bend': 120 }
const squat = { 'torso.bend': 30, 'leg_l_up.raise': 70, 'leg_r_up.raise': 70, 'leg_l_lo.bend': 110, 'leg_r_lo.bend': 110, 'foot_l.bend': 40, 'foot_r.bend': 40 }
/** A somersault turning backwards, though the person asks for a forward one. */
const wrongWay: Record<string, Record<string, number>> = {
  c2: { ...squat, 'arm_l_up.raise': -50, 'arm_r_up.raise': -50 },
  c3: { 'root.pitch': 15, 'root.y': 0.07, 'arm_l_up.raise': 160, 'arm_r_up.raise': 160 },
  c5: { ...tuck, 'root.pitch': 180, 'root.y': 0.43 }, c6: { ...tuck, 'root.pitch': 90, 'root.y': 0.47 },
  c7: { ...squat, 'arm_l_up.raise': 80, 'arm_r_up.raise': 80 }
}

test('AI 그림 8컷을 골라 자세로 읽고 고친 뒤, 내 동작으로 저장해 다른 캐릭터에서 쓴다', async ({}, info) => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w228-'))
  const shot = (name: string): string => process.env.W228_SHOTS ? join(process.env.W228_SHOTS, `${name}.png`) : info.outputPath(`${name}.png`)
  try {
    const lib = await createLibrary(join(temp, 'lib'), '8컷 시안 시험')
    const asset = await character(lib, '큰머리', 0.2)
    await character(lib, '작은머리', 0.125)
    await writeTestSettings(join(temp, 'electron'), { agyDraw: false })
    const bin = join(temp, 'bin')
    await mkdir(bin)
    await mkdir(join(temp, 'codex-account'))
    const answer = async (plan: unknown): Promise<void> => {
      await writeFile(join(bin, 'plan.json'), JSON.stringify(plan))
      await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${join(bin, 'plan.json')}')" exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
      await chmod(join(bin, 'codex'), 0o755)
    }
    const png = await sheetFile(temp)
    const words = ['편하게 선다', '무릎을 깊이 굽힌다', '바닥을 떠난다', '무릎을 당겨 만다', '가장 높이 거꾸로', '다리를 편다', '두 발로 닿는다', '다시 선다']
    const moments = [90, 130, 70, 70, 90, 70, 140, 120].map((time, i) => ({ label: words[i], time, air: i > 1 && i < 6 }))
    const look = async (): Promise<PoseCopy[]> => readFile(join(asset.dir, 'motion-look.json'), 'utf8').then((raw) => (JSON.parse(raw) as { copies: PoseCopy[] }).copies, () => [])
    const motion = async (id: string): Promise<MotionDoc> => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc

    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(temp, 'codex-account'), QUIET_WINDOW: '1' } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      page.on('dialog', (dialog) => void dialog.accept())
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const picker = page.getByLabel('동작 고르기')
      const work = page.getByLabel('AI 그림 8컷', { exact: true })
      const pose = page.locator('.motion-pose')
      const openCharacter = async (name: string): Promise<void> => {
        await page.getByRole('button', { name, exact: true }).first().click()
        await page.locator('.ws-map [data-tab=new]').click()
      }
      await openCharacter('큰머리')
      await picker.getByRole('button', { name: 'AI 그림 8컷으로 시작' }).click()

      // 1. Ask for the picture.
      const todo = page.locator('.ws-todo')
      const send = todo.getByRole('button', { name: /^8컷 시안 받기/ })
      await expect(send).toBeDisabled()
      await work.getByLabel('동작 이름').fill('공중제비')
      await work.getByLabel('한 줄 설명').fill('제자리에서 뛰어올라 앞으로 한 바퀴 돌고 착지한다')
      await work.getByLabel('도는 방향').selectOption('forward')
      await expect(todo).toContainText('공중제비 · 8컷 시안 받기')
      await expect(todo).not.toContainText('걷기')
      await expect(work.locator('.btn-primary')).toHaveCount(0)
      await page.screenshot({ path: shot('1-ask') })
      await answer({ sketch: [{ png }], moments })
      await send.click()

      // 2. Look at the cuts, reject the first picture and ask again.
      const cuts = work.locator('ol li')
      await expect(cuts).toHaveCount(8, { timeout: 30_000 })
      await expect(cuts.nth(1)).toContainText('무릎을 깊이 굽힌다')
      await work.getByRole('button', { name: '시안 버리기' }).click()
      await expect(cuts).toHaveCount(0)
      expect(await look()).toEqual([])
      await work.getByLabel('동작 이름').fill('공중제비')
      await work.getByLabel('한 줄 설명').fill('제자리에서 뛰어올라 앞으로 한 바퀴 돌고 착지한다')
      await work.getByLabel('도는 방향').selectOption('forward')
      await send.click()
      await expect(cuts).toHaveCount(8, { timeout: 30_000 })
      await expect(cuts.nth(0).getByRole('button', { name: '사이 컷으로' })).toBeDisabled()
      await cuts.nth(3).getByRole('button', { name: '사이 컷으로' }).click()
      await expect(cuts.nth(3).getByRole('button', { name: '그림 쓰기' })).toBeVisible()
      await work.getByRole('button', { name: '5번 별' }).click()
      await expect(work.getByRole('button', { name: '5번 별' })).toHaveText('★')
      await work.getByRole('button', { name: '▶ 원래 속도' }).click()
      await expect(work.getByRole('button', { name: '▶ 원래 속도' })).toBeVisible()
      await expect(cuts.nth(7)).toHaveAttribute('aria-current', 'true')
      await expect(todo).toContainText('공중제비 · 8컷 고르기')
      const readCuts = todo.getByRole('button', { name: /^자세 읽기/ })
      await cuts.nth(7).scrollIntoViewIfNeeded()
      await expect(readCuts).toBeInViewport({ ratio: 1 })
      for (let i = 0; i < 8; i++) await expect(cuts.nth(i).locator('.sk-cell')).toBeInViewport({ ratio: 0.99 })
      await page.screenshot({ path: shot('2-pick') })

      // 3. The AI turns the wrong way; the picked direction wins.
      const values = (pose: Record<string, number>) => Object.fromEntries(Object.entries(pose).map(([key, after]) => [key, { before: 0, after }]))
      await answer({ modelPose: Object.entries(wrongWay).map(([cut, pose]) => ({ cut, values: values(pose), reason: '시안의 자세' })) })
      await readCuts.click()
      await expect(pose.locator('header')).toContainText('공중제비 / 자세')
      const status = pose.locator('div[role=status]')
      await expect(status).toContainText('자세 잡기 끝', { timeout: 40_000 })
      const [copy] = await look()
      const read = await motion(copy.id)
      expect(motionLength(read.cuts)).toBe(800)
      expect(Object.keys(read.keys)).not.toContain('c4')
      expect([read.keys.c3, read.keys.c5, read.keys.c6].map((key) => key.pose['root.pitch'])).toEqual([15, -180, -90])
      await status.getByText('AI 답').click()
      await expect(status).toContainText('고른 방향으로 바꿨습니다')
      await status.getByText('AI 답').click()
      await pose.getByRole('button', { name: /^◆ 5 ★/ }).click()
      await expect(pose.getByRole('img', { name: '시안 5번' })).toBeVisible()
      await page.screenshot({ path: shot('3-read') })

      // The wrist and the whole body are fixed by number beside the sketch.
      await pose.getByRole('button', { name: '오른손', exact: true }).click()
      await pose.getByRole('button', { name: '오른손 굽히기 직접 적기' }).click()
      await pose.getByRole('spinbutton', { name: '오른손 굽히기 °' }).fill('-60')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await motion(copy.id)).keys.c5.pose['hand_r.bend']).toBe(-60)
      expect((await motion(copy.id)).cuts[4].held).toBe('person')
      await page.screenshot({ path: shot('4-wrist') })

      // Another direction than the poses' is told before saving, and one press turns them.
      await pose.getByLabel('도는 방향').selectOption('back')
      await expect(status).toContainText('도는 방향은 「뒤로」인데 자세는 앞으로 돕니다')
      await page.screenshot({ path: shot('5-mismatch') })
      await pose.getByRole('button', { name: '도는 방향 뒤집기' }).click()
      await expect(status).not.toContainText('도는 방향은')
      await pose.getByLabel('도는 방향').selectOption('forward')
      await expect(status).toContainText('도는 방향은 「앞으로」인데')
      await pose.getByRole('button', { name: '도는 방향 뒤집기' }).click()
      await expect(status).not.toContainText('도는 방향은')

      // 4. Kept as the person's own, it is there for another character.
      await pose.getByRole('button', { name: '내 동작으로 저장' }).click()
      await page.getByLabel('동작 이름').fill('앞 공중제비')
      await page.getByLabel('동작 이름').press('Enter')
      await expect(status).toContainText('내 동작 「앞 공중제비」 저장')
      await page.screenshot({ path: shot('6-saved') })
      await pose.getByRole('button', { name: '‹ 동작' }).click()
      await expect(todo.getByRole('button', { name: '읽은 자세 열기' })).toBeVisible()
      await work.getByRole('button', { name: '시안 버리기' }).click()
      await work.getByRole('button', { name: '‹ 동작 고르기' }).click()
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await openCharacter('작은머리')
      const mine = picker.getByRole('region', { name: '내 동작' })
      await mine.getByRole('button', { name: '앞 공중제비', exact: true }).click()
      await expect(picker.getByRole('region', { name: '앞 공중제비', exact: true }).locator('.mb-row canvas').first()).toBeVisible()
      await page.screenshot({ path: shot('7-other') })
      await picker.getByRole('button', { name: '이 동작으로 자세 만들기' }).click()
      await expect(pose.locator('header')).toContainText('앞 공중제비 / 자세')
      await expect(pose.getByLabel('도는 방향')).toHaveValue('forward')
      await page.screenshot({ path: shot('8-other-pose') })
      expect((await openAsset(lib, asset.meta.assetId)).meta.motions).toEqual({})
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
