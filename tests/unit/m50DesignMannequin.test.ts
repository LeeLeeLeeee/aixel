import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng, encodePng, blankImage, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import type { RunStartRequest } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

async function character(mannequin: boolean, withReference = false) {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '고블린', request: '횃불 든 고블린', gameId: null, partRig: 'biped', mannequin })
  if (withReference) {
    // 게임 프로필의 참고 캐릭터가 있는 것처럼: reference-1.png로 붙습니다.
    const file = join(asset.dir, 'character-request.json')
    const spec = JSON.parse(await readFile(file, 'utf8'))
    const pic = blankImage(8, 8)
    setPixel(pic, 4, 4, '#ff0000')
    spec.references = [{ name: '참고 기사', blob: await asset.blobs.put(encodePng(pic), 'png') }]
    await writeFile(file, JSON.stringify(spec))
  }
  return asset
}

async function design(asset: Awaited<ReturnType<typeof character>>, task: RunStartRequest['task'] = { kind: 'stage', design: { count: 1 } }) {
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const prepared = await prepareStageRun({ target, worker: codex, task, seenDraftHash: null })
  const dir = await tempDir()
  return { prepared, dir, run: () => prepareDesignRun(prepared, dir) }
}

describe('M50 디자인에 그리기 자세 마네킹 붙이기', () => {
  it('모형을 켠 캐릭터는 마네킹 그림을 붙이고, 참고 캐릭터가 있어도 지시가 마네킹 파일 이름을 가리킵니다', async () => {
    const asset = await character(true, true)
    const { dir, run } = await design(asset)
    const { prompt } = await run()
    const json = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))
    const mannequin = json.references.find((r: { name: string }) => r.name === '마네킹 자세')
    expect(mannequin.file).toMatch(/reference-auto-\d{3}-mannequin\.png$/)
    expect(json.references.map((r: { file: string }) => r.file.split('/').pop())).toContain('reference-1.png')
    const name = mannequin.file.split('/').pop()
    expect(prompt).toContain(`${name}의 마네킹과 같은 자세로 그립니다`)
    expect(prompt).toContain('다른 참고 그림은 생김새만 따르고 자세는 따르지 않습니다')
    expect(prompt).not.toContain('reference-1.png의 마네킹')
    const png = decodePng(await readFile(mannequin.file))
    expect([png.width, png.height]).toEqual([768, 768])
  })

  it('모형이 없는 캐릭터와 「칠한 곳만 다시」에는 마네킹을 붙이지 않습니다', async () => {
    const plain = await character(false)
    expect((await (await design(plain)).run()).prompt).not.toContain('mannequin.png')

    const asset = await character(true)
    const pic = blankImage(32, 32)
    setPixel(pic, 16, 16, '#334455')
    const [candidate] = await appendDesignCandidates({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes: encodePng(pic), inputs: [], tool: 'codex' }])
    const { prepared, dir } = await design(asset)
    const painted = { ...prepared, task: { kind: 'redo' as const, redo: { kind: 'painted' as const, reason: '횃불', cells: [{ x: 16, y: 16 }] } }, design: { ...prepared.design!, fromCandidate: candidate.id } }
    const { prompt } = await prepareDesignRun(painted, dir)
    expect(prompt).toContain('흰 칸은 수정 영역')
    expect(prompt).not.toContain('mannequin.png')
  })
})
