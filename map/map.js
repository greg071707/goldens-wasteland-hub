// Golden's Wasteland live map: 3D planet from the planet mod's own heightmaps, players from the GwLiveMap feed.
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
  planets: [], players: new Map(), meshes: [],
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
async function loadHeights(url) {
  const img = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(img, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height).data;
  const out = new Float32Array(c.width * c.height);
  for (let i = 0; i < out.length; i++) out[i] = (px[i * 4] * 256 + px[i * 4 + 1]) / 65535;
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
  try { const r = await fetch(`planets/${encodeURIComponent(gen)}/meta.json`); if (r.ok) meta = await r.json(); } catch {}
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
    const heights = await Promise.all(FACES.map((f) => loadHeights(`planets/${gen}/${f}_h.png`)));
    state.N = heights[0].size - 1;
    state.faces = heights.map((h) => h.data);
    await Promise.all(FACES.map(async (name, f) => {
      const tex = await loader.loadAsync(`planets/${gen}/${name}.jpg`);
      tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const geo = buildFace(f, segs);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
      mesh.userData.face = f;
      planetGroup.add(mesh); state.meshes.push(mesh);
    }));
  }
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
    const { t, aspect } = labelTexture(text, color);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, sizeAttenuation: false, depthTest: true }));
    label.center.set(0.5, -0.55);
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
  $('count').textContent = list.length;
  if (!list.length) {
    const li = document.createElement('li'); li.className = 'empty';
    li.textContent = state.live ? 'Nobody on the map right now.' : 'Players show here once the live feed is on.';
    ul.append(li); return;
  }
  for (const p of list) {
    const li = document.createElement('li'), b = document.createElement('button');
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = p.color;
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.data.name;
    if (p.data.tag) { const s = document.createElement('small'); s.textContent = `[${p.data.tag}]`; nm.append(s); }
    const alt = document.createElement('span'); alt.className = 'alt';
    alt.textContent = (p.data.ride ? 'in a vehicle · ' : '') + (p.alt > 50 ? `${fmt.format(p.alt)} m up` : 'on the ground');
    b.append(dot, nm, alt); b.title = 'Fly to ' + p.data.name;
    b.addEventListener('click', () => flyTo(p.to));
    li.append(b); ul.append(li);
  }
}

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
      else { state.rMin = fp.rMin; state.rMax = fp.rMax; for (const m of state.meshes) if (m.geometry.userData.dirs) shapeFace(m.geometry); updateZoomLimit(); }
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
  const hit = ray.intersectObjects(state.meshes, false)[0];
  if (!hit) { $('gps').hidden = true; return; }
  const dir = hit.point.clone().normalize();
  const w = dir.multiplyScalar(realR(heightAt(dir))).add(state.center);
  const gps = `GPS:Map pin:${w.x.toFixed(2)}:${w.y.toFixed(2)}:${w.z.toFixed(2)}:`;
  $('gps-text').textContent = state.centerKnown ? gps : 'GPS works once the live feed is on';
  $('gps-copy').hidden = !state.centerKnown;
  $('gps').hidden = false;
});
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
});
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
    const groundPt = up.clone().multiplyScalar(surfaceDisp(up));
    const pts = p.line.geometry.attributes.position;
    pts.setXYZ(0, groundPt.x, groundPt.y, groundPt.z); pts.setXYZ(1, p.holder.position.x, p.holder.position.y, p.holder.position.z); pts.needsUpdate = true;
    p.line.visible = (p.alt || 0) > 30;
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
  renderList();
  requestAnimationFrame(frame);
  await poll();
  setInterval(poll, Math.max(2, state.cfg.pollSeconds) * 1000);
  setInterval(renderStatus, 5000);
})().catch((e) => setStatus('down', 'Map failed to load: ' + e.message));
