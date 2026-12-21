import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPrereqsOf, declaredPrereqs, missingPrereqsMessage, requirePrereqs } from '../testPrereqs'
import { CAPTURE_DIRS, CAPTURE_FILES, runName, startTestRun } from '../testRun'
import { tempDir } from './helpers'

afterEach(() => { vi.unstubAllEnvs() })

// Built, so this file's own text declares nothing (a run reads every chosen file's declarations).
const declare = (args: string): string => `${'require'}Prereqs(${args})`
const need = requirePrereqs

describe('시험 준비물 (이슈 6)', () => {
  it('없는 준비물을 한 번에 모두 알리고, 건너뛰기를 허락한 것만 뺀다', async () => {
    const empty = await tempDir()
    const env = { AIXEL_GW_ROOT: empty, AIXEL_E2E_DALI_SOURCE: join(empty, 'dali') }
    const message = missingPrereqsMessage(['gw', 'dali', 'gw'], env)!
    expect(message).toContain(`- gw: game-workbench 저장소 없음 (AIXEL_GW_ROOT=${empty})`)
    expect(message).toContain('- dali: 달이 시험용 라이브러리 사본 없음 (AIXEL_E2E_DALI_SOURCE=')
    expect(message).toContain('AIXEL_TEST_SKIP_MISSING=gw,dali')
    expect(message.match(/- gw:/g)).toHaveLength(1)

    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'dali' })).not.toContain('- dali')
    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'gw, dali' })).toBeUndefined()
    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'all' })).toBeUndefined()
  })

  it('requirePrereqs: 있으면 경로, 없으면 시작 전에 실패, 허락하면 undefined(그 시험이 이유를 달고 건너뜀)', async () => {
    const gw = await tempDir()
    await mkdir(join(gw, 'app'))
    await writeFile(join(gw, 'app', 'package.json'), '{}')
    vi.stubEnv('AIXEL_GW_ROOT', gw)
    expect(need('gw')).toEqual({ gw })
    // The app build is not there: a missing prerequisite never passes silently.
    expect(() => need('gw', 'gw-app')).toThrow(/gw-app: game-workbench 앱 빌드/)
    vi.stubEnv('AIXEL_TEST_SKIP_MISSING', 'gw-app')
    expect(need('gw', 'gw-app')).toEqual({ gw, 'gw-app': undefined })
  })

  it('고른 시험 파일들이 선언한 준비물만 모아 검사한다', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.spec.ts')
    const b = join(dir, 'b.spec.ts')
    await writeFile(a, `const { dali } = ${declare("'python', 'dali'")}\n`)
    await writeFile(b, `${declare('"gw"')}\n`)
    expect(declaredPrereqs(readFileSync(a, 'utf8'))).toEqual(['python', 'dali'])
    expect(() => declaredPrereqs(declare("'gpu'"))).toThrow('알 수 없는 시험 준비물: gpu')

    const env = { AIXEL_TEST_PYTHON: '/usr/bin/python3', AIXEL_GW_ROOT: dir, AIXEL_E2E_DALI_SOURCE: dir }
    expect(() => checkPrereqsOf([a, b], env)).toThrow(/- dali:[\s\S]*- gw:/)
    expect(() => checkPrereqsOf([b], env)).toThrow(/^(?![\s\S]*dali)[\s\S]*- gw:/)
    expect(() => checkPrereqsOf([], env)).not.toThrow()
  })
})

describe('실행별 캡처 폴더 (이슈 6)', () => {
  it('이름은 <시각>-<가지>, 폴더에 쓸 수 없는 글자는 -로', () => {
    expect(runName(new Date(2026, 11, 21, 9, 5, 7), 'w100p/testprep')).toBe('20261221-090507-w100p-testprep')
  })

  it('실행마다 캡처 폴더 아래 자기 폴더를 만들고, 다시 읽은 설정(워커)은 같은 폴더를 쓴다', async () => {
    const base = await tempDir()
    const first: NodeJS.ProcessEnv = { AIXEL_E2E_SHOTS: base, W97_WALK_SHOTS: join(base, 'walk') }
    expect(startTestRun(first, () => 'run-1')).toBe('run-1')
    expect(first.AIXEL_E2E_SHOTS).toBe(join(base, 'run-1'))
    expect(first.W97_WALK_SHOTS).toBe(join(base, 'walk', 'run-1'))
    expect(existsSync(join(base, 'walk', 'run-1'))).toBe(true)
    expect(first.AIXEL_GRID_SHOTS).toBeUndefined()

    const worker = { ...first }
    expect(startTestRun(worker, () => 'run-other')).toBe('run-1')
    expect(worker.AIXEL_E2E_SHOTS).toBe(join(base, 'run-1'))

    const second: NodeJS.ProcessEnv = { AIXEL_E2E_SHOTS: base }
    startTestRun(second, () => 'run-2')
    expect(second.AIXEL_E2E_SHOTS).toBe(join(base, 'run-2'))
    expect(readdirSync(base).sort()).toEqual(['run-1', 'run-2', 'walk'])
  })
})

describe('시험 파일 점검 (새 시험이 같은 문제로 돌아가지 않게)', () => {
  const files = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f))
  const all = [...files('tests/e2e'), ...files('tests/unit')].map((file) => ({ file, source: readFileSync(file, 'utf8') }))

  it('그림을 남기는 환경 변수는 모두 실행별 폴더 목록(또는 사람이 고른 한 파일 목록)에 있다', () => {
    const known = new Set<string>([...CAPTURE_DIRS, ...CAPTURE_FILES])
    const used = new Set(all.flatMap(({ source }) => [...source.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map(([, name]) => name)))
    const capture = [...used].filter((name) => /(?:^|_)SHOTS?(?:_|$)|RECORD|_OUT$|SHEET$/.test(name))
    expect(capture.filter((name) => !known.has(name))).toEqual([])
  })

  it('Python·온보딩 견본·달이 사본·game-workbench를 쓰는 화면 시험은 그 준비물을 선언한다', () => {
    const missing = all.filter(({ file }) => file.endsWith('.spec.ts')).flatMap(({ file, source }) => {
      const declared = new Set(declaredPrereqs(source))
      const needs: string[] = []
      if (/\.skip(?:If)?\(\s*[^,'"`]*\b(?:pythonPath|python|AIXEL_TEST_PYTHON)\b[^,'"`]*,/.test(source)) needs.push('python')
      if (/import \{[^}]*\b(?:onboarding|tallCopy)\b/.test(source)) needs.push('onboarding')
      if (/\bdali\b/.test(source)) needs.push('dali')
      if (/game-workbench/.test(source) && /\bworkbench(?:Root|App)\b/.test(source)) needs.push('gw', 'gw-app')
      return needs.filter((name) => !declared.has(name as never)).map((name) => `${file}: ${name}`)
    })
    expect(missing).toEqual([])
  })

  it('game-workbench 위치는 AIXEL_GW_ROOT 하나로 읽는다(이 저장소 옆 경로를 직접 만들지 않는다)', () => {
    const direct = all.filter(({ file }) => !file.endsWith('testPrep.test.ts')).filter(({ source }) => /['"`][./]*\.\.\/game-workbench|['"]\.\.['"],\s*(?:['"]\.\.['"],\s*)*['"]game-workbench['"]|W97_WORKBENCH/.test(source))
    expect(direct.map(({ file }) => file)).toEqual([])
  })
})
