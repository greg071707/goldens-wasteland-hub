// Golden's Wasteland live map: 3D planet from the planet mod's own heightmaps, players, stations and nests from the GwLiveMap feed.
import * as THREE from './vendor/three-bundle.min.js';

const FACES = ['front', 'back', 'left', 'right', 'up', 'down'];
const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

// ---------- Space Engineers cube map maths (same as the game's MyCubemapHelpers) ----------
// Direction from planet centre for face f at texture coords (s,t) in 0..1, t going down the image.
function faceDir(f, s, t, out) {
  const a = 2 * s - 1, b = 2 * t - 1;
  switch (f) {
    case 0: out.set(-a, -b, -1); break; // front  (-Z)
    case 1: out.set(a, -b, 1); break;   // back   (+Z)
    case 2: out.set(1, -b, -a); break;  // left   (+X)
    case 3: out.set(-1, -b, a); break;  // right  (-X)
    case 4: out.set(-a, 1, -b); break;  // up     (+Y)
    default: out.set(a, -1, -b);        // down   (-Y)
  }
  return out.normalize();
}
// Which face and texture coords a direction lands on.
function sampleCoords(d) {
  const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
  let f, X, Y;
  if (ax > ay && ax > az) { Y = -d.y / ax; if (d.x > 0) { X = -d.z / ax; f = 2; } else { X = d.z / ax; f = 3; } }
  else if (ay > az && ay >= ax) { Y = -d.z / ay; if (d.y > 0) { X = -d.x / ay; f = 4; } else { X = d.x / ay; f = 5; } }
  else { Y = -d.y / az; if (d.z > 0) { X = d.x / az; f = 1; } else { X = -d.x / az; f = 0; } }
  return { f, s: (X + 1) / 2, t: (Y + 1) / 2 };
}

// ---------- scene ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07050a);
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e6);
const controls = new THREE.OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.enablePan = false;
controls.rotateSpeed = 0.5;
controls.zoomSpeed = 1.2;
scene.add(new THREE.HemisphereLight(0xfff1dc, 0x2a1a10, 0.9));
const sun = new THREE.DirectionalLight(0xffe6c0, 2.2);
camera.add(sun); sun.position.set(-0.6, 0.8, 0.2); sun.target.position.set(0, 0, -1); camera.add(sun.target);
scene.add(camera);

const planetGroup = new THREE.Group(); scene.add(planetGroup);
const markerGroup = new THREE.Group(); scene.add(markerGroup);
let stars = null, atmo = null;

// ---------- state ----------
const state = {
  cfg: { liveUrl: '', pollSeconds: 5, defaultPlanet: 'GWWastelandS4' },
  meta: null, gen: null, faces: null, N: 0,   // faces[f] = Float32Array heights 0..1, (N+1)^2
  rMin: 0, rMax: 0, center: new THREE.Vector3(), centerKnown: false,
  exag: 3, labels: true, live: null, lastOk: 0, error: '',
  planets: [], players: new Map(), meshes: [], pins: new Map(),
  show: { players: true, station: true, nest: true, landmark: true },
};

