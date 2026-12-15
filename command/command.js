// Golden's Wasteland command map: RTS-style control of hired soldiers (GwInfantry) through the gw-command worker.
// Two views: "Planet" (the live map's 3D planet with your squad on it) and "Close-up" (metres round the squad:
// ground, your vehicles and stations as real blocks you can see inside, soldiers, enemies they can see).
import * as THREE from '../map/vendor/three-bundle.min.js';

const $ = (id) => document.getElementById(id);
const FACES = ['front', 'back', 'left', 'right', 'up', 'down'];
const PLANETS = '../map/planets/';
const TOKEN_KEY = 'gwcmd.token';

const cfg = { apiUrl: '', pollSeconds: 2, defaultPlanet: 'GWWastelandS4' };
const S = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  data: null, state: null, lastOk: 0, polling: false,
  view: 'local', mode: null, sel: new Set(), labels: true, xray: false, cut: 121,
  soldiers: new Map(), contacts: new Map(), grids: new Map(), shapes: new Map(), // id -> {key, mesh}
  logSeen: 0,
};

// =====================================================================================================================
// renderer + two scenes
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.localClippingEnabled = true;

// ---- planet scene (units: km, planet centre at 0)
const P = { scene: new THREE.Scene(), cam: new THREE.PerspectiveCamera(45, 1, 0.01, 1e6) };
P.scene.background = new THREE.Color(0x07050a);
P.controls = new THREE.OrbitControls(P.cam, canvas);
Object.assign(P.controls, { enableDamping: true, enablePan: false, rotateSpeed: 0.5, zoomSpeed: 1.2 });
P.scene.add(new THREE.HemisphereLight(0xfff1dc, 0x2a1a10, 0.9));
{ const sun = new THREE.DirectionalLight(0xffe6c0, 2.2); P.cam.add(sun); sun.position.set(-0.6, 0.8, 0.2); sun.target.position.set(0, 0, -1); P.cam.add(sun.target); }
P.scene.add(P.cam);
P.planet = new THREE.Group(); P.scene.add(P.planet);
P.marks = new THREE.Group(); P.scene.add(P.marks);

// ---- close-up scene (units: metres, origin at the terrain patch centre, +Y = up from the planet)
const L = { scene: new THREE.Scene(), cam: new THREE.PerspectiveCamera(55, 1, 0.1, 20000) };
L.scene.background = new THREE.Color(0x15100c);
L.scene.fog = new THREE.Fog(0x15100c, 600, 2200);
L.controls = new THREE.OrbitControls(L.cam, canvas);
Object.assign(L.controls, { enableDamping: true, screenSpacePanning: false, maxPolarAngle: Math.PI * 0.49, minDistance: 3, maxDistance: 1500 });
L.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
L.scene.add(new THREE.HemisphereLight(0xfff1dc, 0x3a2a1a, 1.1));
{ const sun = new THREE.DirectionalLight(0xffe6c0, 1.8); sun.position.set(0.5, 1, 0.3); L.scene.add(sun); }
L.cam.position.set(60, 70, 90);
L.world = new THREE.Group(); L.scene.add(L.world);
L.terrain = null; L.frame = null; // {o, up, e, n} as plain arrays (world)
L.gridGroup = new THREE.Group(); L.world.add(L.gridGroup);
L.unitGroup = new THREE.Group(); L.world.add(L.unitGroup);
L.lineGroup = new THREE.Group(); L.world.add(L.lineGroup);
const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);

