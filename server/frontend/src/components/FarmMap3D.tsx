// 3D model of the farm (three.js), built from the bird's-eye photo: the terrain (wooded ground rises into low hills),
// one tree per crown found in the woods and the orchard rows, the houses whose roofs were found in the settlements,
// the glasshouse, halls, silos, solar rows and the pond modelled on their traced outlines, the road network, the fields
// as plates in the page's own colours, and the page's MapMarker pins. The photo is the ground texture under all of it.
// The model data comes from server/tools/farm_model.py (images/farm-model.json); without it the view still shows
// the textured ground with the modelled buildings. Orbit with the left button, pan with the right one, zoom with the
// wheel; click a field to select it. Map units are photo pixels (1658 x 949, 2 m each): x -> X, y -> Z, height is Y.
import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';

export type P2 = [number, number];
export interface Field3D { id: number; points: P2[]; color: string; label: string; detail: string[]; selected: boolean }
export interface Feature3D { code: string; kind: string; name: string; points: P2[] }
export interface Marker3D { key: number; x: number; y: number; color: string; title?: string; label?: string; onClick?: () => void }
export interface Road3D { cls: string; width_m: number; state: string; a: P2; b: P2 }
export interface FarmModel {
  terrain: { step: number; cols: number; rows: number; h: number[] };
  trees: [number, number, number, string][];
  houses: [number, number, number, number, string][];
}

export interface FarmMap3DProps {
  image: string;
  width: number;
  height: number;
  fields: Field3D[];
  features: Feature3D[];
  markers: Marker3D[];
  roads: Road3D[];
  model: FarmModel | null;
  opacity: number;
  showFeatures: boolean;
  featureLabels: boolean;
  showLabels: boolean;
  autoRotate: boolean;
  resetKey: number;
  dark: boolean;
  onFieldClick?: (id: number) => void;
  onHover?: (id: number | null) => void;
}

const W = 1658;
const H = 949;
const SLAB = 30;
const HOME = new THREE.Vector3(-120, 560, 760);
// the starting view frames the whole farm at about 7:4; a narrower frame needs the camera further back to keep its width in view
const homeFor = (w: number, h: number): THREE.Vector3 => HOME.clone().multiplyScalar(Math.min(2.4, Math.max(1, 1.75 / Math.max(0.3, w / Math.max(1, h)))));

// ------------------------------------------------------------------ geometry helpers
function shapeOf(points: P2[]): THREE.Shape {
  // built in the XY plane and laid flat with rotateX(-90°): (x, y) -> (x, 0, -y), so y is negated here
  return new THREE.Shape(points.map((p) => new THREE.Vector2(p[0] - W / 2, -(p[1] - H / 2))));
}
function flatExtrude(points: P2[], depth: number, base = 0): THREE.ExtrudeGeometry {
  const g = new THREE.ExtrudeGeometry(shapeOf(points), { depth, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  if (base) g.translate(0, base, 0);
  return g;
}
/** whether a point lies inside a traced outline (even-odd rule) */
function inside(x: number, y: number, pts: P2[]): boolean {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function centre(points: P2[]): P2 {
  const n = points.length;
  return [points.reduce((a, p) => a + p[0], 0) / n, points.reduce((a, p) => a + p[1], 0) / n];
}
/** principal axis of an outline: centre, unit direction of the long side, half length and half width */
function axisOf(points: P2[]): { c: P2; u: P2; v: P2; hl: number; hw: number } {
  const c = centre(points);
  let sxx = 0, syy = 0, sxy = 0;
  points.forEach((p) => { const x = p[0] - c[0], y = p[1] - c[1]; sxx += x * x; syy += y * y; sxy += x * y; });
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const u: P2 = [Math.cos(a), Math.sin(a)], v: P2 = [-u[1], u[0]];
  let l0 = Infinity, l1 = -Infinity, w0 = Infinity, w1 = -Infinity;
  points.forEach((p) => {
    const x = p[0] - c[0], y = p[1] - c[1], l = x * u[0] + y * u[1], w = x * v[0] + y * v[1];
    l0 = Math.min(l0, l); l1 = Math.max(l1, l); w0 = Math.min(w0, w); w1 = Math.max(w1, w);
  });
  const cc: P2 = [c[0] + u[0] * (l0 + l1) / 2 + v[0] * (w0 + w1) / 2, c[1] + u[1] * (l0 + l1) / 2 + v[1] * (w0 + w1) / 2];
  return { c: cc, u, v, hl: (l1 - l0) / 2, hw: (w1 - w0) / 2 };
}
/** rotation about Y that turns the local +X axis onto the map direction u */
const yaw = (u: P2): number => -Math.atan2(u[1], u[0]);

function heightFn(model: FarmModel | null): (x: number, y: number) => number {
  if (!model) return () => 0;
  const t = model.terrain;
  return (x, y) => {
    const fx = Math.max(0, Math.min(t.cols - 1.001, x / t.step)), fy = Math.max(0, Math.min(t.rows - 1.001, y / t.step));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const h = (ii: number, jj: number): number => t.h[jj * t.cols + ii] || 0;
    return (h(i, j) * (1 - a) + h(i + 1, j) * a) * (1 - b) + (h(i, j + 1) * (1 - a) + h(i + 1, j + 1) * a) * b;
  };
}

// the horizon colour: the sky's lowest band, the fog and the ground plane around the model all use it, so the
// model stands on a seamless misty plain instead of a visible grey disc
const horizon = (dark: boolean): string => (dark ? '#141d27' : '#e3edf3');
// fog is mixed in after tone mapping and encoding, so a plain material shows the same colour only when it skips both
const horizonColour = (dark: boolean): THREE.Color => new THREE.Color(horizon(dark)).convertSRGBToLinear();

function skyTexture(dark: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  if (dark) { grad.addColorStop(0, '#060b16'); grad.addColorStop(0.5, '#0f1a2a'); } else {
    grad.addColorStop(0, '#5f9edc'); grad.addColorStop(0.5, '#a9cdec');
  }
  grad.addColorStop(1, horizon(dark));
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.encoding = THREE.sRGBEncoding;
  return t;
}

// ------------------------------------------------------------ tree and house parts (built once, shared by every instance)

// a repeatable 0..1 value for a point, so a model looks the same on every load
const hash3 = (x: number, y: number, z: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

// one geometry from several placed parts (all made non-indexed, same attributes)
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  flat.forEach((g) => { n += g.attributes.position.count; });
  const pos = new Float32Array(n * 3);
  let o = 0;
  flat.forEach((g) => { pos.set(g.attributes.position.array as Float32Array, o); o += g.attributes.position.count * 3; });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  parts.forEach((g) => g.dispose());
  flat.forEach((g) => g.dispose());
  return out;
}

// leaves are darker underneath and inside, lighter at the top; a little wobble breaks the perfect spheres.
// The colours are multipliers: each tree's own colour (taken from the photo) is the instance colour.
function foliage(g: THREE.BufferGeometry, wobble: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + (hash3(v.x, v.y, v.z) - 0.5) * wobble;
    p.setXYZ(i, v.x * k, v.y * (1 + (k - 1) * 0.6), v.z * k);
  }
  g.computeBoundingBox();
  const bb = g.boundingBox as THREE.Box3;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const t = (v.y - bb.min.y) / Math.max(0.001, bb.max.y - bb.min.y);
    const out = Math.min(1, Math.hypot(v.x, v.z) / 0.9);
    const shade = (0.5 + 0.42 * t) * (0.84 + 0.16 * out) * (0.92 + 0.14 * hash3(v.z, v.x, v.y));
    col[i * 3] = shade * 0.97; col[i * 3 + 1] = shade; col[i * 3 + 2] = shade * 0.92;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const lobe = (r: number, detail: number, x: number, y: number, z: number): THREE.BufferGeometry =>
  new THREE.IcosahedronGeometry(r, detail).translate(x, y, z);

// three kinds of tree, each about one unit in radius around its centre
function broadleafGeometry(): THREE.BufferGeometry {
  return foliage(mergeParts([lobe(0.82, 1, 0, 0, 0), lobe(0.6, 1, 0.5, -0.22, 0.22), lobe(0.58, 1, -0.42, -0.18, -0.36),
    lobe(0.52, 0, -0.2, -0.25, 0.5), lobe(0.5, 0, 0.12, 0.5, -0.08)]), 0.22);
}
function roundGeometry(): THREE.BufferGeometry {
  const parts = [lobe(0.62, 1, 0, 0.32, 0)];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    parts.push(lobe(0.56, 1, Math.cos(a) * 0.48, -0.08, Math.sin(a) * 0.48));
  }
  return foliage(mergeParts(parts), 0.18);
}
function coniferGeometry(): THREE.BufferGeometry {
  const tier = (r: number, h: number, y: number) => new THREE.ConeGeometry(r, h, 9, 1, true).translate(0, y, 0);
  return foliage(mergeParts([tier(0.95, 0.9, -0.45), tier(0.76, 0.85, 0.05), tier(0.55, 0.8, 0.5), tier(0.32, 0.7, 0.9)]), 0.12);
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d') as CanvasRenderingContext2D);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.encoding = THREE.sRGBEncoding;
  t.anisotropy = 4;
  return t;
}

// a house wall: plaster (white, tinted per house), a plinth, windows with frames and sills, a door on the long side;
// the emissive map lights the windows at night
function facade(storeys: number, glow: boolean): THREE.CanvasTexture {
  return canvasTexture(256, 128, (g) => {
    g.fillStyle = glow ? '#000' : '#fff';
    g.fillRect(0, 0, 256, 128);
    if (!glow) { g.fillStyle = '#8b8378'; g.fillRect(0, 116, 256, 12); }
    const rowH = 112 / storeys;
    for (let s = 0; s < storeys; s++) {
      const top = s * rowH + rowH * 0.28;
      const wh = rowH * 0.42;
      [34, 96, 160, 222].forEach((cx, i) => {
        if (s === storeys - 1 && i === 2 && storeys > 0) return; // the door goes there on the ground floor
        const lit = (cx * 7 + s * 13) % 3 !== 0;
        if (glow) { g.fillStyle = lit ? '#ffcf7a' : '#000'; g.fillRect(cx - 15, top, 30, wh); return; }
        g.fillStyle = '#ffffff'; g.fillRect(cx - 19, top - 4, 38, wh + 8);
        g.fillStyle = '#22364a'; g.fillRect(cx - 15, top, 30, wh);
        g.fillStyle = '#5f7f99'; g.fillRect(cx - 15, top, 30, wh * 0.3);
        g.fillStyle = '#ffffff'; g.fillRect(cx - 1.5, top, 3, wh); g.fillRect(cx - 15, top + wh / 2 - 1.5, 30, 3);
        g.fillStyle = '#7d776d'; g.fillRect(cx - 20, top + wh + 3, 40, 5);
      });
    }
    const dTop = 112 - rowH * 0.78;
    if (glow) return;
    g.fillStyle = '#ffffff'; g.fillRect(144, dTop - 5, 32, 121 - dTop);
    g.fillStyle = '#5a3a24'; g.fillRect(149, dTop, 22, 116 - dTop);
    g.fillStyle = '#d9b36a'; g.fillRect(165, dTop + (116 - dTop) * 0.5, 3, 3);
  }, !glow);
}

// roof tiles in rows along the ridge (white, tinted per house)
function tiles(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (g) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 128);
    for (let r = 0; r < 16; r++) {
      const y = r * 8;
      g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, y + 6, 128, 2);
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, y, 128, 1);
      for (let x = (r % 2) * 6; x < 128; x += 12) { g.fillStyle = 'rgba(0,0,0,0.13)'; g.fillRect(x, y, 1, 6); }
    }
  });
}

