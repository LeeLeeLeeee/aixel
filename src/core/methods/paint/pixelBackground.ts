/**
 * W175: a background as pixels. The 시안 is only looked at: the AI paints the picture cell by cell on the canvas the game
 * shows at 1×. Kept as the same 2D picture as any other background.
 */
import { copyFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exists } from '../../fsx'
import type { MethodRunContext } from '../../method'
import { blankImage, type Rgba } from '../../png'
import { readCandidates } from '../../stages/state'
import { prepareStills, readStills, stillZoom, type StillJob } from '../../stages/stillDraw'
import type { PaintRunScope } from './runScope'
import { cameraWords, readPaintRequest } from './settings'

type Scope = Extract<PaintRunScope, { kind: 'paint-design' }>
type Direct = MethodRunContext & { pythonPath?: string }

/** The ends of a background meet when it repeats: they may differ about as much as two columns inside the picture do. */
const SEAM_SPARE = 0.1

export function seamProblem(image: Rgba, precise = true): string[] {
  const { width, height } = image
  const differ = (a: number, b: number): number => {
    let rows = 0, delta = 0
    const d = image.data
    for (let y = 0; y < height; y++) {
      const i = (y * width + a) * 4, j = (y * width + b) * 4
      if (!d[i + 3] && !d[j + 3]) continue
      rows++
      const difference = Math.max(Math.abs(d[i] - d[j]), Math.abs(d[i + 1] - d[j + 1]),
        Math.abs(d[i + 2] - d[j + 2]), Math.abs(d[i + 3] - d[j + 3]))
      delta += precise ? Number(difference > 0) : difference / 255
    }
    return rows ? delta / rows : 0
  }
  const inside = Array.from({ length: width - 1 }, (_, x) => differ(x, x + 1)).sort((a, b) => a - b)
  const most = inside[Math.floor(inside.length * 0.95)] ?? 0
  const seam = differ(width - 1, 0)
  return seam > most + SEAM_SPARE ? [`왼쪽 끝과 오른쪽 끝이 이어지지 않음(${precise ? '다른 칸' : '평균 색 차이'} ${Math.round(seam * 100)}%, 그림 안의 이웃한 줄은 ${Math.round(most * 100)}% 이하)`] : []
}

async function backgroundJob(ctx: Direct, design?: Uint8Array) {
  const { settings, profile, request } = await readPaintRequest(ctx.stage!.asset)
  if (settings.kind !== 'background') throw new Error('배경 설정을 읽을 수 없습니다.')
  const { width, height } = settings.background.size
  const base = blankImage(width, height)
  const job: StillJob = {
    base, design, palette: profile?.palette ?? null, zoom: stillZoom(base), repeat: true,
    stills: [{ id: 'background', name: '배경', floats: true, limit: { left: 0, top: 0, right: width - 1, bottom: height - 1 }, check: (image) => seamProblem(image) }]
  }
  return { job, profile, request }
}

export async function drawBackground(ctx: Direct, scope: Scope) {
  const { asset } = ctx.stage!
  const picked = (await readCandidates(asset)).find(({ id }) => id === scope.fromCandidate)
  if (!picked) throw new Error('도트로 그릴 시안을 찾을 수 없습니다.')
  const { job, profile, request } = await backgroundJob(ctx, await asset.blobs.get({ hash: picked.blob, ext: 'png' }))
  // A picture drawn here before is mended from the code that drew it.
  const code = picked.pixel === 'drawn' && picked.runId
    ? join(asset.dir, 'runs', picked.runId, 'work', 'draw.py') : null
  const again = !!code && await exists(code)
  if (again) await copyFile(code, join(ctx.directory, 'before.py'))
  return prepareStills(ctx.directory, job, { ...ctx, worker: ctx.run.worker }, {
    words: '배경 그림', rules: ['배경'],
    request: [`그릴 것 · 배경 「${asset.meta.name}」`, request, profile && `게임 시점은 ${cameraWords(profile)}입니다.`, scope.reason && `이번에 고칠 것\n${scope.reason}`].filter(Boolean).join('\n\n'),
    compare: '시안과 다른 장면과 빛, 한 색으로 칠해져 종이를 오려 붙인 듯한 가까운 것, 맞닿은 겹과 색이 같아 묻히는 모양, 가까운 것보다 눈에 띄는 먼 것, 주인공이 지나는 자리의 잔무늬, 양 끝이 끊기는 곳, 되풀이해 찍은 티가 나는 모양, 뜻 없는 한 칸',
    given: again ? ['before.py: 앞 그림(design.png)을 그린 코드입니다. 이것을 draw.py로 옮겨 고칠 것만 고칩니다. 고치라고 하지 않은 곳은 그대로 둡니다.'] : []
  })
}

/** Leaves the drawn picture where a design run's candidate is read from. */
export async function readBackground(ctx: Direct): Promise<string[]> {
  const warnings: string[] = []
  const { job } = await backgroundJob(ctx)
  const [png] = await readStills(ctx.directory, job, ctx, (text) => warnings.push(text))
  await writeFile(join(ctx.directory, 'out', 'candidate-1.png'), png)
  return warnings
}
