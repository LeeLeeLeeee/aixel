/**
 * M10a 모형 편집기의 3D 보기: the posed model as plain meshes, an orthographic camera that orbits it, and one
 * TransformControls on a stand-in object for the chosen part. The editor turns the stand-in into clamped values.
 * A rotate handle shows one ring for one angle; the editor reads how far it turned.
 */
import {
  AmbientLight, type Box3, BoxGeometry, BufferGeometry, CapsuleGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Float32BufferAttribute, GridHelper, Group, Matrix4, Mesh, MeshLambertMaterial,
  Object3D, OrthographicCamera, Quaternion, Raycaster, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer
} from 'three'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import type { MannequinFit } from '../../shared/mannequin'
import { cameraFor, guideColor, posedBounds, type PosedModel, type Prim } from '../../shared/mannequinModel'

export interface Orbit {
  azimuth: number
  elevation: number
  zoom: number
}

export interface Gizmo {
  mode: 'rotate' | 'translate'
  /** Where the stand-in sits (the part's frame, or the root's). */
  world: Matrix4
  /** Rotate rings shown: the one axis the chosen angle turns about. */
  axes: { x: boolean; y: boolean; z: boolean }
}

/** How far the rotate ring turned since the drag began, about which local axis, and whether Shift is held. */
export interface RingTurn {
  axis: 'x' | 'y' | 'z' | null
  degrees: number
  snap: boolean
}

export interface ViewEvents {
  dragStart(): void
  drag(standIn: Object3D, turn: RingTurn): void
  dragEnd(): void
}

const UP = new Vector3(0, 1, 0)

function primMesh(prim: Prim, material: MeshLambertMaterial): Mesh {
  switch (prim.kind) {
    case 'box': {
      const mesh = new Mesh(new BoxGeometry(prim.half.x * 2, prim.half.y * 2, prim.half.z * 2), material)
      mesh.position.copy(prim.center)
      return mesh
    }
    case 'sphere': {
      const mesh = new Mesh(new SphereGeometry(prim.r, 16, 12), material)
      mesh.position.copy(prim.center)
      return mesh
    }
    case 'capsule': {
      const along = prim.b.clone().sub(prim.a)
      const mesh = new Mesh(new CapsuleGeometry(prim.r, along.length(), 4, 12), material)
      mesh.position.copy(prim.a).add(prim.b).multiplyScalar(0.5)
      if (along.lengthSq() > 1e-12) mesh.quaternion.setFromUnitVectors(UP, along.normalize())
      return mesh
    }
    case 'cylinder': {
      const along = prim.b.clone().sub(prim.a)
      const mesh = new Mesh(new CylinderGeometry(prim.r, prim.r, along.length(), 20), material)
      mesh.position.copy(prim.a).add(prim.b).multiplyScalar(0.5)
      if (along.lengthSq() > 1e-12) mesh.quaternion.setFromUnitVectors(UP, along.normalize())
      return mesh
    }
    case 'flat': {
      // The polygon grown across its face: two caps fanned from the first corner and a quad per edge.
      const across = prim.normal.clone().multiplyScalar(prim.thick / 2)
      const top = prim.points.map((p) => p.clone().add(across))
      const bottom = prim.points.map((p) => p.clone().sub(across))
      const tri: Vector3[] = []
      for (let i = 1; i + 1 < top.length; i++) tri.push(top[0], top[i], top[i + 1], bottom[0], bottom[i + 1], bottom[i])
      for (let i = 0; i < top.length; i++) {
        const j = (i + 1) % top.length
        tri.push(top[i], bottom[i], bottom[j], top[i], bottom[j], top[j])
      }
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(tri.flatMap((p) => [p.x, p.y, p.z]), 3))
      geometry.computeVertexNormals()
      material.side = DoubleSide
      return new Mesh(geometry, material)
    }
    case 'mesh': {
      const geometry = new BufferGeometry().setFromPoints(prim.points)
      geometry.setIndex(prim.bands.flatMap(({ faces }) => faces.flat()))
      geometry.computeVertexNormals()
      material.side = DoubleSide
      return new Mesh(geometry, material)
    }
  }
}