function heightAt(dir) {
  if (!state.faces) return 0.5;
  const { f, s, t } = sampleCoords(dir);
  const N = state.N, h = state.faces[f];
  const x = Math.min(N, Math.max(0, s * N)), y = Math.min(N, Math.max(0, t * N));
  const x0 = Math.min(N - 1, Math.floor(x)), y0 = Math.min(N - 1, Math.floor(y));
  const fx = x - x0, fy = y - y0, r = N + 1;
  const a = h[y0 * r + x0], b = h[y0 * r + x0 + 1], c = h[(y0 + 1) * r + x0], d = h[(y0 + 1) * r + x0 + 1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
const realR = (h) => state.rMin + h * (state.rMax - state.rMin);               // metres
const dispR = (rm) => { const mid = (state.rMin + state.rMax) / 2; return (mid + (rm - mid) * state.exag) / 1000; }; // km
const surfaceDisp = (dir) => dispR(realR(heightAt(dir)));

// ---------- planet loading ----------
// seaH: height value of sea level. Pixels marked as sea (blue channel) are lifted to it, so the sea reads as flat water.
async function loadHeights(url, seaH) {
  const img = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(img, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height).data;
  const out = new Float32Array(c.width * c.height);
  for (let i = 0; i < out.length; i++) {
    const h = (px[i * 4] * 256 + px[i * 4 + 1]) / 65535;
    out[i] = px[i * 4 + 2] > 127 ? Math.max(h, seaH) : h;
  }
  return { size: c.width, data: out };
}

function clearPlanet() {
  for (const m of state.meshes) { m.geometry.dispose(); if (m.material.map) m.material.map.dispose(); m.material.dispose(); }
  planetGroup.clear(); state.meshes = []; state.faces = null;
}

async function loadPlanet(gen, feedPlanet) {
  clearPlanet();
  state.gen = gen;
  let meta = null;
  try { const r = await fetch(`planets/${encodeURIComponent(gen)}/meta.json`, { cache: 'no-cache' }); if (r.ok) meta = await r.json(); } catch {}
  state.meta = meta;
  const R = feedPlanet ? (feedPlanet.rAvg || (feedPlanet.rMin + feedPlanet.rMax) / 2) : (meta ? meta.defaultRadius : 60000);
  state.rMin = feedPlanet ? feedPlanet.rMin : R * (1 + (meta ? meta.hillMin : -0.015));
  state.rMax = feedPlanet ? feedPlanet.rMax : R * (1 + (meta ? meta.hillMax : 0.02));
  if (!meta) {
    // No map pictures for this planet yet: plain sphere at the right size.
    const m = new THREE.Mesh(new THREE.SphereGeometry(R / 1000, 128, 64), new THREE.MeshStandardMaterial({ color: 0x9c7a55, roughness: 1 }));
    planetGroup.add(m); state.meshes.push(m);
  } else {
    const loader = new THREE.TextureLoader();
    const segs = (Math.min(innerWidth, innerHeight) < 700 || navigator.hardwareConcurrency <= 4) ? 128 : 256;
    const v = meta.version ? `?v=${encodeURIComponent(meta.version)}` : '';
    const seaH = -meta.hillMin / (meta.hillMax - meta.hillMin);
    const big = meta.tex2k && innerWidth * devicePixelRatio >= 1400 && renderer.capabilities.maxTextureSize >= 4096;
    const heights = await Promise.all(FACES.map((f) => loadHeights(`planets/${gen}/${f}_h.png${v}`, seaH)));
    state.N = heights[0].size - 1;
    state.faces = heights.map((h) => h.data);
    await Promise.all(FACES.map(async (name, f) => {
      const tex = await loader.loadAsync(`planets/${gen}/${name}${big ? '_2k' : ''}.jpg${v}`);
      tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const geo = buildFace(f, segs);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
      mesh.userData.face = f;
      planetGroup.add(mesh); state.meshes.push(mesh);
    }));
  }
  await loadLandmarks(gen, meta);
  buildSky(R / 1000, meta && meta.atmosphere);
  const top = state.rMax / 1000;
  if (!camera.userData.placed) {
    const half = THREE.MathUtils.degToRad(camera.fov / 2), halfH = Math.atan(Math.tan(half) * camera.aspect);
    const dist = top * 1.4 / Math.sin(Math.min(half, halfH));
    camera.position.set(0.55, 0.42, 0.72).normalize().multiplyScalar(dist); camera.userData.placed = true;
  }
  controls.maxDistance = top * 8;
  updateZoomLimit();
  placeAllMarkers(true);
}

function buildFace(f, segs) {
  const n = segs + 1, pos = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), dirs = new Float32Array(n * n * 3);
  const d = new THREE.Vector3();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j, s = j / segs, t = i / segs;
    faceDir(f, s, t, d);
    dirs.set([d.x, d.y, d.z], k * 3);
    uv[k * 2] = s; uv[k * 2 + 1] = t;
  }
  const idx = [];
  for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) {
    const a = i * n + j, b = a + 1, c = a + n, e = c + 1;
    idx.push(a, c, b, b, c, e);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.userData.dirs = dirs;
  shapeFace(geo);
  // Fix winding if the face came out inside-out.
  const p = geo.attributes.position, nrm = geo.attributes.normal;
  const mid = Math.floor(n * n / 2);
  const out = new THREE.Vector3(p.getX(mid), p.getY(mid), p.getZ(mid));
  if (out.dot(new THREE.Vector3(nrm.getX(mid), nrm.getY(mid), nrm.getZ(mid))) < 0) {
    const ix = geo.index.array; for (let i = 0; i < ix.length; i += 3) { const tmp = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = tmp; }
    geo.index.needsUpdate = true; geo.computeVertexNormals();
  }
  return geo;
}
function shapeFace(geo) {
  const dirs = geo.userData.dirs, p = geo.attributes.position.array, d = new THREE.Vector3();
  for (let k = 0; k < dirs.length; k += 3) {
    d.set(dirs[k], dirs[k + 1], dirs[k + 2]);
    const r = surfaceDisp(d);
    p[k] = d.x * r; p[k + 1] = d.y * r; p[k + 2] = d.z * r;
  }
  geo.attributes.position.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

function buildSky(Rkm, atmoColor) {
  if (stars) { scene.remove(stars); stars.geometry.dispose(); }
  const n = 2500, p = new Float32Array(n * 3), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { v.randomDirection().multiplyScalar(Rkm * 40); p.set([v.x, v.y, v.z], i * 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xf6e6cc, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.8 }));
  scene.add(stars);
  if (atmo) { scene.remove(atmo); atmo.geometry.dispose(); }
  atmo = new THREE.Mesh(new THREE.SphereGeometry(Rkm * 1.045, 96, 48), new THREE.ShaderMaterial({
    uniforms: { c: { value: new THREE.Color(atmoColor || '#d9a46a') } },
    vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'uniform vec3 c; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 4.0); gl_FragColor = vec4(c, f*0.55); }',
    side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  scene.add(atmo);
}

function updateZoomLimit() {
  controls.minDistance = dispR(state.rMax) * 1.002 + 0.3;
}

// ---------- players ----------
const tagColors = new Map();
function colorFor(tag) {
  if (!tag) return '#e8c48a';
  if (!tagColors.has(tag)) { let h = 0; for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) >>> 0; tagColors.set(tag, `hsl(${h % 360} 75% 62%)`); }
  return tagColors.get(tag);
}
function dotTexture(color) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc(32, 32, 21, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 8, 0, 7); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function labelTexture(text, color) {
  const c = document.createElement('canvas'), g = c.getContext('2d');
  const font = '600 30px Saira, system-ui, sans-serif'; g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 28; c.width = w; c.height = 46;
  g.font = font; g.fillStyle = 'rgba(20,14,10,.82)';
  g.beginPath(); g.roundRect(0, 0, w, 46, 12); g.fill();
  g.fillStyle = color; g.fillRect(0, 0, 6, 46);
  g.fillStyle = '#f1e2c8'; g.textBaseline = 'middle'; g.fillText(text, 16, 24);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return { t, aspect: w / 46 };
}

let pxScale = 1;
function onResize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  pxScale = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h;
  for (const p of state.players.values()) sizeMarker(p);
  for (const p of state.pins.values()) sizePin(p);
}
function sizeMarker(p) {
  p.dot.scale.set(22 * pxScale, 22 * pxScale, 1);
  p.label.scale.set(26 * p.aspect * pxScale, 26 * pxScale, 1);
}

function displayPos(pl, out) {
  // Player's real position relative to the planet centre, then lifted onto the (exaggerated) display terrain.
  const rel = new THREE.Vector3(pl.x, pl.y, pl.z).sub(state.center);
  const dist = rel.length();
  const dir = rel.normalize();
  const ground = realR(heightAt(dir));
  const alt = dist - ground;
  out.copy(dir).multiplyScalar(dispR(ground) + Math.max(0, alt) / 1000);
  return alt;
}

function upsertPlayer(pl) {
  const key = pl.id || pl.name;
  let p = state.players.get(key);
  const color = colorFor(pl.tag);
  const text = pl.tag ? `[${pl.tag}] ${pl.name}` : pl.name;
  if (!p) {
    const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(color), sizeAttenuation: false, depthTest: true }));
    dot.renderOrder = 8;
    const { t, aspect } = labelTexture(text, color);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, sizeAttenuation: false, depthTest: true }));
    label.center.set(0.5, -0.55); label.renderOrder = 9;
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 }));
    const g = new THREE.Group(); g.add(line);
    const holder = new THREE.Group(); holder.add(dot, label); g.add(holder);
    markerGroup.add(g);
    p = { key, g, holder, dot, label, line, aspect, text, color, from: new THREE.Vector3(), to: new THREE.Vector3(), t0: 0, first: true };
    state.players.set(key, p); sizeMarker(p);
  } else if (p.text !== text) {
    p.label.material.map.dispose();
    const { t, aspect } = labelTexture(text, color); p.label.material.map = t; p.aspect = aspect; p.text = text; sizeMarker(p);
  }
  p.data = pl; p.seen = true;
  return p;
}

