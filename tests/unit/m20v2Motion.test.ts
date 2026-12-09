import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { importPicture } from '../../src/core/importPicture'
import { listMotions } from '../../src/core/stages/motions'
import { failureWords } from '../../src/renderer/stage/todoRows'
import { tempDir, tempLibrary, writeSamplePng } from './helpers'

describe('M20 V2', () => {
  it('6: a character without a part rig is sent to 「모형 단계 더하기」 first, then 「부위 리그 더하기」', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '인형' })
    const target = { root: lib.root, assetId }
    expect((await listMotions(target)).addRig).toBe('model')
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    const saved = JSON.parse(await readFile(meta, 'utf8')) as Record<string, unknown>
    await writeFile(meta, JSON.stringify({ ...saved, mannequin: true, bodyPlan: { id: 'humanoid', version: 1 } }))
    expect((await listMotions(target)).addRig).toBe('rig')
    await writeFile(meta, JSON.stringify({ ...saved, partRig: 'biped' }))
    expect((await listMotions(target)).addRig).toBeUndefined()
  })

  it('17: a program\'s own words fold under 「자세히」, the app\'s sentence stays', () => {
    const raw = "FileNotFoundError: [Errno 2] No such file or directory: '/private/tmp/x/candidate-1.png'"
    expect(failureWords('프로그램이 끝 코드 1로 끝났습니다.', raw, '')).toEqual({ reason: '프로그램이 끝 코드 1로 끝났습니다.', detail: raw })
    expect(failureWords(raw, null, '동작 실행이 멈췄습니다.')).toEqual({ reason: '동작 실행이 멈췄습니다.', detail: raw })
    expect(failureWords('기준 그림을 먼저 확정해 주세요', null, '하던 일을 마치지 못했습니다.')).toEqual({ reason: '기준 그림을 먼저 확정해 주세요', detail: null })
  })
})
