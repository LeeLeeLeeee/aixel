import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { libraryPaths } from '../../src/core/library'
import { createCharacter } from '../../src/core/stages/character'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import { SCENE_IPC } from '../../src/shared/sceneEditor'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { assetViewpoint } from '../../src/shared/mannequin'
import { inPanel, openNewAsset, openPart, pickIn, pickMethod } from './newAsset'
import { button, lnFixture } from './w74LnFixture'

/**
 * W112: 직접 조작으로 바꾸기 전 화면이 만들기에 보낸 입력(`w112-new-asset-inputs.json`)을 새 화면이 그대로 보내는지 견줍니다.
 * 타일셋 셋은 재질부터 만들고 AI 타일로 그리는 지금 흐름의 입력입니다.
 * 만들기는 가로채므로 에셋도 AI 요청도 생기지 않습니다.
 */
const RECORDED = resolve('tests/fixtures/w112-new-asset-inputs.json')

const hash = (letter: string): string => letter.repeat(64)
const output = (assetId: string, name: string, kind: string, more: Partial<AssetOutputChoice> = {}): AssetOutputChoice => ({
  assetId, name, kind, version: { assetId, stageId: '05-finish', version: 1, hash: hash(assetId[0]) },
  output: { shape: 'picture', width: 16, height: 16, palette: ['#112233'] } as AssetOutputChoice['output'], gameId: 'top', view: 'top-down', ...more
})
const OUTPUTS: AssetOutputChoice[] = [
  output('a-stone', '돌바닥', 'material'), output('b-grass', '잔디', 'material'),
  output('c-wall', '돌벽', 'wall', { boxWall: { tileSize: 16, view: 'top-down' } }), output('d-hero', '기사 그림', 'character')
]

const pick = (page: Page, name: string | RegExp) => button(page, name).click()
const request = (page: Page, text: string) => page.locator('#new-request').fill(text)
const game = (page: Page, id: string) => page.locator('#new-profile').selectOption(id)