function placeAllMarkers(snap) {
  const now = performance.now();
  for (const p of state.players.values()) {
    if (!p.data) continue;
    const target = new THREE.Vector3();
    p.alt = displayPos(p.data, target);
    if (snap || p.first) { p.from.copy(target); p.first = false; }
    else p.from.copy(p.holder.position);
    p.to.copy(target); p.t0 = now;
  }
}

function removeMissing() {
  for (const [k, p] of state.players) {
    if (!p.seen) {
      markerGroup.remove(p.g);
      p.dot.material.map.dispose(); p.dot.material.dispose(); p.label.material.map.dispose(); p.label.material.dispose();
      p.line.geometry.dispose(); p.line.material.dispose();
      state.players.delete(k);
    } else p.seen = false;
  }
}

function renderList() {
  const ul = $('players'); ul.replaceChildren();
  const list = [...state.players.values()].sort((a, b) => a.data.name.localeCompare(b.data.name));
  $('n-players').textContent = list.length; countAll();
  if (!list.length) {
    const li = document.createElement('li'); li.className = 'empty';
    li.textContent = state.live ? 'Nobody on the map right now.' : 'Players show here once the live feed is on.';
    ul.append(li); return;
  }
  for (const p of list) {
    const li = document.createElement('li'), b = document.createElement('button');
    const dot = document.createElement('span'); dot.className = 'ico player'; dot.style.background = p.color;
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.data.name;
    if (p.data.tag) { const s = document.createElement('small'); s.textContent = `[${p.data.tag}]`; nm.append(s); }
    const alt = document.createElement('span'); alt.className = 'alt';
    alt.textContent = (p.data.ride ? 'in a vehicle · ' : '') + (p.alt > 50 ? `${fmt.format(p.alt)} m up` : 'on the ground');
    b.append(dot, nm, alt); b.title = 'Fly to ' + p.data.name;
    b.addEventListener('click', () => { showLayer('players', true); flyTo(p.to); });
    li.append(b); ul.append(li);
  }
}

