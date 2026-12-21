import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * What a check needs from outside this repository. A test file declares what it uses at its top level with
 * `requirePrereqs('python', ...)` (string literals, so a run can read the declarations before loading the file).
 * A missing one fails the run before any check starts; `AIXEL_TEST_SKIP_MISSING=<names>|all` lets the checks that
 * need it be skipped instead, with their reason.
 */
interface Prereq {
  /** Where the value comes from. */
  env: string
  /** What it is, for the message. */
  what: string
  /** Its value (a path), from the environment or the default place. */
  value: (env: NodeJS.ProcessEnv) => string | undefined
  /** Whether that value is usable. */
  ready: (value: string) => boolean
  /** How to provide it. */
  fix: string
}

const gwRoot = (env: NodeJS.ProcessEnv): string => env.AIXEL_GW_ROOT ?? resolve(process.cwd(), '..', 'game-workbench')

export const PREREQS = {
  python: {
    env: 'AIXEL_TEST_PYTHON',
    what: 'Pillow와 NumPy가 든 Python 3.10 이상',
    value: (env) => env.AIXEL_TEST_PYTHON,
    ready: () => true,
    fix: 'PATH·pyenv·Homebrew에서 찾지 못했습니다. AIXEL_TEST_PYTHON에 Python 경로를 지정하세요.'
  },
  onboarding: {
    env: 'AIXEL_W74_ONBOARDING',
    what: 'W69 온보딩 라이브러리 견본',
    value: (env) => env.AIXEL_W74_ONBOARDING ?? join(homedir(), 'agent-lab/_lead/w69/kit/온보딩'),
    ready: (path) => existsSync(join(path, 'library.json')),
    fix: 'AIXEL_W74_ONBOARDING에 견본 라이브러리 폴더를 지정하세요.'
  },
  dali: {
    env: 'AIXEL_E2E_DALI_SOURCE',
    what: '달이 시험용 라이브러리 사본',
    value: (env) => env.AIXEL_E2E_DALI_SOURCE ?? join(homedir(), 'agent-lab/_lead/w100p/b11-lib/library'),
    ready: (path) => existsSync(join(path, 'library.json')),
    fix: 'AIXEL_E2E_DALI_SOURCE에 달이 라이브러리 사본 폴더를 지정하세요.'
  },
  gw: {
    env: 'AIXEL_GW_ROOT',
    what: 'game-workbench 저장소',
    value: gwRoot,
    ready: (path) => existsSync(join(path, 'app', 'package.json')),
    fix: 'AIXEL_GW_ROOT에 game-workbench 저장소 폴더를 지정하세요(워크트리에서는 기본 위치 ../game-workbench가 없습니다).'
  },
  'gw-app': {
    env: 'AIXEL_GW_ROOT',
    what: 'game-workbench 앱 빌드',
    value: gwRoot,
    ready: (path) => existsSync(join(path, 'app', 'out', 'main', 'index.js')),
    fix: 'AIXEL_GW_ROOT의 app 폴더에서 npm run build를 실행하세요.'
  }
} satisfies Record<string, Prereq>

export type PrereqName = keyof typeof PREREQS

const isName = (name: string): name is PrereqName => Object.hasOwn(PREREQS, name)

/** The prerequisites the environment lets be skipped. */
function skippable(env: NodeJS.ProcessEnv): (name: PrereqName) => boolean {
  const names = (env.AIXEL_TEST_SKIP_MISSING ?? '').split(',').map((name) => name.trim()).filter(Boolean)
  return (name) => names.includes('all') || names.includes(name)
}

/** Each named prerequisite's value, or undefined where it is missing. */
function look(names: readonly PrereqName[], env: NodeJS.ProcessEnv): Map<PrereqName, string | undefined> {
  return new Map(names.map((name) => {
    const prereq: Prereq = PREREQS[name]
    const value = prereq.value(env)
    return [name, value && prereq.ready(value) ? value : undefined]
  }))
}

/** One message for every prerequisite that is missing and may not be skipped; undefined when there is none. */
export function missingPrereqsMessage(names: readonly PrereqName[], env: NodeJS.ProcessEnv = process.env,
  told: ReadonlySet<PrereqName> = new Set()): string | undefined {
  const allowed = skippable(env)
  const missing = [...look([...new Set(names)], env)].filter(([name, value]) => !value && !allowed(name)).map(([name]) => name)
  if (missing.length === 0) return undefined
  const lines = missing.map((name) => {
    if (told.has(name)) return `- ${name}: 없음(안내는 앞 오류)`
    const prereq: Prereq = PREREQS[name]
    return `- ${name}: ${prereq.what} 없음 (${prereq.env}=${prereq.value(env) ?? '지정 안 됨'}). ${prereq.fix}`
  })
  return ['시험 준비물이 없어 시작하지 않습니다.', ...lines,
    `준비물 없이 해당 시험을 건너뛰려면 AIXEL_TEST_SKIP_MISSING=${missing.join(',')} (또는 all)로 실행하세요.`].join('\n')
}

// Playwright loads every test file in one process before running any: say each missing prerequisite's fix once.
const told: Set<PrereqName> = ((globalThis as { aixelPrereqsTold?: Set<PrereqName> }).aixelPrereqsTold ??= new Set())

/**
 * Declares what this test file needs, at its top level. Throws when one is missing and may not be skipped; otherwise
 * gives each value, undefined for a missing one the run chose to skip (the checks using it skip with their reason).
 */
export function requirePrereqs<N extends PrereqName>(...names: N[]): Record<N, string | undefined> {
  const values = look(names, process.env)
  const message = missingPrereqsMessage(names, process.env, told)
  if (message) {
    for (const [name, value] of values) if (!value) told.add(name)
    throw new Error(message)
  }
  return Object.fromEntries(values) as Record<N, string | undefined>
}

/** The prerequisites a test file declares with requirePrereqs. */
export function declaredPrereqs(source: string): PrereqName[] {
  const names = new Set<PrereqName>()
  for (const [, args] of source.matchAll(/\brequirePrereqs\(([^)]*)\)/g)) {
    for (const [, name] of args.matchAll(/['"]([\w-]+)['"]/g)) {
      if (!isName(name)) throw new Error(`알 수 없는 시험 준비물: ${name}`)
      names.add(name)
    }
  }
  return [...names]
}

/** Before a run starts: one message for everything the chosen test files need and do not have. */
export function checkPrereqsOf(files: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const names = files.flatMap((file) => declaredPrereqs(readFileSync(file, 'utf8')))
  const message = missingPrereqsMessage(names, env)
  if (message) throw new Error(message)
}
