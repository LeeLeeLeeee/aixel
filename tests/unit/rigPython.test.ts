import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { characterKeepColors, keepColorsFromRequest } from '../../src/core/stages/character'
import { runRigPython } from '../../src/core/stages/rigPython'
import { NO_PROFILE_DEFAULTS } from '../../src/shared/stages'
import { tempDir } from './helpers'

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
