import {
  AmbientLight, AnimationMixer, DirectionalLight, Group, LinearSRGBColorSpace, LoadingManager, LoopOnce, MathUtils,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, NoToneMapping, Scene, SkinnedMesh, SRGBColorSpace, Vector3,
  WebGLRenderer, WebGLRenderTarget, type Camera, type Material, type Texture
} from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { SceneCutKey, SceneDocument, SceneProjection, SceneTake } from '../../shared/scene'
import { pixelPoint, radial, renderCamera } from './camera'
import { scenePixels } from './pixels'

type ModelMaterial = MeshStandardMaterial | MeshBasicMaterial

/** A separate renderer per canvas. The live editor can use its own free camera without changing the PNG camera. */
export function createSceneViewer(canvas?: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true })
  renderer.setClearColor(0x000000, 0)
  renderer.setPixelRatio(1)
  renderer.outputColorSpace = SRGBColorSpace
  renderer.toneMapping = NoToneMapping
  const scene = new Scene()
  const root = new Group()
  const ambient = new AmbientLight()
  const key = new DirectionalLight()
  scene.add(root, ambient, key)
  const target = new WebGLRenderTarget(1, 1, { colorSpace: SRGBColorSpace, samples: Math.min(4, renderer.capabilities.maxSamples) })
  const gl = renderer.getContext()
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const context = {
    webglRenderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
    pixelRatio: 1 as const, antialiasSamples: target.samples
  }
  let gltf: GLTF | undefined
  let doc: SceneDocument
  let mixer: AnimationMixer | undefined
  let materials = new Map<ModelMaterial, ModelMaterial>()
  let meshes: Mesh[] = []
  let toon: boolean | undefined

  function unload() {
    mixer?.stopAllAction()
    mixer = undefined
    const geometries = new Set<Mesh['geometry']>()
    const allMaterials = new Set<Material>()
    const textures = new Set<Texture>()
    for (const model of gltf?.scenes ?? []) model.traverse((object) => {
      if (!(object instanceof Mesh)) return
      geometries.add(object.geometry)
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) allMaterials.add(material)
      if (object instanceof SkinnedMesh) object.skeleton.dispose()
    })
    for (const material of allMaterials) {
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value)
      material.dispose()
    }
    for (const texture of textures) texture.dispose()
    for (const geometry of geometries) geometry.dispose()
    for (const base of materials.values()) base.dispose()
    materials = new Map()
    meshes = []
    toon = undefined
    root.clear()
    gltf = undefined
  }

  function update(next: SceneDocument) {
    if (!gltf || (doc && (doc.model.blob.hash !== next.model.blob.hash || doc.model.sceneIndex !== next.model.sceneIndex))) {
      throw new Error('3D 모델을 다시 열어 주세요.')
    }
    doc = next
    root.rotation.set(MathUtils.degToRad(next.model.rotation.x), MathUtils.degToRad(next.model.rotation.y), MathUtils.degToRad(next.model.rotation.z), 'XYZ')
    root.scale.setScalar(next.model.scale)
    key.position.copy(radial(next.lighting.key.azimuthDeg, next.lighting.key.elevationDeg))
    key.color.set(next.lighting.key.color)
    key.intensity = next.lighting.key.intensity
    ambient.intensity = next.lighting.ambientIntensity
    const overrides = new Map(next.materials.map((material) => [material.materialIndex, material]))
    for (const [material, base] of materials) {
      const index = gltf.parser.associations.get(material)?.materials
      const override = index === undefined ? undefined : overrides.get(index)
      material.color.copy(base.color)
      if (override?.color) material.color.setRGB(override.color[0], override.color[1], override.color[2], LinearSRGBColorSpace)
      material.opacity = override?.color?.[3] ?? base.opacity
      const transparent = base.transparent || material.opacity < 1
      if (material.transparent !== transparent) {
        material.transparent = transparent
        material.needsUpdate = true
      }
      if (material instanceof MeshStandardMaterial && base instanceof MeshStandardMaterial) {
        material.roughness = override?.roughness ?? base.roughness
        material.metalness = override?.metalness ?? base.metalness
        if (toon !== next.renderSettings.toon) {
          const enabled = next.renderSettings.toon
          material.onBeforeCompile = (shader) => {
            if (!enabled) return
            shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
              float aixelLight = dot(reflectedLight.directDiffuse, vec3(0.2126, 0.7152, 0.0722));
              if (aixelLight > 0.0001) {
                reflectedLight.directDiffuse *= (floor(aixelLight * 5.0 + 0.5) / 5.0) / aixelLight;
              }`)
          }
          material.customProgramCacheKey = () => enabled ? 'aixel-toon' : 'aixel-plain'
          material.needsUpdate = true
        }
      }
    }
    toon = next.renderSettings.toon
  }

  async function load(next: SceneDocument, bytes: ArrayBuffer) {
    unload()
    const manager = new LoadingManager()
    manager.setURLModifier((url) => {
      if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('3D 모델의 외부 파일은 열 수 없습니다.')
      return url
    })
    const loaded = await new GLTFLoader(manager).parseAsync(bytes, '')
    const model = loaded.scenes[next.model.sceneIndex]
    gltf = loaded
    if (!model) {
      unload()
      throw new Error('GLB에서 고른 장면을 찾을 수 없습니다.')
    }
    root.add(model)
    mixer = new AnimationMixer(model)
    model.traverse((object) => {
      if (!(object instanceof Mesh)) return
      meshes.push(object)
      object.frustumCulled = false
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if ((material instanceof MeshStandardMaterial || material instanceof MeshBasicMaterial) && !materials.has(material)) {
          materials.set(material, material.clone())
        }
      }
    })
    doc = next
    update(next)
  }

  function pose(take: SceneTake, frame: number) {
    if (!gltf || !mixer || !take.frames[frame]) throw new Error('고른 모델과 컷을 찾을 수 없습니다.')
    mixer.stopAllAction()
    if (take.clip) {
      const clip = gltf.animations[take.clip.clipIndex]
      if (!clip || take.clip.modelHash !== doc.model.blob.hash) throw new Error('고른 모델의 동작 클립을 찾을 수 없습니다.')
      const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).reset()
      action.clampWhenFinished = true
      action.play()
      mixer.setTime((take.frames[frame].takenAtMs ?? 0) / 1000)
    }
    scene.updateMatrixWorld(true)
    for (const mesh of meshes) if (mesh instanceof SkinnedMesh) mesh.skeleton.update()
  }

  const vertex = new Vector3()
  function bounds(camera: Camera, projection: SceneProjection) {
    meshLoop: for (const mesh of meshes) {
      if (!mesh.geometry.attributes.position) continue
      for (let at: typeof mesh.parent = mesh; at; at = at.parent) if (!at.visible) continue meshLoop
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld).project(camera)
        if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || !Number.isFinite(vertex.z)) {
          projection.depthClipped = true
          continue
        }
        const { x, y } = pixelPoint(vertex, doc.renderSettings.canvas)
        const { bounds } = projection
        bounds.left = Math.min(bounds.left, x)
        bounds.top = Math.min(bounds.top, y)
        bounds.right = Math.max(bounds.right, x)
        bounds.bottom = Math.max(bounds.bottom, y)
        if (vertex.z < -1 || vertex.z > 1) projection.depthClipped = true
      }
    }
    const b = projection.bounds
    if (!Number.isFinite(b.left)) projection.bounds = { left: 0, top: 0, right: 0, bottom: 0 }
    else if (doc.renderSettings.outline) projection.bounds = { left: b.left - 1, top: b.top - 1, right: b.right + 1, bottom: b.bottom + 1 }
  }

  function capture(take: SceneTake, cut: SceneCutKey) {
    const direction = doc.camera.directions.find(({ id }) => id === cut.direction)
    if (!direction) throw new Error('고른 렌더 방향을 찾을 수 없습니다.')
    pose(take, cut.frame)
    const { camera, projection } = renderCamera(doc.camera, direction, doc.renderSettings, doc.model.ground)
    if (!Number.isFinite(projection.anchor.x) || !Number.isFinite(projection.anchor.y)) {
      throw new Error('렌더 카메라에서 바닥 기준점을 투영할 수 없습니다.')
    }
    bounds(camera, projection)
    const { width, height } = doc.renderSettings.canvas
    target.setSize(width, height)
    const raw = new Uint8Array(width * height * 4)
    renderer.setRenderTarget(target)
    try {
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, width, height, raw)
    } finally {
      renderer.setRenderTarget(null)
    }
    return { width, height, rgba: scenePixels(raw, width, height, doc.renderSettings.outline), projection }
  }

  return {
    load, update, capture, context,
    drawLive(take: SceneTake, frame: number, camera: Camera, width: number, height: number) {
      pose(take, frame)
      renderer.setSize(width, height, false)
      renderer.render(scene, camera)
    },
    dispose() {
      unload()
      target.dispose()
      renderer.dispose()
    }
  }
}
