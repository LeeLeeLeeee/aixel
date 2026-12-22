// W91 start: 라이브러리 시안에서 시작하면 원래 캐릭터의 몸 틀·모형 단계·방향 세트가 새 에셋 칸의 기본값(④),
// 동작 원본 메뉴에 같은 글자가 둘이면 가르는 글자를 붙인다(⑤).
import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { defaultMotions } from '../../src/shared/mannequinMotion'
import { openNewAsset } from './newAsset'
import { pauseIpc } from './taskFixture'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { waitForTaskScreen } from './stageScreen'
import { button, DESIGN_PICTURES } from './w74Tasks'
import { lnFixture } from './w74LnFixture'
import { tallCopy } from './w81AssetFixture'
import { expectNewMotion } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

const shots = process.env.AIXEL_E2E_SHOTS
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
}

async function topProfile(lib: Library): Promise<void> {
  await writeFile(join(libraryPaths.profiles(lib.root), 'w91.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'w91', version: 1, view: 'top', camera: 'top-down', tileSize: null, palette: null,
    style: null, referenceHeight: 40, characters: [], items: []
  }))
}

test('④ 라이브러리 시안에서 시작하면 원래 캐릭터의 몸 틀과 방향 세트가 새 에셋 칸에 미리 채워진다', async () => {
  test.setTimeout(120_000)
  const fixture = await lnFixture('W91 시안 시작 몸 틀')
  try {
    const lib = fixture.library
    await topProfile(lib)
    const [cand] = await Promise.all(['cand1.png'].map((name) => readFile(join(DESIGN_PICTURES, name))))
    const { asset: tori } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 아이', gameId: 'w91', partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    const { asset: plain } = await createCharacter(lib.root, { name: '맨몸', request: '몸 틀 없는 아이', gameId: 'w91' })
    for (const asset of [tori, plain]) await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes: cand, tool: 'codex' }])
    await fixture.run(async (page, app) => {
      await openNewAsset(page)
      await page.locator('#new-create-settings > summary').click()
      await page.locator('#new-profile').selectOption('w91')
      const body = (label: string) => page.getByRole('button', { name: label, exact: true })
      const goal = page.getByLabel('이 캐릭터의 목표')
      const directions = page.locator('#new-directions')
      const source = page.locator('#new-design-source')
      const kindPill = (name: string) => page.getByRole('button', { name, exact: true })
      await expect(body('사람형 (두발)')).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '직접 설명' }).click()
      await expect(body('몸 틀 없음 (나중에 더할 수 있음)')).toHaveAttribute('aria-pressed', 'true')

      // 리뷰 4: 소품을 만들 때 고른 캐릭터 시안도 종류를 캐릭터로 바꾸면 그 캐릭터의 몸 틀이 기본값이 된다.
      await kindPill('소품').click()
      await source.selectOption({ label: '토리 · 시안 1' })
      await expect(page.getByAltText('시작 그림 · 토리 · 시안 1')).toBeVisible()
      await kindPill('캐릭터').click()
      await expect(page.getByAltText('시작 그림 · 토리 · 시안 1')).toBeVisible()

      // 몸 틀 있는 캐릭터의 시안: 사람형 · 모형 단계 · 탑다운 4방향이 기본값.
      await expect(body('사람형 (두발)')).toHaveAttribute('aria-pressed', 'true')
      await expect(goal).toHaveValue('move')
      await expect(directions).toHaveValue('top-down')
      await page.locator('#new-size > summary').click()
      await shot(page, 'w91-04-토리-시안-방향')
      await body('사람형 (두발)').scrollIntoViewIfNeeded()
      await shot(page, 'w91-04-토리-시안-몸틀')

      // 그 자리에서 바꿀 수 있다.
      await body('네발짐승 (네발)').click()
      await expect(body('네발짐승 (네발)')).toHaveAttribute('aria-pressed', 'true')

      // 리뷰 2: 몸 틀 없는 캐릭터의 시안은 사람이 고른 값을 지우지 않는다.
      await source.selectOption({ label: '맨몸 · 시안 1' })
      await expect(page.getByAltText('시작 그림 · 맨몸 · 시안 1')).toBeVisible()
      await expect(body('네발짐승 (네발)')).toHaveAttribute('aria-pressed', 'true')
      await expect(directions).toHaveValue('top-down')
      await shot(page, 'w91-04-몸틀-없는-시안-고른-값-그대로')

      // 리뷰 3: 시안 미리보기를 읽는 사이 사람이 바꾼 몸 틀은 늦게 온 시안이 덮어쓰지 않는다.
      const preview = await pauseIpc(app, STAGE_SETUP_IPC.libraryDesignPreview, { before: true })
      await source.selectOption({ label: '토리 · 시안 1' })
      await preview.wait()
      await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '직접 설명' }).click()
      await body('직접 구성 (모형 없음)').click()
      await preview.resume()
      await expect(page.getByAltText('시작 그림 · 토리 · 시안 1')).toBeVisible()
      await expect(body('직접 구성 (모형 없음)')).toHaveAttribute('aria-pressed', 'true')
      await source.selectOption({ label: '맨몸 · 시안 1' })
      await expect(page.getByAltText('시작 그림 · 맨몸 · 시안 1')).toBeVisible()

      // 몸 틀 있는 캐릭터의 시안을 다시 고르면 그 값으로 채운다. 만들면 새 에셋이 그 몸 틀·모형·방향 세트로
      // 만들어진다(모형·부위 결과는 새로 만든다).
      await source.selectOption({ label: '토리 · 시안 1' })
      await expect(body('사람형 (두발)')).toHaveAttribute('aria-pressed', 'true')
      await expect(directions).toHaveValue('top-down')
      await page.locator('#new-name').fill('토리 새판')
      await button(page, /^에셋 만들기/).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
      const made = assets.find(({ meta }) => meta.name === '토리 새판')!
      expect(made.meta).toMatchObject({ partRig: 'biped', goal: 'move', mannequin: true, directionSet: 'top-down' })
      expect(made.meta.initialPose).toBeUndefined()
      expect(await fixture.calls()).toHaveLength(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('⑤ 같은 이름의 동작 원본 둘은 메뉴 글자가 다르고, 하나뿐인 원본은 그대로다', async () => {
  test.setTimeout(300_000)
  const { fixture, open } = await tallCopy('W91 같은 이름 원본')
  try {
    const lib = fixture.library
    const walk = defaultMotions('humanoid').find(({ id }) => id === 'humanoid-walk')!.doc
    // 예전에 확정한 걷기와 오늘 편집기에서 확정한 걷기(같은 이름).
    const old = await addLibraryMotion(lib, 'humanoid-walk', { ...walk, name: '토리 걷기' }, true)
    const fresh = await addLibraryMotion(lib, 'humanoid-walk', { ...walk, name: '토리 걷기' }, false)
    await actLibraryDoc(lib, 'motion', fresh.id, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', fresh.id)).hash })
    // 리뷰 9: 두 확정일 모두 고정(시험 날짜와 무관).
    const confirmedOn = async (id: string, date: Date) => {
      const file = join(lib.root, 'mannequin', 'motions', id, 'versions', 'v1.json')
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), confirmedAt: date.toISOString() }))
    }
    await confirmedOn(old.id, new Date(2026, 11, 12, 9, 30))
    await confirmedOn(fresh.id, new Date(2026, 11, 18, 14, 5))
    await addLibraryMotion(lib, 'humanoid-walk', { ...walk, name: '혼자 걷기' }, true)

    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expectNewMotion(page)
      await page.locator('.ws-crumb-menu').first().click()
      const menu = page.getByRole('menu', { name: '동작' })
      const twins = menu.getByRole('menuitemcheckbox', { name: /^(?:내 동작|다른 몸 틀) · 토리 걷기 · / })
      await expect(twins).toHaveCount(2)
      const labels = await twins.allTextContents()
      expect(new Set(labels).size).toBe(2)
      expect(labels.map((label) => label.replace(/^.* · 토리 걷기 · \d+컷 · /, '')).sort()).toEqual(['12월 12일', '12월 18일'])
      const alone = menu.getByRole('menuitemcheckbox', { name: /^(?:내 동작|다른 몸 틀) · 혼자 걷기 · / })
      await expect(alone).toHaveCount(1)
      await expect(alone).not.toHaveText(/월 \d+일/)
      await shot(page, 'w91-05-같은-이름-원본-메뉴')
    })
  } finally {
    await fixture.dispose()
  }
})
