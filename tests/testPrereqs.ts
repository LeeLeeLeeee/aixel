import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * What a check needs from outside this repository. A test file declares what it uses at its top level with
 * `requirePrereqs('python', ...)`, or `requirePrereqsWhen('<FLAG>', ...)` for a check run by hand only when that
 * variable is set (string literals, so a run can read the declarations before loading the file). A missing one fails
 * the run before any check starts; `AIXEL_TEST_SKIP_MISSING=<names>|all` skips that file's checks instead, saying why.
 */
interface Prereq {
  /** Where the value comes from. */
  env: string
  /** What it is, for the message. */
  what: string
  /** Its value (an absolute path, or a command), from the environment or the default place. */
  value: (env: NodeJS.ProcessEnv) => string | undefined
  /** Whether that value is usable. */
  ready: (value: string) => boolean
  /** How to provide it. */
  fix: string
}

/** The game-workbench files checks read. A checkout is ready only when it has all of them (see gwFile). */
export const GW_FILES = [
  'app/src/main/assets/aixelImport.ts',
  'app/src/main/aixel/library.ts',
  'app/src/main/assets/aixelIdentity.ts',
  'app/src/shared/weapon.ts',
  'app/src/shared/maker/roomGround.ts',
  'examples/sprite-lab/project.godot',
  'godot/addons/workbench_play',
  'examples/sprite-lab/art/make/draft_cave_tiles/tileset-ref.png'
] as const

/** A path given in the environment, resolved once against where the run started (tests import from elsewhere). */
const path = (value: string | undefined, fallback: string): string => resolve(value ?? fallback)
const gwRoot = (env: NodeJS.ProcessEnv): string => path(env.AIXEL_GW_ROOT, join(process.cwd(), '..', 'game-workbench'))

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
    value: (env) => path(env.AIXEL_W74_ONBOARDING, join(homedir(), 'agent-lab/_lead/w233/tol-kit/온보딩')),
    ready: (root) => existsSync(join(root, 'library.json')),
    fix: 'AIXEL_W74_ONBOARDING에 견본 라이브러리 폴더를 지정하세요.'
  },
  dali: {
    env: 'AIXEL_E2E_DALI_SOURCE',
    what: '달이 시험용 라이브러리 사본',
    value: (env) => path(env.AIXEL_E2E_DALI_SOURCE, join(homedir(), 'agent-lab/_lead/w100p/b11-lib/library')),
    ready: (root) => existsSync(join(root, 'library.json')),
    fix: 'AIXEL_E2E_DALI_SOURCE에 달이 라이브러리 사본 폴더를 지정하세요.'
  },
  gw: {
    env: 'AIXEL_GW_ROOT',
    what: '시험이 읽는 파일이 모두 있는 game-workbench 저장소',
    value: gwRoot,
    ready: (root) => GW_FILES.every((file) => existsSync(join(root, file))),
    fix: `AIXEL_GW_ROOT에 game-workbench 저장소 폴더를 지정하세요(워크트리에서는 기본 위치 ../game-workbench가 없습니다). 필요한 파일: ${GW_FILES.join(', ')}.`
  },
  'gw-app': {
    env: 'AIXEL_GW_ROOT',
    what: 'game-workbench 앱 빌드',
    value: gwRoot,
    ready: (root) => existsSync(join(root, 'app', 'out', 'main', 'index.js')),
    fix: 'AIXEL_GW_ROOT의 app 폴더에서 npm run build를 실행하세요.'
  }
} satisfies Record<string, Prereq>

export type PrereqName = keyof typeof PREREQS
type GwFile = (typeof GW_FILES)[number]

const isName = (name: string): name is PrereqName => Object.hasOwn(PREREQS, name)

/** A game-workbench file a check reads; listing it in GW_FILES makes the run check it before starting. */
export const gwFile = (root: string, file: GwFile): string => join(root, file)

/** The prerequisites the environment lets be skipped. */
function skippable(env: NodeJS.ProcessEnv): (name: PrereqName) => boolean {
  const names = (env.AIXEL_TEST_SKIP_MISSING ?? '').split(',').map((name) => name.trim()).filter(Boolean)
  return (name) => names.includes('all') || names.includes(name)
}

interface PrereqState<N extends PrereqName> {
  /** Each value, undefined where it is missing. */
  values: Record<N, string | undefined>
  /** What is missing and may be skipped. */
  skipped: N[]
  /** The message for what is missing and may not be skipped, if anything. */
  blocking: string | undefined
}