// =====================================================================================================================
// planet (same maths as the live map: the game's MyCubemapHelpers)
function faceDir(f, s, t, out) {
  const a = 2 * s - 1, b = 2 * t - 1;
  switch (f) {
    case 0: out.set(-a, -b, -1); break; case 1: out.set(a, -b, 1); break; case 2: out.set(1, -b, -a); break;
    case 3: out.set(-1, -b, a); break; case 4: out.set(-a, 1, -b); break; default: out.set(a, -1, -b);
  }
  return out.normalize();
}
function sampleCoords(d) {
  const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
  let f, X, Y;
  if (ax > ay && ax > az) { Y = -d.y / ax; if (d.x > 0) { X = -d.z / ax; f = 2; } else { X = d.z / ax; f = 3; } }
  else if (ay > az && ay >= ax) { Y = -d.z / ay; if (d.y > 0) { X = -d.x / ay; f = 4; } else { X = d.x / ay; f = 5; } }
  else { Y = -d.y / az; if (d.z > 0) { X = d.x / az; f = 1; } else { X = -d.x / az; f = 0; } }
  return { f, s: (X + 1) / 2, t: (Y + 1) / 2 };
}
const PL = { gen: null, faces: null, N: 0, rMin: 59000, rMax: 61400, center: new THREE.Vector3(), known: false, meshes: [], exag: 2 };
function heightAt(dir) {
  if (!PL.faces) return 0.5;
  const { f, s, t } = sampleCoords(dir), N = PL.N, h = PL.faces[f];
  const x = Math.min(N, Math.max(0, s * N)), y = Math.min(N, Math.max(0, t * N));
  const x0 = Math.min(N - 1, Math.floor(x)), y0 = Math.min(N - 1, Math.floor(y)), fx = x - x0, fy = y - y0, r = N + 1;
  return (h[y0 * r + x0] * (1 - fx) + h[y0 * r + x0 + 1] * fx) * (1 - fy) + (h[(y0 + 1) * r + x0] * (1 - fx) + h[(y0 + 1) * r + x0 + 1] * fx) * fy;
}
const realR = (h) => PL.rMin + h * (PL.rMax - PL.rMin);
const dispR = (rm) => { const mid = (PL.rMin + PL.rMax) / 2; return (mid + (rm - mid) * PL.exag) / 1000; };
async function loadHeights(url) {
  const bmp = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height).data, out = new Float32Array(c.width * c.height);
  for (let i = 0; i < out.length; i++) out[i] = (px[i * 4] * 256 + px[i * 4 + 1]) / 65535;
  return { size: c.width, data: out };
}
async function loadPlanet(gen, fp) {
  for (const m of PL.meshes) { m.geometry.dispose(); if (m.material.map) m.material.map.dispose(); m.material.dispose(); }
  P.planet.clear(); PL.meshes = []; PL.faces = null; PL.gen = gen;
  let meta = null;
  try { const r = await fetch(`${PLANETS}${encodeURIComponent(gen)}/meta.json`); if (r.ok) meta = await r.json(); } catch {}
  const R = fp ? (fp.rAvg || (fp.rMin + fp.rMax) / 2) : (meta ? meta.defaultRadius : 60000);
  PL.rMin = fp ? fp.rMin : R * (1 + (meta ? meta.hillMin : -0.015));
  PL.rMax = fp ? fp.rMax : R * (1 + (meta ? meta.hillMax : 0.02));
  if (!meta) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(R / 1000, 96, 48), new THREE.MeshStandardMaterial({ color: 0x9c7a55, roughness: 1 }));
    P.planet.add(m); PL.meshes.push(m);
  } else {
    const heights = await Promise.all(FACES.map((f) => loadHeights(`${PLANETS}${gen}/${f}_h.png`)));
    PL.N = heights[0].size - 1; PL.faces = heights.map((h) => h.data);
    const loader = new THREE.TextureLoader(), segs = innerWidth < 700 ? 96 : 192;
    await Promise.all(FACES.map(async (name, f) => {
      const tex = await loader.loadAsync(`${PLANETS}${gen}/${name}.jpg`);
      tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
      const mesh = new THREE.Mesh(buildFace(f, segs), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
      P.planet.add(mesh); PL.meshes.push(mesh);
    }));
  }
  const top = PL.rMax / 1000;
  if (!P.cam.userData.placed) { P.cam.position.set(0.55, 0.42, 0.72).normalize().multiplyScalar(top * 3.2); P.cam.userData.placed = true; }
  P.controls.maxDistance = top * 8; P.controls.minDistance = dispR(PL.rMax) * 1.002 + 0.3;
}
function buildFace(f, segs) {
  const n = segs + 1, pos = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), d = new THREE.Vector3(), idx = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j; faceDir(f, j / segs, i / segs, d);
    const r = dispR(realR(heightAt(d))); pos[k * 3] = d.x * r; pos[k * 3 + 1] = d.y * r; pos[k * 3 + 2] = d.z * r;
    uv[k * 2] = j / segs; uv[k * 2 + 1] = i / segs;
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) { const a = i * n + j, b = a + 1, c = a + n, e = c + 1; idx.push(a, c, b, b, c, e); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(idx);
  geo.computeVertexNormals();
  const mid = Math.floor(n * n / 2), nr = geo.attributes.normal;
  if (new THREE.Vector3(pos[mid * 3], pos[mid * 3 + 1], pos[mid * 3 + 2]).dot(new THREE.Vector3(nr.getX(mid), nr.getY(mid), nr.getZ(mid))) < 0) {
    const ix = geo.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
    geo.computeVertexNormals();
  }
  return geo;
}
// world position (metres) -> planet scene (km, lifted onto the displayed terrain)
function planetPos(w, out = new THREE.Vector3()) {
  const rel = new THREE.Vector3(w[0], w[1], w[2]).sub(PL.center), dist = rel.length(), dir = rel.normalize();
  const ground = realR(heightAt(dir));
  return out.copy(dir).multiplyScalar(dispR(ground) + Math.max(0, dist - ground) / 1000);
}

// =====================================================================================================================
// close-up frame: world <-> local (x = east, y = up, z = -north)
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function toLocal(w, out = new THREE.Vector3()) {
  const f = L.frame, d = [w[0] - f.o[0], w[1] - f.o[1], w[2] - f.o[2]];
  return out.set(dot3(d, f.e), dot3(d, f.up), -dot3(d, f.n));
}
const dirLocal = (v) => new THREE.Vector3(dot3(v, L.frame.e), dot3(v, L.frame.up), -dot3(v, L.frame.n));
function toWorld(v) {
  const f = L.frame;
  return [0, 1, 2].map((i) => f.o[i] + f.e[i] * v.x + f.up[i] * v.y - f.n[i] * v.z);
}
function frameFrom(state) {
  const t = state.terrain;
  if (t) return { o: t.o, up: t.up, e: t.e, n: t.n };
  const o = state.focus || state.me || [0, 0, 0];
  let up = [0, 1, 0];
  const pl = nearestPlanet(o);
  if (pl) { const d = [o[0] - pl.x, o[1] - pl.y, o[2] - pl.z], l = Math.hypot(...d); up = d.map((x) => x / l); }
  const ref = Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e = [ref[1] * up[2] - ref[2] * up[1], ref[2] * up[0] - ref[0] * up[2], ref[0] * up[1] - ref[1] * up[0]];
  const el = Math.hypot(...e); e = e.map((x) => x / el);
  const n = [up[1] * e[2] - up[2] * e[1], up[2] * e[0] - up[0] * e[2], up[0] * e[1] - up[1] * e[0]];
  return { o, up, e, n };
}
function nearestPlanet(w) {
  let best = null, bd = Infinity;
  for (const p of (S.state && S.state.planets) || []) { const d = Math.hypot(w[0] - p.x, w[1] - p.y, w[2] - p.z) / p.rMax; if (d < bd) { bd = d; best = p; } }
  return bd < 3 ? best : null;
}

function setFrame(state) {
  const nf = frameFrom(state);
  if (L.frame && L.frame.o.join() === nf.o.join() && L.frame.up.join() === nf.up.join()) return false;
  if (L.frame) {
    // Keep the camera looking at the same spot when the patch moves.
    const tW = toWorld(L.controls.target), cW = toWorld(L.cam.position);
    L.frame = nf; toLocal(tW, L.controls.target); toLocal(cW, L.cam.position);
  } else L.frame = nf;
  return true;
}

