import { describe, expect, it } from 'vitest'
import { batchEntries, keepPick } from '../../src/renderer/library/libraryModel'
import { paletteOptions, pickedPalette } from '../../src/renderer/library/paletteField'
import { boardForHeight, characterSizeProblem } from '../../src/shared/stageSetup'
import { withSize } from '../../src/core/stages/character'
import type { PaletteListItem } from '../../src/shared/palettes'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { createCharacter, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import { NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import type { RunStartRequest } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

const palette = (paletteId: string, name: string, colors: string[], assetCount = 0): PaletteListItem =>
  ({ paletteId, name, version: 1, colors, assetCount, profiles: [] }) as unknown as PaletteListItem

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
  it('프로필 팔레트가 없으면 그 게임에서 마지막에 고른 팔레트를, 그것도 없으면 가장 많이 쓰는 팔레트를 골라 둔다', () => {
    const options = paletteOptions(null, [palette('a', '녹슨종탑', ['#000000', '#ffffff'], 1), palette('b', '던전', ['#000000', '#ffffff'], 4)])
    expect(pickedPalette(options, null, null, true).value).toBe('lib:b')
    expect(pickedPalette(options, null, 'lib:a', true).value).toBe('lib:a')
    expect(pickedPalette(options, null, 'lib:gone', true).value).toBe('lib:b')
    expect(pickedPalette(options, 'none', 'lib:a', true).value).toBe('none')
    expect(pickedPalette(options, null, null, false).value).toBe('none')
    expect(pickedPalette(paletteOptions(null, []), null, null, true).value).toBe('none')
  })

  it('이름과 판이 같은 팔레트는 색 수와 쓰는 에셋 수로 구별한다', () => {
    const options = paletteOptions(null, [
      palette('a', '녹슨종탑', Array.from({ length: 32 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`), 5),
      palette('b', '녹슨종탑', ['#000000', '#ffffff'])
    ])
    const labels = options.filter((o) => o.value.startsWith('lib:')).map((o) => o.label)
    expect(new Set(labels).size).toBe(2)
    expect(labels).toEqual(['녹슨종탑 1판 · 32색 · 쓰는 에셋 5개', '녹슨종탑 1판 · 2색 · 쓰는 에셋 0개'])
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
    expect(await promptFor('q')).toMatch(/ · 쿼터뷰 · 키 48px/)
    expect(await promptFor('s')).toMatch(/ · 옆모습 · 키 48px/)
  })
})

describe('W66a 여러 개 한꺼번에 (U6a)', () => {
  const nameOf = (request: string) => request.split(' ')[0]
  it('요청 글이 있는 줄만 차례로 만들고, 이름이 비면 요청 글에서 짓는다', () => {
    const rows = [{ name: '', request: '녹 병정 창' }, { name: '', request: '' }, { name: '큰 추', request: ' 육중한 파수꾼 ' }]
    expect(batchEntries(rows, nameOf)).toEqual({ entries: [{ name: '녹', request: '녹 병정 창' }, { name: '큰 추', request: '육중한 파수꾼' }], why: null })
  })
  it('이름만 있는 줄은 몇 번째 줄인지 말하고, 빈 표는 만들지 않는다', () => {
    expect(batchEntries([{ name: '', request: '쥐' }, { name: '태엽 쥐', request: '' }], nameOf).why).toBe('2번째 줄 「태엽 쥐」에 요청 글을 적어 주세요.')
    expect(batchEntries([{ name: '', request: ' ' }], nameOf)).toEqual({ entries: [], why: '표에 요청 글을 한 줄 이상 적어 주세요.' })
  })
})
