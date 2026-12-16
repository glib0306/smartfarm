// Three.js 3D growth simulation of a rice or wheat plot. Plants are generated procedurally from the growth state
// predicted by MES: leaf number, tiller number, plant height, ripeness and growth stage. With `conditions` (a field's last
// measurements) the plot also shows them: leaf colour from the SPAD reading, the paddy water level or the soil moisture,
// weed cover, the share of leaves with disease or pest lesions and the share of lodged tillers.
import React, { ReactElement, useEffect, useRef } from 'react';
import * as THREE from 'three';

/** the growth state MES predicts for a week: leaf and tiller number, plant height, ripeness (0..1) and growth stage */
export interface GrowthState { leaf: number; tiller: number; height_cm: number | null; ripeness: number; stage: string }
/** a field's last measurements (any may be missing) */
export interface FieldConditions {
  spad?: number | null; damage_pct?: number | null; lodging_pct?: number | null; water_cm?: number | null;
  moisture?: number | null; weeds_pct?: number | null;
}
type Rnd = () => number;
interface SceneParts { scene: THREE.Scene; plot: THREE.Group; ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>; water: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial> }

const GREEN = new THREE.Color('#3f8f2f');
const GOLD = new THREE.Color('#d9b23a');
const PALE = new THREE.Color('#b8b445'); // nitrogen-deficient leaf (SPAD ~25)
const DEEP = new THREE.Color('#2c6e22'); // well-fed leaf (SPAD ~45)
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

// leaf colour: SPAD 25 (pale yellow-green) .. 45 (deep green) when measured, else the default green; ripening to gold
function leafColour(state: GrowthState, cond: FieldConditions | null): THREE.Color {
  const base = cond && cond.spad !== null && cond.spad !== undefined ? PALE.clone().lerp(DEEP, clamp01((cond.spad - 25) / 20)) : GREEN.clone();
  return base.lerp(GOLD, state.ripeness);
}

// a leaf texture with brown lesions (blast / blight spots), shared by all damaged leaves
let lesionTex: THREE.CanvasTexture | null = null;
function lesionTexture(): THREE.CanvasTexture {
  if (lesionTex) return lesionTex;
  const c = document.createElement('canvas');
  c.width = 16; c.height = 128;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 16, 128);
  let seed = 11;
  const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 9; i++) {
    const y = 10 + r() * 108;
    g.fillStyle = '#7a4a1e';
    g.beginPath(); g.ellipse(8, y, 3 + r() * 2, 6 + r() * 6, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#d8c79a';
    g.beginPath(); g.ellipse(8, y, 1.2, 3, 0, 0, Math.PI * 2); g.fill();
  }
  lesionTex = new THREE.CanvasTexture(c);
  return lesionTex;
}

// a weed clump: a rosette of short broad leaves
function buildWeed(rnd: Rnd, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const n = 4 + Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) {
    const leaf = new THREE.Mesh(leafGeometry(0.08 + rnd() * 0.08, 0.05), mat);
    leaf.rotation.y = (i / n) * Math.PI * 2 + rnd();
    leaf.rotation.x = -1.1 + rnd() * 0.4;
    g.add(leaf);
  }
  return g;
}

function leafGeometry(length: number, width: number): THREE.PlaneGeometry {
  // a curved strap-shaped leaf as a thin bent plane
  const g = new THREE.PlaneGeometry(width, length, 1, 8);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) + length / 2;
    const t = y / length;
    pos.setY(i, y);
    pos.setZ(i, t * t * length * 0.45); // bend outward
    pos.setX(i, pos.getX(i) * (1 - t * 0.85)); // taper
  }
  g.computeVertexNormals();
  return g;
}