function buildTerrain(t) {
  if (L.terrain) { L.world.remove(L.terrain); L.terrain.geometry.dispose(); L.terrain.material.dispose(); L.terrain = null; }
  let n, step, h;
  if (t) {
    n = t.count; step = t.step;
    const b = atob(t.h); h = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) { let v = b.charCodeAt(i * 2) | (b.charCodeAt(i * 2 + 1) << 8); if (v > 32767) v -= 65536; h[i] = v / 10; }
  } else { n = 41; step = 10; h = new Float32Array(n * n); }
  const half = (n - 1) / 2, pos = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3), idx = [];
  const lo = Math.min(...h), hi = Math.max(...h), c = new THREE.Color();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j; pos[k * 3] = (j - half) * step; pos[k * 3 + 1] = h[k]; pos[k * 3 + 2] = -(i - half) * step;
    const q = hi > lo ? (h[k] - lo) / (hi - lo) : 0.5;
    c.setHSL(0.08 + q * 0.03, 0.35, 0.22 + q * 0.2); col.set([c.r, c.g, c.b], k * 3);
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j, b = a + 1, cc = a + n, e = cc + 1; idx.push(a, b, cc, b, e, cc); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true, side: THREE.DoubleSide }));
  mesh.userData.kind = 'ground';
  const wire = new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.12 }));
  mesh.add(wire);
  L.terrain = mesh; L.world.add(mesh);
}

// =====================================================================================================================
// grids: real blocks from the server (instanced boxes), coloured by kind and side
const KIND_COLOR = [0x8a8f96, 0x4fd1ff, 0xf0b453, 0x8fc76a, 0xff5a45, 0xc7b8a3, 0x9fd8ff, 0x7fb0ff];
const REL_TINT = { own: 0x7fb0ff, faction: 0x7fb0ff, ally: 0x8fc76a, neutral: 0xc9c9c9, none: 0xc9c9c9, enemy: 0xff6a55 };
const boxGeo = new THREE.BoxGeometry(1, 1, 1);

async function unpackShape(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const buf = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return new DataView(buf);
}

function gridMatrix(g) {
  const m = g.m, R = dirLocal([m[0], m[1], m[2]]), U = dirLocal([m[3], m[4], m[5]]), B = dirLocal([m[6], m[7], m[8]]), T = toLocal([m[9], m[10], m[11]]);
  return new THREE.Matrix4().makeBasis(R, U, B).setPosition(T);
}

function gridMaterial(rel, opacity) {
  return new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.1, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, clippingPlanes: [clip], clipShadows: true });
}

async function ensureShape(g) {
  const have = S.shapes.get(g.id);
  if (have && (have.key === g.key || have.loading)) return;
  S.shapes.set(g.id, { key: g.key, loading: true, mesh: have && have.mesh });
  try {
    const r = await api(`/grid?id=${encodeURIComponent(g.id)}`);
    if (!r.ok) { S.shapes.set(g.id, { key: null, loading: false, retry: Date.now() + 8000, mesh: have && have.mesh }); return; }
    const d = await r.json(), view = await unpackShape(d.body), count = Math.floor(view.byteLength / 10), size = d.size || g.size;
    const mesh = new THREE.InstancedMesh(boxGeo, gridMaterial(g.rel, S.xray ? 0.35 : 1), count);
    const mtx = new THREE.Matrix4(), col = new THREE.Color(), tint = new THREE.Color(REL_TINT[g.rel] || 0xc9c9c9);
    const kinds = new Uint8Array(count), mins = new Int16Array(count * 3), sizes = new Uint8Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = i * 10, x = view.getInt16(o, true), y = view.getInt16(o + 2, true), z = view.getInt16(o + 4, true);
      const sx = view.getUint8(o + 6), sy = view.getUint8(o + 7), sz = view.getUint8(o + 8), k = view.getUint8(o + 9);
      mins.set([x, y, z], i * 3); sizes.set([sx, sy, sz], i * 3); kinds[i] = k;
      mtx.makeScale(sx * size * 0.97, sy * size * 0.97, sz * size * 0.97);
      mtx.setPosition((x + (sx - 1) / 2) * size, (y + (sy - 1) / 2) * size, (z + (sz - 1) / 2) * size);
      mesh.setMatrixAt(i, mtx);
      col.set(KIND_COLOR[k] || KIND_COLOR[0]);
      if (k === 0 || k === 5) col.lerp(tint, 0.35);
      mesh.setColorAt(i, col);
    }
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData = { kind: 'grid', id: g.id, kinds, mins, sizes, size };
    mesh.frustumCulled = false;
    const old = S.shapes.get(g.id);
    if (old && old.mesh) { L.gridGroup.remove(old.mesh); old.mesh.material.dispose(); old.mesh.dispose(); }
    S.shapes.set(g.id, { key: d.key, loading: false, mesh });
    L.gridGroup.add(mesh);
    placeGrid(g);
  } catch (e) {
    S.shapes.set(g.id, { key: null, loading: false, retry: Date.now() + 15000, mesh: have && have.mesh });
  }
}

function placeGrid(g) {
  const sh = S.shapes.get(g.id);
  let ent = S.grids.get(g.id);
  if (!ent) {
    const ring = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: REL_TINT[g.rel] || 0xc9c9c9, wireframe: true, transparent: true, opacity: 0.25 }));
    ring.userData = { kind: 'gridball', id: g.id };
    const label = makeLabel('', '#7fb0ff');
    L.gridGroup.add(ring, label.sprite);
    ent = { ring, label }; S.grids.set(g.id, ent);
  }
  ent.g = g; ent.seen = true;
  const c = toLocal(g.c);
  ent.ring.position.copy(c); ent.ring.scale.setScalar(Math.max(1, g.r));
  ent.ring.visible = !(sh && sh.mesh);
  if (sh && sh.mesh) { sh.mesh.matrix.copy(gridMatrix(g)); sh.mesh.matrixWorldNeedsUpdate = true; }
  const txt = g.name + (g.seatsTotal ? `  ${g.seats}/${g.seatsTotal} seats free` : '');
  setLabel(ent.label, txt, '#' + new THREE.Color(REL_TINT[g.rel] || 0xc9c9c9).getHexString());
  ent.label.sprite.position.copy(c).add(new THREE.Vector3(0, g.r + 2, 0));
}

