// One picture of the warehouse per video frame. Nothing here remembers the frame before, so frames can be drawn in any order.
import { useLayoutEffect, useRef, useState } from 'react'
import { continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import * as THREE from 'three'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js'
import { loadArt } from '../../public/figures3d.js'
import { createWarehouse } from '../../public/warehouse3d.js'

const image = (src) => new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = fail; i.src = src })
const SAMPLES = 24 // pictures averaged into each frame, for soft shadows, shaded corners and motion blur
const SHUTTER = 0.5 // how much of a frame's time the shutter is open
const spread = (n, base) => { let f = 1, r = 0; for (let i = n; i > 0; i = Math.floor(i / base)) { f /= base; r += f * (i % base) } return r } // evenly scattered between 0 and 1

export function Hall({ data, width, height, pose, scale = 1.34, samples = SAMPLES, dark = true, style }) {
  const frame = useCurrentFrame(), { fps } = useVideoConfig(), ref = useRef(null), [stage, setStage] = useState(null)
  const [opening] = useState(() => delayRender('Building the warehouse'))
  useLayoutEffect(() => {
    let gone = false, renderer
    ;(async () => {
      await Promise.all([400, 500, 600].map(async (weight) => document.fonts.add(await new FontFace('IBM Plex Sans', `url(${staticFile(`plex-${weight}.woff2`)})`, { weight }).load())))
      const [logo, art] = await Promise.all([image(staticFile('logo.svg')), loadArt(staticFile)])
      if (gone) return
      renderer = new THREE.WebGLRenderer({ canvas: ref.current, antialias: false, preserveDrawingBuffer: true })
      renderer.setPixelRatio(scale); renderer.setSize(width, height, false)
      renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap
      renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.12
      const hall = createWarehouse(renderer, { map: data.map, bins: data.bins.map((b) => ({ ...b, level: Number(b.code.split('-')[2] ?? 1) - 1 })), doors: 2, tables: 3, dark, logo, art })
      const camera = new THREE.PerspectiveCamera(30, width / height, 0.3, 900)
      const w = Math.round(width * scale), h = Math.round(height * scale), half = { type: THREE.HalfFloatType }, one = new THREE.WebGLRenderTarget(w, h, half), sum = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, depthBuffer: false })
      const addUp = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { map: { value: one.texture }, share: { value: 1 } }, vertexShader: 'varying vec2 v; void main() { v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'varying vec2 v; uniform sampler2D map; uniform float share; void main() { gl_FragColor = vec4(min(texture2D(map, v).rgb, vec3(12.)) * share, share); }', blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false, depthWrite: false, transparent: true }))
      const finish = new OutputPass(); finish.renderToScreen = true
      // The sky is a second light that comes from a new direction for every picture. Averaged, corners and gaps go dark as they really do.
      const sky = new THREE.DirectionalLight('#bcd8f5', 1.9), reach = Math.hypot(hall.W, hall.D) / 2 + 12, home = hall.sun.position.clone()
      sky.castShadow = true; sky.shadow.mapSize.set(2048, 2048); sky.shadow.bias = -0.0006; sky.shadow.normalBias = 0.04; Object.assign(sky.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 220 }); hall.scene.add(sky, sky.target)
      hall.scene.children.find((c) => c.isHemisphereLight).intensity = 0.12
      const draw = (moment) => {
        renderer.autoClear = false
        renderer.setRenderTarget(sum); renderer.setClearColor(0, 0); renderer.clear()
        for (let i = 0; i < samples; i++) {
          moment((i / samples) * SHUTTER)
          const a = spread(i + 1, 2), b = spread(i + 1, 3), turn = b * Math.PI * 2, out = Math.sqrt(a)
          sky.position.set(Math.cos(turn) * out, Math.sqrt(1 - a) + 0.05, Math.sin(turn) * out).multiplyScalar(90)
          hall.sun.position.copy(home).add({ x: Math.cos(turn * 5) * out * home.y * 0.035, y: 0, z: Math.sin(turn * 5) * out * home.y * 0.035 })
          camera.setViewOffset(w, h, spread(i + 1, 5) - 0.5, spread(i + 1, 7) - 0.5, w, h)
          renderer.setRenderTarget(one); renderer.clear(); renderer.render(hall.scene, camera)
          addUp.material.uniforms.share.value = 1 / samples; renderer.setRenderTarget(sum); addUp.render(renderer)
        }
        renderer.setRenderTarget(null); finish.render(renderer, null, sum, 0, false)
      }
      const crew = Array.from({ length: 12 }, () => hall.addPerson())
      setStage({ hall, camera, crew, draw })
      continueRender(opening)
    })().catch((e) => { throw e })
    return () => { gone = true; renderer?.dispose() }
  }, [])
  useLayoutEffect(() => {
    if (!stage) return
    stage.draw((open) => pose({ ...stage, frame: frame + open, time: (frame + open) / fps }))
  }, [stage, frame])
  return <canvas ref={ref} width={width * scale} height={height * scale} style={{ width, height, display: 'block', ...style }} />
}