function buildPlant(state: GrowthState, crop: string, rnd: Rnd, cond: FieldConditions | null): THREE.Group {
  const group = new THREE.Group();
  const height = Math.max(0.05, (state.height_cm || 0) / 100);
  const tillers = Math.max(1, Math.round(crop === 'rice' ? state.tiller : state.tiller * 1.2));
  const leaves = Math.max(1, Math.round(state.leaf));
  const color = leafColour(state, cond);
  const lesioned = cond ? clamp01((cond.damage_pct || 0) / 100) : 0;
  const lodged = cond ? clamp01((cond.lodging_pct || 0) / 100) : 0;
  const stemMat = new THREE.MeshLambertMaterial({ color: color.clone().multiplyScalar(0.9) });
  const leafMat = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
  const sickMat = lesioned ? new THREE.MeshLambertMaterial({ color, map: lesionTexture(), side: THREE.DoubleSide }) : null;
  const headMat = new THREE.MeshLambertMaterial({ color: GOLD.clone().lerp(new THREE.Color('#8fae4c'), 1 - state.ripeness) });
  const heading = ['Heading', 'Grain filling', 'Maturity'].indexOf(state.stage) >= 0;
  const visibleLeaves = Math.min(5, leaves);
  for (let t = 0; t < Math.min(tillers, 24); t++) {
    const tiller = new THREE.Group();
    const down = lodged && rnd() < lodged; // a lodged tiller lies almost flat
    const lean = down ? 1.15 + rnd() * 0.25 : (t === 0 ? 0 : 0.12 + rnd() * 0.22);
    tiller.rotation.z = lean;
    tiller.rotation.y = (t / Math.min(tillers, 24)) * Math.PI * 2 + rnd();
    const h = height * (0.85 + rnd() * 0.2);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.007, h, 5), stemMat);
    stem.position.y = h / 2;
    tiller.add(stem);
    for (let l = 0; l < visibleLeaves; l++) {
      const len = h * (0.45 + 0.35 * (l / visibleLeaves));
      const leaf = new THREE.Mesh(leafGeometry(len, 0.018), sickMat && rnd() < lesioned ? sickMat : leafMat);
      leaf.position.y = h * (0.15 + 0.7 * (l / visibleLeaves));
      leaf.rotation.y = l * 2.4 + rnd();
      leaf.rotation.x = -0.25;
      tiller.add(leaf);
    }
    if (heading) {
      if (crop === 'rice') {
        // drooping panicle: chain of small grains along a bent curve
        const n = 10;
        for (let k = 0; k < n; k++) {
          const s = k / n;
          const grain = new THREE.Mesh(new THREE.SphereGeometry(0.009, 5, 4), headMat);
          grain.position.set(Math.sin(s * 1.6) * 0.08, h + Math.cos(s * 1.6) * 0.06 - 0.02 - s * 0.05 * state.ripeness * 2, 0);
          tiller.add(grain);
        }
      } else {
        const spike = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.01, 0.09, 6), headMat);
        spike.position.y = h + 0.045;
        tiller.add(spike);
      }
    }
    group.add(tiller);
  }
  return group;
}

export interface CropSceneProps { state: GrowthState | null | undefined; crop: string; conditions?: FieldConditions | null; height?: number }

