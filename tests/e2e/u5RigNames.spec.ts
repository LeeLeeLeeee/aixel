// U5 관절, 부위, 몸 틀 (사용성 18, 20, 26): 관절 단계 편집기에서 관절 점이 뼈 선으로 이어지고 마우스를 올린 점의
// 이름(「왼 앞 무릎」)이 뜬다. 부위 검사 결과와 몸 틀 편집기에는 fl_l_up 같은 부위 ID 대신 부위 이름이 나오고, 팔다리
// 사슬은 「두 마디」라고 부른다. 1440×900에서 부위를 고르면 그 부위의 설정이 바닥에서 잘리지 않는다. 라이브러리는 임시 폴더.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'
const W = 32
const H = 24

/** A small 네발 rig with the 3D model's part ids (`fl_l_up`), so every name on screen comes from an id. */
function rigJson(): RigFolderJson {
  const bone = (name: string, parent: string | null, pivot: [number, number], part: string) => ({ name, parent, pivot, radius: 1, part })
  return {
    version: 1,
    char: 'test',
    body: 'quadruped',
    canvas: [W, H],
    ground_y: 22,
    height: 20,
    bones: [
      bone('spine', null, [8, 10], 'spine'),
      bone('chest', 'spine', [20, 10], 'spine'),
      bone('neck', 'chest', [22, 8], 'head'),
      bone('head', 'neck', [24, 6], 'head'),
      bone('tail_1', 'spine', [6, 9], 'tail_1'),
      bone('fl_l_up', 'chest', [19, 13], 'fl_l_up'),
      bone('fl_l_lo', 'fl_l_up', [19, 17], 'fl_l_lo'),
      bone('hl_l_thigh', 'spine', [8, 13], 'hl_l_thigh'),
      bone('hl_l_shin', 'hl_l_thigh', [8, 17], 'hl_l_shin')
    ],
    ik: { fl_l: { bones: ['fl_l_up', 'fl_l_lo'], end: [19, 21], bend: -1 }, hl_l: { bones: ['hl_l_thigh', 'hl_l_shin'], end: [8, 21], bend: 1 } },
    slots: ['tail_1', 'hl_l_thigh', 'hl_l_shin', 'spine', 'fl_l_up', 'fl_l_lo', 'head'].map((name) => ({
      name, bone: name === 'head' ? 'neck' : name, part: name, bones: name === 'spine' ? ['spine', 'chest'] : name === 'head' ? ['neck', 'head'] : [name]
    })),
    tips: { head: [27, 4], tail_1: [2, 8] },
    rest: null,
    thickness: {},
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  } as unknown as RigFolderJson
}

const rows = (w: number, h: number, c: string): string[] => Array.from({ length: h }, () => c.repeat(w))
const PARTS: Record<string, { at: [number, number]; rows: string[] }> = {
  spine: { at: [6, 8], rows: rows(16, 5, '1') },
  head: { at: [22, 3], rows: rows(6, 6, '2') },
  tail_1: { at: [2, 8], rows: rows(4, 2, '1') },
  fl_l_up: { at: [18, 13], rows: rows(2, 4, '3') },
  fl_l_lo: { at: [18, 17], rows: rows(2, 5, '3') },
  hl_l_thigh: { at: [7, 13], rows: rows(2, 4, '3') },
  hl_l_shin: { at: [7, 17], rows: rows(2, 5, '3') }
}