// =====================================================================================================================
// units
const capGeo = new THREE.CapsuleGeometry(0.4, 1.0, 4, 8);
const ringGeo = new THREE.RingGeometry(0.8, 1.05, 24);
const COLORS = { soldier: 0x8fc76a, lent: 0xb4e08a, me: 0xf0c060, enemy: 0xff5a45, neutral: 0xd0d0d0, ally: 0x7fb0ff, faction: 0x7fb0ff, own: 0x7fb0ff };

function makeLabel(text, color) {
  const c = document.createElement('canvas'), t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, sizeAttenuation: false, depthTest: false, transparent: true }));
  sprite.center.set(0.5, 0); sprite.renderOrder = 10;
  const l = { sprite, canvas: c, tex: t, text: null, color: null };
  setLabel(l, text, color);
  return l;
}
function setLabel(l, text, color) {
  if (l.text === text && l.color === color) return;
  l.text = text; l.color = color;
  const c = l.canvas, g = c.getContext('2d'), font = '600 26px Saira, system-ui, sans-serif';
  g.font = font; const w = Math.ceil(g.measureText(text || ' ').width) + 22;
  if (c.width !== w || c.height !== 38) {
    c.width = w; c.height = 38;
    // A texture can't change size once on the GPU: make a fresh one.
    l.tex.dispose(); l.tex = new THREE.CanvasTexture(c); l.tex.colorSpace = THREE.SRGBColorSpace; l.sprite.material.map = l.tex; l.sprite.material.needsUpdate = true;
  }
  g.font = font; g.fillStyle = 'rgba(20,14,10,.8)'; g.beginPath(); g.roundRect(0, 0, w, 38, 10); g.fill();
  g.fillStyle = color; g.fillRect(0, 0, 5, 38); g.fillStyle = '#f1e2c8'; g.textBaseline = 'middle'; g.fillText(text || '', 12, 20);
  l.tex.needsUpdate = true; l.aspect = w / 38; sizeLabel(l);
}
let pxScale = 1;
function sizeLabel(l) { l.sprite.scale.set(22 * l.aspect * pxScale, 22 * pxScale, 1); }

function unit(map, id, color, kind) {
  let u = map.get(id);
  if (!u) {
    const body = new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: 0.15 }));
    body.userData = { kind, id };
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffe08a, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false }));
    ring.rotation.x = -Math.PI / 2; ring.visible = false; ring.renderOrder = 5;
    const label = makeLabel('', '#' + new THREE.Color(color).getHexString());
    const icon = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex(color), sizeAttenuation: false, depthTest: false, transparent: true }));
    icon.position.y = 0.9; icon.renderOrder = 8; icon.userData = { kind, id, icon: true };
    const g = new THREE.Group(); g.add(body, ring, icon, label.sprite); label.sprite.position.y = 1.4;
    L.unitGroup.add(g);
    const pm = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex(color), sizeAttenuation: false, depthTest: true }));
    pm.userData = { kind, id }; P.marks.add(pm);
    u = { g, body, ring, icon, label, pm, from: new THREE.Vector3(), to: new THREE.Vector3(), t0: 0, first: true };
    map.set(id, u);
  }
  u.seen = true;
  return u;
}
function moveUnit(u, w, snap) {
  const target = toLocal(w);
  if (snap || u.first) { u.g.position.copy(target); u.from.copy(target); u.first = false; } else u.from.copy(u.g.position);
  u.to.copy(target); u.t0 = performance.now();
  planetPos(w, u.pm.position);
}
function dropUnseen(map) {
  for (const [id, u] of map) {
    if (u.seen) { u.seen = false; continue; }
    L.unitGroup.remove(u.g); P.marks.remove(u.pm);
    u.body.material.dispose(); u.ring.material.dispose(); u.icon.material.dispose(); u.label.tex.dispose(); u.label.sprite.material.dispose(); u.pm.material.dispose();
    map.delete(id);
  }
}
const dotCache = new Map();
function dotTex(color) {
  if (dotCache.has(color)) return dotCache.get(color);
  const c = document.createElement('canvas'); c.width = c.height = 48; const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(24, 24, 22, 0, 7); g.fill();
  g.fillStyle = '#' + new THREE.Color(color).getHexString(); g.beginPath(); g.arc(24, 24, 15, 0, 7); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; dotCache.set(color, t); return t;
}