// the two roof slopes as a unit: ridge along X at y 1, eaves at y 0 and z ±0.5, with texture coordinates for the tiles
function roofGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const v = [-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 1, 0, -0.5, 1, 0, -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0];
  const uv = [0, 0, 4, 0, 4, 2, 0, 2, 0, 0, 4, 0, 4, 2, 0, 2];
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex([0, 3, 1, 1, 3, 2, 4, 5, 7, 5, 6, 7]);
  g.computeVertexNormals();
  return g;
}

// the two gable triangles under the roof, in the walls' plaster
function gableGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 1, 0, 0.5, 0, -0.5, 0.5, 1, 0, 0.5, 0, 0.5], 3));
  g.setIndex([0, 1, 2, 3, 4, 5]);
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------ building parts and wall textures

// a box placed in a building's own frame (x along its long side), optionally tilted about x or turned about y
function boxAt(sx: number, sy: number, sz: number, x: number, y: number, z: number, rx = 0, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  return g.translate(x, y, z);
}

// many small untextured parts (frames, posts, rails, plants) as one mesh
function partsMesh(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
  const g = mergeParts(parts);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// a texture that repeats along a wall: about one copy per `seg` map units
function along(make: () => THREE.CanvasTexture, length: number, seg: number): THREE.CanvasTexture {
  const t = make();
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(Math.max(1, Math.round(length / seg)), 1);
  return t;
}

// office walls: a band of glazing per storey with white mullions; `glow` draws the night-time window light instead
function officeWall(storeys: number, glow: boolean): THREE.CanvasTexture {
  return canvasTexture(256, 128, (g) => {
    g.fillStyle = glow ? '#000' : '#f3f5f6'; g.fillRect(0, 0, 256, 128);
    if (!glow) { g.fillStyle = '#9aa1a6'; g.fillRect(0, 120, 256, 8); }
    const rowH = 118 / storeys;
    for (let s = 0; s < storeys; s++) {
      const top = s * rowH + rowH * 0.22, h = rowH * 0.5;
      for (let x = 0; x < 256; x += 32) {
        const lit = ((x / 32) * 5 + s * 3) % 4 !== 0;
        if (glow) { g.fillStyle = lit ? '#ffd58a' : '#000'; g.fillRect(x + 3, top, 26, h); continue; }
        g.fillStyle = '#25445f'; g.fillRect(x + 3, top, 26, h);
        g.fillStyle = '#6f93b0'; g.fillRect(x + 3, top, 26, h * 0.32);
      }
      if (!glow) { g.fillStyle = '#d5dade'; g.fillRect(0, top + h, 256, 3); }
    }
  }, !glow);
}

// hall walls: plinth, a strip of high windows and a roller door per bay
function hallWall(lower: string): THREE.CanvasTexture {
  return canvasTexture(256, 128, (g) => {
    g.fillStyle = '#f4f5f3'; g.fillRect(0, 0, 256, 128);
    g.fillStyle = lower; g.fillRect(0, 64, 256, 64);
    g.fillStyle = 'rgba(0,0,0,0.12)';
    for (let x = 0; x < 256; x += 8) g.fillRect(x, 64, 1, 64);
    g.fillStyle = '#ffffff'; g.fillRect(0, 60, 256, 5);
    [16, 64, 208].forEach((x) => { g.fillStyle = '#2d4a63'; g.fillRect(x, 22, 34, 18); g.fillStyle = '#ffffff'; g.fillRect(x + 16, 22, 2, 18); });
    g.fillStyle = '#d7dadc'; g.fillRect(112, 44, 76, 84);
    g.fillStyle = '#9ea4a8';
    for (let y = 48; y < 128; y += 6) g.fillRect(114, y, 72, 2);
    g.fillStyle = '#5d6469'; g.fillRect(110, 42, 80, 4);
  });
}

// barn walls: red boards, white trim, a window and a big door with a white cross brace
function barnWall(): THREE.CanvasTexture {
  return canvasTexture(256, 128, (g) => {
    g.fillStyle = '#b3392b'; g.fillRect(0, 0, 256, 128);
    g.fillStyle = 'rgba(0,0,0,0.16)';
    for (let x = 0; x < 256; x += 10) g.fillRect(x, 0, 2, 128);
    g.fillStyle = '#f5f2ec'; g.fillRect(0, 0, 256, 16); g.fillRect(0, 120, 256, 8);
    g.fillStyle = '#f5f2ec'; g.fillRect(28, 38, 40, 34); g.fillStyle = '#34485a'; g.fillRect(33, 43, 30, 24);
    g.fillStyle = '#f5f2ec'; g.fillRect(140, 34, 90, 90);
    g.fillStyle = '#8f2c21'; g.fillRect(146, 40, 78, 84);
    g.strokeStyle = '#f5f2ec'; g.lineWidth = 6;
    g.beginPath(); g.moveTo(146, 40); g.lineTo(224, 124); g.moveTo(224, 40); g.lineTo(146, 124); g.stroke();
  });
}

// metal roof sheets: ribs running down the slope
function ribbed(): THREE.CanvasTexture {
  return canvasTexture(128, 64, (g) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 64);
    for (let x = 0; x < 128; x += 8) { g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x, 0, 2, 64); g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(x + 2, 0, 1, 64); }
  });
}

