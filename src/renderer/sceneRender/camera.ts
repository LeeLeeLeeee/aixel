import { MathUtils, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three'
import type { SceneCamera, SceneDirection, SceneProjection, SceneRenderSettings, SceneVec3 } from '../../shared/scene'

export const vec = (point: SceneVec3): Vector3 => new Vector3(point.x, point.y, point.z)

export function radial(azimuthDeg: number, elevationDeg: number): Vector3 {
  const a = MathUtils.degToRad(azimuthDeg)
  const e = MathUtils.degToRad(elevationDeg)
  return new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e))
}

export function sceneCamera(settings: SceneCamera, direction: SceneDirection, aspect: number) {
  const projection = settings.projection
  const distance = projection.kind === 'orthographic' ? Math.max(1, 4 * projection.span) : projection.distance
  const near = Math.max(0.000001, distance / 10000)
  const far = distance * 8
  const camera = projection.kind === 'orthographic'
    ? new OrthographicCamera(-projection.span * aspect / 2, projection.span * aspect / 2,
      projection.span / 2, -projection.span / 2, near, far)
    : new PerspectiveCamera(projection.fovDeg, aspect, near, far)
  const offset = radial(direction.azimuthDeg, direction.elevationDeg)
  const target = vec(settings.target)
  camera.position.copy(target).addScaledVector(offset, distance)
  if (Math.abs(offset.y) > 0.999999) {
    const up = radial(direction.azimuthDeg, 0)
    camera.up.copy(up.multiplyScalar(offset.y > 0 ? -1 : 1))
  }
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  return camera
}

export function pixelPoint(ndc: Vector3, canvas: SceneRenderSettings['canvas']) {
  return { x: (ndc.x + 1) * canvas.width / 2, y: (1 - ndc.y) * canvas.height / 2 }
}

export function renderCamera(settings: SceneCamera, direction: SceneDirection, output: SceneRenderSettings, ground: SceneVec3) {
  const { width, height } = output.canvas
  const camera = sceneCamera(settings, direction, width / height)
  const point = vec(ground)
  const projected = point.clone().project(camera)
  const dx = 2 * output.anchor.x / width - 1 - projected.x
  const dy = 1 - 2 * output.anchor.y / height - projected.y
  // Translate in clip space, so the camera distance and pose stay fixed in every cut.
  const elements = camera.projectionMatrix.elements
  for (let i = 0; i < 16; i += 4) {
    elements[i] += dx * elements[i + 3]
    elements[i + 1] += dy * elements[i + 3]
  }
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  const projection: SceneProjection = {
    anchor: pixelPoint(point.project(camera), output.canvas),
    depthClipped: !Number.isFinite(projected.z) || projected.z < -1 || projected.z > 1,
    bounds: { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  }
  return { camera, projection }
}