// =====================================================================================================================
// applying a state from the server
let meUnit = null;
async function applyState(st) {
  S.state = st;
  if (!st || !st.online) { renderList(); renderLog(); return; }
  // planet
  const fp = nearestPlanet(st.focus || st.me || [0, 0, 0]) || (st.planets || [])[0];
  if (fp && (fp.gen !== PL.gen || !PL.known)) { PL.center.set(fp.x, fp.y, fp.z); PL.known = true; await loadPlanet(fp.gen, fp); }
  // close-up frame + ground
  const moved = setFrame(st);
  const tkey = st.terrain ? st.terrain.o.join() + st.terrain.h.length : 'none';
  if (moved || L.tkey !== tkey) { buildTerrain(st.terrain); L.tkey = tkey; }
  if (!L.placed) {
    const pts = (st.soldiers || []).filter((s) => s.p).map((s) => s.p);
    if (!pts.length && st.me) pts.push(st.me);
    const c = pts.length ? [0, 1, 2].map((i) => pts.reduce((a, p) => a + p[i], 0) / pts.length) : L.frame.o;
    L.controls.target.copy(toLocal(c)); L.cam.position.copy(L.controls.target).add(new THREE.Vector3(22, 30, 38)); L.placed = true;
  }

  for (const s of st.soldiers || []) {
    if (!s.p) continue;
    const u = unit(S.soldiers, s.id, s.lent ? COLORS.lent : COLORS.soldier, 'soldier');
    u.data = s; moveUnit(u, s.p, moved);
    u.body.visible = !s.seat;
    setLabel(u.label, s.name + (s.seat ? ' (seated)' : ''), '#8fc76a');
  }
  dropUnseen(S.soldiers);
  for (const id of [...S.sel]) if (!(st.soldiers || []).some((s) => s.id === id && s.p)) S.sel.delete(id);

  if (st.me) {
    if (!meUnit) { const m = new Map(); meUnit = unit(m, 'me', COLORS.me, 'me'); meUnit.map = m; }
    meUnit.seen = true; moveUnit(meUnit, st.me, moved); setLabel(meUnit.label, st.name || 'You', '#f0c060');
    meUnit.g.visible = true; meUnit.pm.visible = true;
  } else if (meUnit) { meUnit.g.visible = false; meUnit.pm.visible = false; }

  for (const c of st.contacts || []) {
    const u = unit(S.contacts, c.id, COLORS[c.rel] || COLORS.neutral, 'contact');
    u.data = c; moveUnit(u, c.p, moved);
    setLabel(u.label, (c.kind === 'player' ? '' : c.kind === 'soldier' ? 'Soldier ' : 'NPC ') + (c.name || ''), '#' + new THREE.Color(COLORS[c.rel] || COLORS.neutral).getHexString());
  }
  dropUnseen(S.contacts);

  for (const g of st.grids || []) { placeGrid(g); const sh = S.shapes.get(g.id); if (!sh || (sh.key !== g.key && !sh.loading && !(sh.retry > Date.now()))) ensureShape(g); }
  for (const [id, ent] of S.grids) {
    if (ent.seen) { ent.seen = false; continue; }
    L.gridGroup.remove(ent.ring, ent.label.sprite); ent.ring.geometry.dispose(); ent.ring.material.dispose(); ent.label.tex.dispose();
    const sh = S.shapes.get(id); if (sh && sh.mesh) { L.gridGroup.remove(sh.mesh); sh.mesh.material.dispose(); sh.mesh.dispose(); }
    S.shapes.delete(id); S.grids.delete(id);
  }
  drawOrderLines();
  renderList(); renderLog(); refreshSel();
}

function drawOrderLines() {
  for (const c of [...L.lineGroup.children]) { L.lineGroup.remove(c); c.geometry.dispose(); c.material.dispose(); }
  for (const u of S.soldiers.values()) {
    const s = u.data; if (!s || !s.to || s.seat) continue;
    const a = toLocal(s.p), b = toLocal(s.to);
    if (a.distanceTo(b) < 3) continue;
    const geo = new THREE.BufferGeometry().setFromPoints([a.add(new THREE.Vector3(0, 0.3, 0)), b.add(new THREE.Vector3(0, 0.3, 0))]);
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: s.order === 'goto' && s.hostile ? 0xff7a5a : 0x8fc76a, dashSize: 1.5, gapSize: 1, transparent: true, opacity: 0.7 }));
    line.computeLineDistances(); L.lineGroup.add(line);
  }
}

// =====================================================================================================================
// squad list
const ORDER_TEXT = { follow: 'following you', hold: 'holding', goto: 'moving', attack: 'attacking', board: 'seated', exit: 'getting out', weld: 'welding', dig: 'digging in', recall: 'coming back', embark: 'boarding' };
function renderList() {
  const ul = $('units'); ul.replaceChildren();
  const st = S.state, list = (st && st.soldiers) || [];
  $('count').textContent = list.filter((s) => s.p).length;
  if (!st) return;
  if (!st.online) { li(ul, 'empty', 'You are not in the game. Soldiers only take orders while you are on the server.'); }
  if (!list.length) { li(ul, 'empty', 'No soldiers yet. Hire some in game with !npc hire.'); return; }
  const names = new Map(((st.grids) || []).map((g) => [g.id, g.name]));
  const groups = new Map();
  for (const s of list) {
    const k = !s.p ? 'Not deployed' : s.seat ? 'In ' + (names.get(s.seat) || 'a vehicle') : 'On foot';
    if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s);
  }
  for (const [k, ss] of [...groups].sort((a, b) => (a[0] === 'On foot' ? -1 : b[0] === 'On foot' ? 1 : a[0].localeCompare(b[0])))) {
    li(ul, 'grp', k);
    for (const s of ss.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const item = document.createElement('li'), b = document.createElement('button');
      if (S.sel.has(s.id)) b.classList.add('sel');
      const dot = document.createElement('span'); dot.className = 'dot' + (s.p ? '' : ' off');
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = s.name;
      const od = document.createElement('span'); od.className = 'od';
      od.textContent = s.p ? (ORDER_TEXT[s.order] || s.order || '') + (s.hostile ? ' · hunting' : '') + (s.armed ? '' : ' · no gun') : s.state;
      b.append(dot, nm, od);
      if (s.p) {
        const hp = document.createElement('span'); hp.className = 'hp'; const bar = document.createElement('i');
        bar.style.width = Math.max(0, Math.min(100, (100 * s.hp) / (s.hpMax || 100))) + '%'; hp.append(bar); b.append(hp);
        b.addEventListener('click', (e) => { select([s.id], e.shiftKey || e.ctrlKey || e.metaKey); });
        b.addEventListener('dblclick', () => lookAt(s.p));
      } else b.disabled = true;
      item.append(b); ul.append(item);
    }
  }
}
function li(ul, cls, text) { const l = document.createElement('li'); l.className = cls; l.textContent = text; ul.append(l); }

