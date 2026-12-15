import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng, encodePng, blankImage, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import type { RunStartRequest } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

async function character(mannequin: boolean, withReference = false, mannequinReference?: boolean, partRig: 'biped' | null = 'biped') {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '고블린', request: '횃불 든 고블린', gameId: null, partRig: partRig ?? undefined, mannequin })
  if (withReference || mannequinReference !== undefined) {
    const file = join(asset.dir, 'character-request.json')
    const spec = JSON.parse(await readFile(file, 'utf8'))
    if (mannequinReference !== undefined) spec.mannequinReference = mannequinReference
    if (withReference) {
      const pic = blankImage(8, 8)
      setPixel(pic, 4, 4, '#ff0000')
      spec.references = [{ name: '참고 기사', blob: await asset.blobs.put(encodePng(pic), 'png') }]
    }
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
  it('자세 참고를 켜면 모형 단계와 별개로 마네킹 그림을 붙이고, 참고 캐릭터가 있어도 지시가 마네킹 파일 이름을 가리킵니다', async () => {
    const asset = await character(false, true, true)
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
    expect(prompt).toContain('장비를 쓸 수 있게 팔을 둡니다')
    expect(prompt).not.toContain('팔 각도를 바꾸지')
    const png = decodePng(await readFile(mannequin.file))
    expect([png.width, png.height]).toEqual([768, 768])
  })

  it('예전 캐릭터는 표준 자세를 글로 보냅니다', async () => {
    const plain = await character(true, true)
    const { prompt, images } = await (await design(plain)).run()
    expect(prompt).toContain('표준 자세')
    expect(prompt).toContain('바닥 줄')
    expect(prompt).toContain('다리를 앞뒤로 조금 벌려')
    expect(images).toEqual([expect.stringMatching(/reference-1\.png$/)])
  })

  it('자세 참고를 켰는데 몸 틀이 없으면 실행 전에 원인을 표시합니다', async () => {
    const plain = await character(false, false, true, null)
    await expect(design(plain)).rejects.toThrow('자세를 그릴 몸 틀이 없습니다')
  })

  it('「칠한 곳만 다시」에는 마네킹을 붙이지 않습니다', async () => {
    const asset = await character(true, false, true)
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
