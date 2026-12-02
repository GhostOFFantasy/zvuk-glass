import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/addons/controls/OrbitControls.js';
import { GLTFLoader } from './vendor/addons/loaders/GLTFLoader.js';

const TAU = Math.PI * 2;
const INITIAL_CAMERA = new THREE.Vector3(0, 1.7, 8.0);
let singleton = null;

const rand = (i, salt = 0) => {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const g = canvas.getContext('2d');
  const gradient = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gradient.addColorStop(0, 'rgba(255,225,255,.68)');
  gradient.addColorStop(0.18, 'rgba(229,155,255,.4)');
  gradient.addColorStop(0.46, 'rgba(142,78,221,.18)');
  gradient.addColorStop(1, 'rgba(40,12,85,0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 256, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function particleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d');
  const gradient = g.createRadialGradient(32, 32, 1, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.68, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.84, 'rgba(255,255,255,.9)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

function createGalaxyOnly(host) {
  host.classList.add('galaxy-immersion');
  const portal = host.querySelector('.wv-portal');
  const stage = document.createElement('div');
  stage.className = 'wv-3d-stage';
  stage.innerHTML = `<canvas class="wv-3d-canvas" tabindex="0" aria-label="Бесшовная анимация столкновения галактик. Перетаскивайте для вращения камеры, колесо меняет масштаб, двойной клик возвращает ракурс."></canvas>
    <div class="wv-3d-loader" aria-live="polite"><i></i><span>Собираем галактики</span></div>
    <button class="wv-3d-reset" type="button" title="Вернуть исходный ракурс" aria-label="Вернуть исходный ракурс">Сбросить ракурс</button>
    <div class="wv-3d-index" aria-hidden="true"><i></i>GALAXY / LOOP</div>`;
  host.prepend(stage);
  const canvas = stage.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'high-performance', stencil: false });
  renderer.setClearColor(0x02040d, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.setScissorTest(false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.copy(INITIAL_CAMERA);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.enablePan = true;
  controls.panSpeed = 0.75;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  const preventContextMenu = (event) => event.preventDefault();
  canvas.addEventListener('contextmenu', preventContextMenu);
  controls.rotateSpeed = 0.42;
  controls.zoomSpeed = 0.62;
  controls.minDistance = 2.0;
  controls.maxDistance = 22;
  controls.target.set(0, 0, 0);
  controls.update();

  renderer.info.autoReset = false;

  const system = new THREE.Group();
  system.position.y = 0;
  system.rotation.z = -0.08;
  scene.add(system);

  const nebulaMap = glowTexture();
  const nebula = new THREE.Sprite(new THREE.SpriteMaterial({
    map: nebulaMap, color: 0x9f64df, transparent: true, opacity: 0.34,
    depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }));
  nebula.position.set(2.8, 0.9, -6);
  nebula.scale.set(15, 12, 1);
  nebula.renderOrder = -20;
  scene.add(nebula);
  const coreGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: nebulaMap, color: 0xf0abfc, transparent: true, opacity: 0.24,
    depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }));
  coreGlow.scale.set(8, 8, 1);
  coreGlow.renderOrder = -5;
  scene.add(coreGlow);

  const starCount = 1800;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const a = rand(i, 301) * TAU;
    const u = rand(i, 302) * 2 - 1;
    const r = 18 + rand(i, 303) * 24;
    const q = Math.sqrt(1 - u * u);
    starPositions[i * 3] = Math.cos(a) * q * r;
    starPositions[i * 3 + 1] = u * r;
    starPositions[i * 3 + 2] = Math.sin(a) * q * r;
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({
    color: 0xe9d5ff, size: 0.055, transparent: true, opacity: 0.58,
    depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  scene.add(stars);

  const particleMap = particleTexture();
  let mixer = null;
  let model = null;
  let pointCount = 0;
  const pointMaterials = [];
  const loader = new GLTFLoader();
  loader.load('assets/orbit/galaxy-collision-infinite.glb', (gltf) => {
    if (destroyed) return;
    model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const max = Math.max(size.x, size.y, size.z) || 1;
    model.position.sub(center);
    model.scale.setScalar(18.0 / max);
    model.rotation.x = -0.18;
    model.traverse((object) => {
      if (!object.isPoints) return;
      object.frustumCulled = false;
      pointCount += object.geometry.attributes.position?.count || 0;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        material.vertexColors = true;
        material.color.set(0xd8c8ff);
        material.map = particleMap;
        material.alphaTest = 0.04;
        material.transparent = true;
        material.opacity = 0.62;
        material.size = 0.026;
        material.sizeAttenuation = true;
        material.depthWrite = false;
        material.depthTest = false;
        material.blending = THREE.NormalBlending;
        material.needsUpdate = true;
        pointMaterials.push(material);
      });
    });
    system.add(model);
    mixer = new THREE.AnimationMixer(model);
    const action = mixer.clipAction(gltf.animations[0]);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;
    action.play();
    host.dataset.orbitAsset = 'glb-morph-points';
    host.dataset.shader = 'points';
    stage.classList.add('loaded');
    stage.querySelector('.wv-3d-loader').classList.add('hidden');
  }, undefined, (error) => {
    console.error('Galaxy loop GLB failed to load', error);
    host.dataset.orbitError = 'load';
    stage.querySelector('.wv-3d-loader span').textContent = 'Не удалось загрузить галактику';
  });

  let destroyed = false;
  let active = false;
  let hidden = document.body.classList.contains('win-hidden');
  let raf = 0;
  let last = performance.now();
  let lastRafAt = last;
  let refreshMs = 1000 / 60;
  let nativeFps = 60;
  let energy = 0;
  let renderMs = 0;
  let frames = 0;
  let debugAt = 0;
  const frameTimes = [];
  const calmMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
  const debugMetrics = new URLSearchParams(window.__ZG_ARGS__ || location.search).has('screenshot');

  let resizeRaf = 0;
  let lastResizeAt = 0;
  let lastBufferSize = '';
  const resize = (force = false) => {
    if (destroyed) return;
    const now = performance.now();
    const resizing = Boolean(window.ZgResize?.active);
    if (resizing && !force && now - lastResizeAt < 55) {
      if (!resizeRaf) resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; resize(); });
      return;
    }
    lastResizeAt = now;
    const w = Math.max(1, stage.clientWidth);
    const h = Math.max(1, stage.clientHeight);
    const hb = host.getBoundingClientRect();
    const pb = portal.getBoundingClientRect();
    const eco = App.settings.performanceMode === 'eco';
    const fullDpr = Math.min(window.devicePixelRatio || 1, eco ? 0.75 : 1.0);
    const dpr = resizing ? Math.min(fullDpr, 0.55) : fullDpr;
    const quantum = resizing ? 48 : 1;
    const bw = Math.max(quantum, Math.round(w / quantum) * quantum);
    const bh = Math.max(quantum, Math.round(h / quantum) * quantum);
    const bufferSize = `${bw}x${bh}@${dpr}`;
    if (bufferSize !== lastBufferSize) {
      lastBufferSize = bufferSize;
      renderer.setPixelRatio(dpr);
      renderer.setSize(bw, bh, false);
    }
    camera.aspect = bw / bh;
    const centerX = pb.left - hb.left + pb.width * 0.35;
    camera.setViewOffset(bw, bh, Math.round(bw / 2 - centerX * bw / w), 0, bw, bh);
    camera.updateProjectionMatrix();
    host.dataset.pixelRatio = dpr.toFixed(2);
    host.dataset.renderQuality = resizing ? 'resize' : 'full';
  };
  const resizeObserver = new ResizeObserver(() => resize());
  const onWindowResizing = (event) => { if (!event.detail?.active) resize(true); };
  window.addEventListener('zg:window-resizing', onWindowResizing);
  resizeObserver.observe(stage);
  resize();

  const resetView = () => {
    camera.position.copy(INITIAL_CAMERA);
    controls.target.set(0, 0, 0);
    controls.update();
  };
  const resetButton = stage.querySelector('.wv-3d-reset');
  resetButton.addEventListener('click', resetView);
  canvas.addEventListener('dblclick', resetView);

  const frame = (now) => {
    raf = 0;
    if (!active || hidden || document.hidden || destroyed) return;
    // Родной темп экрана: никаких искусственных пропусков и потолка FPS.
    // Частота вычисляется только для диагностики и не влияет на рендеринг.
    const rafDt = now - lastRafAt;
    lastRafAt = now;
    if (rafDt > 3 && rafDt < 50) {
      refreshMs = refreshMs * .92 + rafDt * .08;
      nativeFps = 1000 / refreshMs;
    }
    const started = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    if (frames && dt < .25) {
      frameTimes.push(dt * 1000);
      if (frameTimes.length > 180) frameTimes.shift();
    }
    last = now;
    const calm = Custom.s.reduceMotion || calmMedia.matches;
    const bass = Viz.bass || 0;
    const target = Player.playing ? Math.min(1, bass * 0.75 + (Viz.level || 0) * 0.6) : 0;
    energy += (target - energy) * (1 - Math.exp(-dt * 5.5));
    if (mixer) {
      mixer.timeScale = calm ? 0.12 : 0.62 + energy * 0.9 + bass * 0.25;
      mixer.update(dt);
    }
    if (!calm) {
      system.rotation.y += dt * (0.008 + energy * 0.025);
      stars.rotation.y += dt * 0.0015;
      coreGlow.material.opacity = 0.035 + energy * 0.025 + bass * 0.005;
      const glowScale = 5.0 + energy * 0.3 + bass * 0.08;
      coreGlow.scale.set(glowScale, glowScale, 1);
      nebula.material.opacity = 0.07 + energy * 0.04;
      pointMaterials.forEach((material) => {
        material.size = 0.022 + energy * 0.006 + bass * 0.002;
        material.opacity = Math.min(0.66, 0.48 + energy * 0.16);
      });
    }
    renderer.toneMappingExposure = 0.78 + energy * 0.08;
    controls.update();
    if (debugMetrics) renderer.info.reset();
    renderer.render(scene, camera);
    renderMs = renderMs * 0.94 + (performance.now() - started) * 0.06;
    frames++;
    // В обычной работе DOM не трогаем вовсе: частые data-изменения вызывали лишние style recalc.
    if (debugMetrics && now - debugAt > 500) {
      debugAt = now;
      host.dataset.galaxyTime = (mixer?.time || 0).toFixed(3);
      host.dataset.galaxyEnergy = energy.toFixed(3);
      host.dataset.galaxyPointSize = pointMaterials[0]?.size.toFixed(4) || '0';
      host.dataset.orbitReady = 'true';
    }
    raf = requestAnimationFrame(frame);
  };

  const start = () => {
    if (destroyed || active && raf) return;
    active = true;
    Viz.audioConsumers.add(host);
    controls.enabled = true;
    last = performance.now();
    lastRafAt = performance.now();
    resize();
    if (!hidden && !document.hidden && !raf) raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    active = false;
    Viz.audioConsumers.delete(host);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastRafAt = performance.now();
    controls.enabled = false;
  };
  const setHidden = (value) => {
    hidden = Boolean(value);
    if (hidden && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      lastRafAt = performance.now();
      } else if (!hidden && active && !raf) {
      last = performance.now();
      lastRafAt = performance.now();
        raf = requestAnimationFrame(frame);
    }
  };
  const visibility = () => setHidden(document.hidden);
  document.addEventListener('visibilitychange', visibility);
  host.dataset.worldCount = '0';
  const getPointDebug = () => {
    if (!model) return {};
    const bounds = new THREE.Box3().setFromObject(model);
    let points = null;
    model.traverse((object) => { if (!points && object.isPoints) points = object; });
    if (!points) return { hasPoints: false };
    const position = new THREE.Vector3().fromBufferAttribute(points.geometry.attributes.position, 0);
    points.localToWorld(position);
    const projected = position.clone().project(camera);
    return {
      boundsMin: bounds.min.toArray().map((v) => +v.toFixed(3)),
      boundsMax: bounds.max.toArray().map((v) => +v.toFixed(3)),
      modelScale: model.scale.toArray().map((v) => +v.toFixed(4)),
      firstWorld: position.toArray().map((v) => +v.toFixed(3)),
      firstNdc: projected.toArray().map((v) => +v.toFixed(3)),
      camera: camera.position.toArray().map((v) => +v.toFixed(3)),
      pointsVisible: points.visible,
      materialSize: points.material.size,
      materialOpacity: points.material.opacity,
      materialColor: points.material.color?.getHexString?.(),
      morphCount: points.morphTargetInfluences?.length || 0,
      morphSum: points.morphTargetInfluences?.reduce((a, b) => a + b, 0) || 0,
    };
  };
  const getMotionDebug = () => {
    let points = null;
    model?.traverse((object) => { if (!points && object.isPoints) points = object; });
    return {
      mixerTime: mixer?.time || 0,
      timeScale: mixer?.timeScale || 0,
      morphSample: points ? Array.from(points.morphTargetInfluences || []) : [],
    };
  };

  return {
    host,
    start,
    stop,
    setHidden,
    resetView,
    captureAt(seconds) {
      stop();
      if (mixer) {
        mixer.timeScale = 1;
        mixer.setTime(seconds);
      }
      system.rotation.set(0, 0, -0.08);
      stars.rotation.y = 0;
      camera.position.copy(INITIAL_CAMERA);
      controls.target.set(0, 0, 0);
      coreGlow.material.opacity = 0.06;
      coreGlow.scale.set(5.5, 5.5, 1);
      nebula.material.opacity = 0.1;
      pointMaterials.forEach((material) => {
        material.size = 0.022;
        material.opacity = 0.58;
      });
      renderer.toneMappingExposure = 0.82;
      controls.update();
      renderer.info.reset();
      renderer.render(scene, camera);
      return { requested: seconds, mixerTime: mixer?.time || 0, actionTime: mixer?.time || 0 };
    },
    getStats: (light = false) => {
      const ordered = [...frameTimes].sort((a, b) => a - b);
      const total = frameTimes.reduce((sum, value) => sum + value, 0);
      return {
        asset: host.dataset.orbitAsset || 'loading', frames, renderMs, destroyed,
        calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        points: pointCount, active, worldCount: 0,
        galaxyEnergy: energy, galaxyTime: mixer?.time || 0,
        galaxyPointSize: pointMaterials[0]?.size || 0,
        quality: host.dataset.renderQuality, pixelRatio: renderer.getPixelRatio(),
        minZoomDistance: controls.minDistance, maxZoomDistance: controls.maxDistance,
        panEnabled: controls.enablePan && controls.mouseButtons.RIGHT === THREE.MOUSE.PAN,
        cameraTarget: controls.target.toArray(),
        pixels: canvas.width * canvas.height, scissor: renderer.getScissorTest(),
        fpsCap: 0,
        uncapped: true,
        nativeFps,
        frameSkip: 1,
        effectiveFpsCap: nativeFps,
        measuredFps: total ? frameTimes.length * 1000 / total : 0,
        frameP95: ordered.length ? ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * .95))] : 0,
        frameMax: ordered.length ? ordered[ordered.length - 1] : 0,
        framesOver25: frameTimes.filter((value) => value > 25).length,
        frameSamples: frameTimes.length,
        debug: light ? getMotionDebug() : getPointDebug(),
      };
    },
    getWorldTargets: () => [],
    getRingTarget: () => {
      const rect = canvas.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
      resizeObserver.disconnect();
      window.removeEventListener('zg:window-resizing', onWindowResizing);
      document.removeEventListener('visibilitychange', visibility);
      resetButton.removeEventListener('click', resetView);
      canvas.removeEventListener('dblclick', resetView);
      canvas.removeEventListener('contextmenu', preventContextMenu);
      mixer?.stopAllAction();
      controls.dispose();
      scene.traverse((object) => {
        object.geometry?.dispose?.();
        if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach((material) => material.dispose?.());
      });
      particleMap.dispose();
      nebulaMap.dispose();
      renderer.dispose();
      stage.remove();
      host.classList.remove('galaxy-immersion');
      if (singleton?.host === host) singleton = null;
    },
  };
}

export function mountOrbit(host) {
  if (singleton?.host === host) {
    singleton.start();
    return singleton;
  }
  singleton?.destroy();
  singleton = createGalaxyOnly(host);
  singleton.start();
  return singleton;
}
