import { EXPORT_MARKS_RECOVERY_FAILED } from '../shared/exportPreview'
import { ERROR_CODES, type ErrorAction, type ErrorCode } from '../shared/errors'

export const TOOL_ERROR_CODES: ReadonlySet<ErrorCode> = new Set(['tool-missing', 'tool-permission', 'login-required', 'account-unavailable'])

const causes: Record<ErrorCode, [string, string, ErrorAction['kind']?]> = {
  unknown: ['원인을 확인하지 못했습니다', '원문과 작업 확인'],
  'grid-mixed': ['견본의 칸 경계를 읽지 못했습니다', '다른 디자인 시안 고르기'],
  'grid-size': ['견본의 칸 크기를 맞추지 못했습니다', '그림 칸 크기나 디자인 시안 확인'],
  'frame-mismatch': ['견본이 참조 틀과 어긋났습니다', '참조 틀과 디자인 시안 확인'],
  'face-empty': ['견본 면에 빈 칸이 있습니다', '빈 면을 채우거나 다른 시안 고르기'],
  'variants-short': ['필요한 변형 수를 채우지 못했습니다', '시안이나 요청 다시 확인'],
  'tool-missing': ['실행 파일을 찾을 수 없습니다', '실행기 설정 열기', 'tool-settings'],
  'tool-permission': ['파일을 실행할 수 없습니다', '실행 경로와 권한 확인', 'tool-settings'],
  'login-required': ['선택한 계정에 로그인해 주세요', '로그인 도움말 열기', 'login'],
  'account-unavailable': ['선택한 계정을 열 수 없습니다', '실행기 계정 확인', 'tool-settings'],
  'python-runtime': ['Python 실행 환경을 확인할 수 없습니다', 'Python 설정에서 다시 검사', 'python-settings'],
  'python-modules': ['필요한 Python 모듈을 불러오지 못했습니다', 'Python 설정에서 다시 검사', 'python-settings'],
  timeout: ['이 작업의 대기 시간이 지났습니다', '실패한 작업 다시 열기'],
  'run-lost': ['앱이 닫혀 실행 완료를 확인하지 못했습니다', '작업본과 결과 확인'],
  'result-missing': ['사용할 결과를 받지 못했습니다', '실행 입력 확인'],
  'pose-refused': ['자세 검토에서 동작이 거절됐습니다', '자세와 검토 내용 열기'],
  'no-owner': ['어느 부위에도 속하지 않는 칸이 있습니다', '부위 안내에서 칸 고치기'],
  'empty-group': ['빈 부위가 있습니다', '부위 안내에서 그룹 고치기'],
  'version-changed': ['보고 있던 판이 바뀌었습니다', '다시 불러와 판 확인'],
  'disk-full': ['저장 공간이 부족합니다', '저장 공간 확인'],
  'write-denied': ['폴더에 쓸 수 없습니다', '폴더 권한 확인'],
  'read-failed': ['파일을 읽을 수 없습니다', '문제가 난 파일이나 판 확인'],
  'send-publish': ['묶음을 게시하지 못했습니다', '보내기 상태 열기', 'send-status'],
  'send-state': ['게시 상태를 확인할 수 없습니다', '항목별 게시 상태 확인', 'send-status'],
  'send-check': ['보낼 그림이 검사를 통과하지 못했습니다', '문제가 난 판 열기'],
  'ipc-rejected': ['앱이 요청을 끝내지 못했습니다', '작업 다시 열기']
}

export function causeWords(code: ErrorCode, canOpen: boolean, canRetry: boolean): { label: string; action: ErrorAction } {
  const [label, next, kind] = causes[code]
  if (kind) return { label, action: { kind, label: next } }
  if (canRetry && (code === 'timeout' || code === 'unknown' || code === 'result-missing' || (!canOpen && code !== 'pose-refused'))) {
    return { label, action: { kind: 'retry-run', label: '다시 실행' } }
  }
  return { label, action: { kind: canOpen ? 'open-place' : 'none', label: next } }
}

export function knownErrorCode(value: unknown): ErrorCode | undefined {
  return ERROR_CODES.find((code) => code === value)
}