function renderLog() {
  const st = S.state, ol = $('log');
  const items = ((st && st.log) || []).slice(-5);
  ol.replaceChildren(...items.map((e) => {
    const l = document.createElement('li'), t = document.createElement('time');
    t.textContent = new Date(e.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    l.append(t, document.createTextNode(e.text)); return l;
  }));
}

function select(ids, add) {
  if (!add) S.sel.clear();
  for (const id of ids) { if (add && S.sel.has(id) && ids.length === 1) S.sel.delete(id); else S.sel.add(id); }
  refreshSel(); renderList();
}
function refreshSel() {
  for (const [id, u] of S.soldiers) { const on = S.sel.has(id); u.ring.visible = on; u.pm.material.color.set(on ? 0xffe08a : 0xffffff); }
  const none = S.sel.size === 0;
  for (const b of document.querySelectorAll('.cmds button')) b.disabled = none;
  $('v-focus').disabled = none && !(S.state && S.state.me);
}

// =====================================================================================================================
// orders
async function api(path, opts = {}) {
  const headers = Object.assign({ Authorization: 'Bearer ' + S.token }, opts.body ? { 'Content-Type': 'application/json' } : {});
  return fetch(cfg.apiUrl.replace(/\/$/, '') + path, Object.assign({ cache: 'no-store' }, opts, { headers }));
}
async function order(o) {
  try {
    const r = await api('/order', { method: 'POST', body: JSON.stringify(o) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) toast(d.error || 'Order not sent (' + r.status + ').');
    else toast('Order sent: ' + o.kind + (o.ids && o.ids.length ? ` (${o.ids.length})` : '') + '. Waiting for the server…');
  } catch { toast('Could not reach the command relay.'); }
}
function toast(text) {
  const ol = $('log'), l = document.createElement('li'); l.textContent = text; ol.append(l);
  setTimeout(() => l.remove(), 6000);
}
const ids = () => [...S.sel];
const round = (v) => Math.round(v * 100) / 100;
function sendAt(kind, worldPt, gridId) {
  const o = { kind, ids: ids(), x: round(worldPt[0]), y: round(worldPt[1]), z: round(worldPt[2]) };
  if (gridId) o.grid = gridId;
  order(o);
  ping(worldPt, kind === 'attackmove' || kind === 'attack' ? 0xff5a45 : 0x8fc76a);
}
function arm(mode) {
  S.mode = S.mode === mode ? null : mode;
  for (const b of document.querySelectorAll('.cmds button[data-mode]')) b.classList.toggle('on', b.dataset.mode === S.mode);
  const txt = { move: 'Click where to go (ground or a floor inside a base).', attackmove: 'Click where to attack-move to.', embark: 'Click your vehicle.', attack: 'Click an enemy or an enemy block.' };
  $('armed').hidden = !S.mode; $('armed').textContent = (txt[S.mode] || '') + ' Esc to cancel.';
}
function now(kind) { if (S.sel.size) order({ kind, ids: ids() }); }
for (const b of document.querySelectorAll('.cmds button')) b.addEventListener('click', () => { if (b.dataset.mode) arm(b.dataset.mode); else now(b.dataset.now); });

// A click on something in the close-up, read as the order it means.
function pickLocal(ev) {
  const ndc = new THREE.Vector2((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, L.cam);
  ray.camera = L.cam;
  const targets = [...[...S.soldiers.values()].flatMap((u) => [u.body, u.icon]), ...[...S.contacts.values()].flatMap((u) => [u.body, u.icon]), ...L.gridGroup.children.filter((c) => c.isInstancedMesh), ...(L.terrain ? [L.terrain] : [])];
  const hits = ray.intersectObjects(targets, false).filter((h) => !(h.object.isInstancedMesh && S.cut < 121 && h.point.y > cutY()));
  const h = hits[0]; if (!h) return null;
  const ud = h.object.userData;
  if (ud.kind === 'soldier') return { kind: 'soldier', id: ud.id };
  if (ud.kind === 'contact') return { kind: 'contact', id: ud.id, data: S.contacts.get(ud.id).data };
  const nrm = h.face ? h.face.normal.clone().transformDirection(h.object.isInstancedMesh ? h.object.matrixWorld : h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
  if (ud.kind === 'grid') {
    const g = S.grids.get(ud.id) && S.grids.get(ud.id).g;
    const p = h.point.clone().addScaledVector(nrm, nrm.y > 0.5 ? 0.2 : 0.6);
    return { kind: 'grid', grid: g, world: toWorld(p), block: toWorld(h.point.clone().addScaledVector(nrm, -0.3)) };
  }
  return { kind: 'ground', world: toWorld(h.point) };
}
function cutY() { return clip.constant; }

function smartOrder(t) {
  if (!S.sel.size || !t) return;
  if (t.kind === 'contact') { if (t.data.rel === 'enemy' || t.data.rel === 'neutral') order({ kind: 'attack', ids: ids(), target: t.id }); return; }
  if (t.kind === 'grid' && t.grid) {
    const ours = ['own', 'faction'].includes(t.grid.rel);
    if (ours && !t.grid.stat && t.grid.seats > 0) { order({ kind: 'embark', ids: ids(), grid: t.grid.id }); ping(t.world, 0x4fd1ff); return; }
    if (t.grid.rel === 'enemy') { sendAt('attack', t.block, t.grid.id); return; }
    sendAt('move', t.world, t.grid.id); return;
  }
  if (t.kind === 'ground') sendAt('move', t.world);
}
function armedOrder(t) {
  const m = S.mode; if (!t || !m) return;
  if (m === 'move' || m === 'attackmove') { if (t.kind === 'ground') sendAt(m, t.world); else if (t.kind === 'grid') sendAt(m, t.world, t.grid && t.grid.id); else return; }
  else if (m === 'embark') { if (t.kind !== 'grid' || !t.grid) { toast('Click one of your vehicles.'); return; } order({ kind: 'embark', ids: ids(), grid: t.grid.id }); }
  else if (m === 'attack') {
    if (t.kind === 'contact') order({ kind: 'attack', ids: ids(), target: t.id });
    else if (t.kind === 'grid' && t.grid && t.grid.rel === 'enemy') sendAt('attack', t.block, t.grid.id);
    else { toast('Click an enemy or an enemy block.'); return; }
  }
  arm(null);
}

// a short-lived marker where an order was given
const pings = [];
function ping(worldPt, color) {
  if (!L.frame) return;
  const m = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.6, 24), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, depthTest: false }));
  m.rotation.x = -Math.PI / 2; m.position.copy(toLocal(worldPt)).add(new THREE.Vector3(0, 0.2, 0)); m.renderOrder = 6;
  L.world.add(m); pings.push({ m, t0: performance.now() });
}

