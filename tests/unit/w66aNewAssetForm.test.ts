import { describe, expect, it } from 'vitest'
import { batchEntries, FRESH_BATCH, keepBatch, keepForm, keepPick, keptForm, runBatch, type BatchRow } from '../../src/renderer/library/libraryModel'
import { paletteOptions, pickedPalette } from '../../src/renderer/library/paletteField'
import { boardForHeight, characterSizeProblem } from '../../src/shared/stageSetup'
import { portraitView, poseChoice, poseGuide, type CharacterComposition } from '../../src/shared/initialPose'
import { withSize } from '../../src/core/stages/character'
import type { PaletteListItem } from '../../src/shared/palettes'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createAsset } from '../../src/core/asset'
import { createPalette, listPalettes } from '../../src/core/palette'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { assetBodyPlan, bodyPlanFor } from '../../src/shared/bodyPlan'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { characterViewpoint } from '../../src/shared/mannequin'
import { drawPoseGuidePng } from '../../src/core/methods/pixel/mannequin'
import { createCharacter, openStage, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import { NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE, type StageDefaults } from '../../src/shared/stages'
import type { RunStartRequest } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

const palette = (paletteId: string, name: string, colors: string[], assetCount = 0, gamesUsing: Record<string, number> = {}): PaletteListItem =>
  ({ schemaVersion: 1, paletteId, name, version: 1, colors, updatedAt: '', assetCount, profiles: [], gamesUsing })
const game = (gameId: string): StageDefaults => ({ ...NO_PROFILE_DEFAULTS, source: 'profile', gameId })

describe('W66a 새 에셋: 종류를 바꿨다 돌아오면 그 종류의 글이 돌아옴 (At1-6)', () => {
  it('소품에서 쓴 이름과 글은 이펙트로 넘어가지 않고, 소품으로 돌아오면 되살아난다', () => {
    const prop = { kind: 'prop' as const, effectMode: 'frames' as const, name: '벽 횃불', request: '벽에 거는 횃불' }
    const toEffect = keepPick(prop, { kind: 'effect' }, {})
    expect(toEffect.pick).toEqual({ kind: 'effect', effectMode: 'frames', name: '', request: '' })

    const typed = { ...toEffect.pick, name: '불꽃', request: '푸른 불꽃' }
    const back = keepPick(typed, { kind: 'prop' }, toEffect.drafts)
    expect(back.pick).toEqual(prop)

    const again = keepPick(back.pick, { kind: 'effect' }, back.drafts)
    expect(again.pick).toMatchObject({ kind: 'effect', name: '불꽃', request: '푸른 불꽃' })
  })

  it('이펙트 만드는 법도 따로 보관하고, 같은 종류·방식이면 그대로 둔다', () => {
    const frames = { kind: 'effect' as const, effectMode: 'frames' as const, name: '불꽃', request: '푸른 불꽃' }
    const values = keepPick(frames, { effectMode: 'values' }, {})
    expect(values.pick).toMatchObject({ effectMode: 'values', name: '', request: '' })
    expect(keepPick(values.pick, { effectMode: 'frames' }, values.drafts).pick).toEqual(frames)
    expect(keepPick(frames, { kind: 'effect' }, {}).pick).toEqual(frames)
  })
})

describe('W66a 새 에셋 팔레트 (U16, At1-3)', () => {
  it('프로필 팔레트가 없으면 이 게임에서 마지막에 고른 팔레트를, 없으면 이 게임 에셋이 가장 많이 쓰는 팔레트를 (리뷰 4)', () => {
    const list = [palette('a', '녹슨종탑', ['#000000', '#ffffff'], 1, { q: 1 }), palette('b', '던전', ['#000000', '#ffffff'], 9, { other: 9 })]
    const forQ = paletteOptions(game('q'), list)
    expect(pickedPalette(forQ, null, null, true).value).toBe('lib:a')
    expect(pickedPalette(forQ, null, 'lib:b', true).value).toBe('lib:b')
    expect(pickedPalette(forQ, 'none', 'lib:b', true).value).toBe('none')
    // A remembered palette that was removed goes back to none, not to another palette.
    expect(pickedPalette(forQ, null, 'lib:gone', true).value).toBe('none')
    // Another game's most used palette is not picked for this one.
    expect(pickedPalette(paletteOptions(game('new'), list), null, null, true).value).toBe('none')
    expect(pickedPalette(paletteOptions(null, list), null, null, true).value).toBe('none')
    expect(pickedPalette(forQ, null, null, false).value).toBe('none')
  })

  it('이름과 판이 같은 팔레트는 색 수, 쓰는 에셋 수, 같은 이름 중 순번으로 구별한다 (리뷰 11)', () => {
    const thirtyTwo = (shift: number) => Array.from({ length: 32 }, (_, i) => `#00${shift}0${i.toString(16).padStart(2, '0')}`)
    const options = paletteOptions(null, [palette('a', '녹슨종탑', thirtyTwo(1)), palette('b', '녹슨종탑', thirtyTwo(2))])
    const labels = options.filter((o) => o.value.startsWith('lib:')).map((o) => o.label)
    expect(labels).toEqual(['녹슨종탑 1판 · 32색 · 쓰는 에셋 0개 · 같은 이름 중 1번째', '녹슨종탑 1판 · 32색 · 쓰는 에셋 0개 · 같은 이름 중 2번째'])
    const single = paletteOptions(null, [palette('c', '던전', ['#000000', '#ffffff'])])
    expect(single[0].label).toBe('던전 1판')
  })
})

describe('W66a 캐릭터 키와 그림판 (U4, U5)', () => {
  it('오류 글은 고칠 값 하나를 「캐릭터 키」「그림판」 이름과 px로 말한다', () => {
    expect(characterSizeProblem({ width: 20, height: 10, characterHeight: 10 })).toBe('그림판 세로는 캐릭터 키보다 2px 이상 커야 합니다. 캐릭터 키 10px이면 그림판 세로를 12px 이상으로 적어 주세요.')
    expect(characterSizeProblem({ width: 2, height: 64, characterHeight: 48 })).toBe('그림판 가로는 3px 이상 적어 주세요.')
    expect(characterSizeProblem({ width: 0, height: 64, characterHeight: 48 })).toBe('캐릭터 키와 그림판 크기는 1–512px의 정수로 적어 주세요.')
    expect(characterSizeProblem({ width: 20, characterHeight: 10 })).toBe('그림판은 가로와 세로를 모두 적거나 모두 비워 주세요.')
    expect(characterSizeProblem({ characterHeight: 0 })).toBe('캐릭터 키는 1–512px의 정수로 적어 주세요.')
    expect(characterSizeProblem({ width: 20, height: 12, characterHeight: 10 })).toBeNull()
    expect(characterSizeProblem({ characterHeight: 10 })).toBeNull()
  })

  it('그림판까지 적으면 그대로 쓰고 넓히기를 끈다', () => {
    expect(() => withSize(NO_PROFILE_DEFAULTS, { width: 20, height: 10, characterHeight: 10 })).toThrow('그림판 세로를 12px 이상으로')
    expect(withSize(NO_PROFILE_DEFAULTS, { width: 20, height: 12, characterHeight: 10 })).toMatchObject({ canvas: { width: 20, height: 12 }, personSize: true })
  })

  it('키만 적으면 그림판은 게임 기준 비율로 키에 맞추고, 긴 몸 넓히기는 그대로 둔다', () => {
    const base = { ...NO_PROFILE_DEFAULTS, canvas: { width: 64, height: 64 }, characterHeight: 48 }
    const tall = withSize(base, { characterHeight: 96 })
    expect(tall).toMatchObject({ canvas: { width: 128, height: 128 }, characterHeight: 96 })
    expect(tall.personSize).toBeUndefined()
    expect(withSize(base, { characterHeight: 30 }).canvas).toEqual({ width: 40, height: 40 })
    expect(boardForHeight(base, 48)).toEqual({ width: 64, height: 64 })
  })
})

describe('W66a 시안 요청 글의 시점 (runs.ts 덧붙임)', () => {
  it('쿼터뷰 게임은 요청에 「쿼터뷰」, 옆모습 게임은 「옆모습」으로 적는다', async () => {
    const lib = await tempLibrary()
    const write = (gameId: string, view: 'side' | 'top', camera: 'side' | 'quarter') =>
      writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
        schemaVersion: 1, gameId, version: 1, view, camera, tileSize: null, palette: null,
        style: null, referenceHeight: 48, characters: [], items: []
      })
    await write('q', 'top', 'quarter')
    await write('s', 'side', 'side')
    const promptFor = async (gameId: string): Promise<string> => {
      const { asset } = await createCharacter(lib.root, { name: gameId, request: '기사', gameId })
      const target = { root: lib.root, assetId: asset.meta.assetId, stageId: PIXEL_CHARACTER_BASE[0] }
      const prepared = await prepareStageRun({ target, worker: codex, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
      return (await prepareDesignRun(prepared, await tempDir())).prompt
    }
    expect(await promptFor('q')).toMatch(/^시점 쿼터뷰$/m)
    expect(await promptFor('s')).toMatch(/^시점 옆모습$/m)
  })

  it('쿼터뷰 게임의 아이템과 프레임 이펙트도 「쿼터뷰」로, 시점 없이 저장된 옛 요청은 만든 때 프로필의 시점으로 (리뷰 5)', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', tileSize: null, palette: null,
      style: null, referenceHeight: 48, characters: [], items: []
    })
    const promptOf = async (assetId: string): Promise<string> => {
      const target = { root: lib.root, assetId, stageId: PIXEL_CHARACTER_BASE[0] }
      const prepared = await prepareStageRun({ target, worker: codex, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
      return (await prepareDesignRun(prepared, await tempDir())).prompt
    }
    const item = await createKindAsset({ root: lib.root, name: '열쇠', request: '쇠 열쇠', gameId: 'q', settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
    const effect = await createKindAsset({ root: lib.root, name: '불', request: '불꽃', gameId: 'q',
      settings: { kind: 'effect', effect: { frameWidth: 48, frameHeight: 40, frameCount: 6, durationMs: 80, loop: true } } })
    expect(item.defaults.camera).toBe('quarter')
    expect(await promptOf(item.asset.meta.assetId)).toMatch(/^시점 쿼터뷰$/m)
    expect(await promptOf(effect.asset.meta.assetId)).toMatch(/^시점 쿼터뷰$/m)

    const file = join(item.asset.dir, 'kind-request.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    delete saved.defaults.camera
    await writeFile(file, JSON.stringify(saved))
    expect(await promptOf(item.asset.meta.assetId)).toMatch(/^시점 쿼터뷰$/m)
  })
})

describe('W66a 여러 개 한꺼번에 (U6a)', () => {
  const nameOf = (request: string) => request.split(' ')[0]
  it('요청 글이 있는 줄만 차례로 만들고, 이름이 비면 요청 글에서 짓는다', () => {
    const rows = [{ name: '', request: '녹 병정 창' }, { name: '', request: '' }, { name: '큰 추', request: ' 육중한 파수꾼 ' }]
    expect(batchEntries(rows, nameOf)).toEqual({ entries: [{ name: '녹', request: '녹 병정 창' }, { name: '큰 추', request: '육중한 파수꾼' }], why: null, duplicateWarnings: [] })
  })
  it('직접 쓴 이름과 자동 이름이 같으면 원래 줄 번호를 알려 주고 그대로 만들 수 있다', () => {
    const rows = [{ name: ' 녹 ', request: '병정' }, { name: '', request: '' }, { name: '', request: '녹 병정 창' }]
    expect(batchEntries(rows, nameOf)).toMatchObject({
      entries: [{ name: '녹', request: '병정' }, { name: '녹', request: '녹 병정 창' }],
      why: null, duplicateWarnings: [expect.stringContaining('1, 3번 줄')]
    })
  })
  it('이름만 있는 줄은 몇 번째 줄인지 말하고, 빈 표는 만들지 않는다', () => {
    expect(batchEntries([{ name: '', request: '쥐' }, { name: '태엽 쥐', request: '' }], nameOf).why).toContain('2번 줄 「태엽 쥐」')
    expect(batchEntries([{ name: '', request: ' ' }], nameOf)).toEqual({ entries: [], why: expect.any(String), duplicateWarnings: [] })
  })
})

describe('W66a 여러 개 한꺼번에: 줄마다 만들고 시안을 요청함 (리뷰 3, 10)', () => {
  type Reply = { ok: true; assetId: string } | { ok: false; error: string }
  const fake = (createFails: string[], designFails: string[]) => {
    const created: string[] = []
    const asked: string[] = []
    let n = 0
    return {
      created, asked, designFails,
      ops: {
        create: async (row: BatchRow): Promise<Reply> => {
          if (createFails.includes(row.name)) return { ok: false, error: '이름을 쓸 수 없습니다' }
          created.push(row.name)
          return { ok: true, assetId: `a${++n}` }
        },
        startDesign: async (assetId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
          asked.push(assetId)
          return designFails.includes(assetId) ? { ok: false, error: '실행 순서가 가득 찼습니다' } : { ok: true }
        }
      }
    }
  }
  const rows: BatchRow[] = [{ name: '경비병', request: '마른 경비병' }, { name: '상인', request: '뚱뚱한 상인' }, { name: '마녀', request: '늙은 마녀' }]

  it('만든 줄은 표에서 빠지고, 에셋을 못 만든 줄은 그대로 남는다', async () => {
    const f = fake(['상인'], [])
    const steps: number[] = []
    const result = await runBatch(rows, f.ops, (outcomes) => steps.push(outcomes.length))
    expect(f.created).toEqual(['경비병', '마녀'])
    expect(f.asked).toEqual(['a1', 'a2'])
    expect(result.made).toBe(2)
    expect(result.left).toEqual([rows[1]])
    expect(result.outcomes.map((o) => o.state)).toEqual(['made', 'failed', 'made'])
    expect(steps).toEqual([1, 2, 3])
  })

  it('시안 요청만 못 보낸 줄은 에셋을 기억하고 남아, 다시 누르면 에셋을 또 만들지 않고 시안만 요청한다', async () => {
    const f = fake([], ['a2'])
    const first = await runBatch(rows, f.ops)
    expect(first.outcomes[1]).toMatchObject({ name: '상인', state: 'noDesign', text: '실행 순서가 가득 찼습니다', assetId: 'a2' })
    expect(first.left).toEqual([{ ...rows[1], assetId: 'a2' }])

    f.designFails.length = 0
    const plan = batchEntries(first.left, (r) => r)
    const again = await runBatch(plan.entries, f.ops)
    expect(f.created).toEqual(['경비병', '상인', '마녀'])
    expect(f.asked).toEqual(['a1', 'a2', 'a3', 'a2'])
    expect(again).toMatchObject({ made: 0, left: [] })
    expect(again.outcomes[0]).toMatchObject({ state: 'made', assetId: 'a2' })
  })
})

describe('W66a 여러 개 한꺼번에: 표와 글은 종류마다 따로, 화면을 떠나도 남음 (리뷰 6, 7)', () => {
  it('캐릭터 표는 소품으로 넘어가지 않고, 캐릭터로 돌아오면 되살아난다', () => {
    const characterRows: BatchRow[] = [{ name: '경비병', request: '마른 경비병' }]
    const toProp = keepBatch({}, 'character', 'prop', { rows: characterRows, outcomes: [] })
    expect(toProp.now.rows).toEqual(FRESH_BATCH)
    const back = keepBatch(toProp.batches, 'prop', 'character', { rows: [{ name: '상자', request: '나무 상자' }], outcomes: [] })
    expect(back.now.rows).toEqual(characterRows)
    expect(back.batches.prop.rows).toEqual([{ name: '상자', request: '나무 상자' }])
  })

  it('라이브러리마다 보관하고, 다른 라이브러리는 빈 폼으로 시작한다', () => {
    keepForm('/lib-a', { drafts: { character: { name: '경비병', request: '마른 경비병' } }, batches: {} })
    expect(keptForm('/lib-a').drafts.character.request).toBe('마른 경비병')
    expect(keptForm('/lib-b')).toEqual({ drafts: {}, batches: {} })
  })
})

describe('W66a 팔레트 목록: 게임마다 쓰는 에셋 수 (리뷰 4)', () => {
  it('에셋을 만든 게임 프로필별로 센다', async () => {
    const lib = await tempLibrary()
    const { paletteId, version, colors } = await createPalette(lib, '게임 색', ['#000000', '#ffffff'])
    const made = async (name: string, profile: { gameId: string; version: number } | null) => {
      const asset = await createAsset(lib, { kind: 'character', method: 'pixel', name, profile })
      await writeJsonAtomic(join(asset.dir, 'character-request.json'), { palette: { paletteId, version, colors } })
    }
    await made('경비병', { gameId: 'q', version: 1 })
    await made('상인', { gameId: 'q', version: 1 })
    await made('마녀', { gameId: 'other', version: 1 })
    await made('프로필 없음', null)
    const [listed] = (await listPalettes(lib)).palettes
    expect(listed).toMatchObject({ assetCount: 4, gamesUsing: { q: 2, other: 1 } })
  })
})

describe('B8 시안에 들어가는 초기 자세', () => {
  it.each([
    [{ range: 'face', face: 'absent' }, '정면'],
    [{ range: 'upper', face: 'absent', view: 'angled' }, '비스듬히'],
    [{ range: 'face', face: 'absent', view: 'side' }, '옆']
  ] satisfies [CharacterComposition, string][])('부분 캐릭터 시안의 보는 쪽이 미리 보기와 같다 (%j)', async (composition, label) => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '밀랍 인형', request: '밀랍 인형', gameId: null, composition })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: PIXEL_CHARACTER_BASE[0] }
    const prepared = await prepareStageRun({ target, worker: codex, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
    const prompt = (await prepareDesignRun(prepared, await tempDir())).prompt
    const view = portraitView(composition)!
    expect(asset.meta.composition).toEqual(composition)
    expect(view.label).toBe(label)
    expect(prompt).toContain(`시점 ${label}\n`)
    expect(prompt).toContain(view.direction)
    expect(prompt).toContain('머리 모양은 그대로 그리고 눈, 코, 입과 얼굴 무늬를 그리지 않습니다.')
    expect(prompt).not.toContain('표준 자세')
  })

  it.each(['biped', 'quadruped', 'custom', undefined])('옆뷰는 한 방향, 쿼터뷰는 대각선으로 시작한다 (%s)', (partRig) => {
    expect(characterViewpoint({ camera: 'side', view: 'top' }, { partRig })).toEqual({ camera: 'side', base: 'e', singleOnly: true })
    expect(characterViewpoint({ camera: 'quarter', view: 'side' }, { partRig })).toEqual({ camera: 'quarter', base: 'se', singleOnly: false })
  })

  it('목표에 따라 기본값만 바꾸고 직접 선택한 자세는 지킨다', () => {
    expect(poseChoice('biped', 'move', false)).toBe('t')
    expect(poseChoice('biped', 'stand', false)).toBe('down')
    expect(poseChoice('biped', 'stand', false, 't')).toBe('t')
    expect(poseChoice('biped', 'move', false, 'down')).toBe('down')
    expect(poseChoice('quadruped', 'move', true, 't')).toBe('custom')
    expect(poseChoice('custom', 'stand', true)).toBe('custom')
  })

  it('옆모습 사람형은 목표와 관계없이 앞뒤로 조금 벌린 자세로 시작하고, 다른 시점에는 그 자세가 넘어가지 않는다', () => {
    expect(poseChoice('biped', 'move', true)).toBe('stride')
    expect(poseChoice('biped', 'stand', true)).toBe('stride')
    expect(poseChoice('biped', 'move', true, 't')).toBe('t')
    expect(poseChoice('biped', 'move', false, 'stride')).toBe('t')
    expect(poseChoice('biped', 'stand', false, 'stride')).toBe('down')
  })

  it.each([
    ['top-down', 't', '탑뷰 · 아래쪽'],
    ['quarter', 'down', '쿼터뷰 · 오른쪽 아래'],
    ['side', { description: '오른손으로 인사' }, '옆모습 · 오른쪽']
  ] as const)('%s의 미리보기와 같은 자세와 부위를 한 번만 요청한다', async (camera, initialPose, view) => {
    const lib = await tempLibrary()
    const gameId = 'v'
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'v.json'), {
      schemaVersion: 1, gameId, version: 1, view: camera === 'side' ? 'side' : 'top', camera,
      tileSize: null, palette: null, style: null, referenceHeight: 48, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      name: '기사', request: '갑옷', gameId, goal: 'move', partRig: 'biped', initialPose,
      ...(camera === 'side' ? {} : { directionSet: camera })
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: PIXEL_CHARACTER_BASE[0] }
    const prepared = await prepareStageRun({ target, worker: codex, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
    const prompt = (await prepareDesignRun(prepared, await tempDir())).prompt
    const guide = poseGuide(initialPose, camera, 'biped')
    expect(guide.view).toBe(view)
    expect(prompt.split(guide.prompt)).toHaveLength(2)
    expect(prompt.match(/탑뷰|탑다운|옆모습|쿼터뷰|3\/4/g)).toHaveLength(1)
    if (initialPose === 't') expect(prompt.match(/어깨 높이/g)).toHaveLength(1)
    if (typeof initialPose === 'object') expect(prompt).toContain(initialPose.description)
  })

  it.each([
    ['biped', 'side', 's', '아래쪽'], ['quadruped', 'top', 'e', '오른쪽'],
    ['quadruped', 'side', 'e', '오른쪽'], [undefined, 'side', 's', '아래쪽']
  ] as const)('탑뷰 %s에서 옛 view가 %s여도 시안과 방향 단계는 %s 기준이다', async (partRig, view, base, facing) => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'old.json'), {
      schemaVersion: 1, gameId: 'old', version: 1, view, camera: 'top-down',
      tileSize: null, palette: null, style: null, referenceHeight: 48, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      name: '길잡이', request: '길잡이', gameId: 'old', partRig, directionSet: 'top-down',
      ...(partRig ? { initialPose: { description: '서 있기' } } : {})
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DIRECTIONS_STAGE }
    expect((await openStage(target)).directionBase).toBe(base)
    if (!partRig) return
    const prepared = await prepareStageRun({ target: { ...target, stageId: '01-design' }, worker: codex,
      task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
    expect((await prepareDesignRun(prepared, await tempDir())).prompt).toContain(`탑뷰 · ${facing}`)
  })

  it('옛 탑뷰 프로필의 쿼터 세트를 마네킹 참고 그림과 요청 글, 방향 단계에 적용한다', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'old.json'), {
      schemaVersion: 1, gameId: 'old', version: 1, view: 'top',
      tileSize: null, palette: null, style: null, referenceHeight: 48, characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, {
      name: '여행자', request: '여행자', gameId: 'old', partRig: 'biped', mannequin: true, directionSet: 'quarter'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const prepared = await prepareStageRun({ target, worker: codex,
      task: { kind: 'stage', design: { count: 1, mannequinReference: true } }, seenDraftHash: null })
    const { prompt, images } = await prepareDesignRun(prepared, await tempDir())
    expect(prompt).toMatch(/^시점 쿼터뷰/m)
    expect(prompt).not.toContain('초기 자세 ·')
    const plan = bodyPlanFor(assetBodyPlan(asset.meta)!)
    expect((await readFile(images[0])).equals(drawPoseGuidePng(plan, { azimuth: 315, elevation: 30 }))).toBe(true)
    expect((await openStage({ ...target, stageId: DIRECTIONS_STAGE })).directionBase).toBe('se')
  })
})