test('U5: 관절 뼈 선과 이름, 부위 검사와 몸 틀의 부위 이름, 고른 부위 칸', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u5-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const picture = blankImage(W, H)
    const colors: Record<string, string> = { '1': DARK, '2': RED, '3': LIGHT }
    for (const { at, rows: lines } of Object.values(PARTS)) {
      lines.forEach((line, y) => [...line].forEach((c, x) => { if (colors[c]) setPixel(picture, at[0] + x, at[1] + y, colors[c]) }))
    }
    await writeFile(png, encodePng(picture))
    const { assetId } = await importPicture(lib, png, { name: '네발 시험', palette: [DARK, RED, LIGHT] })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
    const asset = await openAsset(lib, assetId)
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const base = { schemaVersion: PIXEL_SCHEMA_VERSION, width: W, height: H, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [] }
    const picLayer = { id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: { f1: { image: await asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 } } }
    const jointsLayer: RigPartLayer = { id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton: layer.skeleton }
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    await joints.createDraft({ ...base, layers: [picLayer, jointsLayer] } as PixelDocument, 'tool:test')
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    await parts.createDraft({ ...base, layers: [layer] } as PixelDocument, 'tool:test')
    // The parts check as Python writes it: part ids in the words (사용성 20).
    const check = (id: string, label: string, text: string) => ({ id, label, level: 'notice', ok: false, text, amount: '', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null })
    const judged = documentHash((await parts.readDraft()).document)
    await mkdir(join(parts.dir, 'checks'), { recursive: true })
    await writeFile(join(parts.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
      check('offPicture', '그림 밖 관절', '그림 밖 관절: fl_l_lo (19, 17)'),
      check('misassigned', '부위 배정', '잘못 배정 의심: fl_l_up 3칸, hl_l_shin 2칸')
    ] }))

    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('네발 시험').click()

      // 1. 관절 단계 편집기: 뼈 선, 마우스를 올린 점의 이름, 관절 도구로 끌기는 그대로.
      await page.getByRole('button', { name: /관절/ }).first().click()
      // U2: with blocking findings the to-do's 「편집기에서 손질」 opens the editor; the confirm card has no 직접 고치기.
      await page.getByRole('button', { name: /^(직접 고치기|편집기에서 손질)$/ }).first().click()
      await expect(page.locator('h1:visible')).toContainText('편집기')
      const hit = page.locator('.ed-hit')
      const tools = page.getByRole('navigation', { name: '도구' })
      const jointTool = tools.getByRole('button', { name: '관절', exact: true })
      await expect(hit).toBeVisible()
      await shot(page, 'joints-initial')
      await expect(jointTool).toHaveAttribute('aria-pressed', 'true')
      // 2판 2-9: on 05 관절 the rig tools (부위 고르기, 관절) head the bar, above 연필 and 지우개.
      const jointY = (await jointTool.boundingBox())?.y ?? Infinity
      const pencilY = (await tools.getByRole('button', { name: '연필', exact: true }).boundingBox())?.y ?? -Infinity
      expect(jointY).toBeLessThan(pencilY)
      const box = await hit.boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      const savedPivot = async (id: string) => {
        const rig = (await joints.readDraft()).document.layers.find((l) => l.kind === 'rig-part')
        return rig?.skeleton?.bones.find((bone) => bone.id === id)?.pivot
      }
      expect.soft(await page.locator('.ed-joint-bones line').count()).toBe(12)
      await page.mouse.move(...at(19, 17))
      await expect.soft(page.locator('.ed-joint-name')).toHaveText('왼 앞 무릎')
      await shot(page, 'u5-1-joints-hover')
      await page.mouse.move(...at(8, 13))
      await expect.soft(page.locator('.ed-joint-name')).toHaveText('왼 뒷다리 고관절')
      const before = documentHash((await joints.readDraft()).document)
      await page.mouse.move(...at(19, 17))
      await page.mouse.down()
      await page.mouse.move(...at(20, 17), { steps: 4 })
      await page.mouse.up()
      await expect.poll(() => savedPivot('fl_l_lo')).toEqual({ x: 20, y: 17 })
      const undo = page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' })
      await undo.click()
      await expect.poll(async () => documentHash((await joints.readDraft()).document)).toBe(before)

      // 목과 목 밑의 가운데에서는 이름표가 가리킨 관절이 움직인다.
      await page.mouse.move(...at(23, 7))
      await expect(page.locator('.ed-joint-name')).toHaveText('목')
      await shot(page, 'hover-neck')
      await page.mouse.down()
      await page.mouse.move(...at(23, 8), { steps: 4 })
      await expect(page.locator('.ed-point-strong + .ed-mark-label')).toHaveText('목 (23, 8)')
      await shot(page, 'drag-neck')
      await page.mouse.up()
      await expect.poll(() => savedPivot('head')).toEqual({ x: 23, y: 8 })
      expect(await savedPivot('neck')).toEqual({ x: 22, y: 8 })
      await expect(page.locator('.ed-joint-name')).toHaveText('목')
      await undo.click()
      await expect.poll(async () => documentHash((await joints.readDraft()).document)).toBe(before)
      await button('단계 화면으로').click()

      // 2. 부위 검사 결과는 부위 이름으로.
      await page.getByRole('button', { name: /^(?!동작 · ).*부위/ }).first().click()
      // U2 folds the 「보면 좋은 것」 groups of 할 일; open the two whose lines name parts.
      for (const title of ['그림 밖 관절', '부위 배정']) await page.locator('.character-todos summary').filter({ hasText: title }).first().click()
      const offPicture = page.getByText('그림 밖 관절 · 그림 밖 관절:').first()
      await offPicture.scrollIntoViewIfNeeded()
      await expect.soft(page.getByText('그림 밖 관절: 왼 앞다리 아래 (19, 17)')).toBeVisible()
      await expect.soft(page.getByText('잘못 배정 의심: 왼 앞다리 위 3칸, 왼 뒷다리 정강이 2칸')).toBeVisible()
      expect.soft(await page.locator('main, .app').first().innerText()).not.toMatch(/\b(?:fl|hl)_l_/)
      await shot(page, 'u5-2-parts-checks')

      // 3. 부위 편집기: 고른 부위의 설정이 1440×900 안에 보인다.
      // U2: with blocking findings the to-do's 「편집기에서 손질」 opens the editor; the confirm card has no 직접 고치기.
      await page.getByRole('button', { name: /^(직접 고치기|편집기에서 손질)$/ }).first().click()
      await expect(page.locator('h1:visible')).toContainText('편집기')
      await shot(page, 'parts-initial')
      await expect(tools.getByRole('button', { name: '부위 고르기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.locator('.ed-rig-row').filter({ has: page.getByText('왼 앞다리 위', { exact: true }) }).click()
      const facts = page.locator('.ed-rig-facts').first()
      await expect(facts).toBeVisible()
      // W70b 붙는 점 하나로: this part's pivot shares the anchor's cell, so 붙는 점 is one row (도는 점 나누기 adds the other).
      for (const [i, word] of ['부모', '붙는 점', '이 컷 순서'].entries()) {
        // W66c: the 「돌려 보기」 row splits the facts into two lists; read the rows of the whole section.
        const row = page.getByRole('region', { name: '고른 부위' }).locator('.ed-rig-facts dt').nth(i)
        await expect.soft(row).toHaveText(word)
        const rowBox = await row.boundingBox()
        expect.soft(rowBox && rowBox.y + rowBox.height <= 900, `${word}이 화면 안에 있어야 합니다`).toBe(true)
      }
      await expect.soft(page.locator('.ed-rig-handle-anchor:not(.ed-rig-reference *)')).toHaveAttribute('aria-label', '왼 앞다리 위 붙는 점 끌기')
      await shot(page, 'u5-3-part-facts')
      await button('단계 화면으로').click()
      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()

      // 4. 몸 틀 편집기: 부위 ID 없이 부위 이름, 팔다리 사슬은 「두 마디」.
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const card = page.locator('.mannequin-card')
      await card.getByLabel('새 몸 틀의 시작').selectOption({ label: '네발짐승 1판' })
      await card.getByRole('button', { name: '새 몸 틀', exact: true }).click()
      await expect(page.locator('h1:visible')).toHaveText('몸 틀 · 편집기')
      await page.locator('.bp-structure > summary').click()
      const fields = page.locator('.bp-fields')
      await expect(fields).toContainText('사슬')
      await expect.soft(fields.getByText('두 마디 · 왼 앞다리 위, 왼 앞다리 아래')).toBeVisible()
      expect.soft(await fields.innerText()).not.toContain('두 마디 다리')
      expect.soft(await fields.innerText()).not.toMatch(/\b[a-z]+_[a-z0-9_]+\b/)
      expect.soft(await page.getByLabel('시험 자세').innerText()).not.toMatch(/\b[a-z]+_[a-z0-9_]+\b/)
      await page.locator('.bp-fields h3', { hasText: '사슬' }).scrollIntoViewIfNeeded()
      await shot(page, 'u5-4-body-plan')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