// ---------- stations, nests, landmarks: things that stand still ----------
const PIN = {
  station: { order: 6, color: (d) => colorFor(d.tag), px: 24, labelFrom: 1.9 },
  nest: { order: 4, color: () => '#c77dff', px: 24, labelFrom: 1.9 },
  landmark: { order: 2, color: () => '#cfd6c4', px: 13, labelFrom: 2.6 },
};
const iconCache = new Map();
function pinIcon(kind, color) {
  const key = kind + color;
  if (iconCache.has(key)) return iconCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const poly = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
  g.lineJoin = 'round'; g.lineWidth = 7; g.strokeStyle = 'rgba(12,8,6,.85)'; g.fillStyle = color;
  if (kind === 'station') {
    // A little fort: walls with battlements and a gate.
    poly([[10, 54], [10, 14], [20, 14], [20, 23], [27, 23], [27, 14], [37, 14], [37, 23], [44, 23], [44, 14], [54, 14], [54, 54]]);
    g.stroke(); g.fill(); g.fillStyle = 'rgba(12,8,6,.85)'; g.fillRect(26, 38, 12, 16);
  } else if (kind === 'nest') {
    poly([[18, 6], [46, 6], [60, 32], [46, 58], [18, 58], [4, 32]]); g.stroke(); g.fill();
    // Spider: body, head, eight legs.
    g.strokeStyle = g.fillStyle = '#1a0f22'; g.lineWidth = 3.5;
    for (const m of [-1, 1]) for (const [y0, y1, y2] of [[27, 15, 21], [30, 23, 31], [34, 38, 44], [37, 45, 53]]) {
      g.beginPath(); g.moveTo(32, y0); g.lineTo(32 + m * 11, y1); g.lineTo(32 + m * 18, y2); g.stroke();
    }
    g.beginPath(); g.ellipse(32, 37, 7.5, 9.5, 0, 0, 7); g.fill(); g.beginPath(); g.arc(32, 25, 5, 0, 7); g.fill();
  } else { poly([[32, 8], [56, 32], [32, 56], [8, 32]]); g.lineWidth = 10; g.stroke(); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; iconCache.set(key, t); return t;
}
function sizePin(p) {
  const px = PIN[p.kind].px;
  p.icon.scale.set(px * pxScale, px * pxScale, 1);
  if (p.label) p.label.scale.set((p.kind === 'landmark' ? 20 : 24) * p.aspect * pxScale, (p.kind === 'landmark' ? 20 : 24) * pxScale, 1);
}
function dropPin(p) {
  markerGroup.remove(p.g); p.icon.material.dispose();
  if (p.label) { p.label.material.map.dispose(); p.label.material.dispose(); }
}
// Puts the pins of one kind on the planet and removes the ones that are gone. dir: direction from the planet centre.
function setPins(kind, items) {
  const keep = new Set();
  for (const it of items) {
    const key = kind + ':' + it.id, sig = it.text + '|' + it.color;
    keep.add(key);
    let p = state.pins.get(key);
    if (p && p.sig !== sig) { dropPin(p); state.pins.delete(key); p = null; }
    if (!p) {
      const icon = new THREE.Sprite(new THREE.SpriteMaterial({ map: pinIcon(kind, it.color), sizeAttenuation: false, depthTest: false }));
      icon.renderOrder = PIN[kind].order;
      const g = new THREE.Group(); g.add(icon); markerGroup.add(g);
      p = { key, kind, sig, g, icon, label: null, aspect: 1, base: new THREE.Vector3() };
      state.pins.set(key, p); sizePin(p);
    }
    Object.assign(p, { dir: it.dir, alt: it.alt || 0, text: it.text, color: it.color, sub: it.sub, gps: it.gps });
    placePin(p);
  }
  for (const [key, p] of state.pins) if (p.kind === kind && !keep.has(key)) { dropPin(p); state.pins.delete(key); }
  renderPinList(kind);
}
function placePin(p) { p.base.copy(p.dir).multiplyScalar(surfaceDisp(p.dir) + p.alt / 1000); }

const plural = (n, w) => `${fmt.format(n)} ${w}${n === 1 ? '' : 's'}`;
const dayWord = (n) => (Number.isFinite(n) ? plural(n, 'day') : '3 days');
function emptyText(kind) {
  if (kind === 'landmark') return 'No landmarks for this planet.';
  const d = state.live || {};
  if (kind === 'station') return `A station shows up here once it has stood for ${dayWord(d.stationDays)}.`;
  return `A bug nest shows up here once it has stood for ${dayWord(d.nestDays)}.`;
}
// The number on the panel: everything live, not the landmarks.
function countAll() { $('count').textContent = ['players', 'station', 'nest'].reduce((a, k) => a + Number($('n-' + k).textContent), 0); }
function renderPinList(kind) {
  const list = [...state.pins.values()].filter((p) => p.kind === kind).sort((a, b) => a.text.localeCompare(b.text, 'en', { numeric: true }));
  $('n-' + kind).textContent = list.length; countAll();
  const sig = list.map((p) => `${p.key}|${p.text}|${p.color}|${p.sub || ''}`).join('\n') || emptyText(kind);
  const ul = $('list-' + kind);
  if (ul.dataset.sig === sig) return; // nothing new: keep the reader's scroll place and focus
  ul.dataset.sig = sig; ul.replaceChildren();
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = emptyText(kind); ul.append(li); return; }
  for (const p of list) {
    const li = document.createElement('li'), b = document.createElement('button'), i = document.createElement('i'), nm = document.createElement('span');
    i.className = 'ico ' + kind; if (kind === 'station') i.style.background = p.color;
    nm.className = 'nm'; nm.textContent = p.text; b.append(i, nm);
    if (p.sub) { const s = document.createElement('span'); s.className = 'alt'; s.textContent = p.sub; b.append(s); }
    b.title = 'Fly to ' + p.text;
    b.addEventListener('click', () => { const q = state.pins.get(p.key); if (!q) return; showLayer(kind, true); flyTo(q.base); showGps(q.text, q.gps()); });
    li.append(b); ul.append(li);
  }
}
async function loadLandmarks(gen, meta) {
  let marks = [];
  if (meta) try { const r = await fetch(`planets/${encodeURIComponent(gen)}/landmarks.json?v=${encodeURIComponent(meta.version || '')}`); if (r.ok) marks = await r.json(); } catch {}
  if (state.gen !== gen) return;
  setPins('landmark', marks.map((m, i) => {
    const dir = new THREE.Vector3(...m.d).normalize();
    return { id: i, dir, text: m.name, color: PIN.landmark.color(), sub: '', gps: () => dir.clone().multiplyScalar(realR(heightAt(dir))).add(state.center) };
  }));
}
function feedPins(kind, items, fp) {
  if (!fp) return setPins(kind, []);
  const out = [], seen = new Set();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || ![it.x, it.y, it.z].every(Number.isFinite)) continue;
    if (state.planets.length > 1 && nearestPlanet(it) !== fp) continue;
    const pos = new THREE.Vector3(it.x, it.y, it.z), dir = pos.clone().sub(state.center), dist = dir.length();
    if (!dist || dist > fp.rMax * 1.5) continue;
    let id = String(it.id); while (seen.has(id)) id += '+'; seen.add(id);
    dir.normalize();
    const name = kind === 'nest' ? `Bug nest ${it.id}` : (it.tag ? `[${it.tag}] ` : '') + (String(it.name || '').trim() || 'Station');
    const above = dist - realR(heightAt(dir));
    out.push({ id, dir, alt: above > 60 ? above : 0, text: name, color: PIN[kind].color(it), sub: Number.isFinite(it.days) ? `standing ${plural(it.days, 'day')}` : '', gps: () => pos });
  }
  setPins(kind, out);
}
function showLayer(kind, on) { state.show[kind] = on; $('show-' + kind).checked = on; }

