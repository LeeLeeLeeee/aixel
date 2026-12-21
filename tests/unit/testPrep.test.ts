import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPrereqsOf, declaredPrereqs, GW_FILES, missingPrereqsMessage, PREREQS, prereqsOf, requirePrereqs } from '../testPrereqs'
import { useTestPython } from '../testPython'
import { CAPTURE_DIRS, CAPTURE_FILES, runName, startTestRun } from '../testRun'
import { tempDir } from './helpers'

afterEach(() => { vi.unstubAllEnvs() })

// Built, so this file's own text declares nothing (a run reads every chosen file's declarations).
const declare = (args: string): string => `${'require'}Prereqs(${args})`
const need = requirePrereqs

/** A game-workbench checkout with every file the checks read. */
async function gwCheckout(): Promise<string> {
  const gw = await tempDir()
  for (const file of GW_FILES) {
    await mkdir(dirname(join(gw, file)), { recursive: true })
    await writeFile(join(gw, file), '')
  }
  return gw
}

describe('시험 준비물 (이슈 6)', () => {
  it('설정한 Python이 없으면 Python을 고른 시험만 막고 명시적으로 건너뛸 수 있다', async () => {
    const missing = join(await tempDir(), 'missing')
    vi.stubEnv('AIXEL_TEST_PYTHON', missing)
    vi.stubEnv('AIXEL_TEST_INVALID_PYTHON', undefined)
    vi.stubEnv('AIXEL_TEST_SKIP_MISSING', '')
    useTestPython({ optional: true })
    expect(process.env.AIXEL_TEST_PYTHON).toBeUndefined()
    expect(() => need()).not.toThrow()
    expect(() => need('python')).toThrow('AIXEL_TEST_PYTHON=' + missing)
    vi.stubEnv('AIXEL_TEST_SKIP_MISSING', 'python')
    expect(need('python')).toEqual({ python: undefined })
  })

  it('리포터를 바꿔도 선택한 시험에 준비물이 없으면 워커 시작 전에 실패한다', async () => {
    const root = await tempDir()
    await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
    await mkdir(join(root, 'tests/e2e'), { recursive: true })
    for (const file of ['playwright.config.ts', 'tests/testRun.ts', 'tests/testPython.ts', 'tests/testPrereqs.ts',
      'tests/prereqReporter.ts', 'tests/e2e/prereqs.ts']) {
      await copyFile(file, join(root, file))
    }
    await writeFile(join(root, 'tests/e2e/missing.spec.ts'), [
      "import { test } from '@playwright/test'",
      "import { requirePrereqs } from './prereqs'",
      declare("'onboarding'"),
      "test.skip(true, '견본 없음')",
      "test('missing', () => {})"
    ].join('\n'))
    await writeFile(join(root, 'tests/e2e/first.spec.ts'), [
      "import { test } from '@playwright/test'",
      "import { writeFileSync } from 'node:fs'",
      "test('first', () => writeFileSync('ran', process.env.AIXEL_E2E_SHOTS!))"
    ].join('\n'))
    const shots = join(root, 'shots')
    await mkdir(shots)
    await writeFile(join(shots, 'old.png'), 'old')
    const run = (...args: string[]) => spawnSync(process.execPath, [
      'node_modules/@playwright/test/cli.js', 'test', '--workers=1', '--reporter=list', ...args
    ], {
      cwd: root, encoding: 'utf8', timeout: 12_000,
      env: {
        PATH: process.env.PATH, AIXEL_W74_ONBOARDING: join(root, 'missing'),
        AIXEL_E2E_SHOTS: shots, AIXEL_TEST_RUN: '../shots'
      }
    })
    const result = run()
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('- onboarding:')
    expect(existsSync(join(root, 'ran'))).toBe(false)
    const selected = run('-g', 'first')
    expect(selected.status, selected.stdout + selected.stderr).toBe(0)
    const capture = readFileSync(join(root, 'ran'), 'utf8')
    expect(dirname(capture)).toBe(shots)
    expect(existsSync(join(root, 'test-results', relative(shots, capture)))).toBe(true)
    expect(readFileSync(join(shots, 'old.png'), 'utf8')).toBe('old')
  }, 30_000)

  it('없는 준비물을 한 번에 모두 알리고, 건너뛰기를 허락한 것만 뺀다', async () => {
    const empty = await tempDir()
    const env = { AIXEL_GW_ROOT: empty, AIXEL_E2E_DALI_SOURCE: join(empty, 'dali') }
    const message = missingPrereqsMessage(['gw', 'dali', 'gw'], env)!
    expect(message).toContain(`- gw: 시험이 읽는 파일이 모두 있는 game-workbench 저장소 없음 (AIXEL_GW_ROOT=${empty})`)
    expect(message).toContain('- dali: 달이 시험용 라이브러리 사본 없음 (AIXEL_E2E_DALI_SOURCE=')
    expect(message).toContain('AIXEL_TEST_SKIP_MISSING=gw,dali')
    expect(message.match(/- gw:/g)).toHaveLength(1)

    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'dali' })).not.toContain('- dali')
    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'gw, dali' })).toBeUndefined()
    expect(missingPrereqsMessage(['gw', 'dali'], { ...env, AIXEL_TEST_SKIP_MISSING: 'all' })).toBeUndefined()
  })

  it('requirePrereqs: 있으면 경로, 없으면 시작 전에 실패, 허락하면 undefined(그 시험이 이유를 달고 건너뜀)', async () => {
    const gw = await gwCheckout()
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

  it('game-workbench는 시험이 읽는 파일이 하나라도 없으면 준비되지 않은 것으로 본다', async () => {
    const gw = await gwCheckout()
    expect(missingPrereqsMessage(['gw'], { AIXEL_GW_ROOT: gw })).toBeUndefined()
    // A partial checkout: only the tile picture tileKindTools reads is gone.
    const partial = await tempDir()
    await mkdir(join(partial, 'app'))
    await writeFile(join(partial, 'app', 'package.json'), '{}')
    expect(missingPrereqsMessage(['gw'], { AIXEL_GW_ROOT: partial })).toContain('tileset-ref.png')
  })

  it('상대 경로로 준 준비물 위치는 실행을 시작한 곳 기준의 절대 경로로 바꾼다', () => {
    const gw = PREREQS.gw.value({ AIXEL_GW_ROOT: '../game-workbench' })
    expect(isAbsolute(gw)).toBe(true)
    expect(relative(process.cwd(), gw)).toBe(join('..', 'game-workbench'))
    expect(isAbsolute(PREREQS.onboarding.value({ AIXEL_W74_ONBOARDING: 'lib' }))).toBe(true)
  })

  it('손으로 켜는 시험은 켤 때만 준비물을 요구한다', () => {
    const source = `const { gw } = ${'require'}PrereqsWhen('W81_D0_RENDER_GODOT', 'gw')\n`
    expect(declaredPrereqs(source, {})).toEqual([])
    expect(declaredPrereqs(source, { W81_D0_RENDER_GODOT: '1' })).toEqual(['gw'])
    expect(prereqsOf(['tests/unit/w81D0GamePlayback.test.ts'], { W81_D0_RENDER_GODOT: '1' })).toEqual(['gw'])
  })
})