const CASES: Record<string, (page: Page) => Promise<void>> = {
  '캐릭터 처음 값': async (page) => { await request(page, '횃불을 든 고블린') },
  '캐릭터 서 있기만, 팔 내리기, 탑다운 4방향': async (page) => {
    await game(page, 'top')
    await openPart(page, 'view')
    await page.locator('#new-directions').selectOption('top-down')
    await page.getByLabel('이 캐릭터의 목표').selectOption('stand')
    await openPart(page, 'pose')
    await pick(page, '팔 내리기')
    await request(page, '경비병')
  },
  '캐릭터 쿼터뷰 4방향, 팔 끝 방향키': async (page) => {
    await game(page, 'quarter')
    await openPart(page, 'view')
    await page.locator('#new-directions').selectOption('quarter')
    await openPart(page, 'pose')
    await pick(page, '팔 벌리기')
    const hand = page.getByRole('slider', { name: '왼팔 끝 끌기' })
    await hand.focus()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Shift+ArrowLeft')
    await request(page, '창병')
  },
  '캐릭터 옆모습 자세': async (page) => {
    await game(page, 'side')
    await openPart(page, 'pose')
    await pick(page, '팔 벌리기')
    await pick(page, '앞뒤로 조금 벌리기')
    await request(page, '정찰병')
  },
  '캐릭터 상반신, 가려진 얼굴, 옆': async (page) => {
    await openPart(page, 'frame')
    await pick(page, '상반신')
    await openPart(page, 'face')
    await inPanel(page, '가려짐').click()
    await openPart(page, 'view')
    await inPanel(page, '옆').click()
    await request(page, '투구 기사')
  },
  '캐릭터 얼굴만, 얼굴 없음': async (page) => {
    await openPart(page, 'frame')
    await pick(page, '얼굴만')
    await pick(page, '없음')
    await request(page, '민얼굴 인형')
  },
  '캐릭터 키 따로': async (page) => {
    await game(page, 'quarter')
    await openPart(page, 'pose')
    await pick(page, '팔 벌리기')
    await openPart(page, 'size')
    await page.getByLabel('이 캐릭터만 키 따로 정하기').check()
    await page.getByLabel('캐릭터 키 (px)').fill('60')
    await page.getByLabel('캔버스 가로 (px)').fill('80')
    await page.getByLabel('캔버스 세로 (px)').fill('96')
    await request(page, '거인')
  },
  '캐릭터 네발, 자세 설명': async (page) => {
    await pick(page, '네발짐승 (네발)')
    await openPart(page, 'pose')
    await page.getByLabel('자세 설명').fill('웅크림')
    await request(page, '늑대')
  },
  '캐릭터 마네킹 참고': async (page) => {
    await openPart(page, 'pose')
    await page.getByLabel('마네킹 자세 참고').check()
    await request(page, '참고 기사')
  },
  '캐릭터 물고기, 배수': async (page) => {
    await pick(page, /^물고기/)
    await openPart(page, 'size')
    await page.getByLabel('사람 키의 배수').fill('0.4')
    await request(page, '잉어')
  },
  '캐릭터 몸 틀 없음': async (page) => {
    await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '더 보기' }).click()
    await pick(page, '몸 틀 없음 (나중에 더할 수 있음)')
    await request(page, '유령')
  },
  '캐릭터 직접 구성': async (page) => {
    await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '더 보기' }).click()
    await pick(page, '직접 구성 (모형 없음)')
    await request(page, '슬라임')
  },
  '아이템 들지 않음 16': async (page) => {
    await pick(page, '아이템')
    await openPart(page, 'item')
    await pick(page, '16×16px')
    await pick(page, '들지 않음 (물약, 열쇠)')
    await request(page, '물약')
  },
  '아이템 들 캐릭터 48': async (page) => {
    await pick(page, '아이템')
    await openPart(page, 'item')
    await pick(page, '48×48px')
    await openPart(page, 'holder')
    await page.locator('#new-made-for').selectOption({ label: '견본 기사' })
    await expect(page.getByText('자세 4개 · 48×48px에서 긴 변 최대 34px')).toBeVisible()
    await request(page, '큰 칼')
  },
  '아이템 2D 그림': async (page) => {
    await pick(page, '아이템')
    await openPart(page, 'item')
    await pick(page, '들지 않음 (물약, 열쇠)')
    await pickMethod(page, '2D 그림')
    await request(page, '열쇠')
  },
  '소품 칸과 빛': async (page) => {
    await pick(page, '소품')
    await openPart(page, 'prop')
    await page.getByLabel('가로 칸', { exact: true }).fill('2')
    await page.getByLabel('세로 칸', { exact: true }).fill('3')
    await page.getByLabel('위쪽 여유', { exact: true }).fill('2')
    await page.getByLabel('한 칸 px').fill('24')
    await openPart(page, 'view')
    await inPanel(page, '쿼터뷰').click()
    await openPart(page, 'light')
    await inPanel(page, '흰색').click()
    await page.getByLabel('빛 범위', { exact: true }).selectOption('large')
    await request(page, '가로등')
  },
  '소품 문틀 바닥': async (page) => {
    await pick(page, '소품')
    await game(page, 'top')
    await openPart(page, 'exit')
    await page.getByRole('checkbox', { name: '방 출구 문틀' }).check()
    await page.getByLabel('바닥에 눕힘').check()
    await page.getByLabel('문틀 방향').selectOption('side-right')
    await page.getByLabel('문틀 상태').selectOption('open')
    await page.getByLabel('문틀 벌 이름').fill('gate')
    await request(page, '문')
  },
  '소품 레이어 빈 문서': async (page) => {
    await pick(page, '소품')
    await pick(page, '빈 레이어')
    await request(page, '모닥불')
  },
  '이펙트 그림': async (page) => {
    await pick(page, '이펙트')
    await openPart(page, 'canvas')
    await page.getByLabel('가로', { exact: true }).fill('48')
    await page.getByLabel('세로', { exact: true }).fill('24')
    await openPart(page, 'film')
    await page.getByLabel('컷 수', { exact: true }).fill('8')
    await page.getByLabel('한 컷 (ms)').fill('80')
    await page.getByRole('group', { name: '재생 고르기' }).getByRole('button', { name: '한 번' }).click()
    await request(page, '불꽃')
  },
  '이펙트 값 템플릿': async (page) => {
    await pick(page, '이펙트')
    await pickMethod(page, '값으로 만들기', '만드는 법')
    await page.getByRole('group', { name: '시작 모양' }).getByRole('button').first().click()
  },
  '이펙트 레이어 템플릿': async (page) => {
    await pick(page, '이펙트')
    await pickMethod(page, '레이어로 만들기', '만드는 법')
    await page.getByLabel('이펙트 템플릿').getByRole('button').first().click()
  },
  '재질 직접 크기': async (page) => {
    await pick(page, '재질')
    await openPart(page, 'tile')
    await page.getByLabel('한 칸 크기 직접 (px)').fill('20')
    await pickIn(page, 'view', '쿼터뷰')
    await pickIn(page, 'repeat', '가로')
    await pickIn(page, 'variants', '3가지')
    await request(page, '이끼 낀 돌')
  },
  '타일셋 말로 47장, 움직임': async (page) => {
    await pick(page, '타일셋')
    await pickIn(page, 'tile', '32px')
    await pickIn(page, 'view', '탑다운')
    await pickIn(page, 'lower', '재질')
    await pickIn(page, 'layout', '47장 · 여덟 이웃')
    await page.getByLabel('위 재질 설명').fill('잔디')
    await page.getByLabel('아래 재질 설명').fill('물')
    await pick(page, '흐르는 물')
    await request(page, '물가')
  },
  '타일셋 재질 둘': async (page) => {
    await pick(page, '타일셋')
    await game(page, 'top')
    await openPart(page, 'upper')
    await page.getByLabel('위 재질', { exact: true }).selectOption('a-stone/1')
    await openPart(page, 'lower')
    await page.getByLabel('아래 재질', { exact: true }).selectOption('b-grass/1')
  },
  '타일셋 빈 곳 덮개': async (page) => {
    await pick(page, '타일셋')
    await game(page, 'top')
    // 47장을 골라 두었어도 빈 곳은 16장만 보냅니다.
    await pickIn(page, 'layout', '47장 · 여덟 이웃')
    await pickIn(page, 'lower', '빈 곳')
    await page.getByLabel('만들 재질 설명').fill('눈')
  },
  '벽 상자 안': async (page) => {
    await pick(page, '벽 세트')
    await game(page, 'quarter')
    await page.getByLabel('재질 설명').fill('푸른 돌벽')
    await pickIn(page, 'variants', '2장')
    await openPart(page, 'floor')
    await page.getByLabel('견본 방의 바닥').selectOption('a-stone')
    await openPart(page, 'actor')
    await page.getByLabel('견본 방의 캐릭터').selectOption('d-hero')
  },
  '벽 앞면과 윗면': async (page) => {
    await pick(page, '벽 세트')
    await game(page, 'top')
    await pickIn(page, 'wall', '앞면만')
    await inPanel(page, '2칸').click()
    await page.getByLabel('윗면 높이 (px)').fill('5')
    await request(page, '벽돌벽')
  },
  '벽 기존 조각': async (page) => {
    await pick(page, '벽 세트')
    await game(page, 'quarter')
    await pickIn(page, 'wall', '기존 조각')
    await inPanel(page, '3칸').click()
    await inPanel(page, '10조각').click()
    await request(page, '성벽')
  },
  '문틀 벌': async (page) => {
    await pick(page, '문틀 벌')
    await game(page, 'top')
    await openPart(page, 'wall')
    await page.getByLabel('벽 세트', { exact: true }).selectOption('c-wall/1')
    await openPart(page, 'leaf')
    await page.getByLabel('문짝 재질').selectOption('a-stone/1')
    await openPart(page, 'states')
    await page.getByLabel('잠김도 만들기').check()
    await page.getByLabel('벌 이름').fill('root_gate')
  },
  '3D 게임 없음 8방향': async (page) => {
    await pickMethod(page, '3D')
    await pick(page, 'GLB 파일 고르기')
    await pickIn(page, 'view', '쿼터뷰')
    await page.getByRole('group', { name: '방향 수' }).getByRole('button', { name: '8방향' }).click()
    await pickIn(page, 'base', '서')
  },
  '그림 세트 가져오기': async (page) => {
    await pickMethod(page, '내 그림 가져오기')
    await pick(page, '그림 세트 폴더 고르기')
  }
}