/** Where the named prerequisites stand in this environment. */
export function prereqState<N extends PrereqName>(names: readonly N[], env: NodeJS.ProcessEnv = process.env,
  told: ReadonlySet<PrereqName> = new Set()): PrereqState<N> {
  const unique = [...new Set(names)]
  const values = Object.fromEntries(unique.map((name) => {
    const prereq: Prereq = PREREQS[name]
    const value = prereq.value(env)
    return [name, value && prereq.ready(value) ? value : undefined]
  })) as Record<N, string | undefined>
  const allowed = skippable(env)
  const missing = unique.filter((name) => !values[name])
  const blocked = missing.filter((name) => !allowed(name))
  const lines = blocked.map((name) => {
    if (told.has(name)) return `- ${name}: 없음(안내는 앞 오류)`
    const prereq: Prereq = PREREQS[name]
    if (name === 'python' && env.AIXEL_TEST_INVALID_PYTHON) {
      return `- python: ${prereq.what} 없음 (AIXEL_TEST_PYTHON=${env.AIXEL_TEST_INVALID_PYTHON}). 지정한 경로와 설치된 패키지를 확인하세요.`
    }
    return `- ${name}: ${prereq.what} 없음 (${prereq.env}=${prereq.value(env) ?? '지정 안 됨'}). ${prereq.fix}`
  })
  const blocking = blocked.length === 0 ? undefined : ['시험 준비물이 없어 시작하지 않습니다.', ...lines,
    `준비물 없이 해당 시험을 건너뛰려면 AIXEL_TEST_SKIP_MISSING=${blocked.join(',')} (또는 all)로 실행하세요.`].join('\n')
  return { values, skipped: missing.filter(allowed), blocking }
}

/** One message for every prerequisite that is missing and may not be skipped; undefined when there is none. */
export const missingPrereqsMessage = (names: readonly PrereqName[], env: NodeJS.ProcessEnv = process.env,
  told: ReadonlySet<PrereqName> = new Set()): string | undefined => prereqState(names, env, told).blocking

/** Why a file's checks are skipped when the run allows its missing prerequisites. */
export const skipReason = (names: readonly string[]): string =>
  `시험 준비물 없음(${names.join(', ')}), AIXEL_TEST_SKIP_MISSING으로 건너뜀`

/**
 * Declares what this test file needs, at its top level (Vitest; screen checks use tests/e2e/prereqs). Throws when
 * one is missing and may not be skipped; otherwise gives each value, undefined for a missing one the run skips.
 */
export function requirePrereqs<N extends PrereqName>(...names: N[]): Record<N, string | undefined> {
  const state = prereqState(names)
  if (state.blocking) throw new Error(state.blocking)
  return state.values
}

/** Like requirePrereqs, for a check run by hand: needs nothing unless the variable that turns it on is set. */
export function requirePrereqsWhen<N extends PrereqName>(flag: string, ...names: N[]): Record<N, string | undefined> {
  if (process.env[flag]) return requirePrereqs(...names)
  return Object.fromEntries(names.map((name) => [name, undefined])) as Record<N, string | undefined>
}

/** The prerequisites a test file declares, given the environment (requirePrereqsWhen counts only when switched on). */
export function declaredPrereqs(source: string, env: NodeJS.ProcessEnv = process.env): PrereqName[] {
  const names = new Set<PrereqName>()
  for (const [, when, args] of source.matchAll(/\brequirePrereqs(When)?\(([^)]*)\)/g)) {
    const literals = [...args.matchAll(/['"]([\w-]+)['"]/g)].map(([, name]) => name)
    const [flag, ...rest] = when ? literals : [undefined, ...literals]
    if (flag && !env[flag]) continue
    for (const name of rest) {
      if (!name || !isName(name)) throw new Error(`알 수 없는 시험 준비물: ${name}`)
      names.add(name)
    }
  }
  return [...names]
}

/** What the chosen test files need, read from their declarations. */
export const prereqsOf = (files: readonly string[], env: NodeJS.ProcessEnv = process.env): PrereqName[] =>
  [...new Set(files.flatMap((file) => declaredPrereqs(readFileSync(file, 'utf8'), env)))]

/** Before a run starts: one message for everything the chosen test files need and do not have. */
export function checkPrereqsOf(files: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const message = missingPrereqsMessage(prereqsOf(files, env), env)
  if (message) throw new Error(message)
}
