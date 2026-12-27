/** W185: 「앞면만」과 「기존 조각」 벽을 조각 틀의 1배 격자에 바로 그리고, 05 마무리와 같은 검사로 받습니다. */
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isFrontWall, wallSlots } from '../../shared/tileKinds'
import { usedColors } from '../kinds/firstDraw'
import { sha256 } from '../hash'
import { runTilePython, tilePySpec } from '../kinds/tileRun'
import { pieceWallGuide, pieceWallNames } from '../kinds/tileReferences'
import { decodePng, encodePng } from '../png'
import { drawsWithCode, lookCommand } from './drawCode'
import type { PreparedStageRun } from './runs'
import { commandText } from './tilePackRun'
import type { PieceWall } from './wallGrid'

export async function preparePieceWall(prepared: PreparedStageRun, folder: string, wall: PieceWall, request: string, context: string[]) {
  const { design, resourceRoot, pythonPath, worker } = prepared
  if (!design || !pythonPath) throw new Error('벽 조각을 그릴 Python을 설정해 주세요.')
  if (!drawsWithCode(worker)) throw new Error('벽 조각은 Codex 또는 Claude로 그려 주세요.')
  const { width, height, boxes } = wallSlots(wall)
  const { palette, maxColors } = prepared.spec.defaults
  const names = pieceWallNames(wall)
  await writeFile(join(folder, 'mask.png'), encodePng(pieceWallGuide(wall)))
  await writeFile(join(folder, 'wall-pieces.json'), JSON.stringify({
    width, height, count: design.count, palette: palette ?? null, maxColors, wall: tilePySpec({ kind: 'wall', wall }, []).wall,
    pieces: boxes.map(([x, y], index) => ({ name: names[index], x, y }))
  }, null, 2))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'wall_look', worker)
  const faces = isFrontWall(wall)
    ? 'The light gray of the mask is the top of the wall and the dark gray is its front face. Pieces without dark gray show only the top. Every pair of neighbouring pieces in a room must continue: the top meets the top on all four sides, and front faces continue left to right. The game mirrors left pieces to make right pieces.'
    : 'Each piece is a quarter-view block: the light gray diamond is the top, the middle gray is the left face and the dark gray is the right face. Neighbouring blocks touch along the half diamond edges, so give the tops one even surface and keep every course line of a face at the same height in all pieces.'
  const prompt = `Draw a wall set piece by piece for a ${isFrontWall(wall) ? 'top-down' : 'quarter-view'} game: ${request}

Read wall-pieces.json and mask.png. Draw directly on the ${width}×${height} grid in draw.py with Pillow pixel, line and polygon operations, using ${palette?.length ? 'only the listed palette colors' : `at most ${maxColors} colors`}. Use no image generation, resizing, antialiasing or semitransparency. Save out/candidate-1.png through out/candidate-${design.count}.png, each a full ${width}×${height} sheet with every piece at its place in wall-pieces.json.
Every pixel that is opaque in mask.png must be opaque and every other pixel fully transparent. The grays of the mask only name the faces: do not copy them.
${faces}
${prepared.spec.defaults.scene ? 'Follow the requested light direction.' : 'Light comes from the upper left.'} Use one color family, at least three shades on each face, thin dark joints and a slightly brighter rim where the top meets a face. Draw one shared texture for each kind of face and copy it into the pieces so that edges match, then vary a few interior stones. Keep accents small, rare and away from the edges.
Run ${commandText(command)}. Read view/problems.txt, inspect view/parts-1.png and view/room-1.png, fix every listed problem and any visible join, and run the same command again.
${context.join('\n')}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return { count: design.count, prompt, command, direct: true as const, followUp: async () => {
    const issues = await pieceWallRunIssues(prepared, folder, wall)
    return issues.length ? `Correct the following, then run ${commandText(command)} again:\n${issues.join('\n')}` : null
  } }
}

/** The palette of a sheet drawn on the piece frame, and what 05 would refuse in it: outline, colors and joins. */
async function inspectPieceWall(prepared: PreparedStageRun, bytes: Buffer, wall: PieceWall): Promise<{ palette: string[]; issues: string[] }> {
  const image = decodePng(bytes)
  const { palette: fixed, maxColors } = prepared.spec.defaults
  const palette = fixed?.length ? fixed.map((color) => color.toLowerCase()) : usedColors(image)
  const { width, height } = wallSlots(wall)
  if (image.width !== width || image.height !== height) return { palette, issues: [`${width}×${height}px PNG가 필요합니다. 지금은 ${image.width}×${image.height}px입니다.`] }
  if (palette.length > (fixed?.length ? 64 : maxColors)) return { palette, issues: [`최대 ${maxColors}색까지 쓸 수 있습니다. 지금은 ${palette.length}색입니다.`] }
  const work = await mkdtemp(join(tmpdir(), 'aixel-pieces-'))
  try {
    const { checks } = await runTilePython(work, { mode: 'wall', sourceHash: sha256(bytes), spec: tilePySpec({ kind: 'wall', wall }, palette), args: {} },
      { 'picture.png': bytes }, { resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath })
    return { palette, issues: checks.filter(({ ok }) => !ok).map(({ label, text }) => `${label} · ${text}`) }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function pieceWallRunIssues(prepared: PreparedStageRun, folder: string, wall: PieceWall): Promise<string[]> {
  const issues: string[] = []
  for (let n = 1; n <= (prepared.design?.count ?? 0); n++) {
    const file = join(folder, 'out', `candidate-${n}.png`)
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile() || info.size > 1_000_000) {
      issues.push(`시안 ${n} · 결과 PNG를 읽을 수 없습니다.`)
      continue
    }
    const found = await inspectPieceWall(prepared, await readFile(file), wall).catch((error: Error) => ({ issues: [error.message] }))
    issues.push(...found.issues.map((issue) => `시안 ${n} · ${issue}`))
  }
  return issues
}

export async function verifyPieceWalls(prepared: PreparedStageRun, folder: string, wall: PieceWall): Promise<void> {
  const issues = await pieceWallRunIssues(prepared, folder, wall)
  if (issues.length) throw new Error(issues.join('\n'))
}

/** 02 takes the sheet as it is; returns its palette. */
export async function verifyPieceWall(prepared: PreparedStageRun, bytes: Buffer, wall: PieceWall): Promise<string[]> {
  const { palette, issues } = await inspectPieceWall(prepared, bytes, wall)
  if (issues.length) throw new Error(issues.join('\n'))
  return palette
}
