import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { openBodyPlan } from '../../src/core/bodyPlanLibrary'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { StageStore } from '../../src/core/stage'
import { JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { isBuiltInBodyPlan } from '../../src/shared/bodyPlan'
import { expectHitHeight } from './w74LnFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

async function openPartChecks(page: Page): Promise<void> {
  await page.locator('button[data-tab=pose]').click()
  await page.getByRole('button', { name: '보기', exact: true }).click()
  await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
}

// M12d 끝난 흐름을 앱에서: 06을 확정한 네발 생쥐의 06 카드에서 「부위로 몸 틀 초안 만들기」를 누르면 가짜 AI가 몸 틀
// 도구로 초안을 짓고, 카드에 초안 한 줄과 「몸 틀 열기」가 나온다. 몸 틀 편집기의 「확정하고 캐릭터에 쓰기」는 판을
// 확정하고 모형 작업본을 그 몸 틀로 만든 뒤 모형 단계로 간다. 카드 자리는 1440과 900 창에서 실행 전후 그대로다.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
const MOUSE = resolve('python/tests/fixtures/mouse_2')

test('R09 · M12d 부위로 몸 틀: 초안 실행 → 몸 틀 열기 → 확정하고 캐릭터에 쓰기 → 모형 작업본', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m12d-'))
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'M12d 시험')
    const lib = await openLibrary(root)
    // The mouse fixture as a 네발 character with 04, 05 and 06 confirmed (as in tests/unit/bodyTools.test.ts).
    const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
    const metaFile = join(root, 'assets', assetId, 'meta.json')
    await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped' }))
    const asset = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const { palette } = (await touch.readDraft()).document
    const four = await touch.commitVersion('human')
    const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8'))
    const parts: Record<string, RigFolderPart> = {}
    for (const f of await readdir(join(MOUSE, 'parts'))) parts[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', f), 'utf8'))
    const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: rig.canvas[0], height: rig.canvas[1], palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    await joints.createDraft(doc, 'tool:test')
    const five = await joints.commitVersion('human', [versionRef(asset, four)])
    const six = new StageStore<PixelDocument>(asset, PARTS)
    await six.createDraft(doc, 'tool:test')
    const partsVersion = await six.commitVersion('human', [versionRef(asset, five)])
    await six.replaceDraft({ ...doc, layers: [{ ...layer, name: '생쥐 부위' }] }, 'human', {
      inputs: partsVersion.inputs, startedFrom: versionRef(asset, partsVersion)
    }, await six.readDraft())

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDesign: false }))
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const plan = { body: { choices: { label: '꼬리 생쥐' }, reason: '시험 초안', waitMs: 6000 } }
    for (const tool of ['claude', 'codex']) {
      const file = join(bin, tool)
      await writeFile(file, `#!/bin/sh\nFAKE_PLAN='${JSON.stringify(plan)}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
      await chmod(file, 0o755)
    }
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[0] !== 'CLAUDE_CONFIG_DIR' && entry[1] !== undefined)
    const env = { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const card = page.getByRole('region', { name: '부위로 몸 틀' })
      const make = card.getByRole('button', { name: '부위로 몸 틀 초안 만들기' })
      const open = card.getByRole('button', { name: '몸 틀 열기' })
      const line = card.getByRole('status')
      const confirm = page.getByRole('region', { name: '할 일' }).getByRole('button', { name: '2판으로 확정', exact: true })
      /** The card's button stays where it was through the run (사용자 방침: 화면이 움직이지 않음). */
      const at = (locator: Locator) => locator.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return { x, y: y + element.closest('.stage-side-cards')!.scrollTop, width, height }
      })

      await button('생쥐').click()
      await openPartChecks(page)
      const checks = page.locator('.checks-folded')
      await checks.getByRole('button', { name: '다시 검사', exact: true }).click()
      await expect(checks.getByText('검사 최신', { exact: true })).toBeVisible({ timeout: 60_000 })
      await expect(make).toBeEnabled()
      await expect(card).toContainText('몸 틀 초안 없음')
      await expect(open).toBeDisabled()
      // U7 (U5 뒤 20번): 「가려진 칸 그리기」 picks parts by name, not by typed ids.
      const hidden = page.getByRole('group', { name: '가려진 칸을 그릴 부위' })
      const head = hidden.getByRole('button', { name: '머리', exact: true })
      await head.click()
      await expect(head).toHaveAttribute('aria-pressed', 'true')
      await expect(hidden.getByRole('button', { name: 'head', exact: true })).toHaveCount(0)
      await head.click()
      await expect(head).toHaveAttribute('aria-pressed', 'false')
      // 06 runs the app's script: the card carries its own AI choice.
      await expect(card.getByLabel('실행할 AI')).toBeVisible()
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await make.scrollIntoViewIfNeeded()
        const before = await at(make)
        if (width === 900) {
          await expect(confirm).toBeEnabled()
          const confirmBefore = await at(confirm)
          await make.click()
          await expect(line).toHaveText(/^몸 틀 초안 만드는 중 · 부위 \d+개$/)
          await expect(confirm).toBeDisabled()
          await expect(button('2판으로 확정')).toHaveCount(1)
          expect(await at(confirm)).toEqual(confirmBefore)
          expect(await at(make)).toEqual(before)
          // Reopening also reads the stage with the active run already attached.
          await button('라이브러리').click()
          await button('생쥐').click()
          await openPartChecks(page)
          await expect(line).toHaveText(/^몸 틀 초안 만드는 중 · 부위 \d+개$/)
          await expect(confirm).toBeDisabled()
          await expect(button('2판으로 확정')).toHaveCount(1)
          expect(await at(confirm)).toEqual(confirmBefore)
          await expect(open).toBeEnabled({ timeout: 60_000 })
          await expect(confirm).toBeEnabled()
          expect(await at(confirm)).toEqual(confirmBefore)
          await expect(card).toContainText(/꼬리 생쥐 · 초안: 부위 \d+개/)
        }
        expect(await at(make)).toEqual(before)
      }
      await expectHitHeight(open)

      await open.click()
      await expect(page.locator('h1')).toHaveText('몸 틀 · 편집기')
      await expect(button('되돌리기')).toHaveAttribute('title', '되돌리기: AI 초안: 시험 초안')
      const name = page.getByRole('textbox', { name: '이름', exact: true })
      await name.fill('꼬리 생쥐 몸 틀')
      await name.press('Enter')
      await expect(button('되돌리기')).toHaveAttribute('title', /꼬리 생쥐 몸 틀/)
      await button('확정하고 캐릭터에 쓰기').click()
      await expect(page.getByText(/모형 작업본을 만들었습니다/)).toBeVisible()
      await page.getByRole('button', { name: '모형 단계에서 다시 맞추기', exact: true }).click()
      await expect(page.getByRole('heading', { name: '모형 맞추기', exact: true })).toBeVisible()
      await button('몸 전체').click()
      await expect(page.getByRole('group', { name: '몸 틀', exact: true })).toContainText('꼬리 생쥐 몸 틀 1판')
    } finally {
      await app.close()
    }
    const after = await openAsset(await openLibrary(root), assetId)
    // 리뷰 중간 1: only the 모형 draft takes the plan; confirming the 모형 names it on the character (unit test D4).
    expect(after.meta.bodyPlan).toBeUndefined()
    expect(after.meta.mannequin).toBe(true)
    const model = mannequinLayer((await new StageStore<PixelDocument>(after, MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin
    expect(isBuiltInBodyPlan(model.template)).toBe(false)
    expect(model.templateVersion).toBe(1)
    const planVersion = await openBodyPlan(lib, model.template)
    expect(planVersion.version).toBe(model.templateVersion)
    expect(planVersion.document.label).toBe('꼬리 생쥐 몸 틀')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// U7 리뷰 중간 2: 「가려진 칸 그리기」 offers only the parts the run accepts. An effect part (role fx) such as fx.head
// is not one: before, it showed as a second 「머리」 and picking it made the whole run refuse.
test('U7 06 가려진 곳 부위: 이펙트 부위는 고를 수 없음', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-u7fx-'))
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'U7 시험')
    const lib = await openLibrary(root)
    const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
    const metaFile = join(root, 'assets', assetId, 'meta.json')
    await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped' }))
    const asset = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const { palette } = (await touch.readDraft()).document
    await touch.commitVersion('human')
    const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8'))
    const parts: Record<string, RigFolderPart> = {}
    for (const f of await readdir(join(MOUSE, 'parts'))) parts[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', f), 'utf8'))
    const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const head = layer.parts.find((part) => part.id === 'head')!
    const headShape = layer.shapes.find((shape) => shape.id === head.baseShape)!
    layer.parts.push({ ...head, id: 'fx.head', name: '머리 효과', role: 'fx', baseShape: 'fx.head-base' })
    layer.shapes.push({ ...headShape, id: 'fx.head-base', partId: 'fx.head' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: rig.canvas[0], height: rig.canvas[1], palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    await joints.createDraft(doc, 'tool:test')
    const five = await joints.commitVersion('human')
    const six = new StageStore<PixelDocument>(asset, PARTS)
    await six.createDraft(doc, 'tool:test')
    await six.commitVersion('human', [versionRef(asset, five)])

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDesign: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await openPartChecks(page)
      const hidden = page.getByRole('group', { name: '가려진 칸을 그릴 부위' })
      await expect(hidden.getByRole('button', { name: '머리', exact: true })).toHaveCount(1)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