// photovoltaic cells
function cells(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (g) => {
    const gr = g.createLinearGradient(0, 0, 128, 128);
    gr.addColorStop(0, '#2553b8'); gr.addColorStop(1, '#16367f');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    g.fillStyle = 'rgba(200,220,255,0.55)';
    for (let i = 0; i <= 128; i += 16) { g.fillRect(i, 0, 1.5, 128); g.fillRect(0, i, 128, 1.5); }
    g.fillStyle = '#e8edf3'; g.fillRect(0, 0, 128, 3); g.fillRect(0, 125, 128, 3);
  });
}

// a white post-and-rail fence along a traced outline, following the ground
function fence(points: P2[], hAt: (x: number, y: number) => number, mat: THREE.Material): THREE.Mesh {
  const parts: THREE.BufferGeometry[] = [];
  const ring = points.concat([points[0]]);
  for (let i = 0; i + 1 < ring.length; i++) {
    const [ax0, ay0] = ring[i], [bx, by] = ring[i + 1];
    const len = Math.hypot(bx - ax0, by - ay0);
    const n = Math.max(1, Math.round(len / 5));
    for (let k = 0; k < n; k++) {
      const x0 = ax0 + ((bx - ax0) * k) / n, y0 = ay0 + ((by - ay0) * k) / n;
      const x1 = ax0 + ((bx - ax0) * (k + 1)) / n, y1 = ay0 + ((by - ay0) * (k + 1)) / n;
      const g0 = hAt(x0, y0), g1 = hAt(x1, y1), seg = Math.hypot(x1 - x0, y1 - y0), ry = -Math.atan2(y1 - y0, x1 - x0);
      parts.push(boxAt(0.45, 2.6, 0.45, x0 - W / 2, g0 + 1.3, y0 - H / 2));
      [1.1, 2.1].forEach((h) => parts.push(boxAt(seg, 0.28, 0.2, (x0 + x1) / 2 - W / 2, (g0 + g1) / 2 + h, (y0 + y1) / 2 - H / 2, 0, ry)));
    }
  }
  return partsMesh(parts, mat);
}

// a gabled roof (ridge along x) over a block of length l and width w, eaves at y0, with optional end gables
function gabled(l: number, w: number, y0: number, rise: number, roofMat: THREE.Material, gableMat: THREE.Material | null, x = 0, z = 0): THREE.Object3D[] {
  const roof = new THREE.Mesh(roofGeometry(), roofMat);
  roof.scale.set(l + 1.4, rise, w + 1.6);
  roof.position.set(x, y0 - 0.1, z);
  const out: THREE.Object3D[] = [roof];
  if (gableMat) {
    const gab = new THREE.Mesh(gableGeometry(), gableMat);
    gab.scale.set(l, rise * 0.96, w);
    gab.position.set(x, y0, z);
    out.push(gab);
  }
  return out;
}

// a block whose long walls and end walls each repeat their texture to their own length
function walled(l: number, h: number, w: number, wall: (len: number) => THREE.Material, top: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(l, h, w), [wall(w), wall(w), top, top, wall(l), wall(l)]);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

interface Label { el: HTMLDivElement; pos: THREE.Vector3; kind: 'field' | 'feature' | 'marker'; id?: number; w: number; h: number }
// labels that would sit on top of a nearer or more important one are hidden: markers first, then land features, then fields
const LABEL_RANK: Record<Label['kind'], number> = { marker: 0, feature: 1, field: 2 };
interface Ctx {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight; world: THREE.Group; dynamic: THREE.Group; fieldMeshes: THREE.Mesh[]; pins: THREE.Object3D[]; labels: Label[];
  hover: number | null; dirty: boolean; fly: { from: THREE.Vector3; to: THREE.Vector3; t0: number } | null; tex: THREE.Texture;
  water: THREE.MeshStandardMaterial[]; hAt: (x: number, y: number) => number; base: THREE.MeshBasicMaterial | null;
  night: THREE.MeshStandardMaterial[];
  moved: boolean;
}

function disposeTree(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    const free = (y: THREE.Material) => {
      const t = y as THREE.MeshStandardMaterial;
      // the photo is shared by every rebuild (userData.shared); textures made for one build go with it
      if (t.map && !t.map.userData.shared) t.map.dispose();
      if (t.emissiveMap) t.emissiveMap.dispose();
      y.dispose();
    };
    if (Array.isArray(mat)) mat.forEach(free); else if (mat) free(mat);
  });
}

