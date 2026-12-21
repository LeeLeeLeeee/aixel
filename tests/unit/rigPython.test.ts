import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { characterKeepColors, keepColorsFromRequest, TOUCH } from '../../src/core/stages/character'
import { runRigPython, writeRigInputs } from '../../src/core/stages/rigPython'
import { readRigCheckReport } from '../../src/core/stages/rigStages'
import { checkPython } from '../../src/core/stages/runs'
import type { PartGuides } from '../../src/shared/partGuides'
import { PYTHON_TOOLS_NEEDED, PYTHON_TOOLS_NEXT } from '../../src/shared/stageSetup'
import { NO_PROFILE_DEFAULTS } from '../../src/shared/stages'
import { tempDir } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON

it('reads the marked feature colours in both legacy and current requests', () => {
  const keepColors = keepColorsFromRequest([
    { text: '눈', color: '#E8C45A' }, { color: '#e8c45a' }, { color: '노랑' }, null
  ])
  expect(characterKeepColors({
    request: '배경 참고 색 #998877\n- 꼭 보일 색: 눈 #e8c45a, 문장 #DDE3EC\n꼭 남길 색：핵 #F09924',
    profile: null, defaults: NO_PROFILE_DEFAULTS, references: [], keepColors
  })).toEqual(['#e8c45a', '#dde3ec', '#f09924'])
})

it.skipIf(!pythonPath)('rejects Python output for a different source hash', async () => {
  const resourceRoot = await tempDir()
  const folder = join(resourceRoot, 'python')
  await mkdir(folder)
  await writeFile(join(folder, 'rig.py'), [
    'from pathlib import Path',
    'import sys',
    'out = Path(sys.argv[2]) / "out"',
    'out.mkdir()',
    'out.joinpath("result.json").write_text(\'{"ok":true,"sourceHash":"old","files":[]}\')'
  ].join('\n'))
  await expect(runRigPython(await tempDir(), 'plan', 'current', { resourceRoot, pythonPath }))
    .rejects.toThrow('리그 작업 결과의 원본 해시가 다릅니다')
})

it.skipIf(!pythonPath)('녹 병정 사본의 울타리 밖 관절은 알림으로, 울타리 밖 픽셀은 막힘으로 읽는다', async () => {
  const resourceRoot = process.cwd()
  const folder = await tempDir()
  await cp(join(resourceRoot, 'python', 'tests', 'fixtures', 'w76_rust'), folder, { recursive: true })
  const rig = JSON.parse(await readFile(join(folder, 'rig.json'), 'utf8')) as RigFolderJson
  const [width, height] = rig.canvas
  const guides: PartGuides = {
    v: 1, touch: { assetId: 'rust', stageId: TOUCH, version: 1, hash: 'rust' }, width, height, bodyPlan: null, direction: 'se',
    groups: [{ id: 'arm', parts: ['arm_r_up', 'arm_r_lo', 'hand_r'],
      shapes: [{ kind: 'capsule', from: { x: 30, y: 29 }, to: { x: 33, y: 41 }, thickness: 4 }] }]
  }
  await writeRigInputs(folder, { rig, parts: {} }, guides)
  const options = { resourceRoot, pythonPath }
  const cut = await runRigPython(folder, 'recut', 'rust', options)
  const { checks } = readRigCheckReport(await cut.json('checks.json'))
  expect(checks).toContainEqual(expect.objectContaining({ id: 'guideBounds', level: 'block', ok: true }))
  expect(checks).toContainEqual(expect.objectContaining({ id: 'guideJoints', level: 'notice', ok: false,
    guideJoints: [{ group: 'arm', part: 'arm_r_up', x: 29, y: 27 }, { group: 'arm', part: 'hand_r', x: 35, y: 45 }] }))

  const files = await cut.rigFolder()
  files.parts.arm_r_up = { ...files.parts.arm_r_up, at: [-1, 0], rows: ['1'] }
  await writeRigInputs(folder, files, guides)
  const review = await runRigPython(folder, 'look-input', 'rust-review', options, { reviewOnly: true })
  expect(readRigCheckReport(await review.json('checks.json')).checks).toContainEqual(expect.objectContaining({
    id: 'guideBounds', level: 'block', ok: false, cells: [{ x: -1, y: 0 }], cellCount: 1
  }))
})

// M32: 처음 쓰는 사람의 기본 Python에 Pillow가 없으면 관절 단계 준비가 실패한다. 까닭과 할 일을 안내 글로 말한다.
it('Pillow나 NumPy가 없는 Python으로 실패하면 그림 도구 안내를 낸다', async () => {
  const bin = await tempDir()
  const noPil = join(bin, 'python-no-pil')
  await writeFile(noPil, [
    '#!/bin/sh',
    'echo "Traceback (most recent call last):" >&2',
    'echo "ModuleNotFoundError: No module named \'PIL\'" >&2',
    'exit 1', ''
  ].join('\n'), { mode: 0o755 })
  const resourceRoot = await tempDir()
  await expect(runRigPython(await tempDir(), 'plan', 'current', { resourceRoot, pythonPath: noPil }))
    .rejects.toThrow(`${PYTHON_TOOLS_NEEDED}. ${PYTHON_TOOLS_NEXT}`)
  const probe = await checkPython(noPil)
  expect(probe).toEqual({ ok: false, code: 'python-modules', error: `${PYTHON_TOOLS_NEEDED}. ${PYTHON_TOOLS_NEXT}` })
  expect(await checkPython(join(bin, 'none'))).toMatchObject({ ok: false, error: expect.stringContaining('Python을 찾지 못했습니다') })
  // Any other failure keeps its own words.
  const broken = join(bin, 'python-broken')
  await writeFile(broken, '#!/bin/sh\necho "SyntaxError: bad" >&2\nexit 1\n', { mode: 0o755 })
  await expect(runRigPython(await tempDir(), 'plan', 'current', { resourceRoot, pythonPath: broken }))
    .rejects.toThrow('리그 작업 결과를 읽을 수 없습니다')
})

it.skipIf(!pythonPath)('Python 검사에서 실패한 모듈을 각각 알린다', async () => {
  const bin = await tempDir()
  const python = join(bin, 'python-probe')
  const modules = join(bin, 'modules')
  await mkdir(modules)
  await writeFile(python, `#!/bin/sh\nPYTHONPATH="${modules}" exec "${pythonPath}" -S "$@"\n`, { mode: 0o755 })
  await expect(checkPython(python)).resolves.toMatchObject({ ok: false, code: 'python-modules', missing: ['Pillow', 'NumPy'] })
  await writeFile(join(modules, 'PIL.py'), '')
  await expect(checkPython(python)).resolves.toMatchObject({ ok: false, code: 'python-modules', missing: ['NumPy'] })
  await writeFile(join(modules, 'numpy.py'), 'import numpy_dependency_that_is_missing\n')
  const failed = await checkPython(python)
  expect(failed).toMatchObject({ ok: false, code: 'python-modules', failedImports: [
    { module: 'NumPy', reason: "ModuleNotFoundError: No module named 'numpy_dependency_that_is_missing'" }
  ] })
  expect(failed).not.toHaveProperty('missing')
  await writeFile(join(modules, 'numpy.py'), '')
  await expect(checkPython(python)).resolves.toMatchObject({ ok: true, version: expect.stringMatching(/^3\./) })
})