export function legacyErrorCode(raw: string, tool?: string): ErrorCode {
  if (/견본의 칸 안에 색이 섞여 격자를 읽지 못했습니다|변형 견본을 4×4칸에 맞춰 읽지 못했습니다|픽셀 칸이 또렷하지 않습니다/.test(raw)) return 'grid-mixed'
  if (/섬이나 견본이 참조 틀과 어긋났습니다|견본 영역의 가로세로 비율이 참조와 다릅니다|참조 틀 밖에 칠한 칸이|변형 견본이 4×4칸 밖으로/.test(raw)) return 'frame-mismatch'
  if (/견본 면에 빈 칸이 (\d+개 )?있|원본 견본의 면 안에 빈 곳|가장자리가 한 칸 넘게 비었습니다/.test(raw)) return 'face-empty'
  if (/견본 영역이 필요한 칸 수보다 작습니다|견본의 칸 수가 참조와 다릅니다/.test(raw)) return 'grid-size'
  if (/요청한 변형 수를 채우지 못해/.test(raw)) return 'variants-short'
  if (/앱이 꺼져 실행이 끝난 것을 확인하지 못했습니다/.test(raw)) return 'run-lost'
  if (/ModuleNotFoundError: No module named ['"](?:PIL|numpy)|(?:Pillow|NumPy).*불러오지 못/.test(raw)) return 'python-modules'
  if (/격자 탐색이 .*시간|그림.*시간 안에 .*못했습니다|ETIMEDOUT/.test(raw)) return 'timeout'
  if (tool && /(?:^|\D)401(?:\D|$)|\b(?:unauthorized|not logged in|login required|please (?:log|sign) in)\b|로그인이 필요/i.test(raw)) return 'login-required'
  if (tool && /spawn .*ENOENT|실행 파일을 찾지 못/.test(raw)) return 'tool-missing'
  if (tool && /spawn .*EACCES|실행 파일 대신 폴더/.test(raw)) return 'tool-permission'
  if (/그림을 만들지 않고 끝났습니다|값 후보를 만들지 않고 끝났습니다|끝 보고 없이 끝났습니다|시안을 만들지 않고 끝났습니다/.test(raw)) return 'result-missing'
  if (/EXPORT_PLAN_CHANGED|다른 곳에서 작업본이 바뀌|보고 있던 판이 바뀌/.test(raw)) return 'version-changed'
  return 'unknown'
}

export function rawError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const parts = [error.message]
  let cause: unknown = error.cause
  for (let depth = 0; cause instanceof Error && depth < 3; depth++) {
    if (!parts.includes(cause.message)) parts.push(cause.message)
    cause = cause.cause
  }
  return parts.join('\n')
}

export class CodedError extends Error {
  constructor(message: string, readonly errorCode: ErrorCode, options?: ErrorOptions) {
    super(message, options)
  }
}

export function errorCodeFor(error: unknown, fallback: ErrorCode, tool?: string): ErrorCode {
  const raw = rawError(error)
  const chain: Error[] = []
  for (let cause = error; cause instanceof Error && chain.length < 4; cause = cause.cause) chain.push(cause)
  const typed = chain.find((cause) => cause instanceof CodedError)
  if (typed instanceof CodedError) return typed.errorCode
  const errno = chain.find((cause) => 'code' in cause && typeof cause.code === 'string')
  const code = errno && 'code' in errno ? errno.code : raw.match(/\b(ENOSPC|EACCES|EPERM|ETIMEDOUT|ENOENT)\b/)?.[1]
  if (raw.includes(EXPORT_MARKS_RECOVERY_FAILED)) return 'send-state'
  if (code === 'ENOSPC') return 'disk-full'
  if (code === 'EACCES' || code === 'EPERM') {
    if (fallback === 'read-failed') return fallback
    return fallback === 'tool-missing' ? 'tool-permission' : 'write-denied'
  }
  if (code === 'ETIMEDOUT') return 'timeout'
  if (code === 'ENOENT' && fallback === 'tool-missing') return fallback
  const known = legacyErrorCode(raw, tool)
  return known === 'unknown' ? fallback : known
}

export function redactError(raw: string): string {
  return raw
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/=-]+/gi, '***')
    .replace(/(["'](?:set-cookie|cookie)["'][ \t]*:[ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/gi,
      (_match, header: string) => header + (_match[header.length] === '"' ? '"***"' : "'***'"))
    .replace(/(\b(?:set-cookie|cookie)[ \t]*:[ \t]*)[^\r\n]*/gi, '$1***')
    .replace(/((?:(?:[\w.-]*[_-])?(?:api[-_ ]?key|token|password|secret)(?:[_-][\w.-]+)?|[\w.-]*token|authorization|비밀번호|인증[ _-]?키)["']?[ \t]*[:=][ \t]*|cookie["']?[ \t]*=[ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;}]+)/giu, '$1***')
    .replace(/(--(?:api[-_]?key|[\w.-]*token|password|secret)\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '$1***')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1***@')
    .replace(/\b(?:sk-(?:ant-)?[\w-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '***')
    .slice(0, 2400)
}