describe('실행별 캡처 폴더 (이슈 6)', () => {
  it('이름은 <시각>-<가지>-<임의>, 폴더에 쓸 수 없는 글자는 -로', () => {
    expect(runName(new Date(2026, 11, 21, 9, 5, 7), 'w100p/testprep', 'a1b2c3')).toBe('20261221-090507-w100p-testprep-a1b2c3')
  })

  it('같은 초에 같은 가지에서 시작한 두 실행도 다른 폴더를 쓴다', () => {
    const now = new Date(2026, 11, 21, 9, 5, 7)
    expect(runName(now, 'w100p/testprep')).not.toBe(runName(now, 'w100p/testprep'))
  })

  it('바깥에서 넣은 경로는 결과 폴더 이름으로 쓰지 않는다', () => {
    for (const name of ['../../examples', '..', '.', 'dir/file', 'dir\\file']) {
      const env = { AIXEL_TEST_RUN: name, AIXEL_TEST_RUN_PID: String(process.pid) }
      expect(startTestRun(env, () => 'fresh')).toBe('fresh')
    }
  })

  it('바깥 이름이 정상이어도 시작 프로세스가 다르면 캡처를 새 폴더로 나눈다', async () => {
    const base = await tempDir()
    for (const pid of [undefined, '-1']) {
      const env = { AIXEL_TEST_RUN: 'review', AIXEL_TEST_RUN_PID: pid, AIXEL_E2E_SHOTS: base }
      const run = startTestRun(env)
      expect(run).not.toBe('review')
      expect(env.AIXEL_E2E_SHOTS).toBe(join(base, run))
    }
    expect(readdirSync(base)).toHaveLength(2)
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

  const tests = all.filter(({ file }) => /\.(?:spec|test)\.ts$/.test(file) && !file.endsWith('testPrep.test.ts'))

  it('Python·온보딩 견본·달이 사본·game-workbench를 쓰는 시험(화면·단위)은 그 준비물을 선언한다', () => {
    const missing = tests.flatMap(({ file, source }) => {
      const declared = new Set(declaredPrereqs(source, { W81_D0_RENDER_GODOT: '1' }))
      const needs: string[] = []
      if (/AIXEL_TEST_PYTHON|\bpythonPath\b|\bprepareRefitCopy\b/.test(source)) needs.push('python')
      if (file.endsWith('.spec.ts') && /import \{[^}]*\b(?:onboarding|tallCopy)\b/.test(source)) needs.push('onboarding')
      if (/\bdali\b/.test(source)) needs.push('dali')
      if (/game-workbench/.test(source) && /\bworkbench(?:Root|App)\b/.test(source)) needs.push('gw', 'gw-app')
      return needs.filter((name) => !declared.has(name as never)).map((name) => `${file}: ${name}`)
    })
    expect(missing).toEqual([])
  })

  it('화면 시험은 준비물을 tests/e2e/prereqs로 선언한다(이름 필터로 고르지 않은 파일이 실행을 막지 않게)', () => {
    const direct = tests.filter(({ file }) => file.endsWith('.spec.ts'))
      .filter(({ source }) => /import \{[^}]*\brequirePrereqs\b[^}]*\} from '\.\.\/testPrereqs'/.test(source))
    expect(direct.map(({ file }) => file)).toEqual([])
  })

  it('준비물이 없을 때 return으로 끝내 통과로 세지 않는다(선언하고, 건너뛸 때는 skip)', () => {
    const silent = tests.filter(({ source }) => /if \(!\s*(?:python|pythonPath|gw|workbench|onboarding|dali|source)\)\s*return\b/.test(source))
    expect(silent.map(({ file }) => file)).toEqual([])
  })

  it('game-workbench 파일은 gwFile로 찾는다(시작 전 검사가 같은 목록을 본다)', () => {
    const direct = tests.filter(({ source }) => /\b(?:join|resolve)\(\s*gw\b/.test(source))
    expect(direct.map(({ file }) => file)).toEqual([])
  })

  it('game-workbench 위치는 AIXEL_GW_ROOT 하나로 읽는다(이 저장소 옆 경로를 직접 만들지 않는다)', () => {
    const direct = all.filter(({ file }) => !file.endsWith('testPrep.test.ts')).filter(({ source }) => /['"`][./]*\.\.\/game-workbench|['"]\.\.['"],\s*(?:['"]\.\.['"],\s*)*['"]game-workbench['"]|W97_WORKBENCH/.test(source))
    expect(direct.map(({ file }) => file)).toEqual([])
  })
})