export default function CropScene({ state, crop, conditions = null, height = 360 }: CropSceneProps): ReactElement {
  const mount = useRef<HTMLDivElement>(null);
  const ctx = useRef<SceneParts | null>(null);

  // one-time scene setup
  useEffect(() => {
    const el = mount.current;
    if (!el) return undefined;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(crop === 'rice' ? '#dceefa' : '#eef1fa');
    const camera = new THREE.PerspectiveCamera(40, el.clientWidth / height, 0.01, 50);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(el.clientWidth, height);
    el.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x556644, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 0.7);
    sun.position.set(2, 4, 3);
    scene.add(sun);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(3, 3),
      new THREE.MeshLambertMaterial({ color: crop === 'rice' ? '#6b8fa8' : '#8a6d4f' }));
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    // paddy water surface (rice), raised to the measured water level
    const water = new THREE.Mesh(new THREE.PlaneGeometry(3, 3),
      new THREE.MeshLambertMaterial({ color: '#5d8fb0', transparent: true, opacity: 0.55, depthWrite: false }));
    water.rotation.x = -Math.PI / 2;
    water.visible = false;
    scene.add(water);
    const plot = new THREE.Group();
    scene.add(plot);
    let yaw = 0.6;
    let pitch = 0.45;
    let dist = 2.2;
    const place = () => {
      camera.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, Math.sin(pitch) * dist + 0.2, Math.cos(yaw) * Math.cos(pitch) * dist);
      camera.lookAt(0, 0.35, 0);
    };
    place();
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY }; };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      yaw -= (e.clientX - drag.x) * 0.01;
      pitch = Math.max(0.05, Math.min(1.3, pitch + (e.clientY - drag.y) * 0.01));
      drag = { x: e.clientX, y: e.clientY };
      place();
    };
    const up = () => { drag = null; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); dist = Math.max(0.8, Math.min(5, dist * (e.deltaY > 0 ? 1.1 : 0.9))); place(); };
    renderer.domElement.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    renderer.domElement.addEventListener('wheel', wheel, { passive: false });
    let raf = 0;
    let auto = true;
    renderer.domElement.addEventListener('pointerdown', () => { auto = false; });
    const loop = () => {
      if (auto) { yaw += 0.002; place(); }
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    const resize = () => {
      camera.aspect = el.clientWidth / height;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, height);
    };
    window.addEventListener('resize', resize);
    ctx.current = { scene, plot, ground, water };
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, [crop, height]);

  // rebuild plants whenever the simulated growth state or the field conditions change
  useEffect(() => {
    if (!ctx.current || !state) return;
    const { plot, ground, water } = ctx.current;
    const cond = conditions;
    // ground: rice paddy water at the measured level, dark wet mud or pale cracked mud below 1 cm; wheat soil darker when moist
    if (crop === 'rice') {
      const wl = cond && cond.water_cm !== undefined ? cond.water_cm : null;
      water.visible = wl === null || wl >= 1;
      water.position.y = wl === null ? 0.02 : Math.min(0.2, wl / 100);
      ground.material.color.set(wl === null || wl >= 1 ? '#4f5f52' : wl > 0 ? '#5a4a36' : '#9a8566');
    } else {
      water.visible = false;
      const m = cond && cond.moisture !== null && cond.moisture !== undefined ? clamp01((cond.moisture - 15) / 30) : 0.5;
      ground.material.color.set(new THREE.Color('#a88d68').lerp(new THREE.Color('#5a4128'), m));
    }
    while (plot.children.length) {
      const c = plot.children.pop() as THREE.Object3D;
      c.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) ([] as THREE.Material[]).concat(mesh.material).forEach((mt) => mt.dispose());
      });
    }
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const n = crop === 'rice' ? 4 : 6; // hills per side (rice transplanted in hills, wheat drilled densely)
    const spacing = crop === 'rice' ? 0.3 : 0.2;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const p = buildPlant(crop === 'wheat' ? { ...state, tiller: Math.max(1, state.tiller / 2) } : state, crop, rnd, cond);
        p.position.set((i - (n - 1) / 2) * spacing + (rnd() - 0.5) * 0.03, 0, (j - (n - 1) / 2) * spacing + (rnd() - 0.5) * 0.03);
        plot.add(p);
      }
    }
    // weeds: each cell of a 12 x 12 grid over the plot holds a clump with the measured weed cover as its probability
    const cover = cond ? clamp01((cond.weeds_pct || 0) / 100) : 0;
    if (cover > 0) {
      const weedMat = new THREE.MeshLambertMaterial({ color: '#9bb83c', side: THREE.DoubleSide });
      const half = (n - 1) / 2 * spacing + spacing / 2;
      const cells = 144;
      for (let k = 0; k < cells; k++) {
        if (rnd() >= cover) continue;
        const w = buildWeed(rnd, weedMat);
        w.scale.setScalar(1.6);
        w.position.set(((k % 12) + rnd()) / 12 * 2 * half - half, crop === 'rice' && water.visible ? water.position.y : 0, (Math.floor(k / 12) + rnd()) / 12 * 2 * half - half);
        plot.add(w);
      }
    }
  }, [state, crop, conditions]);

  return <div ref={mount} style={{ width: '100%', height, borderRadius: 6, overflow: 'hidden', cursor: 'grab' }} aria-label={`3D ${crop} growth simulation`} />;
}