export default function FarmMap3D(props: FarmMap3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const labelHost = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const live = useRef(props);
  live.current = props;
  const ctx = useRef<Ctx | null>(null);

  // ------------------------------------------------------------ renderer, camera, lights (once)
  useEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (e) {
      setFailed(true);
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 2, 9000);
    camera.position.set(0, 1900, 900);

    const hemi = new THREE.HemisphereLight('#eaf4ff', '#56653f', 0.75);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight('#fff1d6', 1.05);
    sun.position.set(-650, 900, -420);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.6;
    const sc = sun.shadow.camera;
    sc.left = -1000; sc.right = 1000; sc.top = 760; sc.bottom = -760; sc.near = 10; sc.far = 3200;
    scene.add(sun);

    const tex = new THREE.TextureLoader().load(live.current.image, () => { if (ctx.current) ctx.current.dirty = true; });
    tex.encoding = THREE.sRGBEncoding;
    tex.userData.shared = true;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const world = new THREE.Group();
    const dynamic = new THREE.Group();
    scene.add(world, dynamic);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = 1.38;
    controls.minDistance = 40;
    controls.maxDistance = 2600;
    controls.screenSpacePanning = false;
    controls.autoRotateSpeed = 0.5;
    controls.addEventListener('change', () => {
      const t = controls.target;
      t.x = Math.max(-W / 2, Math.min(W / 2, t.x));
      t.z = Math.max(-H / 2, Math.min(H / 2, t.z));
      t.y = 0;
      if (ctx.current) ctx.current.dirty = true;
    });

    const c: Ctx = { renderer, scene, camera, controls, sun, hemi, world, dynamic, fieldMeshes: [], pins: [], labels: [], hover: null, dirty: true,
      fly: { from: camera.position.clone(), to: homeFor(live.current.width, live.current.height), t0: performance.now() }, tex, water: [], hAt: () => 0,
      base: null, night: [], moved: false };
    // once the user turns, pans or zooms, a resize keeps their view; until then it re-frames the farm
    controls.addEventListener('start', () => { c.moved = true; });
    ctx.current = c;

    // picking
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    const pick = (e: PointerEvent): THREE.Intersection | null => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects(c.pins.concat(c.fieldMeshes), false);
      return hits.length ? hits[0] : null;
    };
    const onMove = (e: PointerEvent) => {
      if (e.buttons) return;
      const hit = pick(e);
      const id = hit && hit.object.userData.fieldId !== undefined ? (hit.object.userData.fieldId as number) : null;
      const pin = hit && hit.object.userData.marker ? (hit.object.userData.marker as Marker3D) : null;
      renderer.domElement.style.cursor = (id !== null && live.current.onFieldClick) || (pin && pin.onClick) ? 'pointer' : 'grab';
      renderer.domElement.title = pin && pin.title ? pin.title : '';
      if (id !== c.hover) {
        c.hover = id;
        c.fieldMeshes.forEach((m) => { (m.material as THREE.MeshStandardMaterial).emissive.set(m.userData.fieldId === id ? '#4a4a4a' : '#000000'); });
        c.dirty = true;
        if (live.current.onHover) live.current.onHover(id);
      }
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; c.fly = null; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || e.button !== 0) { down = null; return; }
      down = null;
      const hit = pick(e);
      if (!hit) return;
      const pin = hit.object.userData.marker as Marker3D | undefined;
      if (pin && pin.onClick) { pin.onClick(); return; }
      const id = hit.object.userData.fieldId as number | undefined;
      if (id !== undefined && live.current.onFieldClick) live.current.onFieldClick(id);
    };
    const onLeave = () => { if (c.hover !== null) { c.hover = null; if (live.current.onHover) live.current.onHover(null); } };
    const cv = renderer.domElement;
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerdown', onDown);
    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointerleave', onLeave);

    // frame loop: fly-in, damping, the pond's shimmer, labels; renders only when something changed
    const v = new THREE.Vector3();
    renderer.setAnimationLoop((now: number) => {
      if (c.fly) {
        const t = Math.min(1, (now - c.fly.t0) / 1600);
        const e2 = 1 - Math.pow(1 - t, 3);
        camera.position.lerpVectors(c.fly.from, c.fly.to, e2);
        camera.lookAt(controls.target);
        c.dirty = true;
        if (t >= 1) c.fly = null;
      }
      controls.update();
      if (c.water.length && (now % 120) < 20) {
        const k = 0.5 + 0.5 * Math.sin(now / 900);
        c.water.forEach((m) => { m.emissiveIntensity = 0.08 + 0.06 * k; });
        c.dirty = true;
      }
      if (!c.dirty && !controls.autoRotate) return;
      c.dirty = false;
      renderer.render(scene, camera);
      const lw = cv.clientWidth, lh = cv.clientHeight;
      const dist = camera.position.distanceTo(controls.target);
      const p = live.current;
      const shown: { x: number; y: number; w: number; h: number; z: number; l: Label }[] = [];
      c.labels.forEach((l) => {
        v.copy(l.pos).project(camera);
        const vis = v.z < 1 && v.x > -1.05 && v.x < 1.05 && v.y > -1.05 && v.y < 1.05 &&
          (l.kind !== 'field' || (p.showLabels && (dist < 1100 || l.id === c.hover)));
        // the bottom band holds the legend, so labels there would be half covered
        const sy = ((1 - v.y) / 2) * lh;
        if (vis && sy < lh - 46) shown.push({ x: ((v.x + 1) / 2) * lw, y: sy, w: l.w, h: l.h, z: v.z, l });
        else l.el.style.display = 'none';
      });
      // the hovered field always wins, then by rank, then nearer first
      shown.sort((a, b) => (Number(b.l.id === c.hover && b.l.kind === 'field') - Number(a.l.id === c.hover && a.l.kind === 'field')) ||
        LABEL_RANK[a.l.kind] - LABEL_RANK[b.l.kind] || a.z - b.z);
      const kept: typeof shown = [];
      shown.forEach((s) => {
        const hit = kept.some((k) => Math.abs(k.x - s.x) * 2 < k.w + s.w + 4 && Math.abs(k.y - s.y) * 2 < k.h + s.h + 2);
        s.l.el.style.display = hit ? 'none' : '';
        if (hit) return;
        kept.push(s);
        s.l.el.style.transform = `translate(-50%, -50%) translate(${s.x}px, ${s.y}px)`;
      });
    });

    return () => {
      renderer.setAnimationLoop(null);
      cv.removeEventListener('pointermove', onMove);
      cv.removeEventListener('pointerdown', onDown);
      cv.removeEventListener('pointerup', onUp);
      cv.removeEventListener('pointerleave', onLeave);
      controls.dispose();
      disposeTree(scene);
      if (scene.background instanceof THREE.Texture) scene.background.dispose();
      tex.dispose();
      renderer.dispose();
      if (cv.parentNode) cv.parentNode.removeChild(cv);
      ctx.current = null;
    };
  }, []);

  // ------------------------------------------------------------ size, sky, spin, reset
  useEffect(() => {
    const c = ctx.current;
    if (!c || !props.width || !props.height) return;
    c.renderer.setSize(props.width, props.height);
    c.camera.aspect = props.width / props.height;
    c.camera.updateProjectionMatrix();
    if (!c.moved) c.fly = { from: c.camera.position.clone(), to: homeFor(props.width, props.height), t0: performance.now() };
    c.dirty = true;
  }, [props.width, props.height]);

  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (c.scene.background instanceof THREE.Texture) c.scene.background.dispose();
    c.scene.background = skyTexture(props.dark);
    c.scene.fog = new THREE.Fog(horizon(props.dark), 1900, 5200);
    if (c.base) c.base.color.copy(horizonColour(props.dark));
    c.night.forEach((m) => { m.emissiveIntensity = props.dark ? 1.6 : 0; });
    // dark: a cool dusk light, still bright enough to read the photo, in which the house windows glow
    c.hemi.intensity = props.dark ? 0.42 : 0.75;
    c.hemi.color.set(props.dark ? '#b8c8ff' : '#eaf4ff');
    c.sun.intensity = props.dark ? 0.5 : 1.05;
    c.sun.color.set(props.dark ? '#c4d2ff' : '#fff1d6');
    c.dirty = true;
  }, [props.dark]);

  useEffect(() => { const c = ctx.current; if (c) c.controls.autoRotate = props.autoRotate; }, [props.autoRotate]);

  useEffect(() => {
    const c = ctx.current;
    if (!c || !props.resetKey) return;
    c.controls.target.set(0, 0, 0);
    c.fly = { from: c.camera.position.clone(), to: homeFor(c.renderer.domElement.clientWidth, c.renderer.domElement.clientHeight), t0: performance.now() };
    c.moved = false;
  }, [props.resetKey]);

  // ------------------------------------------------------------ the world: terrain, trees, houses, buildings, water, roads
  const { model, roads, features } = props;
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.world.children.slice().forEach((o) => { c.world.remove(o); disposeTree(o); });
    c.water = [];
    const hAt = heightFn(model);
    c.hAt = hAt;
    const add = (o: THREE.Object3D) => { c.world.add(o); return o; };

    // terrain draped with the photo, on a soil slab
    const t = model ? model.terrain : { cols: 2, rows: 2, h: [0, 0, 0, 0], step: W };
    const tg = new THREE.PlaneGeometry(W, H, t.cols - 1, t.rows - 1);
    tg.rotateX(-Math.PI / 2);
    const pos = tg.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setY(i, model ? t.h[i] || 0 : 0);
    tg.computeVertexNormals();
    const ground = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ map: c.tex, roughness: 0.95, metalness: 0 }));
    ground.receiveShadow = true;
    add(ground);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(W, SLAB, H), [
      new THREE.MeshStandardMaterial({ color: '#5d4a36', roughness: 1 }), new THREE.MeshStandardMaterial({ color: '#5d4a36', roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: '#4a3b2b', roughness: 1 }), new THREE.MeshStandardMaterial({ color: '#4a3b2b', roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: '#6b5640', roughness: 1 }), new THREE.MeshStandardMaterial({ color: '#6b5640', roughness: 1 })]);
    slab.position.y = -SLAB / 2 - 3;
    add(slab);
    c.base = new THREE.MeshBasicMaterial({ color: horizonColour(live.current.dark), toneMapped: false });
    const base = new THREE.Mesh(new THREE.CircleGeometry(W * 4, 64), c.base);
    base.rotation.x = -Math.PI / 2;
    base.position.y = -SLAB - 40;
    add(base);

    // trees: three kinds (lobed broadleaf, round crown, layered conifer), each tree coloured from the photo, on tapered trunks
    if (model && model.trees.length) {
      const leaf = new THREE.MeshStandardMaterial({ roughness: 0.82, flatShading: true, vertexColors: true });
      const kinds = [broadleafGeometry(), roundGeometry(), coniferGeometry()];
      const kindOf = model.trees.map((tr) => {
        const c3 = new THREE.Color('#' + tr[3]);
        const hsl = { h: 0, s: 0, l: 0 };
        c3.getHSL(hsl);
        const r = hash3(tr[0], tr[1], 1);
        // darker, bluer greens read as conifers; the rest are broadleaves of two shapes
        if (hsl.l < 0.26 && hsl.h > 0.27 && r < 0.55) return 2;
        return r < 0.5 ? 0 : 1;
      });
      const counts = [0, 0, 0];
      kindOf.forEach((k) => { counts[k]++; });
      const crowns = kinds.map((g, k) => new THREE.InstancedMesh(g, leaf, Math.max(1, counts[k])));
      crowns.forEach((m) => { m.count = 0; });
      const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.5, 1, 6, 1),
        new THREE.MeshStandardMaterial({ color: '#5b4331', roughness: 1, flatShading: true }), model.trees.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0), tilt = new THREE.Quaternion(), ax = new THREE.Vector3();
      model.trees.forEach((tr, i) => {
        const [x, y, sc, hex] = tr;
        const k = kindOf[i];
        const g = hAt(x, y), r = 4.4 * sc;
        const trunkH = k === 2 ? 1.6 * sc + 0.8 : 3.0 * sc + 1;
        // a slight lean and a random turn, so the woods do not look stamped
        q.setFromAxisAngle(up, hash3(x, y, 2) * 6.28);
        ax.set(hash3(x, y, 3) - 0.5, 0, hash3(x, y, 4) - 0.5).normalize();
        tilt.setFromAxisAngle(ax, (hash3(x, y, 5) - 0.5) * 0.12);
        q.premultiply(tilt);
        const tall = k === 2 ? 1.55 : 0.92 + hash3(x, y, 6) * 0.22;
        const wide = k === 2 ? 0.72 : 1;
        p.set(x - W / 2, g + trunkH + r * tall * 0.8, y - H / 2);
        s.set(r * wide, r * tall, r * wide);
        const mesh = crowns[k];
        mesh.setMatrixAt(mesh.count, m4.compose(p, q, s));
        col.set('#' + hex);
        if (k === 2) col.offsetHSL(0.03, -0.05, -0.03);
        mesh.setColorAt(mesh.count, col);
        mesh.count++;
        p.set(x - W / 2, g + trunkH / 2, y - H / 2);
        s.set(sc * 0.9 + 0.35, trunkH + r * 0.4, sc * 0.9 + 0.35);
        trunks.setMatrixAt(i, m4.compose(p, q, s));
      });
      crowns.forEach((m) => { m.castShadow = true; m.receiveShadow = true; add(m); });
      trunks.castShadow = true;
      add(trunks);
    }

    // houses found on the photo: plastered walls with windows and a door (two storeys for the bigger ones), a tiled roof with
    // overhanging eaves along the long side, gables, chimneys, solar panels on some roofs; the windows light up at night
    c.night = [];
    // roofs found on the photo inside a modelled building, the barns or the pasture (where white cattle look like roofs)
    // are not houses: those places have their own models
    const own = features.filter((ft) => ft.points.length > 2 && (ft.kind === 'building' || ft.kind === 'livestock' || ft.kind === 'greenhouse'));
    const homes = model ? model.houses.filter((hs) => !own.some((ft) => inside(hs[0], hs[1], ft.points))) : [];
    if (homes.length) {
      const night = live.current.dark ? 1.6 : 0;
      const wallMat = (storeys: number) => {
        const m = new THREE.MeshStandardMaterial({ map: facade(storeys, false), roughness: 0.85, emissive: '#ffffff',
          emissiveMap: facade(storeys, true), emissiveIntensity: night });
        c.night.push(m);
        return m;
      };
      const small = homes.filter((hs) => Math.max(hs[2], hs[3]) <= 16);
      const big = homes.filter((hs) => Math.max(hs[2], hs[3]) > 16);
      const n = homes.length;
      const box = new THREE.BoxGeometry(1, 1, 1);
      const walls1 = new THREE.InstancedMesh(box, wallMat(1), Math.max(1, small.length));
      const walls2 = new THREE.InstancedMesh(box, wallMat(2), Math.max(1, big.length));
      const tileTex = tiles();
      tileTex.wrapS = tileTex.wrapT = THREE.RepeatWrapping;
      const roofs = new THREE.InstancedMesh(roofGeometry(), new THREE.MeshStandardMaterial({ map: tileTex, roughness: 0.92, side: THREE.DoubleSide }), n);
      const gables = new THREE.InstancedMesh(gableGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide }), n);
      const chimneys = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#8a4b3b', roughness: 0.9 }), n);
      const panels = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#1d3557', roughness: 0.25,
        metalness: 0.6, emissive: '#0b1d3a', emissiveIntensity: 0.4 }), n);
      const plinths = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#a39d92', roughness: 1 }), n);
      [walls1, walls2].forEach((m) => { m.count = 0; });
      chimneys.count = 0;
      panels.count = 0;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qx = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      const col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0), xAxis = new THREE.Vector3(1, 0, 0), off = new THREE.Vector3();
      const PLASTER = ['#f6f1e7', '#f3ead6', '#ece7df', '#f7efe0', '#e9e4da'];
      const RED = ['#9c2f1c', '#a83a22', '#8e2a1b', '#b0472a'], SLATE = ['#3f4a57', '#36414d', '#4a5562', '#2f3a46'];
      // a point on the house in its own frame (x along the ridge), turned to the world
      const place = (cx: number, cz: number, lx: number, ly: number, lz: number, rot: number) => {
        off.set(lx, 0, lz).applyAxisAngle(up, rot);
        return p.set(cx + off.x, ly, cz + off.z);
      };
      homes.forEach((hs, i) => {
        const [x, y, w, d, kind] = hs;
        const long = Math.max(w, d) * 0.85, short = Math.min(w, d) * 0.85;
        const rot = d > w ? Math.PI / 2 : 0;
        const two = Math.max(w, d) > 16;
        const g = hAt(x, y), wh = two ? 8 : 5.2, roofH = Math.min(5.5, short * 0.36);
        const cx = x - W / 2, cz = y - H / 2;
        q.setFromAxisAngle(up, rot);
        const tint = PLASTER[Math.floor(hash3(x, y, 7) * PLASTER.length)];
        // walls
        const wm = two ? walls2 : walls1;
        wm.setMatrixAt(wm.count, m4.compose(p.set(cx, g + wh / 2, cz), q, s.set(long, wh, short)));
        wm.setColorAt(wm.count, col.set(tint));
        wm.count++;
        plinths.setMatrixAt(i, m4.compose(p.set(cx, g + 0.4, cz), q, s.set(long + 0.5, 0.8, short + 0.5)));
        // roof with eaves, gables under it
        roofs.setMatrixAt(i, m4.compose(p.set(cx, g + wh - 0.15, cz), q, s.set(long + 1.6, roofH, short + 1.8)));
        const pal = kind === 'r' ? RED : SLATE;
        roofs.setColorAt(i, col.set(pal[Math.floor(hash3(x, y, 8) * pal.length)]));
        gables.setMatrixAt(i, m4.compose(p.set(cx, g + wh, cz), q, s.set(long, roofH * 0.95, short)));
        gables.setColorAt(i, col.set(tint));
        // a chimney on most houses, near one end of the ridge
        if (hash3(x, y, 9) < 0.7) {
          const end = (hash3(x, y, 10) < 0.5 ? -1 : 1) * long * 0.28;
          place(cx, cz, end, 0, -short * 0.12, rot);
          p.y = g + wh + roofH * 0.75;
          chimneys.setMatrixAt(chimneys.count++, m4.compose(p, q, s.set(1.2, roofH * 0.9 + 1.4, 1.2)));
        }
        // solar panels on the south-facing slope of about a third of the houses
        if (hash3(x, y, 11) < 0.35 && long > 8) {
          const slope = Math.atan2(roofH, (short + 1.8) / 2);
          place(cx, cz, 0, 0, (short + 1.8) * 0.25, rot);
          p.y = g + wh - 0.15 + roofH * 0.5 + 0.25;
          qx.setFromAxisAngle(xAxis, slope);
          const qq = q.clone().multiply(qx);
          panels.setMatrixAt(panels.count++, m4.compose(p, qq, s.set(long * 0.6, 0.25, (short + 1.8) * 0.34)));
        }
      });
      [walls1, walls2, roofs, gables, chimneys, panels, plinths].forEach((m) => { m.castShadow = true; m.receiveShadow = true; add(m); });
    }

    // buildings modelled on their traced outlines, each in its own frame: x along the long side, z across (towards the south)
    const glass = new THREE.MeshPhysicalMaterial({ color: '#cfeaff', transparent: true, opacity: 0.34, roughness: 0.05, metalness: 0.2,
      clearcoat: 1, side: THREE.DoubleSide, depthWrite: false });
    const frame = new THREE.MeshStandardMaterial({ color: '#e4e8ec', metalness: 0.55, roughness: 0.35 });
    const steel = new THREE.MeshStandardMaterial({ color: '#c9d0d6', metalness: 0.75, roughness: 0.3 });
    const dark = new THREE.MeshStandardMaterial({ color: '#4b5560', metalness: 0.4, roughness: 0.5 });
    const concrete = new THREE.MeshStandardMaterial({ color: '#c8c6bf', roughness: 1 });
    const white = new THREE.MeshStandardMaterial({ color: '#f4f5f3', roughness: 0.8 });
    const pv = new THREE.MeshStandardMaterial({ color: '#1f4aa8', metalness: 0.6, roughness: 0.25, emissive: '#0b1d4a', emissiveIntensity: 0.25 });
    const fenceMat = new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.8 });
    const darkGlass = new THREE.MeshStandardMaterial({ color: '#203b52', metalness: 0.5, roughness: 0.15 });
    const lit = (make: () => THREE.CanvasTexture, glowMake: () => THREE.CanvasTexture, len: number, seg: number) => {
      const m = new THREE.MeshStandardMaterial({ map: along(make, len, seg), roughness: 0.8, emissive: '#ffffff',
        emissiveMap: along(glowMake, len, seg), emissiveIntensity: live.current.dark ? 1.4 : 0 });
      c.night.push(m);
      return m;
    };
    const plain = (make: () => THREE.CanvasTexture, len: number, seg: number) => new THREE.MeshStandardMaterial({ map: along(make, len, seg), roughness: 0.85 });
    const roofOf = (colour: string, make: () => THREE.CanvasTexture) => {
      const t = make();
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return new THREE.MeshStandardMaterial({ color: colour, map: t, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide });
    };
    const place = (grp: THREE.Group, ax: ReturnType<typeof axisOf>, g0: number) => {
      grp.position.set(ax.c[0] - W / 2, g0, ax.c[1] - H / 2);
      grp.rotation.y = yaw(ax.u);
      // glass lets the light through: it neither casts nor takes shadows
      grp.traverse((o) => { const t = (o as THREE.Mesh).material as THREE.Material | undefined; o.castShadow = o.receiveShadow = !(t && !Array.isArray(t) && t.transparent); });
      add(grp);
    };
    features.forEach((ft) => {
      if (ft.points.length < 3) return;
      const ax = axisOf(ft.points);
      const g0 = hAt(ax.c[0], ax.c[1]);
      const L = ax.hl * 2 * 0.9, D = ax.hw * 2 * 0.86;
      const grp = new THREE.Group();
      if (ft.kind === 'greenhouse') {
        // three glass bays with barrel roofs, solar strips on the roofs, a glazing grid, crops inside, an entrance hall on the
        // south side and water tanks at the east end
        const bays = 3, bw = D / bays, wallH = 7, hv = 0.72, rise = (bw / 2) * hv;
        const frames: THREE.BufferGeometry[] = [], strips: THREE.BufferGeometry[] = [];
        const crops: THREE.BufferGeometry[][] = [[], [], []];
        grp.add(partsMesh([boxAt(L + 3, 1.4, D + 3, 0, -0.2, 0)], concrete));
        for (let i = 0; i < bays; i++) {
          const off = -D / 2 + bw * (i + 0.5);
          const vault = new THREE.Mesh(new THREE.CylinderGeometry(bw / 2, bw / 2, L, 28, 1, true, 0, Math.PI).scale(hv, 1, 1).rotateZ(Math.PI / 2), glass);
          vault.position.set(0, wallH, off);
          const wall = new THREE.Mesh(new THREE.BoxGeometry(L, wallH, bw), glass);
          wall.position.set(0, wallH / 2, off);
          grp.add(vault, wall);
          const nr = Math.max(6, Math.round(L / 9));
          for (let k = 0; k <= nr; k++) {
            const x = -L / 2 + (L * k) / nr;
            frames.push(new THREE.TorusGeometry(bw / 2, 0.3, 4, 18, Math.PI).scale(1, hv, 1).rotateY(Math.PI / 2).translate(x, wallH, off));
            [-1, 1].forEach((sd) => frames.push(boxAt(0.35, wallH, 0.35, x, wallH / 2, off + (sd * bw) / 2)));
          }
          [-1, 1].forEach((sd) => {
            frames.push(boxAt(L, 0.5, 0.7, 0, wallH, off + (sd * bw) / 2));
            frames.push(boxAt(L, 0.25, 0.3, 0, wallH * 0.45, off + (sd * bw) / 2));
            const ne = Math.max(3, Math.round(bw / 4));
            for (let k = 0; k <= ne; k++) frames.push(boxAt(0.3, wallH, 0.3, (sd * L) / 2, wallH / 2, off - bw / 2 + (bw * k) / ne));
            // a strip of solar panels on each side of the ridge
            const zz = sd * bw * 0.2, yy = wallH + rise * Math.sqrt(1 - Math.pow(zz / (bw / 2), 2)) + 0.3;
            strips.push(boxAt(L * 0.9, 0.3, bw * 0.26, 0, yy, off + zz, sd * 0.3));
          });
          for (let r = 0; r < 4; r++) crops[(i + r) % 3].push(boxAt(L * 0.86, 1.3, bw * 0.11, 0, 1.2, off - bw * 0.33 + r * bw * 0.22));
        }
        grp.add(partsMesh(frames, frame), partsMesh(strips, pv));
        ['#3f8f3d', '#79b648', '#d0607f'].forEach((col, k) => {
          if (crops[k].length) grp.add(partsMesh(crops[k], new THREE.MeshStandardMaterial({ color: col, roughness: 0.9 })));
        });
        // the entrance hall with its display screen
        const ez = D / 2 + 3;
        grp.add(partsMesh([boxAt(20, 10, 7, 0, 5, ez), boxAt(23, 0.8, 9, 0, 10.2, ez)], white));
        grp.add(partsMesh([boxAt(14, 5.5, 0.3, 0, 3.4, ez + 3.6)], darkGlass));
        grp.add(partsMesh([boxAt(9, 2.6, 0.25, 0, 7.8, ez + 3.65)], new THREE.MeshStandardMaterial({ color: '#0e2e44', emissive: '#29b6d8', emissiveIntensity: 0.9 })));
        // water tanks
        const tanks: THREE.BufferGeometry[] = [];
        [-1, 0, 1].forEach((k) => {
          tanks.push(new THREE.CylinderGeometry(3, 3, 11, 20).translate(L / 2 + 6, 5.5, k * 7));
          tanks.push(new THREE.SphereGeometry(3, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(L / 2 + 6, 11, k * 7));
        });
        grp.add(partsMesh(tanks, steel));
        grp.add(partsMesh([boxAt(0.6, 0.6, 14, L / 2 + 2.5, 2, 0), boxAt(4, 0.6, 0.6, L / 2 + 4.5, 2, 0)], dark));
        place(grp, ax, g0);
      } else if (ft.code === 'FUEL') {
        // three tanks on a bund with steel bands, ladders, a catwalk along the tops, pipework and a pump house
        const r = Math.min(ax.hw * 0.42, ax.hl * 0.3);
        grp.add(partsMesh([boxAt(L + 2, 1, D + 2, 0, 0, 0)], concrete));
        const tanks: THREE.BufferGeometry[] = [], bands: THREE.BufferGeometry[] = [], rails: THREE.BufferGeometry[] = [];
        const tops: number[] = [];
        [-1, 0, 1].forEach((k, i) => {
          const h = 19 + i * 2, x = k * r * 2.25;
          tops.push(h);
          tanks.push(new THREE.CylinderGeometry(r, r, h, 24).translate(x, h / 2 + 0.5, 0));
          tanks.push(new THREE.ConeGeometry(r * 1.04, 3.5, 24).translate(x, h + 2.25, 0));
          [0.3, 0.62, 0.9].forEach((f) => bands.push(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.6, 24, 1, true).translate(x, h * f, 0)));
          rails.push(boxAt(0.2, h, 0.9, x + r + 0.15, h / 2 + 0.5, 0));
          rails.push(new THREE.CylinderGeometry(0.4, 0.4, D * 0.6, 8).rotateX(Math.PI / 2).translate(x, 1.6, D * 0.3 + 0.2));
        });
        rails.push(boxAt(r * 4.5, 0.4, 1.4, 0, Math.min(...tops) + 0.7, 0));
        rails.push(boxAt(r * 4.5, 1, 0.15, 0, Math.min(...tops) + 1.4, 0.7));
        grp.add(partsMesh(tanks, steel), partsMesh(bands, dark), partsMesh(rails, dark));
        grp.add(walled(7, 4, 5, (len) => plain(() => hallWall('#c9473a'), len, 12), white).translateX(-L / 2 + 4).translateY(2.4).translateZ(D / 2 - 3));
        place(grp, ax, g0);
      } else if (ft.code === 'SOL') {
        // four rows of panel tables on legs, tilted to the south, inverter cabinets and a fence
        const rows = 4, depth = (D / rows) * 0.5, tilt = 0.35, legH = 2.2;
        const tex = along(cells, L * 0.92, 10);
        tex.repeat.y = 2;
        const top = new THREE.MeshStandardMaterial({ map: tex, metalness: 0.5, roughness: 0.25, emissive: '#0b1d4a', emissiveIntensity: 0.2 });
        const legs: THREE.BufferGeometry[] = [];
        for (let i = 0; i < rows; i++) {
          const off = -D / 2 + (D * (i + 0.5)) / rows;
          const row = new THREE.Mesh(new THREE.BoxGeometry(L * 0.92, 0.4, depth), [frame, frame, top, frame, frame, frame]);
          row.rotation.x = tilt;
          row.position.set(0, legH, off);
          grp.add(row);
          const n = Math.max(3, Math.round(L / 12));
          for (let k = 0; k <= n; k++) {
            const x = -L * 0.44 + (L * 0.88 * k) / n;
            const dz = (depth / 2) * Math.cos(tilt) * 0.85, dy = (depth / 2) * Math.sin(tilt) * 0.85;
            legs.push(boxAt(0.3, legH + dy, 0.3, x, (legH + dy) / 2, off - dz));
            legs.push(boxAt(0.3, Math.max(0.4, legH - dy), 0.3, x, Math.max(0.4, legH - dy) / 2, off + dz));
          }
        }
        grp.add(partsMesh(legs, steel));
        grp.add(partsMesh([boxAt(3, 4, 2.4, L * 0.38, 2, D * 0.5), boxAt(3, 4, 2.4, L * 0.38 + 3.6, 2, D * 0.5)], white));
        place(grp, ax, g0);
        add(fence(ft.points, hAt, fenceMat));
      } else if (ft.code === 'SPP') {
        // the seed processing hall: white walls with windows and loading doors, a glazed clerestory along the roof carrying
        // solar panels, an office wing at the east end, rooftop plant
        const hallL = L * 0.78, wingL = L - hallL, h = 9;
        grp.add(partsMesh([boxAt(L + 4, 1, D + 4, 0, 0, 0)], concrete));
        grp.add(walled(hallL, h, D, (len) => plain(() => hallWall('#d9dcdf'), len, 22), white).translateX(-L / 2 + hallL / 2).translateY(h / 2 + 0.5));
        grp.add(walled(wingL, h + 1, D * 0.86, (len) => lit(() => officeWall(2, false), () => officeWall(2, true), len, 14), white)
          .translateX(L / 2 - wingL / 2).translateY((h + 1) / 2 + 0.5));
        const cl = new THREE.Mesh(new THREE.BoxGeometry(hallL * 0.86, 3.4, D * 0.36), glass);
        cl.position.set(-L / 2 + hallL / 2, h + 0.5 + 1.7, 0);
        grp.add(cl);
        const pvs: THREE.BufferGeometry[] = [];
        [-1, 1].forEach((sd) => pvs.push(boxAt(hallL * 0.84, 0.3, D * 0.22, -L / 2 + hallL / 2, h + 0.5 + 4.1, (sd * D) * 0.1, sd * 0.3)));
        grp.add(partsMesh(pvs, pv));
        grp.add(partsMesh([boxAt(hallL * 0.86, 0.4, 0.4, -L / 2 + hallL / 2, h + 4.3, 0)], frame));
        grp.add(partsMesh([boxAt(4, 2, 3, L / 2 - wingL * 0.5, h + 2.5, -D * 0.15), boxAt(3, 1.6, 3, L / 2 - wingL * 0.5 + 5, h + 2.3, D * 0.12)], steel));
        place(grp, ax, g0);
      } else if (ft.code === 'OFF') {
        // the office and laboratory: three storeys of glazing, a parapet, rooftop units and a stair core, an entrance canopy
        const h = 13;
        grp.add(partsMesh([boxAt(L + 4, 1, D + 4, 0, 0, 0)], concrete));
        grp.add(walled(L * 0.92, h, D * 0.8, (len) => lit(() => officeWall(3, false), () => officeWall(3, true), len, 12), white).translateY(h / 2 + 0.5));
        const pw = L * 0.92, pd = D * 0.8;
        grp.add(partsMesh([boxAt(pw + 0.6, 1.2, 0.6, 0, h + 1, pd / 2), boxAt(pw + 0.6, 1.2, 0.6, 0, h + 1, -pd / 2),
          boxAt(0.6, 1.2, pd, pw / 2, h + 1, 0), boxAt(0.6, 1.2, pd, -pw / 2, h + 1, 0), boxAt(10, 4, 7, -pw * 0.25, h + 2.5, 0)], white));
        grp.add(partsMesh([boxAt(5, 2.2, 4, pw * 0.15, h + 1.6, -pd * 0.15), boxAt(5, 2.2, 4, pw * 0.3, h + 1.6, -pd * 0.15),
          boxAt(7, 1.2, 4, pw * 0.22, h + 1.1, pd * 0.2)], new THREE.MeshStandardMaterial({ color: '#7fa7d6', metalness: 0.4, roughness: 0.4 })));
        grp.add(partsMesh([boxAt(10, 0.6, 5, 0, 5, pd / 2 + 2.4), boxAt(0.4, 5, 0.4, -4.5, 2.5, pd / 2 + 4.6), boxAt(0.4, 5, 0.4, 4.5, 2.5, pd / 2 + 4.6)], frame));
        place(grp, ax, g0);
      } else if (ft.code === 'WSH') {
        // the machinery workshop: three stepped sheds, red below and white above with roller doors, ribbed blue-grey roofs
        const n = 3, sl = L / n, sw = D * 0.78, h = 7;
        const roof = roofOf('#5f7d9c', ribbed);
        for (let i = 0; i < n; i++) {
          const x = -L / 2 + sl * (i + 0.5), z = (i - 1) * D * 0.08;
          grp.add(walled(sl * 0.98, h, sw, (len) => plain(() => hallWall('#b8382c'), len, 14), white).translateX(x).translateY(h / 2).translateZ(z));
          gabled(sl * 0.98, sw, h, 4, roof, white, x, z).forEach((o) => grp.add(o));
        }
        grp.add(partsMesh([boxAt(L + 6, 0.6, D * 0.5, 0, 0, D * 0.55)], concrete));
        place(grp, ax, g0);
      } else if (ft.code === 'BARN') {
        // two red barns with light ribbed roofs and ridge vents, the farmhouse between them
        const bl = L * 0.36, bd = D * 0.8, h = 6;
        const roof = roofOf('#d9dde0', ribbed);
        [-1, 1].forEach((sd) => {
          const x = sd * (L / 2 - bl / 2);
          grp.add(walled(bl, h, bd, (len) => plain(barnWall, len, 16), white).translateX(x).translateY(h / 2));
          gabled(bl, bd, h, 4.2, roof, new THREE.MeshStandardMaterial({ color: '#b3392b', roughness: 0.85, side: THREE.DoubleSide }), x, 0).forEach((o) => grp.add(o));
          grp.add(partsMesh([boxAt(bl * 0.6, 1.2, 1.6, x, h + 4.6, 0), boxAt(bl * 0.62, 0.3, 2.4, x, h + 5.3, 0)], white));
        });
        const hl = L * 0.18, hd = D * 0.62, hh = 8;
        grp.add(walled(hl, hh, hd, (len) => lit(() => facade(2, false), () => facade(2, true), len, 18), white).translateY(hh / 2));
        const tile = tiles();
        tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
        gabled(hl, hd, hh, 4.5, new THREE.MeshStandardMaterial({ color: '#8e2a1b', map: tile, roughness: 0.9, side: THREE.DoubleSide }), white, 0, 0)
          .forEach((o) => grp.add(o));
        place(grp, ax, g0);
      } else if (ft.kind === 'building') {
        const hgt = 10;
        const m = new THREE.Mesh(flatExtrude(ft.points, hgt, g0), [
          new THREE.MeshStandardMaterial({ color: '#cfd6dc', roughness: 0.55, metalness: 0.25 }),
          new THREE.MeshStandardMaterial({ color: '#eef0ee', roughness: 0.8 })]);
        m.castShadow = true;
        m.receiveShadow = true;
        add(m);
      } else if (ft.kind === 'water') {
        const mat = new THREE.MeshStandardMaterial({ color: '#2b86cf', roughness: 0.08, metalness: 0.35, transparent: true, opacity: 0.9,
          emissive: '#1a5f99', emissiveIntensity: 0.1 });
        c.water.push(mat);
        const m = new THREE.Mesh(flatExtrude(ft.points, 0.4, -1.4), mat);
        m.receiveShadow = true;
        add(m);
      } else if (ft.code === 'PAST') {
        add(fence(ft.points, hAt, fenceMat));
      }
    });

    // roads: ribbons following the terrain
    if (roads.length) {
      const verts: number[] = [];
      const idx: number[] = [];
      roads.forEach((rd) => {
        const [ax0, ay0] = rd.a, [bx, by] = rd.b;
        const len = Math.hypot(bx - ax0, by - ay0);
        if (len < 0.5) return;
        const nx = -(by - ay0) / len, ny = (bx - ax0) / len, hw = Math.max(1.6, rd.width_m / 2 / 2) * 1.6;
        const steps = Math.max(1, Math.ceil(len / 16));
        const start = verts.length / 3;
        for (let k = 0; k <= steps; k++) {
          const x = ax0 + ((bx - ax0) * k) / steps, y = ay0 + ((by - ay0) * k) / steps, g = Math.max(0, hAt(x, y)) + 0.45;
          verts.push(x + nx * hw - W / 2, g, y + ny * hw - H / 2, x - nx * hw - W / 2, g, y - ny * hw - H / 2);
          if (k) { const i0 = start + (k - 1) * 2; idx.push(i0, i0 + 2, i0 + 1, i0 + 1, i0 + 2, i0 + 3); }
        }
      });
      const rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      rg.setIndex(idx);
      rg.computeVertexNormals();
      const road = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ color: '#3b4148', roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 }));
      road.receiveShadow = true;
      add(road);
    }
    c.dirty = true;
  }, [model, roads, features]);

  // ------------------------------------------------------------ fields, feature outlines, pins and labels (rebuilt on change)
  const { fields, markers, opacity, showFeatures, featureLabels } = props;
  useEffect(() => {
    const c = ctx.current;
    const lh = labelHost.current;
    if (!c || !lh) return;
    c.dynamic.children.slice().forEach((o) => { c.dynamic.remove(o); disposeTree(o); });
    lh.innerHTML = '';
    c.fieldMeshes = [];
    c.pins = [];
    c.labels = [];
    const hAt = c.hAt;
    const addLabel = (text: string, pos: THREE.Vector3, kind: Label['kind'], id?: number) => {
      const d = document.createElement('div');
      d.className = 'fm3-lbl fm3-' + kind;
      d.textContent = text;
      lh.appendChild(d);
      c.labels.push({ el: d, pos, kind, id, w: d.offsetWidth, h: d.offsetHeight });
    };

    fields.forEach((f) => {
      if (f.points.length < 3) return;
      const [cx, cy] = centre(f.points);
      const g = Math.max(0, hAt(cx, cy));
      const depth = f.selected ? 4 : 0.9;
      const mat = new THREE.MeshStandardMaterial({ color: f.color, transparent: true, opacity: f.selected ? Math.min(0.85, opacity + 0.2) : Math.min(0.6, opacity),
        roughness: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
      const mesh = new THREE.Mesh(flatExtrude(f.points, depth, g + 0.2), mat);
      mesh.userData.fieldId = f.id;
      mesh.renderOrder = 2;
      c.dynamic.add(mesh);
      c.fieldMeshes.push(mesh);
      const pts = f.points.concat([f.points[0]]).map((p) => new THREE.Vector3(p[0] - W / 2, g + depth + 0.4, p[1] - H / 2));
      c.dynamic.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: f.selected ? '#ffe066' : '#ffffff', transparent: true, opacity: 0.85 })));
      addLabel(f.label, new THREE.Vector3(cx - W / 2, g + depth + 3, cy - H / 2), 'field', f.id);
    });

    if (showFeatures) {
      features.forEach((ft) => {
        if (ft.points.length < 3) return;
        if (ft.kind === 'parcel') {
          const pts = ft.points.concat([ft.points[0]]).map((p) => new THREE.Vector3(p[0] - W / 2, Math.max(0, hAt(p[0], p[1])) + 0.8, p[1] - H / 2));
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 4, gapSize: 3, transparent: true, opacity: 0.7 }));
          line.computeLineDistances();
          c.dynamic.add(line);
        } else if (featureLabels) {
          const [cx, cy] = centre(ft.points);
          const top = ft.kind === 'building' || ft.kind === 'greenhouse' ? 24 : 12;
          addLabel(ft.name, new THREE.Vector3(cx - W / 2, hAt(cx, cy) + top, cy - H / 2), 'feature');
        }
      });
    }

    // MapMarker pins: a stem and a coloured head standing on the ground
    markers.forEach((mk) => {
      const g = new THREE.Group();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 16, 6), new THREE.MeshStandardMaterial({ color: '#ffffff' }));
      stem.position.y = 8;
      const head = new THREE.Mesh(new THREE.SphereGeometry(4.2, 18, 12), new THREE.MeshStandardMaterial({ color: mk.color, emissive: mk.color, emissiveIntensity: 0.3 }));
      head.position.y = 18;
      head.castShadow = true;
      head.userData.marker = mk;
      stem.userData.marker = mk;
      g.add(stem, head);
      g.position.set(mk.x - W / 2, Math.max(0, hAt(mk.x, mk.y)), mk.y - H / 2);
      c.dynamic.add(g);
      c.pins.push(head, stem);
      if (mk.label) addLabel(mk.label, new THREE.Vector3(mk.x - W / 2, hAt(mk.x, mk.y) + 28, mk.y - H / 2), 'marker');
    });
    c.dirty = true;
  }, [fields, features, markers, opacity, showFeatures, featureLabels, model]);

  useEffect(() => { if (ctx.current) ctx.current.dirty = true; }, [props.showLabels]);

  if (failed) return <div className="fm3-fail">The 3D view needs WebGL, which this browser or graphics driver does not provide. The 2D map shows the same data.</div>;
  return (
    <div className="fm3" style={{ width: props.width, height: props.height }}>
      <div ref={host} className="fm3-canvas" />
      <div ref={labelHost} className="fm3-labels" aria-hidden="true" />
      {!props.model && <div className="fm3-note">Loading the 3D model…</div>}
    </div>
  );
}