// planet view click: a point on the ground
function pickPlanet(ev) {
  const ndc = new THREE.Vector2((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, P.cam);
  const sh = ray.intersectObjects([...S.soldiers.values()].map((u) => u.pm), false)[0];
  if (sh) return { kind: 'soldier', id: sh.object.userData.id };
  const h = ray.intersectObjects(PL.meshes, false)[0]; if (!h) return null;
  const dir = h.point.clone().normalize(), w = dir.multiplyScalar(realR(heightAt(dir))).add(PL.center);
  return { kind: 'ground', world: [w.x, w.y, w.z] };
}

// ---- pointer handling: click = select / order, right-click = smart order, shift-drag = box select
let down = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, b: e.button, shift: e.shiftKey };
  if (S.view === 'local' && e.shiftKey && e.button === 0) { L.controls.enabled = false; $('box').hidden = false; drawBox(e); }
});
canvas.addEventListener('pointermove', (e) => { if (down && down.shift && S.view === 'local') drawBox(e); });
addEventListener('pointerup', (e) => {
  if (!down) return;
  const d = down; down = null;
  if (d.shift && S.view === 'local' && d.b === 0) {
    L.controls.enabled = true; $('box').hidden = true;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { boxSelect(d, e); return; }
  }
  if (e.target !== canvas || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
  const t = S.view === 'local' ? pickLocal(e) : pickPlanet(e);
  if (d.b === 2) { if (S.mode) arm(null); else smartOrder(t); return; }
  if (d.b !== 0) return;
  if (S.mode) { armedOrder(t); return; }
  if (t && t.kind === 'soldier') select([t.id], d.shift || e.ctrlKey || e.metaKey);
  else if (S.view === 'planet' && t && t.kind === 'ground') { order({ kind: 'focus', x: round(t.world[0]), y: round(t.world[1]), z: round(t.world[2]) }); toast('Close-up moving there…'); }
  else if (!d.shift) select([], false);
});
function drawBox(e) {
  const b = $('box'), x = Math.min(e.clientX, down.x), y = Math.min(e.clientY, down.y);
  Object.assign(b.style, { left: x + 'px', top: y + 'px', width: Math.abs(e.clientX - down.x) + 'px', height: Math.abs(e.clientY - down.y) + 'px' });
}
function boxSelect(a, b) {
  const x0 = Math.min(a.x, b.clientX), x1 = Math.max(a.x, b.clientX), y0 = Math.min(a.y, b.clientY), y1 = Math.max(a.y, b.clientY);
  const v = new THREE.Vector3(), got = [];
  for (const [id, u] of S.soldiers) {
    u.g.getWorldPosition(v).project(L.cam);
    if (v.z > 1) continue;
    const sx = (v.x + 1) / 2 * innerWidth, sy = (1 - v.y) / 2 * innerHeight;
    if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) got.push(id);
  }
  select(got, b.ctrlKey || b.metaKey);
}

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { arm(null); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); selAll(false); return; }
  if (!S.sel.size) return;
  const map = { m: () => arm('move'), a: () => arm('attackmove'), b: () => arm('embark'), t: () => arm('attack'), g: () => now('disembark'), h: () => now('hold'), f: () => now('follow') };
  if (map[k]) { e.preventDefault(); map[k](); }
});

function selAll(footOnly) {
  const list = ((S.state && S.state.soldiers) || []).filter((s) => s.p && (!footOnly || !s.seat));
  select(list.map((s) => s.id), false);
}
$('sel-all').addEventListener('click', () => selAll(false));
$('sel-foot').addEventListener('click', () => selAll(true));
$('sel-none').addEventListener('click', () => select([], false));

// =====================================================================================================================
// views
function setView(v) {
  S.view = v;
  $('v-local').classList.toggle('on', v === 'local'); $('v-planet').classList.toggle('on', v === 'planet');
  P.controls.enabled = v === 'planet'; L.controls.enabled = v === 'local';
  $('help').textContent = v === 'local'
    ? 'Click a soldier to select · Shift-drag to box select · right-click to send · drag to turn · right-drag to pan'
    : 'Click the ground to look there up close · select soldiers in the list, press Move, then click to send them far';
}
$('v-local').addEventListener('click', () => setView('local'));
$('v-planet').addEventListener('click', () => {
  setView('planet');
  const st = S.state, w = st && (st.focus || st.me);
  if (w && PL.known) { const d = planetPos(w); P.cam.position.copy(d.normalize().multiplyScalar(Math.max(P.cam.position.length(), dispR(PL.rMax) * 1.6))); }
});
$('v-focus').addEventListener('click', () => {
  const pts = ((S.state && S.state.soldiers) || []).filter((s) => s.p && S.sel.has(s.id)).map((s) => s.p);
  if (!pts.length && S.state && S.state.me) pts.push(S.state.me);
  if (!pts.length) return;
  const c = [0, 1, 2].map((i) => pts.reduce((a, p) => a + p[i], 0) / pts.length);
  order({ kind: 'focus', x: round(c[0]), y: round(c[1]), z: round(c[2]) });
  lookAt(c); setView('local');
});
function lookAt(w) {
  if (!L.frame) return;
  const t = toLocal(w), off = L.cam.position.clone().sub(L.controls.target);
  if (off.length() > 120) off.setLength(90);
  L.controls.target.copy(t); L.cam.position.copy(t).add(off);
}

$('labels').addEventListener('change', (e) => { S.labels = e.target.checked; });
$('xray').addEventListener('change', (e) => {
  S.xray = e.target.checked;
  for (const sh of S.shapes.values()) if (sh.mesh) { const m = sh.mesh.material; m.transparent = S.xray; m.opacity = S.xray ? 0.35 : 1; m.depthWrite = !S.xray; m.needsUpdate = true; }
});
$('cut').addEventListener('input', (e) => {
  S.cut = Number(e.target.value);
  $('cut-out').textContent = S.cut >= 121 ? 'off' : `${S.cut} m`;
});
$('toggle').addEventListener('click', () => { const p = $('panel'); p.classList.toggle('closed'); $('toggle').setAttribute('aria-expanded', String(!p.classList.contains('closed'))); });

