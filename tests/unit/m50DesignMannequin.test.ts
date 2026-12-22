import { openAsset } from '../../src/core/asset'
import { libraryPaths } from '../../src/core/library'
import { characterView } from '../../src/core/partsToBody'
import { drawPoseGuidePng, standardDesignPoseRule } from '../../src/core/methods/pixel/mannequin'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { DESIGN_VIEW_RULES, initialArmAngles } from '../../src/shared/initialPose'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng, encodePng, blankImage, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, prepareDesignRun, prepareStageRun, serializePreparedRun } from '../../src/core/stages'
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
    expect(prompt).toContain(`${name}의 마네킹을 자세 기준으로 삼습니다`)
    expect(prompt).toContain('다른 참고 그림은 생김새만 따르고 자세는 따르지 않습니다')
    expect(prompt).not.toContain('reference-1.png의 마네킹')
    expect(prompt).toContain('두 다리의 각도와 벌림, 무릎이 굽은 방향')
    expect(prompt).toContain('팔의 각도와 팔꿈치가 굽는 방향을 바꿀 수 있습니다')
    const png = decodePng(await readFile(mannequin.file))
    expect([png.width, png.height]).toEqual([768, 768])
  })

  it('자세를 바꾸는 재요청에는 저장된 팔 벌리기를 지시하지 않는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      name: '기사', request: '기사', gameId: null, partRig: 'biped', initialPose: 't'
    })
    const restart = async (reason: string | null) => (await (await design(asset, {
      kind: 'redo', redo: { kind: 'restart', reason }, design: { count: 1, fromCandidate: null }
    })).run()).prompt
    const changed = await restart('팔을 내려 주세요')
    expect(changed).toContain('팔을 내려 주세요')
    expect(changed).not.toMatch(/팔 벌리기|어깨 높이/)
    expect(await restart(null)).toContain('초기 자세 · 팔 벌리기')
  })

  it('끌어 정한 팔을 재요청에도 보내고 이유에서 자세를 바꾸면 그 이유를 우선합니다', async () => {
    const lib = await tempLibrary()
    const initialPose = { base: 'down', angles: { 'arm_l_up.raise': 45, 'arm_l_up.spread': 35, 'arm_l_lo.bend': 72 } } as const
    const { asset } = await createCharacter(lib.root, {
      name: '기사', request: '기사', gameId: null, partRig: 'biped', initialPose,
      composition: { range: 'full', face: 'absent' }
    })
    const reopened = await openAsset(lib, asset.meta.assetId)
    expect(reopened.meta.initialPose).toEqual(initialPose)
    const { images, prompt } = await (await design(reopened)).run()
    expect(images).toEqual([expect.stringMatching(/-arm-pose\.png$/)])
    const plan = latestBodyPlan('humanoid')!
    const view = await characterView(reopened)
    const attached = await readFile(images[0])
    expect(attached.equals(drawPoseGuidePng(plan, view, initialArmAngles(plan, view, initialPose)))).toBe(true)
    expect(attached.equals(drawPoseGuidePng(plan, view))).toBe(false)
    expect(prompt).toContain(images[0].split('/').pop()!)
    expect(prompt).toContain('가이드 그림에 맞춰 두 팔과 팔꿈치의 각도를 유지합니다.')
    expect(prompt).toContain('눈, 코, 입과 얼굴 무늬를 그리지 않습니다.')
    for (const reason of [null, '망토를 빨간색으로 바꿉니다.', '팔을 내립니다.']) {
      const redo = { kind: 'restart', reason } as const
      const request = await (await design(reopened, { kind: 'redo', redo, design: { count: 1, fromCandidate: null } })).run()
      expect(request.images).toEqual([expect.stringMatching(/-arm-pose\.png$/)])
      if (reason) {
        expect(request.prompt).toContain(reason)
        expect(request.prompt).toContain('고칠 이유가 자세 변경을 요청하면 그 이유를 가이드보다 우선합니다.')
      }
    }
  })

  it.each(['stride', 't', 'down'] as const)('옆모습의 정해진 자세 %s는 글로만 보내고 자세 그림을 붙이지 않는다', async (initialPose) => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      name: '나무 마네킹', request: '양손을 비운 나무 마네킹', gameId: null,
      partRig: 'biped', initialPose, mannequin: true, mannequinReference: false,
      composition: { range: 'full', face: 'absent' }
    })
    const { images, prompt } = await (await design(asset)).run()
    expect(images).toEqual([])
    expect(prompt).toContain('참조 없음: 요청 글만으로 그립니다.')
    expect(prompt).not.toContain('가이드')
    expect(prompt).toContain('옆모습 · 오른쪽')
    for (const rule of Object.values(DESIGN_VIEW_RULES)) expect(prompt).not.toContain(rule)
    expect(prompt.includes('몸은 정확히 옆으로 둡니다. 양옆으로 벌린 두 팔은 보는 쪽 앞뒤로 겹쳐 보일 수 있습니다.')).toBe(initialPose === 't')
    if (initialPose === 'stride') {
      expect(prompt).toContain('초기 자세 · 앞뒤로 조금 벌리기\n팔다리를 앞뒤로 조금 벌린 자세입니다.')
      expect(prompt).toContain('\n몸은 정확히 옆으로 둡니다.\n')
    }
  })

  it.each([
    ['quarter', '위에서 약 30도 비스듬히 내려다본 게임 시점. 캐릭터는 화면 오른쪽 아래를 본다.'],
    ['top-down', '위에서 비스듬히 내려다본 게임 시점. 화면 아래를 본다.']
  ] as const)('%s 사람형 시안에 시점 문장을 한 번 보내고 그림은 붙이지 않는다', async (camera, sentence) => {
    const lib = await tempLibrary()
    await writeFile(join(libraryPaths.profiles(lib.root), 'v.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'v', version: 1, view: 'top', camera,
      tileSize: null, palette: null, style: null, referenceHeight: 48, characters: [], items: []
    }))
    const make = async (partRig: 'biped' | 'quadruped') => (await createCharacter(lib.root, {
      name: partRig, request: '정원사', gameId: 'v', partRig, directionSet: camera, mannequin: true,
      initialPose: partRig === 'biped' ? 't' : { description: '서 있기' }
    })).asset
    const { images, prompt } = await (await design(await make('biped'))).run()
    expect(images).toEqual([])
    expect(prompt.split(sentence)).toHaveLength(2)
    // The sentence names shoulders and the 사람형's facing, so other bodies do not get it.
    expect((await (await design(await make('quadruped'))).run()).prompt).not.toContain(sentence)
  })

  it('비인간형의 기본 범위와 얼굴 설정은 사람 그림 지시를 추가하지 않는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      name: '배', request: '노 젓는 작은 배', gameId: null, bodyPlan: { id: 'vehicle', version: 1 },
      initialPose: { description: '물 위에 떠 있음' }, composition: { range: 'full', face: 'visible' }
    })
    const { prompt } = await (await design(asset)).run()
    expect(prompt).not.toMatch(/머리부터 발끝까지|얼굴 특징을 읽을 수 있게/)
  })

  it('정확한 옆모습의 오른쪽 기본값은 방향을 따로 정하면 적용하지 않는다', () => {
    expect(standardDesignPoseRule('side')).toContain('정확한 옆모습입니다. 별도 방향이 없으면 오른쪽을 봅니다.')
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
    const off = await design(plain, { kind: 'stage', design: { count: 1, mannequinReference: false } })
    expect(serializePreparedRun(off.prepared).design?.mannequinReference).toBe(false)
    expect((await off.run()).prompt).toContain('표준 자세')
  })

  it('첫 요청과 재요청에 저장한 값보다 이번 선택을 우선하고 실제 사용 여부를 기록합니다', async () => {
    const asset = await character(false, false, false)
    const on = await design(asset, { kind: 'stage', design: { count: 1, mannequinReference: true } })
    expect(serializePreparedRun(on.prepared).design?.mannequinReference).toBe(true)
    expect((await on.run()).images).toEqual([expect.stringMatching(/-mannequin\.png$/)])

    const redo = { kind: 'restart', reason: null } as const
    const onAgain = await design(asset, { kind: 'redo', redo, design: { count: 1, fromCandidate: null, mannequinReference: true } })
    expect(serializePreparedRun(onAgain.prepared).design?.mannequinReference).toBe(true)
    expect((await onAgain.run()).images).toEqual([expect.stringMatching(/-mannequin\.png$/)])

    const enabled = await character(false, false, true)
    const off = await design(enabled, { kind: 'redo', redo, design: { count: 1, fromCandidate: null, mannequinReference: false } })
    expect(serializePreparedRun(off.prepared).design?.mannequinReference).toBe(false)
    expect((await off.run()).images).toEqual([])
    expect((JSON.parse(await readFile(join(off.dir, 'design.json'), 'utf8'))).mannequinReference).toBe(false)
  })

  it('「칠한 곳만 다시」에는 마네킹 그림과 표준 자세 지시를 보내지 않습니다', async () => {
    const asset = await character(true, false, true)
    const pic = blankImage(32, 32)
    setPixel(pic, 16, 16, '#334455')
    const [candidate] = await appendDesignCandidates({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes: encodePng(pic), inputs: [], tool: 'codex' }])
    const { prepared, run } = await design(asset, {
      kind: 'redo', redo: { kind: 'painted', reason: '횃불', cells: [{ x: 16, y: 16 }] },
      design: { count: 1, fromCandidate: candidate.id, mannequinReference: true }
    })
    expect(serializePreparedRun(prepared).design?.mannequinReference).toBe(false)
    const { prompt } = await run()
    expect(prompt).toContain('흰 칸은 수정 영역')
    expect(prompt).not.toContain('mannequin.png')
    expect(prompt).not.toContain('- 두 다리로 서는 캐릭터는')
  })
})
