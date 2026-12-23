import * as THREE from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import type { CameraPose, Vec3 } from './types'

export function createModelView() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setClearColor(0x151d27)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12

  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xe4efff, 0x7d7466, 2.45))
  const light = new THREE.DirectionalLight(0xffefd9, 2.1)
  light.position.set(6, 10, 4)
  scene.add(light)

  const camera = new THREE.PerspectiveCamera(61, 1, 0.03, 1000)
  camera.rotation.order = 'YXZ'
  return { renderer, scene, camera }
}

export function disposeAsset(asset: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  asset.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    geometries.add(object.geometry)
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value)
      }
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
  for (const texture of textures) {
    const bitmap = texture.source.data
    if (typeof ImageBitmap !== 'undefined' && bitmap instanceof ImageBitmap) bitmap.close()
    texture.dispose()
  }
}

export async function loadModel(url: string, renderer: THREE.WebGLRenderer, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Model fetch failed')
  const buffer = await response.arrayBuffer()
  signal.throwIfAborted()

  const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
  const ktx2 = new KTX2Loader().setTranscoderPath('/decoders/basis/')
  try {
    ktx2.detectSupport(renderer)
    const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder)
    const { scene } = await loader.parseAsync(buffer, new URL('.', response.url).href)
    if (signal.aborted) disposeAsset(scene)
    signal.throwIfAborted()
    return scene
  } finally {
    draco.dispose()
    ktx2.dispose()
  }
}

function startPose(asset: THREE.Object3D, bounds: THREE.Box3, scale: number): CameraPose {
  const authored = asset.getObjectByName('Room3D_Start')
  if (authored instanceof THREE.Camera) {
    const position = authored.getWorldPosition(new THREE.Vector3())
    const direction = authored.getWorldDirection(new THREE.Vector3())
    return {
      position: position.toArray(),
      target: position.addScaledVector(direction, scale).toArray(),
    }
  }

  const center = bounds.getCenter(new THREE.Vector3())
  const size = bounds.getSize(new THREE.Vector3())
  const eye = bounds.min.y + Math.min(Math.max(1.6, scale * 0.045), size.y * 0.68 || scale * 0.1)
  let position: Vec3 = [center.x, eye, bounds.max.z - size.z * 0.18]
  let target: Vec3 = [center.x, eye, center.z - Math.max(size.z * 0.18, scale * 0.02)]
  if (size.x > size.z * 1.4) {
    position = [bounds.max.x - size.x * 0.18, eye, center.z]
    target = [center.x - size.x * 0.18, eye, center.z]
  }
  return { position, target }
}

export function frameModel(asset: THREE.Object3D, camera: THREE.PerspectiveCamera, savedPose?: CameraPose | null) {
  const bounds = new THREE.Box3().setFromObject(asset)
  if (bounds.isEmpty()) throw new Error('Empty model bounds')
  const scale = Math.max(bounds.getSize(new THREE.Vector3()).length(), 0.001)
  const pose = savedPose && bounds.containsPoint(new THREE.Vector3(...savedPose.position))
    ? savedPose : startPose(asset, bounds, scale)
  camera.near = Math.min(0.06, scale / 4000)
  camera.far = Math.max(scale * 25, 30)
  camera.updateProjectionMatrix()
  camera.position.fromArray(pose.position)
  camera.lookAt(...pose.target)
  camera.updateMatrixWorld()
  return { pose, scale, bounds }
}