// =====================================================================================================================
// link / poll
function showLogin(msg) {
  $('login').hidden = false; $('panel').hidden = true; $('orders').hidden = true; $('login-err').textContent = msg || '';
}
function hideLogin() { $('login').hidden = true; $('panel').hidden = false; $('orders').hidden = false; }
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  $('login-err').textContent = '';
  if (!cfg.apiUrl) { $('login-err').textContent = 'The command relay is not switched on yet.'; return; }
  try {
    const r = await fetch(cfg.apiUrl.replace(/\/$/, '') + '/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('login-err').textContent = d.error || 'That did not work (' + r.status + ').'; return; }
    S.token = d.token; localStorage.setItem(TOKEN_KEY, d.token);
    hideLogin(); poll();
  } catch { $('login-err').textContent = 'Could not reach the command relay.'; }
});
$('logout').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST' }); } catch {}
  localStorage.removeItem(TOKEN_KEY); S.token = ''; showLogin();
});

async function poll() {
  if (!S.token || S.polling) return;
  S.polling = true;
  try {
    const r = await api('/state');
    if (r.status === 401) { localStorage.removeItem(TOKEN_KEY); S.token = ''; showLogin('Signed out. Type !npc link in game for a new code.'); return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    S.data = d; S.lastOk = Date.now();
    if (d.state) await applyState(d.state);
    status();
  } catch (e) {
    setStatus('down', 'Command relay unreachable. Retrying…');
  } finally { S.polling = false; }
}
function setStatus(kind, text) { const s = $('status'); s.className = 'status ' + kind; s.textContent = text; }
function status() {
  const d = S.data; if (!d) return;
  if (!d.state) { setStatus('down', `Linked as ${d.name}. Waiting for the server to send your squad (can take a few seconds)…`); return; }
  const age = Math.round((Date.now() - d.t) / 1000);
  if (age > 30) setStatus('down', `Linked as ${d.name}. Server last answered ${age > 120 ? Math.round(age / 60) + ' min' : age + ' s'} ago.`);
  else if (!d.state.online) setStatus('down', `Linked as ${d.name}. You're not in the game right now.`);
  else setStatus('live', `Live · ${d.state.name || d.name}`);
}

// =====================================================================================================================
// frame loop
function onResize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  for (const c of [P.cam, L.cam]) { c.aspect = w / h; c.updateProjectionMatrix(); }
  pxScale = 2 * Math.tan(THREE.MathUtils.degToRad(L.cam.fov / 2)) / h;
  for (const m of [S.soldiers, S.contacts]) for (const u of m.values()) sizeLabel(u.label);
  for (const g of S.grids.values()) sizeLabel(g.label);
  if (meUnit) sizeLabel(meUnit.label);
  const ps = 2 * Math.tan(THREE.MathUtils.degToRad(P.cam.fov / 2)) / h;
  for (const c of P.marks.children) c.scale.set(16 * ps, 16 * ps, 1);
  P.ps = ps;
}
function frame(t) {
  if (S.view === 'planet') {
    P.controls.update();
    const camDist = P.cam.position.length(), ground = dispR(PL.rMax || 60000);
    P.controls.rotateSpeed = Math.min(0.5, Math.max(0.02, (camDist - ground) / ground));
    P.cam.near = Math.max(0.002, (camDist - ground) * 0.05); P.cam.far = camDist + ground * 60; P.cam.updateProjectionMatrix();
    for (const c of P.marks.children) c.scale.set(16 * (P.ps || 0.001), 16 * (P.ps || 0.001), 1);
    renderer.render(P.scene, P.cam);
  } else {
    L.controls.update();
    clip.constant = S.cut >= 121 ? 1e6 : L.controls.target.y + S.cut;
    const span = Math.max(1, cfg.pollSeconds) * 1000;
    const all = [...S.soldiers.values(), ...S.contacts.values(), ...(meUnit ? [meUnit] : [])];
    for (const u of all) {
      u.g.position.copy(u.from).lerp(u.to, Math.min(1, (t - u.t0) / span));
      const camD = u.g.position.distanceTo(L.cam.position);
      u.label.sprite.visible = S.labels && (S.sel.has(u.body.userData.id) || u === meUnit || camD < 45 || u.body.userData.kind === 'contact');
      const is = 11 * pxScale * (S.sel.has(u.body.userData.id) ? 1.35 : 1);
      u.icon.scale.set(is, is, 1); u.icon.visible = camD > 25 || !u.body.visible;
      const hidden = S.cut < 121 && u.g.position.y > clip.constant + 1;
      u.body.material.opacity = hidden ? 0.3 : 1; u.body.material.transparent = hidden;
    }
    for (const g of S.grids.values()) g.label.sprite.visible = S.labels;
    for (let i = pings.length - 1; i >= 0; i--) {
      const p = pings[i], k = (t - p.t0) / 900;
      if (k >= 1) { L.world.remove(p.m); p.m.geometry.dispose(); p.m.material.dispose(); pings.splice(i, 1); continue; }
      p.m.scale.setScalar(1 + k * 4); p.m.material.opacity = 1 - k;
    }
    renderer.render(L.scene, L.cam);
  }
  requestAnimationFrame(frame);
}

(async () => {
  try { const r = await fetch('config.json', { cache: 'no-store' }); if (r.ok) Object.assign(cfg, await r.json()); } catch {}
  addEventListener('resize', onResize); onResize();
  if (innerWidth < 700) { $('panel').classList.add('closed'); $('toggle').setAttribute('aria-expanded', 'false'); }
  setView('local'); refreshSel();
  L.frame = { o: [0, 0, 0], up: [0, 1, 0], e: [1, 0, 0], n: [0, 0, -1] }; buildTerrain(null);
  loadPlanet(cfg.defaultPlanet, null).catch(() => {});
  requestAnimationFrame(frame);
  if (!S.token) showLogin(); else { hideLogin(); await poll(); }
  setInterval(poll, Math.max(1, cfg.pollSeconds) * 1000);
  setInterval(status, 5000);
})().catch((e) => setStatus('down', 'Command map failed to load: ' + e.message));