export function cameraFrame(orbit: Orbit, aspect: number, bounds: Box3 | null) {
  const { d, r, u } = cameraFor({ azimuth: orbit.azimuth, elevation: Math.min(89.5, orbit.elevation) })
  const target = bounds ? bounds.getCenter(new Vector3()) : new Vector3(0, 0.5, 0)
  let half = 0.8
  if (bounds) {
    const extent = bounds.getSize(new Vector3()).multiplyScalar(0.5)
    const span = (axis: Vector3): number => Math.abs(axis.x) * extent.x + Math.abs(axis.y) * extent.y + Math.abs(axis.z) * extent.z
    half = Math.max(0.1, span(u), span(r) / aspect) / 0.84
  }
  return { d, r, u, target, half: half / orbit.zoom }
}

export function createMannequinView(canvas: HTMLCanvasElement, events: ViewEvents) {
  const renderer = new WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(window.devicePixelRatio)
  renderer.setClearColor(new Color('#14161b'))
  const scene = new Scene()
  scene.add(new AmbientLight(0xffffff, 1.4))
  const sun = new DirectionalLight(0xffffff, 1.6)
  sun.position.set(2, 4, 3)
  scene.add(sun)
  const grid = new GridHelper(4, 16, 0x555b66, 0x2c3038)
  scene.add(grid)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
  const model = new Group()
  scene.add(model)
  const standIn = new Object3D()
  scene.add(standIn)
  const controls = new TransformControls(camera, canvas)
  controls.setSize(0.8)
  scene.add(controls.getHelper())
  let dragging = false
  controls.addEventListener('dragging-changed', (event) => {
    dragging = Boolean(event.value)
    if (dragging) events.dragStart()
    else events.dragEnd()
  })
  // Shift is read before the handle's own pointer listener runs (capture on window), so the step applies to this move.
  let shift = false
  const readShift = (event: PointerEvent | KeyboardEvent): void => { shift = event.shiftKey }
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'keyup'] as const) window.addEventListener(type, readShift, true)
  controls.addEventListener('objectChange', () => {
    const axis = controls.axis === 'X' || controls.axis === 'Y' || controls.axis === 'Z' ? controls.axis.toLowerCase() as 'x' | 'y' | 'z' : null
    // rotationAngle is set on the controls during a drag but missing from three's types: read through unknown.
    const radians = (controls as unknown as { rotationAngle: number }).rotationAngle
    events.drag(standIn, { axis, degrees: (radians * 180) / Math.PI, snap: shift })
  })
  controls.addEventListener('change', () => render())

  let size = { width: 1, height: 1 }
  let orbit: Orbit = { azimuth: 315, elevation: 15, zoom: 1 }
  const meshes = new Map<Mesh, string>()
  let frame: Box3 | null = null
  let guide: { fit: Pick<MannequinFit, 'view' | 'scale' | 'ground'>; cells: number } | null = null
  let shown: PosedModel | null = null

  function render(): void {
    renderer.render(scene, camera)
  }

  function placeCamera(): void {
    const aspect = size.width / size.height
    const fit = guide?.fit
    const aligned = fit && guide ? (() => {
      const { d, r, u } = cameraFor(fit.view)
      const half = guide.cells / 2 / fit.scale
      const target = r.multiplyScalar((guide.cells / 2 - fit.ground.x) / fit.scale)
        .addScaledVector(u, (fit.ground.y - guide.cells / 2) / fit.scale)
      return { d, u, target, half }
    })() : null
    const { d, target, half } = aligned ?? cameraFrame(orbit, aspect, frame)
    camera.left = -half * aspect
    camera.right = half * aspect
    camera.top = half
    camera.bottom = -half
    camera.position.copy(target).addScaledVector(d, 10)
    camera.up.copy(aligned?.u ?? UP)
    camera.lookAt(target)
    camera.updateProjectionMatrix()
  }

  return {
    setGuideFrame(fit: Pick<MannequinFit, 'view' | 'scale' | 'ground'>, cells: number): void {
      guide = { fit, cells }
      grid.visible = false
      placeCamera()
    },
    setModel(posed: PosedModel, selected: string | null): void {
      shown = posed
      for (const child of [...model.children]) {
        model.remove(child)
        child.traverse((node) => {
          if (node instanceof Mesh) {
            node.geometry.dispose()
            ;(node.material as MeshLambertMaterial).dispose()
          }
        })
      }
      meshes.clear()
      posed.parts.forEach((part, index) => {
        const world = posed.world.get(part.id)
        if (!world) return
        const group = new Group()
        group.matrixAutoUpdate = false
        group.matrix.copy(world)
        const chosen = part.id === selected
        for (const prim of part.prims) {
          const color = new Color(guideColor(index, posed.parts.length))
          if (prim.mark) color.multiplyScalar(0.5)
          const material = new MeshLambertMaterial({ color, emissive: chosen ? new Color(0x5a5a5a) : new Color(0x000000) })
          const mesh = primMesh(prim, material)
          meshes.set(mesh, part.id)
          group.add(mesh)
        }
        model.add(group)
      })
      model.updateMatrixWorld(true)
      render()
    },
    setOrbit(next: Orbit): void {
      orbit = next
      placeCamera()
      render()
    },
    /** Puts the handle on the chosen part, or takes it away. Left alone while a drag holds it. */
    setGizmo(gizmo: Gizmo | null): void {
      if (dragging) return
      if (!gizmo) {
        controls.detach()
        render()
        return
      }
      const position = new Vector3()
      const quaternion = new Quaternion()
      gizmo.world.decompose(position, quaternion, new Vector3())
      standIn.position.copy(position)
      standIn.quaternion.copy(quaternion)
      standIn.updateMatrixWorld(true)
      controls.attach(standIn)
      controls.setMode(gizmo.mode)
      controls.setSpace(gizmo.mode === 'rotate' ? 'local' : 'world')
      controls.showX = gizmo.mode === 'translate' || gizmo.axes.x
      controls.showY = gizmo.mode === 'translate' || gizmo.axes.y
      controls.showZ = gizmo.mode === 'translate' || gizmo.axes.z
      render()
    },
    resetGizmo(): void {
      controls.reset()
      controls.pointerUp(null)
    },
    fitModel(): void {
      if (!shown) return
      const bounds = posedBounds(shown)
      if (bounds.isEmpty()) return
      frame = bounds
      orbit = { ...orbit, zoom: 1 }
      placeCamera()
      render()
    },
    /** A vector for a pointer move on the camera plane, in model coordinates. */
    planeDelta(dx: number, dy: number): Vector3 {
      camera.updateMatrixWorld()
      const perPixel = (camera.top - camera.bottom) / size.height
      return new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(dx * perPixel)
        .addScaledVector(new Vector3().setFromMatrixColumn(camera.matrixWorld, 1), -dy * perPixel)
    },
    /** Where a model point shows on the canvas, in CSS pixels from its top left. */
    project(point: Vector3): { x: number; y: number } {
      camera.updateMatrixWorld()
      const p = point.clone().project(camera)
      return { x: ((p.x + 1) / 2) * size.width, y: ((1 - p.y) / 2) * size.height }
    },
    /** The part under a click, or null. */
    pick(clientX: number, clientY: number): string | null {
      const box = canvas.getBoundingClientRect()
      const ray = new Raycaster()
      ray.setFromCamera(new Vector2(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1), camera)
      const hit = ray.intersectObjects([...meshes.keys()], false)[0]
      return hit ? meshes.get(hit.object as Mesh) ?? null : null
    },
    /** True while the pointer is on a handle (a press there drags the part, not the view). */
    onHandle(): boolean {
      return controls.axis !== null
    },
    resize(width: number, height: number): void {
      size = { width: Math.max(1, width), height: Math.max(1, height) }
      renderer.setSize(size.width, size.height, false)
      placeCamera()
      render()
    },
    dispose(): void {
      for (const type of ['pointerdown', 'pointermove', 'keydown', 'keyup'] as const) window.removeEventListener(type, readShift, true)
      controls.detach()
      controls.dispose()
      for (const mesh of meshes.keys()) {
        mesh.geometry.dispose()
        ;(mesh.material as MeshLambertMaterial).dispose()
      }
      grid.geometry.dispose()
      grid.material.dispose()
      renderer.dispose()
    }
  }
}

export type MannequinView = ReturnType<typeof createMannequinView>