/** 만들기에 쓰는 통로를 가로채 받은 입력을 모으고, 에셋 목록에는 시험용 재질과 벽을 넣습니다. */
async function intercept(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }, { creates, outputs, stubs }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const seen: unknown[] = []
    Object.assign(globalThis, { w112Seen: seen })
    for (const channel of creates) handlers.set(channel, (_event, input) => {
      seen.push({ channel, input })
      return { ok: false, error: '기록만 합니다' }
    })
    handlers.set(outputs.channel, () => ({ ok: true, outputs: outputs.rows }))
    for (const { channel, value } of stubs) handlers.set(channel, () => value)
  }, {
    creates: [STAGE_SETUP_IPC.createCharacter, STAGE_SETUP_IPC.createAsset, STAGE_SETUP_IPC.importPictureSet, SCENE_IPC.importGlb],
    outputs: { channel: STAGE_SETUP_IPC.listAssetOutputs, rows: OUTPUTS },
    stubs: [{ channel: SCENE_IPC.chooseGlb, value: '/tmp/여우.glb' }, { channel: STAGE_SETUP_IPC.choosePictureSet, value: '/tmp/그림 세트' }]
  })
}

test('같은 선택으로 만들면 전 화면과 같은 입력을 보낸다', async () => {
  test.setTimeout(240_000)
  const fixture = await lnFixture('만들기 입력')
  try {
    for (const [gameId, camera, tile] of [['quarter', 'quarter', 24], ['side', 'side', 16], ['top', 'top-down', 16]] as const) {
      await writeFile(join(libraryPaths.profiles(fixture.library.root), `${gameId}.json`), JSON.stringify({
        schemaVersion: 1, gameId, version: 1, view: camera === 'side' ? 'side' : 'top', camera, referenceHeight: 48,
        tileSize: { width: tile, height: tile }, palette: null, style: null, characters: [], items: []
      }))
    }
    const { asset: hero } = await createCharacter(fixture.library.root, { name: '견본 기사', request: '기사', gameId: null })
    const heroId = hero.meta.assetId
    await fixture.run(async (page, app) => {
      await intercept(app)
      page.setDefaultTimeout(3_000)
      const got: Record<string, unknown> = {}
      for (const [name, steps] of Object.entries(CASES)) {
        await test.step(name, async () => {
          await page.evaluate(() => { sessionStorage.clear(); localStorage.setItem('aixel.newAsset.gameId', '') })
          await page.reload()
          await openNewAsset(page)
          await steps(page)
          const go = page.locator('.new-bar-go')
          await expect(go).toBeEnabled()
          await go.click()
          const read = () => app.evaluate(() => (globalThis as unknown as { w112Seen: unknown[] }).w112Seen)
          await expect.poll(async () => (await read()).length).toBe(1)
          got[name] = (await read())[0]
          await app.evaluate(() => { (globalThis as unknown as { w112Seen: unknown[] }).w112Seen.length = 0 })
        }).catch((error: Error) => { got[name] = error.message.slice(0, 300) })
      }
      const text = JSON.stringify(got, null, 1).replaceAll(fixture.library.root, '<라이브러리>').replaceAll(heroId, '<견본 기사>') + '\n'
      const sent = JSON.parse(text) as Record<string, { channel: string; input: { settings?: { kind: string }; gameId?: string | null; viewpoint?: string } }>
      // 시점은 이번에 더한 값이라 전 화면의 기록에 없습니다. 고르지 않으면 게임의 시점을 보냅니다.
      for (const [name, { channel, input }] of Object.entries(sent)) {
        if (!input) continue
        const camera = ({ quarter: 'quarter', side: 'side', top: 'top-down' } as const)[input.gameId ?? ''] ?? assetViewpoint(null)
        const told = channel === STAGE_SETUP_IPC.createCharacter || (channel === STAGE_SETUP_IPC.createAsset && ['item', 'effect'].includes(input.settings?.kind ?? ''))
        expect.soft(input.viewpoint, name).toBe(told ? camera : undefined)
        delete input.viewpoint
      }
      const recorded = JSON.parse(await readFile(RECORDED, 'utf8')) as typeof sent
      for (const name of Object.keys(CASES)) expect.soft(sent[name], name).toEqual(recorded[name])
    })
  } finally {
    await fixture.dispose()
  }
})
