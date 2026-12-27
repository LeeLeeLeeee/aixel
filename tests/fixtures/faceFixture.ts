import type { FaceValues } from '../../src/shared/face'
import { eyeShape, faceCurve, fillShape } from '../../src/shared/faceShape'
import { blankImage, setPixel, type Rgba } from '../../src/core/png'

/** A fox's face, 140 cells wide. */
export const FOX: FaceValues = {
  eyes: [
    { upper: [[40, 60], [50, 52], [60, 60]], lower: [[40, 60], [50, 66], [60, 60]], iris: [50, 59, 6, 6], brow: [[38, 44], [50, 40], [60, 44]] },
    { upper: [[80, 60], [90, 52], [100, 60]], lower: [[80, 60], [90, 66], [100, 60]], iris: [90, 59, 6, 6], brow: [[80, 44], [90, 40], [102, 44]] }
  ],
  nose: [70, 72], chin: [70, 100], mouth: [[[60, 82], [70, 84], [80, 82]]], cheeks: [[46, 76, 6, 3], [94, 76, 6, 3]], blush: 1, axis: [[50, 59], [90, 59]],
  teeth: [], tongue: [], drops: [], wrinkle: [], jaw: [[[34, 60], [38, 82], [70, 100]], [[106, 60], [102, 82], [70, 100]]], puff: [0, 0], notes: {},
  ears: [[[34, 40], [20, 26], [14, 12], [36, 20], [50, 30]], [[90, 30], [104, 20], [126, 12], [120, 26], [106, 40]]], head: [0, 0, 0], neck: [[0, 108], [70, 106], [139, 108]], shoulder: 0
}

export function drawFox(): Rgba {
  const size = { width: 140, height: 140 }, image = blankImage(size.width, size.height)
  const shape = (outline: Parameters<typeof fillShape>[2], color: string): void => {
    const area = new Uint8Array(size.width * size.height)
    fillShape(area, size, outline)
    area.forEach((on, i) => { if (on) setPixel(image, i % size.width, Math.floor(i / size.width), color) })
  }
  const oval = (x: number, y: number, rx: number, ry: number) => Array.from({ length: 40 }, (_, i): [number, number] => [x + rx * Math.cos(i * Math.PI / 20), y + ry * Math.sin(i * Math.PI / 20)])
  shape([[30, 139], [40, 104], [100, 104], [110, 139]], '#6b3fa0')
  for (const ear of FOX.ears) shape(faceCurve(ear), '#b5652f')
  shape(oval(70, 64, 38, 38), '#e08a4a')
  shape(oval(70, 84, 22, 14), '#fbe9d4')
  for (const [x, y, rx, ry] of FOX.cheeks) shape(oval(x, y, rx, ry), '#f2a0a0')
  for (const eye of FOX.eyes) {
    shape(eyeShape(eye), '#ffffff')
    shape(oval(...eye.iris), '#3a2418')
    for (const line of [eye.upper, eye.brow]) for (const [x, y] of faceCurve(line)) setPixel(image, Math.round(x), Math.round(y), '#2a1610')
  }
  shape(oval(...FOX.nose, 3, 2), '#2a1610')
  for (const [x, y] of faceCurve(FOX.mouth[0])) setPixel(image, Math.round(x), Math.round(y), '#2a1610')
  return image
}
