import { isPictureRigIssue, type MotionView } from '../../shared/motions'

type RedoFindings = Pick<MotionView, 'frames' | 'rigFailures' | 'drawnBlocks' | 'review' | 'model'>

// Keep room for a crop, a size or ground finding, and a picture review on the same cut.
const PICTURE_LINES_PER_CUT = 3
const BETWEEN_CUT_RULES = new Set(['continuity', 'swap', 'jitter', 'shimmer'])
const CUT_PREFIX = /^(?:컷 (\d+)\s*[:·]?\s*|(\d+)번(?: 컷)?\s*[:·]\s*)/
const GEOMETRY = /잘[림리렸]|캔버스 밖|시트에서 .*가장자리|크기|너비|폭|키가 계획보다|몸집|바닥/
const EMPTY_CUT = '그림 없음, 자세 그림에 맞춰 그리게'

function instruction(finding: string): string {
  const text = finding.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
  if (/그림이 비어 있|^그림 없음$/.test(text)) return EMPTY_CUT
  const clipped = /^(\d+칸)이 캔버스 밖으로 잘립니다$/.exec(text)
  if (clipped) return `${clipped[1]} 잘림, 캔버스 안에 들어오게`
  if (/잘[림리렸]|캔버스 밖/.test(text)) return `${text}, 그림이 캔버스 안에 들어오게`
  if (/시트에서 .*가장자리/.test(text)) return `${text}, 원본 시트 칸 가장자리에 투명 여백을 두게`
  if (/바닥|^디딘 .*계획보다/.test(text)) return `${text}, 디딘 곳을 자세 그림의 바닥선에 맞게`
  if (/(?:너비|폭|크기).*다른 컷/.test(text)) return `${text}, 몸의 크기를 다른 컷과 맞게`
  if (/너비|폭|크기|키가 계획보다|몸집/.test(text)) return `${text}, 몸의 크기를 자세 그림에 맞게`
  if (/같은 자세인데 그림이/.test(text)) return `${text}, 같은 자세의 컷과 그림을 맞추게`
  if (/그림이 .*그림과 같/.test(text)) return `${text}, 이 컷의 자세에 맞춰 따로 그리게`
  if (/^자세 그림 레이어가 켜져/.test(text)) return `${text}, 자세 그림을 결과에서 숨기게`
  return `${text}, 지적한 부분을 자세와 기준 그림에 맞게 수정하게`
}

export function motionRedoReason(motion: RedoFindings, frameIds: readonly string[], fitWarnings: readonly string[] = []): string {
  const picked = new Set(frameIds)
  const blocks = new Map<number, Set<string>>()
  const pictures = new Map<number, Set<string>>()
  const add = (number: number, text: string, block: boolean): void => {
    if (!text.trim()) return
    const rows = block ? blocks : pictures
    const findings = rows.get(number) ?? new Set<string>()
    findings.add(instruction(text))
    rows.set(number, findings)
  }
  const located = (text: string, frameId?: string): { number: number; detail: string } => {
    const prefix = CUT_PREFIX.exec(text)
    const byId = frameId ? motion.frames.findIndex(({ id }) => id === frameId) + 1 : 0
    const cut = prefix ?? text.match(/컷\s+(\d+)|\b(\d+)번 컷/)
    return { number: byId || Number(cut?.[1] ?? cut?.[2] ?? 0), detail: prefix ? text.slice(prefix[0].length) : text }
  }

  for (const text of [...(motion.drawnBlocks ?? []), ...(motion.model?.blocks ?? [])]) {
    // Each empty cut gets its own row, below.
    if (text.startsWith('아직 안 그린 컷 ')) continue
    const { number, detail } = located(text)
    add(number, detail, true)
  }
  for (const issue of motion.rigFailures ?? []) {
    if (issue.notice) continue
    const { number, detail } = located(issue.text, issue.cell?.frameId ?? issue.frameId)
    add(number, detail, true)
  }
  motion.frames.forEach(({ drawn }, index) => {
    const number = index + 1
    if (drawn?.state === 'missing' || motion.review?.measurements[index]?.top === null) add(number, '그림 없음', true)
  })
  const pictureNotices = (motion.rigFailures ?? []).filter((issue) =>
    issue.notice && (isPictureRigIssue(issue) || (issue.check === undefined && issue.rule === 'gaps')) &&
    !BETWEEN_CUT_RULES.has(issue.rule ?? ''))
    .map((issue) => located(issue.text, issue.cell?.frameId ?? issue.frameId))
  for (const warning of fitWarnings) {
    const { number, detail } = located(warning)
    for (const text of detail.split(' · ')) pictureNotices.push({ number, detail: text })
  }
  const addPictureNotice = ({ number, detail }: (typeof pictureNotices)[number]): void => {
    if (number > 0) add(number, detail, false)
  }
  // Give concrete crop and size findings first claim on the available lines.
  pictureNotices.filter(({ detail }) => GEOMETRY.test(detail)).forEach(addPictureNotice)
  // Older reports have prose only, without the issue kinds needed here.
  for (const { kind, frame, part, note } of motion.review?.issues ?? []) {
    if (kind === 'rhythm' || kind === 'transition') continue
    add(frame, `${part} · ${note}`, false)
  }
  pictureNotices.filter(({ detail }) => !GEOMETRY.test(detail)).forEach(addPictureNotice)

  const lines = motion.frames.flatMap(({ id }, index) => {
    if (!picked.has(id)) return []
    const number = index + 1
    const required = blocks.get(number) ?? new Set<string>()
    const optional = [...(pictures.get(number) ?? [])].filter((line) => !required.has(line)).slice(0, PICTURE_LINES_PER_CUT)
    return [...required, ...optional].map((line) => `컷 ${number}: ${line}`)
  })
  if (frameIds.length) lines.push(...[...(blocks.get(0) ?? [])].map((line) => `전체: ${line}`))
  return lines.join('\n')
}

type FrameIds = readonly { id: string }[]
type Draft = { text: string; cutIds: Map<number, string> }
const motionRedoDrafts = new Map<string, Draft>()

export const motionRedoDraftKey = (root: string, assetId: string, stageId: string | null, frameIds: readonly string[],
  region?: { layerId: string; first: { x: number; y: number }; last: { x: number; y: number } }): string =>
  JSON.stringify([root, assetId, stageId, [...frameIds].sort(), region && [region.layerId, region.first.x, region.first.y, region.last.x, region.last.y]])

export function saveMotionRedoDraft(key: string, text: string, frames: FrameIds, frameIds: readonly string[]): void {
  const cutIds = new Map<number, string>()
  frames.forEach(({ id }, index) => { if (frameIds.includes(id)) cutIds.set(index + 1, id) })
  motionRedoDrafts.set(key, { text, cutIds })
}

export function readMotionRedoDraft(key: string, frames: FrameIds): string | undefined {
  const draft = motionRedoDrafts.get(key)
  return draft?.text.replace(/^컷 (\d+)([ \t]*:)/gm, (label: string, number: string, colon: string) => {
    const id = draft.cutIds.get(Number(number))
    const currentNumber = frames.findIndex((frame) => frame.id === id) + 1
    return currentNumber ? `컷 ${currentNumber}${colon}` : label
  })
}

export function clearMotionRedoDraft(key: string): void {
  motionRedoDrafts.delete(key)
}