// ---------- live feed ----------
function nearestPlanet(pl) {
  let best = null, bd = Infinity;
  for (const pp of state.planets) {
    const d = Math.hypot(pl.x - pp.x, pl.y - pp.y, pl.z - pp.z) / pp.rMax;
    if (d < bd) { bd = d; best = pp; }
  }
  return bd < 3 ? best : null;
}
async function poll() {
  if (!state.cfg.liveUrl) { setStatus('down', 'Live feed is not switched on yet. Showing the planet only.'); return; }
  try {
    const r = await fetch(state.cfg.liveUrl, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (!data || !data.t) throw new Error('empty');
    state.live = data; state.lastOk = Date.now();
    await applyFeed(data);
  } catch (e) {
    state.error = String(e.message || e);
    if (!state.live) setStatus('down', 'Live feed is offline right now. Showing the planet only.');
  }
  renderStatus();
}
async function applyFeed(data) {
  state.planets = Array.isArray(data.planets) ? data.planets : [];
  // Planet picker
  const sel = $('planet');
  if (state.planets.length > 1) {
    const cur = sel.value;
    sel.replaceChildren(...state.planets.map((p, i) => { const o = document.createElement('option'); o.value = i; o.textContent = p.name || p.gen; return o; }));
    if (cur) sel.value = cur;
    sel.hidden = false;
  } else sel.hidden = true;
  let fp = state.planets[Number(sel.value) || 0];
  if (!state.pickedPlanet && state.planets.length) {
    fp = state.planets.find((p) => p.gen === state.cfg.defaultPlanet) || state.planets[0];
    sel.value = state.planets.indexOf(fp); state.pickedPlanet = true;
  }
  if (fp) {
    const newCenter = new THREE.Vector3(fp.x, fp.y, fp.z);
    const changed = fp.gen !== state.gen || !state.centerKnown || Math.abs(fp.rMin - state.rMin) > 1 || newCenter.distanceTo(state.center) > 1;
    state.center.copy(newCenter); state.centerKnown = true;
    if (changed) {
      if (fp.gen !== state.gen || !state.meta) await loadPlanet(fp.gen, fp);
      else {
        state.rMin = fp.rMin; state.rMax = fp.rMax;
        for (const m of state.meshes) if (m.geometry.userData.dirs) shapeFace(m.geometry);
        updateZoomLimit(); for (const p of state.pins.values()) placePin(p);
      }
    }
  }
  const players = Array.isArray(data.players) ? data.players : [];
  for (const pl of players) {
    if (!pl || typeof pl.name !== 'string') continue;
    if (fp && state.planets.length > 1 && nearestPlanet(pl) !== fp) continue;
    if (fp && Math.hypot(pl.x - fp.x, pl.y - fp.y, pl.z - fp.z) > fp.rMax * 4) continue;
    upsertPlayer(pl);
  }
  removeMissing();
  placeAllMarkers(false);
  renderList();
  feedPins('station', data.stations, fp);
  feedPins('nest', data.nests, fp);
}
function setStatus(kind, text) { const s = $('status'); s.className = 'status ' + kind; s.textContent = text; }
function renderStatus() {
  const d = state.live; if (!d) return;
  const age = Math.round((Date.now() - d.t) / 1000);
  const sim = d.server && typeof d.server.sim === 'number' ? ` · sim speed ${d.server.sim.toFixed(2)}` : '';
  const on = d.server && typeof d.server.online === 'number' ? ` · ${d.server.online} online` : '';
  if (age > 90) setStatus('down', `Server feed paused. Last update ${age > 5400 ? Math.round(age / 3600) + ' h' : Math.round(age / 60) + ' min'} ago.`);
  else setStatus('live', `Live${d.delay ? ` (positions ${Math.round(d.delay / 60)} min behind)` : ''}${on}${sim}`);
  $('optin').hidden = !(d.mode === 'optin' || !d.mode);
}

// ---------- camera moves, clicks ----------
let fly = null;
function flyTo(targetPos) {
  const fromDir = camera.position.clone().normalize(), toDir = targetPos.clone().normalize();
  const fromDist = camera.position.length();
  const toDist = Math.max(controls.minDistance * 1.02, targetPos.length() + Math.max(8, dispR(state.rMax) * 0.15));
  fly = { fromDir, toDir, fromDist, toDist, t0: performance.now(), dur: 1400 };
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; fly = null; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const pin = pinAt(e.clientX, e.clientY);
  if (pin) { showGps(pin.text, pin.gps()); return; }
  const hit = ray.intersectObjects(state.meshes, false)[0];
  if (!hit) { $('gps').hidden = true; return; }
  const dir = hit.point.clone().normalize();
  showGps('', dir.multiplyScalar(realR(heightAt(dir))).add(state.center));
});
// The marker under the pointer, nearest first. Markers behind the planet don't count.
function pinAt(x, y) {
  const v = new THREE.Vector3(); let best = null, bd = 18;
  for (const p of state.pins.values()) {
    if (!p.g.visible || p.hidden) continue;
    v.copy(p.g.position).project(camera);
    const d = Math.hypot((v.x + 1) / 2 * innerWidth - x, (1 - v.y) / 2 * innerHeight - y);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function showGps(name, w) {
  $('gps-name').textContent = name || 'Clicked spot';
  const safe = (name || 'Map pin').replace(/[:\n]/g, ' ');
  $('gps-text').textContent = state.centerKnown ? `GPS:${safe}:${w.x.toFixed(2)}:${w.y.toFixed(2)}:${w.z.toFixed(2)}:` : 'GPS works once the live feed is on';
  $('gps-copy').hidden = !state.centerKnown;
  $('gps').hidden = false;
}
$('gps-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('gps-text').textContent); $('gps-copy').textContent = 'Copied'; setTimeout(() => ($('gps-copy').textContent = 'Copy GPS'), 1500); } catch {}
});
$('gps-close').addEventListener('click', () => ($('gps').hidden = true));
$('toggle').addEventListener('click', () => {
  const p = $('panel'); p.classList.toggle('closed'); $('toggle').setAttribute('aria-expanded', String(!p.classList.contains('closed')));
});
$('exag').addEventListener('input', (e) => {
  state.exag = Number(e.target.value); $('exag-out').textContent = state.exag + '×';
  for (const m of state.meshes) if (m.geometry.userData.dirs) shapeFace(m.geometry);
  updateZoomLimit(); placeAllMarkers(true);
  for (const p of state.pins.values()) placePin(p);
});
for (const kind of Object.keys(state.show)) $('show-' + kind).addEventListener('change', (e) => showLayer(kind, e.target.checked));
$('labels').addEventListener('change', (e) => { state.labels = e.target.checked; });
$('planet').addEventListener('change', async (e) => {
  const fp = state.planets[Number(e.target.value)]; if (!fp) return;
  state.center.set(fp.x, fp.y, fp.z); camera.userData.placed = false;
  for (const [k, p] of state.players) { p.seen = false; } removeMissing();
  await loadPlanet(fp.gen, fp); if (state.live) applyFeed(state.live);
});

// ---------- frame loop ----------
const tmp = new THREE.Vector3(), up = new THREE.Vector3();
function frame(now) {
  if (fly) {
    const k = Math.min(1, (now - fly.t0) / fly.dur), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    tmp.copy(fly.fromDir).lerp(fly.toDir, e).normalize().multiplyScalar(fly.fromDist + (fly.toDist - fly.fromDist) * e);
    camera.position.copy(tmp);
    if (k >= 1) fly = null;
  }
  controls.update();
  const camDist = camera.position.length();
  const ground = dispR(state.rMax || 60000);
  controls.rotateSpeed = Math.min(0.5, Math.max(0.02, (camDist - ground) / ground));
  camera.near = Math.max(0.002, (camDist - ground) * 0.05); camera.far = camDist + ground * 60; camera.updateProjectionMatrix();
  const span = (state.cfg.pollSeconds || 5) * 1000;
  for (const p of state.players.values()) {
    const k = Math.min(1, (now - p.t0) / span);
    p.holder.position.copy(p.from).lerp(p.to, k);
    up.copy(p.holder.position).normalize();
    const lift = p.holder.position.distanceTo(camera.position) * 0.006;
    p.holder.position.addScaledVector(up, lift);
    p.label.visible = state.labels;
    p.g.visible = state.show.players;
    const groundPt = up.clone().multiplyScalar(surfaceDisp(up));
    const pts = p.line.geometry.attributes.position;
    pts.setXYZ(0, groundPt.x, groundPt.y, groundPt.z); pts.setXYZ(1, p.holder.position.x, p.holder.position.y, p.holder.position.z); pts.needsUpdate = true;
    p.line.visible = (p.alt || 0) > 30;
  }
  const top = dispR(state.rMax || 60000);
  for (const p of state.pins.values()) {
    p.g.visible = state.show[p.kind];
    if (!p.g.visible) continue;
    const d = p.base.distanceTo(camera.position);
    p.g.position.copy(p.base).addScaledVector(p.dir, d * 0.006);
    // Behind the horizon: the planet hides it, so don't draw a name or take clicks.
    p.hidden = p.base.dot(camera.position) < p.base.lengthSq() * 0.995;
    p.icon.visible = !p.hidden;
    const named = state.labels && !p.hidden && d < top * PIN[p.kind].labelFrom - top;
    if (named && !p.label) {
      const { t, aspect } = labelTexture(p.text, p.color);
      p.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, sizeAttenuation: false, depthTest: false }));
      p.label.renderOrder = PIN[p.kind].order + 1;
      p.label.center.set(0.5, p.kind === 'landmark' ? 1.6 : -0.55); // landmark names sit below, so a base on top of one stays readable p.aspect = aspect; p.g.add(p.label); sizePin(p);
    }
    if (p.label) p.label.visible = named;
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- start ----------
(async () => {
  try { const r = await fetch('config.json', { cache: 'no-store' }); if (r.ok) Object.assign(state.cfg, await r.json()); } catch {}
  addEventListener('resize', onResize); onResize();
  if (innerWidth < 700) { $('panel').classList.add('closed'); $('toggle').setAttribute('aria-expanded', 'false'); }
  await loadPlanet(state.cfg.defaultPlanet, null);
  setStatus('down', 'Connecting to the server feed…');
  renderList(); renderPinList('station'); renderPinList('nest');
  requestAnimationFrame(frame);
  await poll();
  setInterval(poll, Math.max(2, state.cfg.pollSeconds) * 1000);
  setInterval(renderStatus, 5000);
})().catch((e) => setStatus('down', 'Map failed to load: ' + e.message));
