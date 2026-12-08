import * as THREE from 'three';

/* ============================================================================
   Helpers
   ========================================================================== */
const $ = (s, root = document) => root.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n).toLocaleString();
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x, a, b) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

function cleanSeq(raw) {
  return raw.split(/\r?\n/).filter((l) => !l.trim().startsWith('>')).join('').replace(/[^A-Za-z]/g, '').toUpperCase();
}
function guessType(s) {
  if (!s) return '–';
  let n = 0; for (const c of s) if ('ACGTUN'.includes(c)) n++;
  if (n / s.length >= 0.9) return s.includes('U') && !s.includes('T') ? 'RNA' : 'DNA';
  return 'Protein';
}

/* Colours */
const NUC = { A: 0x4ade80, T: 0xf87171, U: 0xf472b6, G: 0xfbbf24, C: 0x60a5fa, N: 0x94a3b8 };
const COMP = { A: 'T', T: 'A', U: 'A', G: 'C', C: 'G', N: 'N' };
const aaColor = (c) => ('AVILMFWC'.includes(c) ? 0xfb923c : 'KRH'.includes(c) ? 0x60a5fa : 'DE'.includes(c) ? 0xf87171 : 0x2dd4bf);
const hex = (n) => '#' + n.toString(16).padStart(6, '0');

/* ============================================================================
   3D scene
   ========================================================================== */
const canvas = $('#bg');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x060914, 0.022);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
camera.position.set(0, 0, 18);

const ambient = new THREE.AmbientLight(0xaab8ff, 0.7); scene.add(ambient);
const sun = new THREE.DirectionalLight(0xffffff, 1.1); sun.position.set(5, 8, 10); scene.add(sun);
const glow = new THREE.PointLight(0x22d3ee, 40, 40); glow.position.set(-6, 0, 6); scene.add(glow);
const glow2 = new THREE.PointLight(0xf472b6, 30, 40); glow2.position.set(6, 4, 4); scene.add(glow2);

/* Drifting particles */
const P = 900;
const pPos = new Float32Array(P * 3);
for (let i = 0; i < P; i++) { pPos[i * 3] = (Math.random() - 0.5) * 80; pPos[i * 3 + 1] = (Math.random() - 0.5) * 50; pPos[i * 3 + 2] = (Math.random() - 0.5) * 50 - 5; }
const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.09, color: 0x8ea2ff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
scene.add(particles);

/* Helix rig. Axis is vertical; a window of N bases slides along the sequence. */
const N = 56, RISE = 0.28, TURN = Math.PI / 5, R0 = 1.5;
const rig = new THREE.Group(); scene.add(rig);

const beadGeo = new THREE.SphereGeometry(0.2, 20, 14);
const rungGeo = new THREE.BoxGeometry(1, 0.07, 0.07); rungGeo.translate(0.5, 0, 0); // spans x: 0..1
const mat = () => new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.15 });
const mk = (geo) => { const m = new THREE.InstancedMesh(geo, mat(), N); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; rig.add(m); return m; };
const beadsA = mk(beadGeo), beadsB = mk(beadGeo), rungsA = mk(rungGeo), rungsB = mk(rungGeo);

const lineA = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x8ea2ff, transparent: true, opacity: 0.35 }));
const lineB = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x8ea2ff, transparent: true, opacity: 0.35 }));
lineA.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
lineB.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
lineA.frustumCulled = lineB.frustumCulled = false;
rig.add(lineA, lineB);

/* State shared by UI + animation */
const S = {
  seq: '', type: 'DNA', isProt: false, isOrf: new Uint8Array(0),
  off: 0, lastBase: -1, spin: 0, pulse: 0, energy: 0, hold: 0,
  mouse: { x: 0, y: 0, tx: 0, ty: 0 }, scrollY: 0, scrollV: 0,
};
const DEMO = 'ATGGCGACGTTAGCCGGATCCTAGGCTAATGCGTACCGATTGACGGCTAACGTTAGCATGGCCATCGGATTAC';

function setHelixSequence(seq, type) {
  S.seq = seq && seq.length ? seq : DEMO;
  S.type = seq && seq.length ? type : 'DNA';
  S.isProt = S.type === 'Protein';
  S.isOrf = new Uint8Array(S.seq.length);
  S.lastBase = -1;
  S.pulse = Math.max(S.pulse, 0.7);
}
function markOrfs(orfs) {
  S.isOrf = new Uint8Array(S.seq.length);
  for (const o of orfs) for (let p = o.start - 1; p < o.end && p < S.isOrf.length; p++) S.isOrf[p] = 1;
  S.lastBase = -1;
}

const _c = new THREE.Color(), _w = new THREE.Color(0xffffff);
function recolor(base) {
  const L = S.seq.length;
  for (let i = 0; i < N; i++) {
    const g = (base + i) % L, ch = S.seq[g];
    const ca = S.isProt ? aaColor(ch) : (NUC[ch] ?? NUC.N);
    const cb = S.isProt ? ca : (NUC[COMP[ch] ?? 'N'] ?? NUC.N);
    const orf = S.isOrf[g] ? 0.4 : 0;
    _c.setHex(ca).lerp(_w, orf); beadsA.setColorAt(i, _c); rungsA.setColorAt(i, _c);
    _c.setHex(cb).lerp(_w, orf); beadsB.setColorAt(i, _c); rungsB.setColorAt(i, _c);
  }
  for (const m of [beadsA, beadsB, rungsA, rungsB]) m.instanceColor.needsUpdate = true;
}

const dummy = new THREE.Object3D();
function updateHelix(t, dt) {
  const L = S.seq.length;
  if (!L) return;
  const speed = calm ? 0.5 : 3 + S.energy * 9 + S.scrollV * 0.02 + S.hold * 6;
  S.off += dt * speed;
  S.spin += dt * (calm ? 0.1 : 0.45 + S.energy * 1.6 + S.hold * 1.5);
  const base = Math.floor(S.off), frac = S.off - base;
  if (base !== S.lastBase) { S.lastBase = base; recolor(base); }

  const pa = lineA.geometry.attributes.position, pb = lineB.geometry.attributes.position;
  for (let i = 0; i < N; i++) {
    const g = base + i, theta = g * TURN + S.spin;
    const y = (i - N / 2 - frac) * RISE;
    const wave = calm ? 0 : S.pulse * Math.sin(i * 0.4 - t * 5);
    const r = R0 * (1 + 0.2 * wave);
    const env = smooth(i - frac, 0, 7) * smooth(N - 1 - i + frac, 0, 7);
    const orf = S.isOrf[g % L] ? 1.5 : 1;
    const s = env * orf * (1 + 0.25 * wave);

    const ax = r * Math.cos(theta), az = r * Math.sin(theta);
    const bx = -ax, bz = -az;

    dummy.rotation.set(0, 0, 0);
    dummy.position.set(ax, y, az); dummy.scale.setScalar(s); dummy.updateMatrix(); beadsA.setMatrixAt(i, dummy.matrix);
    pa.setXYZ(i, ax, y, az);
    if (S.isProt) { dummy.scale.setScalar(0); } else { dummy.position.set(bx, y, bz); }
    dummy.updateMatrix(); beadsB.setMatrixAt(i, dummy.matrix);
    pb.setXYZ(i, bx, S.isProt ? 1e4 : y, bz);

    // rungs: half-rungs from the axis out to each strand
    dummy.position.set(0, y, 0);
    dummy.rotation.set(0, -theta, 0);
    const len = S.isProt ? r * 0.55 : r;
    dummy.scale.set(len * env, env, env); dummy.updateMatrix(); rungsA.setMatrixAt(i, dummy.matrix);
    dummy.rotation.set(0, -(theta + Math.PI), 0);
    dummy.scale.set(S.isProt ? 0 : len * env, env, env); dummy.updateMatrix(); rungsB.setMatrixAt(i, dummy.matrix);
  }
  for (const m of [beadsA, beadsB, rungsA, rungsB]) m.instanceMatrix.needsUpdate = true;
  pa.needsUpdate = pb.needsUpdate = true;
  lineB.visible = !S.isProt;
}

/* Layout: helix sits in the empty left column on desktop, centred and dim on mobile */
function layout() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  const visH = 2 * camera.position.z * Math.tan((camera.fov * Math.PI) / 360), visW = visH * camera.aspect;
  if (w > 900) {
    const copy = $('.hero-copy');
    const left = copy ? copy.getBoundingClientRect().left : w * 0.4;
    const px = Math.max(left / 2, 80);
    rig.position.x = ((px / w) * 2 - 1) * (visW / 2);
    rig.scale.setScalar(Math.min(1, (visH * 0.92) / (N * RISE)));
  } else {
    rig.position.x = 0;
    rig.scale.setScalar(Math.min(1, (visH * 0.92) / (N * RISE)));
  }
}
addEventListener('resize', layout);
document.fonts?.ready.then(layout);

/* Reactivity: mouse, scroll, clicks */
let lastMX = 0, lastMY = 0;
addEventListener('pointermove', (e) => {
  S.px = e.clientX; S.py = e.clientY;
  S.mouse.tx = (e.clientX / innerWidth) * 2 - 1;
  S.mouse.ty = (e.clientY / innerHeight) * 2 - 1;
  const speed = Math.hypot(e.clientX - lastMX, e.clientY - lastMY);
  lastMX = e.clientX; lastMY = e.clientY;
  S.energy = clamp(S.energy + speed * 0.0035);
});
addEventListener('pointerdown', () => { S.pulse = Math.max(S.pulse, 0.9); });
let lastScroll = 0;
addEventListener('scroll', () => { S.scrollV += (scrollY - lastScroll); lastScroll = scrollY; S.scrollY = scrollY; }, { passive: true });

const clock = new THREE.Clock();
function frame() {
  requestAnimationFrame(frame);
  if (document.hidden) { clock.getDelta(); return; }
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;

  S.energy *= Math.exp(-dt * 1.4);
  S.pulse *= Math.exp(-dt * 0.9);
  S.scrollV *= Math.exp(-dt * 4);
  S.mouse.x += (S.mouse.tx - S.mouse.x) * 0.06;
  S.mouse.y += (S.mouse.ty - S.mouse.y) * 0.06;

  const sc = clamp(S.scrollY / innerHeight, 0, 3);
  rig.rotation.y = S.mouse.x * 0.6 + sc * 0.4;
  rig.rotation.x = S.mouse.y * 0.22;
  rig.rotation.z = -0.12 + S.mouse.x * 0.1;
  rig.position.y = sc * 3.2;
  camera.position.x = S.mouse.x * 0.8;
  camera.position.y = -S.mouse.y * 0.5;
  camera.lookAt(0, 0, 0);

  particles.rotation.y = t * 0.012 + S.mouse.x * 0.05;
  particles.rotation.x = S.mouse.y * 0.03;
  glow.position.x = -6 + Math.sin(t * 0.6) * 4 + S.mouse.x * 5;
  glow.position.y = Math.cos(t * 0.5) * 4 - S.mouse.y * 4;
  glow2.intensity = 30 + S.pulse * 60;

  updateHelix(t, dt);
  fxFrame(t, dt);
  renderer.render(scene, camera);
}

/* Legend */
$('#legend').innerHTML = [['A', NUC.A], ['T/U', NUC.T], ['G', NUC.G], ['C', NUC.C]]
  .map(([l, c]) => `<li><i style="background:${hex(c)}"></i>${l}</li>`).join('');

/* ============================================================================
   UI
   ========================================================================== */
const ta = $('#seq'), typeSel = $('#type-sel'), minOrf = $('#min-orf');
const goBtn = $('#go'), errBox = $('#err'), pill = $('#live-pill');
let analysis = null, blastTimer = null;

const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
const observeReveals = () => document.querySelectorAll('.reveal:not(.in)').forEach((n) => io.observe(n));

function showErr(msg) { errBox.textContent = msg || ''; errBox.hidden = !msg; }

let typingTimer;
function onInput() {
  const seq = cleanSeq(ta.value);
  const type = typeSel.value || guessType(seq);
  $('#live-type').textContent = seq ? type : '–';
  $('#live-len').textContent = fmt(seq.length);
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => setHelixSequence(seq, type), 120);
  S.pulse = Math.max(S.pulse, 0.5);
}
ta.addEventListener('input', onInput);
typeSel.addEventListener('change', onInput);

let SAMPLES = null;
async function loadSample(kind) {
  if (kind === 'clear') { ta.value = ''; onInput(); return; }
  try {
    SAMPLES ??= await (await fetch('/api/samples')).json();
    ta.value = SAMPLES[kind]; typeSel.value = ''; onInput();
  } catch { showErr('Could not load the sample.'); }
}
document.querySelectorAll('[data-sample]').forEach((b) => b.addEventListener('click', () => loadSample(b.dataset.sample)));

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data.detail;
    throw new Error(typeof d === 'string' ? d : Array.isArray(d) ? d.map((x) => x.msg).join('; ') : `Request failed (${res.status})`);
  }
  return data;
}

/* ---------- Analyze ---------- */
goBtn.addEventListener('click', analyze);
async function analyze() {
  showErr('');
  if (!cleanSeq(ta.value)) { showErr('Paste a sequence first, or try one of the samples.'); return; }
  goBtn.disabled = true; goBtn.textContent = 'Analyzing…'; S.hold = 1;
  try {
    const data = await api('/api/analyze', { sequence: ta.value, seq_type: typeSel.value || null, min_orf: Number(minOrf.value) || 100 });
    analysis = data;
    setHelixSequence(cleanSeq(ta.value), data.qc.seq_type === 'Unknown' ? guessType(cleanSeq(ta.value)) : data.qc.seq_type);
    markOrfs(data.orfs);
    S.pulse = 1.6;
    renderResults(data);
<<<<<<< HEAD
    if (['DNA', 'RNA'].includes(data.qc.seq_type)) { $('#dna-start').value = ''; $('#dna-end').value = ''; runDna(); } else $('#dna-card').hidden = true;
=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
    $('#results').hidden = false;
    observeReveals();
    $('#results').scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  } catch (e) { showErr(e.message); }
  finally { goBtn.disabled = false; goBtn.textContent = 'Analyze'; S.hold = 0; }
}

function statCard(k, v, unit = '', cls = '', extra = '') {
  const d = el('div', `card stat tilt reveal ${cls}`, `${extra}<div class="k">${k}</div><div class="v">${v}${unit ? `<small>${unit}</small>` : ''}</div>`);
  return d;
}
function renderResults(d) {
  const qc = d.qc, unit = qc.seq_type === 'Protein' ? 'aa' : 'bp';
  const stats = $('#stats'); stats.innerHTML = '';

  stats.append(statCard('Status', qc.is_valid ? 'Valid' : 'Failed QC', '', qc.is_valid ? 'ok' : 'bad'));
  stats.append(statCard('Type', esc(qc.seq_type)));
  stats.append(statCard('Length', fmt(qc.length), unit));
  if (qc.gc_content != null) {
    const C = 2 * Math.PI * 30, off = C * (1 - qc.gc_content / 100);
    const gauge = `<svg class="gauge" viewBox="0 0 74 74" style="--full:${C}"><defs><linearGradient id="g"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs>
      <circle class="t" cx="37" cy="37" r="30"/><circle class="f" cx="37" cy="37" r="30" transform="rotate(-90 37 37)" stroke-dasharray="${C}" style="stroke-dashoffset:${off}"/></svg>`;
    stats.append(statCard('GC content', qc.gc_content.toFixed(1), '%', '', gauge));
  }
  stats.append(statCard('Mol. weight', qc.molecular_weight ? fmt(Math.round(qc.molecular_weight)) : '–', qc.molecular_weight ? 'Da' : ''));
  stats.append(statCard('Ambiguous', fmt(qc.ambiguous_count)));
  if (qc.seq_type === 'DNA' || qc.seq_type === 'RNA') stats.append(statCard('ORFs found', fmt(d.orf_count)));

  // composition
  const comp = $('#comp'); comp.innerHTML = '';
  const total = Object.values(qc.composition).reduce((a, b) => a + b, 0) || 1;
  const rows = Object.entries(qc.composition).sort((a, b) => b[1] - a[1]).slice(0, 12);
  for (const [k, v] of rows) {
    const color = hex(qc.seq_type === 'Protein' ? aaColor(k) : (NUC[k] ?? NUC.N));
    const w = (v / rows[0][1]) * 95;
    comp.append(el('div', 'bar-row', `<span>${esc(k)}</span><div class="bar"><i style="background:${color};width:${w.toFixed(1)}%"></i></div><span>${(v / total * 100).toFixed(1)}%</span>`));
  }

  // issues
  const iss = $('#issues'); iss.innerHTML = '';
  if (!qc.issues.length) iss.append(el('li', 'good', 'No quality issues detected.'));
  qc.issues.forEach((m) => iss.append(el('li', '', esc(m))));
  $('#reco').textContent = d.recommendation;

  renderOrfs(d);
  fillFoldSources(d);
  // reset BLAST panel
  clearInterval(blastTimer);
  $('#blast-status').hidden = true; $('#blast-out').innerHTML = '';
<<<<<<< HEAD
  $('#dna-out').innerHTML = ''; disposeViewer(); clearInterval(dbTimer); $('#db-status').hidden = true; $('#db-out').innerHTML = '';
=======
  disposeViewer(); clearInterval(dbTimer); $('#db-status').hidden = true; $('#db-out').innerHTML = '';
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
  const bb = $('#blast-btn'); bb.disabled = !qc.is_valid; bb.textContent = 'Search NCBI BLAST';
  pill.textContent = 'analysis ready'; pill.classList.remove('busy');
}

/* ---------- ORF map ---------- */
function renderOrfs(d) {
  const card = $('#orf-card'), isNuc = ['DNA', 'RNA'].includes(d.qc.seq_type);
  card.hidden = !isNuc; if (!isNuc) return;
  $('#orf-count').textContent = d.orf_count ? `${fmt(d.orf_count)} found${d.orf_count > d.orfs.length ? ` · showing top ${d.orfs.length}` : ''}` : '';
  const L = d.qc.length, W = 1000;
  const sx = (p) => (p / L) * W;
  let svg = `<svg viewBox="0 0 ${W} 96" preserveAspectRatio="none">
    <line x1="0" x2="${W}" y1="48" y2="48" style="stroke:var(--line)" stroke-width="2" stroke-dasharray="4 6"/>
    <text x="4" y="12" style="fill:var(--muted)" font-size="10" font-family="monospace">+ strand</text>
    <text x="4" y="92" style="fill:var(--muted)" font-size="10" font-family="monospace">− strand</text>`;
  d.orfs.forEach((o, i) => {
    const y = o.strand === 1 ? 16 + (i % 2) * 13 : 54 + (i % 2) * 13;
    const color = o.strand === 1 ? 'var(--a)' : 'var(--c)';
    svg += `<rect class="orf" data-i="${i}" x="${sx(o.start - 1).toFixed(1)}" y="${y}" width="${Math.max(2, sx(o.end - o.start + 1)).toFixed(1)}" height="10" rx="3" style="fill:${color};color:${color}"><title>ORF ${i + 1}: ${o.start}–${o.end} (${o.length} nt)</title></rect>`;
  });
  $('#orf-map').innerHTML = svg + '</svg>';

  const tbl = $('#orf-table');
  tbl.innerHTML = '<thead><tr><th>#</th><th>Strand</th><th>Frame</th><th>Start</th><th>End</th><th>Length (nt)</th><th>Protein (aa)</th></tr></thead>';
  const tb = el('tbody');
  d.orfs.forEach((o, i) => tb.append(el('tr', '', `<td>${i + 1}</td><td>${o.strand === 1 ? '+' : '−'}</td><td>${o.frame}</td><td>${fmt(o.start)}</td><td>${fmt(o.end)}</td><td>${fmt(o.length)}</td><td>${fmt(o.protein_length)}</td>`)));
  tbl.append(tb);

  const select = (i) => {
    const o = d.orfs[i]; if (!o) return;
    document.querySelectorAll('#orf-map rect.orf').forEach((r) => r.classList.toggle('sel', Number(r.dataset.i) === i));
    $('#orf-detail').innerHTML = `<b>ORF ${i + 1}</b> · ${o.strand === 1 ? '+' : '−'} strand · frame ${o.frame} · ${fmt(o.start)}–${fmt(o.end)} · ${fmt(o.protein_length)} aa${o.protein_truncated ? ' (preview truncated)' : ''}<span class="prot">${esc(o.protein)}</span><div class="orf-actions"><button class="chip" id="orf-fold" type="button">Predict 3D structure</button></div>`;
    const fb = $('#orf-fold');
    if (o.protein_length > 400 || o.protein_length < 16) { fb.disabled = true; fb.textContent = o.protein_length > 400 ? `Too long to fold (${o.protein_length} aa, max 400)` : 'Too short to fold (min 16 aa)'; }
    else fb.onclick = () => foldFromOrf(i);
    S.off = Math.max(0, o.start - N / 2); S.lastBase = -1; S.pulse = 1.2; // fly the helix to this ORF
  };
  $('#orf-map').onclick = (e) => { const r = e.target.closest('rect.orf'); if (r) select(Number(r.dataset.i)); };
  tb.onclick = (e) => { const tr = e.target.closest('tr'); if (tr) select([...tb.children].indexOf(tr)); };
  if (d.orfs.length) select(0);
  else $('#orf-detail').textContent = 'No ORFs at this minimum length. Try lowering "Min ORF".';
}

/* ---------- BLAST ---------- */
$('#blast-btn').addEventListener('click', startBlast);
async function startBlast() {
  if (!analysis) return;
  const btn = $('#blast-btn'), box = $('#blast-status'), out = $('#blast-out');
  out.innerHTML = ''; box.hidden = false; box.className = 'blast-status run'; box.textContent = 'Submitting to NCBI…';
  btn.disabled = true; btn.textContent = 'Searching…';
  pill.textContent = 'BLAST running'; pill.classList.add('busy'); S.hold = 0.6;
  try {
    const { job_id } = await api('/api/blast', { sequence: ta.value, seq_type: analysis.qc.seq_type, fast: $('#blast-fast').checked });
    clearInterval(blastTimer);
    const poll = async () => {
      try {
        const j = await api(`/api/blast/${job_id}`);
        if (j.status === 'done') { finishBlast(j.result); }
        else if (j.status === 'error') { failBlast(j.error); }
        else {
          const link = j.rid ? ` · <a href="https://blast.ncbi.nlm.nih.gov/Blast.cgi?CMD=Get&RID=${enc(j.rid)}" target="_blank" rel="noopener">view on NCBI (RID ${esc(j.rid)})</a>` : '';
          box.innerHTML = `${esc(j.stage || (j.status === 'queued' ? 'Queued…' : 'Working…'))} · ${Math.round(j.elapsed)}s total${link}<br><span class="muted">Fast searches usually finish in under a minute; full nr/nt searches take several minutes. Keep this tab open.</span>`;
        }
      } catch (e) { failBlast(e.message); }
    };
    blastTimer = setInterval(poll, 4000); poll();
  } catch (e) { failBlast(e.message); }
}
function failBlast(msg) {
  clearInterval(blastTimer); S.hold = 0; pill.textContent = 'live helix'; pill.classList.remove('busy');
  const box = $('#blast-status'); box.hidden = false; box.className = 'blast-status fail'; box.textContent = `BLAST failed: ${msg}`;
  const btn = $('#blast-btn'); btn.disabled = false; btn.textContent = 'Retry BLAST';
}
function finishBlast(r) {
  clearInterval(blastTimer); S.hold = 0; S.pulse = 1.8;
  pill.textContent = 'analysis ready'; pill.classList.remove('busy');
  $('#blast-status').hidden = true;
  const btn = $('#blast-btn'); btn.disabled = false; btn.textContent = 'Run again';
  const out = $('#blast-out');
  let html = r.is_novel
    ? `<div class="verdict novel"><b>Novel or divergent.</b> ${r.blast_hits.length ? `Best match is only ${r.blast_hits[0].identity.toFixed(1)}% identical.` : 'No BLAST hits found.'} ${esc(r.recommendation)}</div>`
    : `<div class="verdict known"><b>Found in the database.</b> ${esc(r.recommendation)}</div>`;

  if (r.blast_hits.length) {
    html += '<div class="table-wrap"><table><thead><tr><th>Accession</th><th>Description</th><th>Species</th><th>Identity</th><th>E-value</th><th>Bits</th></tr></thead><tbody>';
    for (const h of r.blast_hits) {
      html += `<tr><td><code>${esc(h.accession)}</code></td><td class="wrapc">${esc(h.definition)}</td><td>${esc(h.species)}</td>
        <td><span class="mini"><i style="width:${clamp(h.identity, 0, 100)}%"></i></span>${h.identity.toFixed(1)}%</td><td>${h.e_value.toExponential(1)}</td><td>${h.bit_score.toFixed(0)}</td></tr>`;
    }
    html += '</tbody></table></div>';
  }
  const a = r.best_annotation;
  if (a) {
    html += `<div class="anno"><div><b>${esc(a.organism)}</b> · <code>${esc(a.accession)}</code> · ${fmt(a.sequence_length)} residues</div><div>${esc(a.description)}</div>`;
    for (const f of a.features.slice(0, 6)) {
      const q = f.qualifiers || {}, name = q.gene || q.product || q.note || '';
      html += `<div class="feat">${esc(f.type)} ${esc(f.location)} ${name ? '· ' + esc(Array.isArray(name) ? name[0] : name) : ''}</div>`;
    }
    for (const ref of a.references.slice(0, 2)) html += `<div class="feat">ref: ${esc(ref.title || '')} (${esc(ref.journal || '')})</div>`;
    html += '</div>';
  }
  out.innerHTML = html;
  if (r.blast_hits.length) {
    const top = r.blast_hits[0];
    runLookup({ accession: top.accession, seq_type: analysis.qc.seq_type }, `Top BLAST hit ${top.accession} (${top.identity.toFixed(1)}% identity)`);
  }
}


/* ============================================================================
   Gene & protein databases
   ========================================================================== */
<<<<<<< HEAD
const SOURCES = [['ncbi_gene', 'NCBI Gene'], ['ensembl', 'Ensembl'], ['uniprot', 'UniProt'], ['alphafold', 'AlphaFold'], ['pdb', 'PDB'], ['kegg', 'KEGG'], ['reactome', 'Reactome'], ['clinvar', 'ClinVar'], ['gtex_eqtl', 'GTEx eQTL']];
=======
const SOURCES = [['ncbi_gene', 'NCBI Gene'], ['ensembl', 'Ensembl'], ['uniprot', 'UniProt'], ['alphafold', 'AlphaFold'], ['pdb', 'PDB'], ['kegg', 'KEGG'], ['reactome', 'Reactome'], ['clinvar', 'ClinVar']];
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
const enc = encodeURIComponent;
const A = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const kv = (rows) => '<dl class="kv">' + rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') + '</dl>';
const short = (t, n = 420) => (t && t.length > n ? t.slice(0, n).trimEnd() + '…' : t || '');
let dbTimer = null, viewer = null;

$('#gene-btn').addEventListener('click', () => {
  const symbol = $('#gene-sym').value.trim();
  if (!symbol) { const b = $('#db-status'); b.hidden = false; b.className = 'blast-status fail'; b.textContent = 'Type a gene symbol first (for example TP53).'; return; }
  runLookup({ symbol, taxid: $('#gene-tax').value }, '');
});

async function runLookup(body, note) {
  const box = $('#db-status'), out = $('#db-out');
  disposeViewer(); out.innerHTML = '';
  box.hidden = false; box.className = 'blast-status run'; box.textContent = note ? `${note} · querying databases…` : 'Querying databases…';
  $('#gene-btn').disabled = true; S.hold = 0.5; S.pulse = Math.max(S.pulse, 0.8);
  clearInterval(dbTimer);
  try {
    const { job_id } = await api('/api/lookup', body);
    const poll = async () => {
      try {
        const j = await api(`/api/jobs/${job_id}`);
        if (j.status === 'done') { stopDb(); renderDb(j.result, note); }
        else if (j.status === 'error') { stopDb(); dbFail(j.error); }
        else box.textContent = `${note ? note + ' · ' : ''}querying databases… ${Math.round(j.elapsed)}s`;
      } catch (e) { stopDb(); dbFail(e.message); }
    };
    dbTimer = setInterval(poll, 2000); poll();
  } catch (e) { stopDb(); dbFail(e.message); }
}
function stopDb() { clearInterval(dbTimer); $('#gene-btn').disabled = false; S.hold = 0; }
function dbFail(msg) { const b = $('#db-status'); b.hidden = false; b.className = 'blast-status fail'; b.textContent = `Lookup failed: ${msg}`; }

<<<<<<< HEAD

/* Show the beginning, keep everything else one click away (nothing is silently dropped) */
function fullText(t, n = 420) {
  if (!t) return '';
  const head = t.length > n ? t.slice(0, n).trimEnd() + '…' : t;
  return `<p class="txt">${esc(head)}</p>` + (t.length > n ? `<details class="more"><summary>Show full text (${fmt(t.length)} characters)</summary><p class="txt">${esc(t)}</p></details>` : '');
}
function moreList(items, render, n = 8, tag = 'li') {
  const shown = items.slice(0, n).map(render).join(''), rest = items.slice(n).map(render).join('');
  return shown + (rest ? `</ul><details class="more"><summary>Show all ${fmt(items.length)}</summary><ul class="plain">${rest}</ul></details><ul class="plain" hidden>` : '');
}
const tagListHtml = (htmlArr, n = 6) => htmlArr.slice(0, n).join('') + (htmlArr.length > n ? `<details class="more inline"><summary>+${htmlArr.length - n} more</summary>${htmlArr.slice(n).join('')}</details>` : '');
const tagList = (arr, n = 6) => tagListHtml(arr.map((x) => `<span class="tag">${esc(x)}</span>`), n);
const sci = (v) => (v === null || v === undefined || v === '' ? '' : (Number.isFinite(Number(v)) ? Number(v).toExponential() : String(v)));

=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
const R = {
  ncbi_gene: (d) => kv([
    ['Symbol', `<b>${esc(d.symbol)}</b>`], ['Name', esc(d.name)], ['Organism', esc(d.organism)],
    ['Location', esc([d.chromosome && `chr ${d.chromosome}`, d.map_location].filter(Boolean).join(' · '))],
    ['Aliases', esc(d.aliases)], ['Gene ID', A(`https://www.ncbi.nlm.nih.gov/gene/${enc(d.gene_id)}`, d.gene_id)],
<<<<<<< HEAD
  ]) + fullText(d.summary),
=======
  ]) + (d.summary ? `<p class="txt">${esc(short(d.summary))}</p>` : ''),
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af

  ensembl: (d) => kv([
    ['ID', A(`https://www.ensembl.org/id/${enc(d.id)}`, d.id)], ['Name', esc(d.name)], ['Biotype', esc(d.biotype)],
    ['Location', esc(`chr ${d.chromosome}:${fmt(d.start)}-${fmt(d.end)} (${d.strand === 1 ? '+' : '−'})`)],
    ['Assembly', esc(d.assembly)], ['Transcripts', fmt(d.transcript_count)],
<<<<<<< HEAD
  ]) + (d.transcripts.length ? '<ul class="plain">' + moreList(d.transcripts, (t) => `<li><code>${esc(t.id)}</code> ${esc(t.biotype || '')}${t.canonical ? ' <span class="tag">canonical</span>' : ''}${t.length ? ` · ${fmt(t.length)} bp` : ''}</li>`, 6) + '</ul>' : ''),
=======
  ]) + (d.transcripts.length ? '<ul class="plain">' + d.transcripts.map((t) => `<li><code>${esc(t.id)}</code> ${esc(t.biotype || '')}${t.canonical ? ' <span class="tag">canonical</span>' : ''}${t.length ? ` · ${fmt(t.length)} bp` : ''}</li>`).join('') + '</ul>' : ''),
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af

  uniprot: (d) => kv([
    ['Accession', A(`https://www.uniprot.org/uniprotkb/${enc(d.accession)}`, d.accession) + (d.reviewed ? ' <span class="tag">reviewed</span>' : ' <span class="tag">unreviewed</span>')],
    ['Protein', esc(d.protein_name)], ['Gene', esc(d.gene)], ['Length', d.length ? `${fmt(d.length)} aa` : ''],
<<<<<<< HEAD
    ['Domains', tagList(d.domains.map((x) => `${x.name || 'domain'} ${x.start ?? ''}–${x.end ?? ''}`), 8)],
    ['GO function', tagList(d.go.function)],
    ['GO process', tagList(d.go.process)],
    ['GO component', tagList(d.go.component)],
  ]) + fullText(d.function, 520),
=======
    ['Domains', d.domains.map((x) => `<span class="tag">${esc(x.name || 'domain')} ${x.start ?? ''}–${x.end ?? ''}</span>`).join('')],
    ['GO function', d.go.function.map((x) => `<span class="tag">${esc(x)}</span>`).join('')],
    ['GO process', d.go.process.map((x) => `<span class="tag">${esc(x)}</span>`).join('')],
    ['GO component', d.go.component.map((x) => `<span class="tag">${esc(x)}</span>`).join('')],
  ]) + (d.function ? `<p class="txt">${esc(short(d.function, 520))}</p>` : ''),
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af

  kegg: (d) => '<ul class="plain">' + d.pathways.map((p) => `<li>${A(`https://www.kegg.jp/entry/${enc(p.id)}`, p.name)}</li>`).join('') + '</ul>',

  reactome: (d) => '<ul class="plain">' + d.pathways.map((p) => `<li>${A(`https://reactome.org/content/detail/${enc(p.id)}`, p.name)}${p.species ? ` <span class="muted">· ${esc(p.species)}</span>` : ''}</li>`).join('') + `</ul>${d.total > d.pathways.length ? `<p class="muted" style="margin-top:8px">+ ${d.total - d.pathways.length} more</p>` : ''}`,

  clinvar: (d, q) => kv([
    ['Variants', fmt(d.total)], ['Pathogenic', fmt(d.pathogenic)],
    ['Browse', A(`https://www.ncbi.nlm.nih.gov/clinvar/?term=${enc(q.symbol)}%5Bgene%5D`, `${q.symbol} in ClinVar`)],
  ]) + (d.examples.length ? '<ul class="plain">' + d.examples.map((e) => `<li>${A(`https://www.ncbi.nlm.nih.gov/clinvar/variation/${enc(e.uid)}/`, e.title || e.accession || e.uid)} <span class="tag">${esc(e.classification || 'n/a')}</span></li>`).join('') + '</ul>' : ''),
<<<<<<< HEAD

  gtex_eqtl: (d) => {
    const total = d.total_reported ?? d.rows_fetched;
    const head = kv([
      ['Gene', `<b>${esc(d.gene_symbol)}</b> · <code>${esc(d.gencode_id)}</code>`],
      ['Dataset', `GTEx ${esc(d.dataset.replace('gtex_', '').toUpperCase())} (${esc(d.dataset)})`],
      ['Significant eQTLs', `${fmt(total)}${d.complete ? '' : ` (this page set holds the first ${fmt(d.rows_fetched)})`}`],
      ['Tissues', fmt(d.tissue_count)],
      ['Retrieved', esc(d.retrieved_at)],
      ['Source', A(d.api_url, 'exact API request (opens JSON)')],
    ]);
    if (!d.rows_fetched) return head + '<p class="muted">GTEx reports no significant single-tissue eQTLs for this gene.</p>';
    const tis = d.tissues.map((t) => `<span class="tag" title="smallest p-value ${esc(sci(t.min_p))}">${esc(t.tissue)} · ${fmt(t.count)}</span>`);
    const top = d.rows.slice(0, 25).map((r) => `<tr><td>${esc(r.tissue)}</td><td><code>${esc(r.variant_id)}</code></td><td>${r.rsid ? A(`https://www.ncbi.nlm.nih.gov/snp/${enc(r.rsid)}`, r.rsid) : ''}</td><td><code>${esc(sci(r.p_value))}</code></td><td><code>${esc(r.nes)}</code></td></tr>`).join('');
    return head +
      `<div class="muted" style="margin:10px 0 4px">Tissues with significant eQTLs (count, hover for smallest p-value)</div>${tagListHtml(tis, 10)}` +
      `<div class="muted" style="margin:14px 0 6px">${fmt(Math.min(25, d.rows.length))} strongest associations (smallest p-value). Values are exactly as GTEx returned them, not rounded.</div>` +
      `<div class="table-wrap"><table><thead><tr><th>Tissue</th><th>Variant ID</th><th>rsID</th><th>p-value</th><th>NES (effect size)</th></tr></thead><tbody>${top}</tbody></table></div>` +
      `<button class="chip" type="button" data-csv="gtex" style="margin-top:10px">Download all ${fmt(d.rows.length)} rows (CSV)</button>`;
  },
=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
};

function chip(st) { return `<span class="st ${st.status}">${st.status === 'ok' ? 'found' : st.status === 'empty' ? 'no match' : st.status}</span>`; }
function emptyMsg(st) {
  return st.status === 'skipped' ? esc(st.reason) : st.status === 'error' ? `Service did not respond (${esc(st.error)}).` : 'Nothing found for this gene.';
}

<<<<<<< HEAD
let lastDb = null;
function renderDb(res, note) {
  lastDb = res;
=======
function renderDb(res, note) {
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
  const box = $('#db-status'), out = $('#db-out'), q = res.query || {};
  box.hidden = false; box.className = 'blast-status';
  const ok = Object.values(res.sources).filter((x) => x.status === 'ok').length;
  box.textContent = `${note ? note + ' · ' : ''}${q.symbol ? `gene ${q.symbol}` : 'no gene linked'}${q.organism ? ` (${q.organism})` : ''} · ${ok}/${SOURCES.length} databases returned data`;
  out.innerHTML = '';
  S.pulse = 1.6;

  for (const [key, label] of SOURCES) {
    const st = res.sources[key]; if (!st) continue;
    if (key === 'alphafold') { out.append(structureCard(res, st)); continue; }
    if (key === 'pdb') continue; // shown inside the structure card
<<<<<<< HEAD
    const wide = key === 'uniprot' || key === 'gtex_eqtl';
=======
    const wide = key === 'uniprot';
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
    const card = el('div', `dbc${wide ? ' wide' : ''}`);
    const body = st.status === 'ok' ? R[key](st.data, q) : `<p class="muted">${emptyMsg(st)}</p>`;
    card.innerHTML = `<div class="dbc-h"><b>${label}</b>${chip(st)}</div>${body}`;
    out.append(card);
  }
}

function structureCard(res, af) {
  const pdb = res.sources.pdb, acc = res.query.uniprot;
  const card = el('div', 'dbc wide');
  card.innerHTML = `<div class="dbc-h"><b>Structure · AlphaFold &amp; PDB</b>${chip(af)}</div>`;
  const split = el('div', 'af-split');
  const left = el('div'), right = el('div');
  if (af.status === 'ok') {
    const d = af.data;
    left.innerHTML = `${kv([['Model', A(`https://alphafold.ebi.ac.uk/entry/${enc(d.accession)}`, d.entry_id || d.accession)], ['Mean pLDDT', d.mean_plddt != null ? `${Number(d.mean_plddt).toFixed(1)} (higher = more confident)` : ''], ['Version', d.version ? `v${d.version}` : '']])}
      <div class="af-view" id="af-view"><div class="af-msg">Loading 3D model…</div></div>
      <div class="af-legend"><span><i style="background:#0053d6"></i>&gt;90 very high</span><span><i style="background:#65cbf3"></i>70–90 confident</span><span><i style="background:#ffdb13"></i>50–70 low</span><span><i style="background:#ff7d45"></i>&lt;50 very low</span></div>`;
  } else left.innerHTML = `<p class="muted">${emptyMsg(af)}</p>`;

  right.innerHTML = `<div class="dbc-h"><b style="font-size:13px">Experimental structures (PDB)</b>${chip(pdb)}</div>` +
    (pdb.status === 'ok'
      ? `<p class="muted">${fmt(pdb.data.total)} entr${pdb.data.total === 1 ? 'y' : 'ies'}${pdb.data.total > pdb.data.entries.length ? `, showing ${pdb.data.entries.length}` : ''}</p><ul class="plain">` +
        pdb.data.entries.map((e) => `<li>${A(`https://www.rcsb.org/structure/${enc(e.id)}`, e.id)} <span class="muted">· ${esc(e.method || '')}${e.resolution && e.resolution !== '-' ? ' · ' + esc(e.resolution) : ''}</span></li>`).join('') + '</ul>'
      : `<p class="muted">${emptyMsg(pdb)}</p>`);
  split.append(left, right); card.append(split);
  if (af.status === 'ok' && acc) setTimeout(() => showStructure(acc, card.querySelector('#af-view')), 60);
  return card;
}

/* ---------- 3D protein viewer (C-alpha trace coloured by pLDDT) ---------- */
function disposeViewer() { if (viewer) { viewer.dead = true; try { viewer.renderer.dispose(); } catch { /* ignore */ } viewer = null; } }
const plddtHex = (v) => (v > 90 ? 0x0053d6 : v > 70 ? 0x65cbf3 : v > 50 ? 0xffdb13 : 0xff7d45);

async function showStructure(acc, host) {
  try {
    const res = await fetch(`/api/structure/${enc(acc)}`);
    if (!res.ok) throw new Error('model unavailable');
    await showModel('lookup', host, await res.text());
  } catch (e) { host.innerHTML = `<div class="af-msg">Could not load the 3D model (${esc(e.message)}).</div>`; }
}

function buildViewer(host, pdb) {
  const pts = [], conf = [];
  for (const line of pdb.split('\n')) {
    if (line.startsWith('ATOM') && line.slice(12, 16) === ' CA ') {
      pts.push(new THREE.Vector3(+line.slice(30, 38), +line.slice(38, 46), +line.slice(46, 54)));
      conf.push(+line.slice(60, 66));
    }
  }
  if (pts.length < 4) throw new Error('no C-alpha atoms');
  const step = Math.max(1, Math.ceil(pts.length / 700));
  const P = [], B = [];
  for (let i = 0; i < pts.length; i += step) { P.push(pts[i]); B.push(conf[i]); }
  const box = new THREE.Box3().setFromPoints(P), ctr = box.getCenter(new THREE.Vector3());
  P.forEach((p) => p.sub(ctr));
  const radius = Math.max(...P.map((p) => p.length())) || 1;

  const segs = P.length * 3, rad = 6;
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(P), segs, 0.9, rad, false);
  const cnt = geo.attributes.position.count, cols = new Float32Array(cnt * 3), c = new THREE.Color();
  for (let v = 0; v < cnt; v++) {
    const seg = Math.floor(v / (rad + 1)), r = Math.min(B.length - 1, Math.round((seg / segs) * (B.length - 1)));
    c.setHex(plddtHex(B[r])); cols.set([c.r, c.g, c.b], v * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));

  host.innerHTML = '';
  const r2 = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  r2.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.append(r2.domElement);
  const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  cam.position.set(0, 0, 30);
  sc.add(new THREE.AmbientLight(0xffffff, 0.8));
  const dl = new THREE.DirectionalLight(0xffffff, 1.4); dl.position.set(5, 8, 10); sc.add(dl);
  const grp = new THREE.Group(); grp.scale.setScalar(10 / radius);
  grp.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.1 })));
  sc.add(grp);

  const v = { renderer: r2, dead: false };
  viewer = v;
  let mx = 0, my = 0, drag = false, spin = 0, lx = 0, ly = 0;
  host.addEventListener('pointermove', (e) => {
    const b = host.getBoundingClientRect();
    if (drag) { grp.rotation.y += (e.clientX - lx) * 0.01; grp.rotation.x += (e.clientY - ly) * 0.01; }
    lx = e.clientX; ly = e.clientY;
    mx = ((e.clientX - b.left) / b.width) * 2 - 1; my = ((e.clientY - b.top) / b.height) * 2 - 1;
  });
  host.addEventListener('pointerdown', () => { drag = true; host.style.cursor = 'grabbing'; });
  addEventListener('pointerup', () => { drag = false; host.style.cursor = 'grab'; });
  host.addEventListener('wheel', (e) => { e.preventDefault(); cam.position.z = clamp(cam.position.z + e.deltaY * 0.02, 14, 60); }, { passive: false });

  const clk = new THREE.Clock();
  const loop = () => {
    if (v.dead || !host.isConnected) { r2.dispose(); return; }
    requestAnimationFrame(loop);
    const dt = Math.min(clk.getDelta(), 0.05);
    const w = host.clientWidth, h = host.clientHeight;
    if (r2.domElement.width !== Math.floor(w * r2.getPixelRatio()) || r2.domElement.height !== Math.floor(h * r2.getPixelRatio())) { r2.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
    if (!drag) spin += dt * (calm ? 0.05 : 0.35);
    grp.rotation.y += dt * (calm ? 0.05 : 0.35) * (drag ? 0 : 1);
    cam.position.x += (mx * 4 - cam.position.x) * 0.05;
    cam.position.y += (-my * 3 - cam.position.y) * 0.05;
    cam.lookAt(0, 0, 0);
    r2.render(sc, cam);
  };
  loop();
}


/* ============================================================================
   PyMOL-style model viewer (3Dmol.js) with fallback to the built-in tube viewer
   ========================================================================== */
const DMOL_URL = 'https://cdn.jsdelivr.net/npm/3dmol@2.5.0/build/3Dmol-min.js';
let dmolLoad = null;
function load3Dmol() {
  if (window.$3Dmol) return Promise.resolve();
  dmolLoad ??= new Promise((resolve, reject) => {
    const sc = document.createElement('script'); sc.src = DMOL_URL;
    sc.onload = resolve; sc.onerror = () => { dmolLoad = null; reject(new Error('3Dmol.js failed to load')); };
    document.head.append(sc);
  });
  return dmolLoad;
}

const molState = { fold: null, lookup: null };
function applyMol(st) {
  const v = st.v;
  v.removeAllSurfaces();
  const cs = st.color === 'plddt' ? { colorfunc: (a) => plddtHex(a.b) } : st.color === 'ss' ? { colorscheme: 'ssPyMol' } : { color: 'spectrum' };
  const style = st.rep === 'stick' ? { stick: { radius: 0.15, ...cs } } : st.rep === 'sphere' ? { sphere: { scale: 0.35, ...cs } } : { cartoon: { ...cs } };
  v.setStyle({}, style);
  if (st.rep === 'surface') {
    v.setStyle({}, { cartoon: { ...cs } });
    v.addSurface($3Dmol.SurfaceType.VDW, { opacity: 0.88, ...cs });
  }
  v.render();
}

async function showModel(slot, host, pdb) {
  const prev = molState[slot];
  if (prev) { try { prev.v.clear(); } catch { /* ignore */ } molState[slot] = null; }
  disposeViewer();
  host.innerHTML = '<div class="af-msg">Rendering…</div>';
  try {
    await load3Dmol();
    host.innerHTML = '';
    const v = $3Dmol.createViewer(host, { backgroundAlpha: 0 });
    v.addModel(pdb, 'pdb');
    const st = { v, rep: 'cartoon', color: 'plddt', spin: !calm };
    molState[slot] = st;
    applyMol(st); v.zoomTo(); v.render();
    if (st.spin) v.spin('y', 0.4);
    return st;
  } catch (e) {
    host.innerHTML = '';
    try { buildViewer(host, pdb); } catch (e2) { host.innerHTML = `<div class="af-msg">Could not render the model (${esc(e2.message)}).</div>`; }
    return null;
  }
}
addEventListener('resize', () => { for (const st of Object.values(molState)) { try { st?.v.resize(); } catch { /* ignore */ } } });

/* ============================================================================
   Predict structure card
   ========================================================================== */
const AA20 = /^[ACDEFGHIKLMNPQRSTVWY]+$/;
let foldChoices = [], foldTimer = null, foldData = null;

function fillFoldSources(d) {
  const sel = $('#fold-src'); sel.innerHTML = ''; foldChoices = [];
  if (d.qc.seq_type === 'Protein') foldChoices.push({ label: `Your protein (${d.qc.length} aa)`, seq: cleanSeq(ta.value) });
  else if (['DNA', 'RNA'].includes(d.qc.seq_type)) d.orfs.slice(0, 12).forEach((o, i) => foldChoices.push({ label: `ORF ${i + 1} · ${o.strand === 1 ? '+' : '−'} strand · ${o.protein_length} aa`, seq: o.protein }));
  foldChoices.forEach((c, i) => {
    c.ok = c.seq.length >= 16 && c.seq.length <= 400 && AA20.test(c.seq);
    const note = c.ok ? '' : c.seq.length > 400 ? ' (over 400 aa)' : ' (too short / non-standard)';
    const o = el('option', '', esc(c.label + note)); o.value = String(i); o.disabled = !c.ok; sel.append(o);
  });
  const firstOk = foldChoices.findIndex((c) => c.ok);
  if (firstOk >= 0) sel.value = String(firstOk);
  if (!foldChoices.length) { const o = el('option', '', 'No protein sequence available'); o.value = ''; sel.append(o); }
  $('#fold-btn').disabled = firstOk < 0;
  $('#fold-out').hidden = true; $('#fold-status').hidden = true;
  const prev = molState.fold; if (prev) { try { prev.v.clear(); } catch { /* ignore */ } molState.fold = null; }
}

function foldStatus(msg, cls = 'run') { const b = $('#fold-status'); b.hidden = false; b.className = `blast-status ${cls}`; b.textContent = msg; }
function download(name, text, mime = 'text/plain') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const PML = `# PyMOL script generated by BioSeq Lab
# Keep this file next to predicted.pdb, then in PyMOL run:  @predicted.pml
reinitialize
load predicted.pdb, model
bg_color black
hide everything
show cartoon, model
set cartoon_fancy_helices, 1
set cartoon_smooth_loops, 1
set ray_shadow, 0
set antialias, 2

# colour by pLDDT (stored in the B-factor column)
set_color af_vhigh, [0.000, 0.325, 0.839]
set_color af_conf,  [0.396, 0.796, 0.953]
set_color af_low,   [1.000, 0.859, 0.075]
set_color af_vlow,  [1.000, 0.490, 0.271]
color af_vlow, model
color af_low, model and b > 50
color af_conf, model and b > 70
color af_vhigh, model and b > 90

orient model
zoom model, 5
# ray 1600, 1200
# png predicted.png, dpi=300
`;

function showFold(pdb, info) {
  foldData = { pdb };
  $('#fold-out').hidden = false;
  $('#fold-info').innerHTML = info;
  document.querySelectorAll('#mol-tools [data-rep]').forEach((b) => b.classList.toggle('on', b.dataset.rep === 'cartoon'));
  document.querySelectorAll('#mol-tools [data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === 'plddt'));
  $('#mol-spin').classList.toggle('on', !calm);
  showModel('fold', $('#fold-view'), pdb);
  S.pulse = 1.6;
}

$('#mol-tools').addEventListener('click', (e) => {
  const b = e.target.closest('button'); const st = molState.fold; if (!b || !st) return;
  if (b.dataset.rep) { st.rep = b.dataset.rep; document.querySelectorAll('#mol-tools [data-rep]').forEach((x) => x.classList.toggle('on', x === b)); applyMol(st); }
  else if (b.dataset.color) { st.color = b.dataset.color; document.querySelectorAll('#mol-tools [data-color]').forEach((x) => x.classList.toggle('on', x === b)); applyMol(st); }
  else if (b.id === 'mol-spin') { st.spin = !st.spin; b.classList.toggle('on', st.spin); st.v.spin(st.spin ? 'y' : false, 0.4); }
});
$('#dl-pdb').addEventListener('click', () => foldData && download('predicted.pdb', foldData.pdb, 'chemical/x-pdb'));
$('#dl-pml').addEventListener('click', () => download('predicted.pml', PML));

$('#fold-btn').addEventListener('click', async () => {
  const c = foldChoices[Number($('#fold-src').value)];
  if (!c || !c.ok) { foldStatus('Pick a sequence between 16 and 400 aa.', 'fail'); return; }
  const btn = $('#fold-btn'); btn.disabled = true; btn.textContent = 'Folding…';
  foldStatus('Sending to ESMFold…'); S.hold = 0.7; clearInterval(foldTimer);
  const done = () => { clearInterval(foldTimer); btn.disabled = false; btn.textContent = 'Predict structure'; S.hold = 0; };
  try {
    const { job_id } = await api('/api/predict', { sequence: c.seq });
    const poll = async () => {
      try {
        const j = await api(`/api/jobs/${job_id}`);
        if (j.status === 'done') {
          done(); $('#fold-status').hidden = true;
          const r = j.result;
          showFold(r.pdb, `${esc(r.source)} · ${fmt(r.length)} aa · mean pLDDT <b>${r.mean_plddt != null ? r.mean_plddt.toFixed(1) : 'n/a'}</b> · ${r.bins.very_high.toFixed(0)}% very high confidence`);
        } else if (j.status === 'error') { done(); foldStatus(`Prediction failed: ${j.error}`, 'fail'); }
        else foldStatus(`Folding… ${Math.round(j.elapsed)}s (usually 10–60 s)`);
      } catch (e) { done(); foldStatus(e.message, 'fail'); }
    };
    foldTimer = setInterval(poll, 3000); poll();
  } catch (e) { done(); foldStatus(e.message, 'fail'); }
});

$('#af-btn').addEventListener('click', async () => {
  const acc = $('#af-acc').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6,10}$/.test(acc)) { foldStatus('Enter a UniProt accession such as P04637.', 'fail'); return; }
  foldStatus(`Fetching AlphaFold model for ${acc}…`);
  try {
    const res = await fetch(`/api/structure/${enc(acc)}`);
    if (!res.ok) throw new Error('No AlphaFold model found for that accession.');
    const pdb = await res.text();
    $('#fold-status').hidden = true;
    showFold(pdb, `AlphaFold DB · <a href="https://alphafold.ebi.ac.uk/entry/${enc(acc)}" target="_blank" rel="noopener">${esc(acc)}</a>`);
  } catch (e) { foldStatus(e.message, 'fail'); }
});

<<<<<<< HEAD
$('#db-out').addEventListener('click', (e) => {
  const b = e.target.closest('[data-csv="gtex"]'); const g = lastDb?.sources?.gtex_eqtl?.data; if (!b || !g) return;
  const q = (v) => { const t = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const lines = ['tissue,variant_id,rsid,p_value,nes,pos', ...g.rows.map((r) => [r.tissue, r.variant_id, r.rsid, r.p_value, r.nes, r.pos].map(q).join(','))];
  download(`gtex_eqtl_${g.gene_symbol}_${g.dataset}.csv`, lines.join('\n') + '\n', 'text/csv');
});

=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
function foldFromOrf(i) {
  const idx = foldChoices.findIndex((c) => c.label.startsWith(`ORF ${i + 1} `));
  if (idx < 0 || !foldChoices[idx].ok) { foldStatus(`ORF ${i + 1} can't be folded (needs 16–400 aa).`, 'fail'); $('#fold-card').scrollIntoView({ behavior: 'smooth' }); return; }
  $('#fold-src').value = String(idx);
  $('#fold-card').scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  setTimeout(() => $('#fold-btn').click(), 400);
}


/* ============================================================================
   Theme + mouse animation
   ========================================================================== */
const root = document.documentElement;
const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
const fxOn = fine && !calm;
if (fxOn) document.body.classList.add('fx');

const THEMES = {
  light: { fog: 0xeef3fb, pCol: 0x6366f1, pOp: 0.55, pBlend: THREE.NormalBlending, line: 0x64748b, lineOp: 0.55, amb: 1.0, shapes: [0x0ea5e9, 0x7c3aed, 0xec4899] },
  dark: { fog: 0x060914, pCol: 0x8ea2ff, pOp: 0.55, pBlend: THREE.AdditiveBlending, line: 0x8ea2ff, lineOp: 0.35, amb: 0.7, shapes: [0x22d3ee, 0x8b5cf6, 0xf472b6] },
};

/* floating wireframe solids that drift and shift with the mouse */
const shapeMeshes = [];
{
  const geos = [new THREE.IcosahedronGeometry(1, 0), new THREE.OctahedronGeometry(1, 0), new THREE.TorusGeometry(0.8, 0.25, 8, 24), new THREE.TetrahedronGeometry(1.1, 0)];
  const spots = [[-24, 9, -8], [22, 10, -10], [-18, -9, -6], [25, -7, -9], [4, 13, -14], [-5, -13, -12], [14, 2, -16], [-28, 0, -14], [30, 3, -12]];
  spots.forEach(([x, y, z], i) => {
    const m = new THREE.Mesh(geos[i % 4], new THREE.MeshBasicMaterial({ wireframe: true, transparent: true, opacity: 0.45 }));
    m.scale.setScalar(1.1 + (i % 3) * 0.7);
    m.position.set(x, y, z);
    m.userData = { bx: x, by: y, depth: 0.6 + (i % 4) * 0.45, rx: 0.1 + (i % 3) * 0.08, ry: 0.14 + (i % 4) * 0.05 };
    scene.add(m); shapeMeshes.push(m);
  });
}

function applyTheme(name) {
  const T = THEMES[name] || THEMES.light;
  root.dataset.theme = name;
  scene.fog.color.setHex(T.fog);
  particles.material.color.setHex(T.pCol); particles.material.opacity = T.pOp;
  particles.material.blending = T.pBlend; particles.material.needsUpdate = true;
  for (const l of [lineA, lineB]) { l.material.color.setHex(T.line); l.material.opacity = T.lineOp; }
  ambient.intensity = T.amb;
  shapeMeshes.forEach((m, i) => m.material.color.setHex(T.shapes[i % 3]));
  try { localStorage.setItem('theme', name); } catch { /* private mode */ }
}
applyTheme(root.dataset.theme === 'dark' ? 'dark' : 'light');
$('#theme-btn').addEventListener('click', () => { applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark'); S.pulse = 1; });

/* cursor follower, blobs, floating solids */
const ringEl = $('.cursor-ring'), dotEl = $('.cursor-dot'), blob1 = $('.blob.b1'), blob2 = $('.blob.b2');
let rx = innerWidth / 2, ry = innerHeight / 2, dx = rx, dy = ry;
S.px = rx; S.py = ry;
function fxFrame(t, dt) {
  for (const m of shapeMeshes) {
    const u = m.userData;
    m.rotation.x += dt * u.rx; m.rotation.y += dt * u.ry;
    m.position.x = u.bx + S.mouse.x * u.depth * 2.6;
    m.position.y = u.by - S.mouse.y * u.depth * 1.9 + Math.sin(t * 0.5 + u.bx) * 0.5 - S.scrollY * 0.004 * u.depth;
  }
  if (fxOn) {
    rx += (S.px - rx) * 0.16; ry += (S.py - ry) * 0.16;
    dx += (S.px - dx) * 0.5; dy += (S.py - dy) * 0.5;
    ringEl.style.transform = `translate(${rx}px,${ry}px)`;
    dotEl.style.transform = `translate(${dx}px,${dy}px)`;
    blob1.style.transform = `translate(${S.mouse.x * -50}px,${S.mouse.y * -40}px)`;
    blob2.style.transform = `translate(${S.mouse.x * 60}px,${S.mouse.y * 45}px)`;
  }
}

if (fxOn) {
  const hoverSel = 'a, button, .chip, select, input, textarea, summary, tbody tr, rect.orf';
  document.addEventListener('pointerover', (e) => { ringEl.classList.toggle('big', !!e.target.closest?.(hoverSel)); });
  let tiltEl = null, magEl = null;
  const reset = () => { if (tiltEl) { tiltEl.style.transform = ''; tiltEl = null; } if (magEl) { magEl.style.transform = ''; magEl = null; } };
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.card');                 // spotlight that follows the cursor
    if (card) { const r = card.getBoundingClientRect(); card.style.setProperty('--mx', `${e.clientX - r.left}px`); card.style.setProperty('--my', `${e.clientY - r.top}px`); }
    const tl = e.target.closest?.('.tilt');                   // 3D tilt
    if (tiltEl && tiltEl !== tl) { tiltEl.style.transform = ''; tiltEl = null; }
    if (tl) { tiltEl = tl; const r = tl.getBoundingClientRect(); if (!r.width || !r.height) return; const px = (e.clientX - r.left) / r.width - 0.5, py = (e.clientY - r.top) / r.height - 0.5; tl.style.transform = `perspective(900px) rotateX(${(-py * 9).toFixed(2)}deg) rotateY(${(px * 11).toFixed(2)}deg) translateZ(6px)`; }
    const b = e.target.closest?.('.btn');                     // magnetic buttons
    if (magEl && magEl !== b) { magEl.style.transform = ''; magEl = null; }
    if (b && !b.disabled) { magEl = b; const r = b.getBoundingClientRect(); if (!r.width || !r.height) return; b.style.transform = `translate(${(((e.clientX - r.left) / r.width) - 0.5) * 10}px,${(((e.clientY - r.top) / r.height) - 0.5) * 8}px)`; }
  });
  document.documentElement.addEventListener('mouseleave', reset);
}
document.addEventListener('pointerdown', (e) => {             // click ripple
  const b = e.target.closest?.('.btn'); if (!b || b.disabled) return;
  const r = b.getBoundingClientRect(), size = Math.max(r.width, r.height);
  const sp = document.createElement('span'); sp.className = 'ripple';
  sp.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  b.append(sp); setTimeout(() => sp.remove(), 650);
});

<<<<<<< HEAD

/* ============================================================================
   DNA sequence calculator (backend: POST /api/dna)
   ========================================================================== */
const dnaText = {};
const nf = (v, d = 2) => (v === null || v === undefined ? 'n/a' : Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const dTile = (k, v, unit = '') => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}${unit ? `<small>${unit}</small>` : ''}</div></div>`;

function seqBox(key, title, obj, extra = '') {
  dnaText[key] = obj.seq;
  const shown = 360, head = obj.seq.length > shown ? obj.seq.slice(0, shown) + '…' : obj.seq;
  return `<div class="seqbox"><div class="row between"><b>${esc(title)}</b><button class="chip" type="button" data-copy="${key}">Copy</button></div>
    <div class="muted">${fmt(obj.length)} ${extra}${obj.truncated ? ` · showing the first ${fmt(obj.seq.length)}; choose a region to see the rest` : ''}</div>
    <pre>${esc(head)}</pre>${obj.seq.length > shown ? `<details class="more"><summary>Show everything returned (${fmt(obj.seq.length)})</summary><pre>${esc(obj.seq)}</pre></details>` : ''}</div>`;
}

function gcChart(gp, offset, avg) {
  if (!gp.values.length) return '<p class="muted">The sequence is too short for a sliding-window profile (needs 40 bp or more).</p>';
  const W = 1000, H = 130, n = gp.values.length;
  const x = (i) => (n === 1 ? 0 : (i / (n - 1)) * W), y = (v) => H - (v / 100) * H;
  let d = '', pen = false;
  gp.values.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `; pen = true; });
  const first = offset + Math.floor(gp.window / 2), last = offset + (n - 1) * gp.step + Math.floor(gp.window / 2);
  return `<svg viewBox="0 0 ${W} ${H + 18}" preserveAspectRatio="none" class="gcchart">
    ${[25, 50, 75].map((g) => `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" stroke="currentColor" opacity=".12"/>`).join('')}
    ${avg != null ? `<line x1="0" x2="${W}" y1="${y(avg)}" y2="${y(avg)}" stroke="currentColor" opacity=".45" stroke-dasharray="5 5"/>` : ''}
    <path d="${d}" fill="none" style="stroke:var(--a)" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
    <text x="2" y="${H + 14}" style="fill:var(--muted)" font-size="11" font-family="monospace">${fmt(first)}</text>
    <text x="${W - 2}" y="${H + 14}" text-anchor="end" style="fill:var(--muted)" font-size="11" font-family="monospace">${fmt(last)}</text></svg>
    <div class="muted">GC % in a ${fmt(gp.window)} bp window, moved ${fmt(gp.step)} bp at a time (axis: position in the full sequence; dashed line = region average).</div>`;
}

function renderDna(r) {
  const off = r.region.start - 1, mw = r.molecular_weight, mt = r.melting_temp;
  const bestTm = mt.nearest_neighbor ?? mt.gc_formula ?? mt.wallace;
  const bestName = mt.nearest_neighbor != null ? 'nearest-neighbor' : mt.gc_formula != null ? 'GC formula' : 'Wallace';
  const partial = r.region.length !== r.region.full_length;
  $('#dna-note').textContent = partial
    ? `Showing positions ${fmt(r.region.start)}–${fmt(r.region.end)} of ${fmt(r.region.full_length)} bp. Nothing here is sent to other services.`
    : 'Calculated directly from your sequence. Nothing here is sent to other services.';

  let h = `<div class="grid stats">${[
    dTile('Length', fmt(r.region.length), 'bp'), dTile('GC content', nf(r.gc_percent, 2), '%'), dTile('AT content', nf(r.at_percent, 2), '%'),
    dTile('GC skew', nf(r.gc_skew, 4)), dTile('AT skew', nf(r.at_skew, 4)),
    dTile('Mol. weight (1 strand)', mw.single_stranded != null ? fmt(mw.single_stranded) : 'n/a', mw.single_stranded != null ? 'g/mol' : ''),
    dTile('Mol. weight (duplex)', mw.double_stranded != null ? fmt(mw.double_stranded) : 'n/a', mw.double_stranded != null ? 'g/mol' : ''),
    dTile(`Tm (${bestName})`, bestTm != null ? nf(bestTm, 1) : 'n/a', bestTm != null ? '°C' : ''),
  ].join('')}</div>`;

  const c = r.counts;
  h += `<h4>Base counts</h4><div>${['A', 'C', 'G', 'T'].map((b) => `<span class="tag">${b} · ${fmt(c[b])}</span>`).join('')}${c.ambiguous ? `<span class="tag">ambiguous · ${fmt(c.ambiguous)}</span>` : ''}</div>
    <p class="muted">GC and AT percentages use the A/C/G/T bases only. Skew = (G−C)/(G+C) and (A−T)/(A+T). Molecular weight needs a sequence with no ambiguous bases.</p>`;

  h += `<h4>Melting temperature</h4><div class="table-wrap"><table><thead><tr><th>Method</th><th>Tm</th><th>Good for</th></tr></thead><tbody>
    <tr><td>Wallace rule (2·(A+T) + 4·(G+C))</td><td>${mt.wallace != null ? nf(mt.wallace, 1) + ' °C' : 'n/a'}</td><td>rough estimate, short oligos (4–30 nt)</td></tr>
    <tr><td>Nearest-neighbor</td><td>${mt.nearest_neighbor != null ? nf(mt.nearest_neighbor, 1) + ' °C' : 'n/a'}</td><td>primers and probes, 8–120 nt</td></tr>
    <tr><td>GC-content formula</td><td>${mt.gc_formula != null ? nf(mt.gc_formula, 1) + ' °C' : 'n/a'}</td><td>longer sequences (50 nt or more)</td></tr></tbody></table></div>
    <p class="muted">Conditions: ${esc(mt.conditions)}.${mt.note ? ' ' + esc(mt.note) : ''}</p>`;

  h += `<h4>Sequence conversions</h4><div class="seq-grid">${seqBox('rc', 'Reverse complement (5′→3′)', r.reverse_complement)}${seqBox('comp', 'Complement (3′→5′)', r.complement)}${seqBox('rev', 'Reverse', r.reverse)}${seqBox('rna', 'RNA transcript (T→U)', r.rna)}</div>`;

  h += `<h4>GC content along the sequence</h4><div class="gcwrap">${gcChart(r.gc_profile, off, r.gc_percent)}</div>`;

  h += `<h4>CpG</h4><div class="grid stats">${dTile('CpG dinucleotides', fmt(r.cpg.count))}${dTile('CpG observed / expected', nf(r.cpg.observed_expected, 3))}${dTile('CpG islands', fmt(r.cpg_islands.length))}</div>`;
  h += r.cpg_islands.length
    ? `<div class="table-wrap"><table><thead><tr><th>Start</th><th>End</th><th>Length</th><th>GC %</th><th>CpG o/e</th></tr></thead><tbody>${r.cpg_islands.map((i) => `<tr><td>${fmt(i.start + off)}</td><td>${fmt(i.end + off)}</td><td>${fmt(i.length)}</td><td>${nf(i.gc_pct, 1)}</td><td>${nf(i.obs_exp, 2)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">No CpG island meets the criteria in this region.</p>';
  h += `<p class="muted">Island rule: ${esc(r.cpg_criteria)}. This is a rule-based prediction, so treat the boundaries as approximate.</p>`;

  const cell = Object.fromEntries(r.dinucleotides.map((x) => [x.pair, x]));
  h += `<h4>Dinucleotide frequencies</h4><div class="table-wrap"><table class="dinuc"><thead><tr><th></th>${[...'ACGT'].map((b) => `<th>…${b}</th>`).join('')}</tr></thead><tbody>${[...'ACGT'].map((a) => `<tr><th>${a}…</th>${[...'ACGT'].map((b) => {
    const x = cell[a + b]; if (!x) return '<td>–</td>';
    const ratio = x.ratio, tone = ratio == null ? '' : ratio >= 1 ? `background:color-mix(in srgb,var(--a) ${Math.min(55, (ratio - 1) * 70 + 8)}%,transparent)` : `background:color-mix(in srgb,var(--c) ${Math.min(55, (1 - ratio) * 70 + 8)}%,transparent)`;
    return `<td style="${tone}"><b>${fmt(x.count)}</b><br><span class="muted">o/e ${nf(ratio, 2)}</span></td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div><p class="muted">o/e = observed pair frequency ÷ the frequency expected from the single-base frequencies. Blue is over-represented, pink is under-represented (CpG is often low in vertebrate DNA).</p>`;

  const n = r.region.length;
  h += `<h4>Restriction sites</h4><div class="table-wrap"><table><thead><tr><th>Enzyme</th><th>Site</th><th>Cuts</th><th>Cut position*</th><th>Fragment sizes (bp)</th></tr></thead><tbody>${r.restriction.map((e) => {
    const frag = e.count > 0 && e.count <= 50 ? (() => { const edges = [0, ...e.positions.map((p) => p - 1), n]; return edges.slice(1).map((v, i) => v - edges[i]).join(', '); })() : '';
    return `<tr><td>${esc(e.enzyme)}</td><td><code>${esc(e.site)}</code></td><td>${fmt(e.count)}</td><td>${e.positions.map((p) => fmt(p + off)).join(', ') || '–'}${e.count > e.positions.length ? ' …' : ''}</td><td>${frag || '–'}</td></tr>`;
  }).join('')}</tbody></table></div><p class="muted">*Position of the first base after the cut, on the top strand. Fragment sizes assume a linear molecule.</p>`;

  h += `<h4>Translation, all six frames</h4><div class="seq-grid">${r.translation.map((f, i) => seqBox(`fr${i}`, `Frame ${f.frame}`, f, `aa · ${fmt((f.seq.match(/\*/g) || []).length)} stop codons`)).join('')}</div><p class="muted">Standard genetic code. * marks a stop codon. Frames − are read on the reverse complement.</p>`;

  h += `<details class="more"><summary>Codon usage, frame +1 (${fmt(r.codon_usage.reduce((a, x) => a + x.count, 0))} codons)</summary><div class="table-wrap"><table><thead><tr><th>Codon</th><th>Amino acid</th><th>Count</th><th>Per 1,000 codons</th></tr></thead><tbody>${r.codon_usage.map((x) => `<tr><td><code>${esc(x.codon)}</code></td><td>${esc(x.aa)}</td><td>${fmt(x.count)}</td><td>${nf(x.per_thousand, 1)}</td></tr>`).join('')}</tbody></table></div></details>`;

  if (r.primer_notes.length) h += `<h4>Primer checks</h4><ul class="issues">${r.primer_notes.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>`;

  const MW = mw.double_stranded ?? mw.single_stranded;
  h += `<h4>Mass ↔ moles</h4>${MW ? `<div class="row gap wrap fold-controls"><label class="field">Mass (ng)<input id="calc-ng" type="number" min="0" step="any" placeholder="e.g. 100"></label><label class="field">Amount (pmol)<input id="calc-pmol" type="number" min="0" step="any" placeholder="e.g. 0.05"></label><div class="live"><span>molecules <b id="calc-copies">–</b></span></div></div>
    <p class="muted">Uses the exact weight of this region as ${mw.double_stranded != null ? 'a double-stranded molecule' : 'a single strand'}: ${fmt(MW)} g/mol. pmol = ng × 1000 ÷ g/mol; molecules = mol × 6.02214076×10²³.</p>` : '<p class="muted">Needs a sequence without ambiguous bases.</p>'}`;

  $('#dna-out').innerHTML = h;
  $('#dna-card').hidden = false;
  observeReveals();
  if (MW) {
    const ng = $('#calc-ng'), pm = $('#calc-pmol'), cp = $('#calc-copies');
    const copies = (mol) => (mol > 0 ? (mol * 6.02214076e23).toExponential(3) : '–');
    ng.addEventListener('input', () => { const v = parseFloat(ng.value); if (Number.isFinite(v)) { pm.value = String((v * 1000) / MW); cp.textContent = copies(v * 1e-9 / MW); } else { pm.value = ''; cp.textContent = '–'; } });
    pm.addEventListener('input', () => { const v = parseFloat(pm.value); if (Number.isFinite(v)) { ng.value = String((v * MW) / 1000); cp.textContent = copies(v * 1e-12); } else { ng.value = ''; cp.textContent = '–'; } });
  }
}

async function runDna() {
  const err = $('#dna-err'); err.hidden = true;
  const body = { sequence: ta.value };
  const s = parseInt($('#dna-start').value, 10), e = parseInt($('#dna-end').value, 10);
  if (Number.isFinite(s)) body.start = s;
  if (Number.isFinite(e)) body.end = e;
  $('#dna-card').hidden = false;
  if (!$('#dna-out').innerHTML) $('#dna-out').innerHTML = '<p class="muted">Calculating…</p>';
  try { renderDna(await api('/api/dna', body)); }
  catch (x) { err.textContent = x.message; err.hidden = false; }
}
$('#dna-go').addEventListener('click', runDna);
$('#dna-all').addEventListener('click', () => { $('#dna-start').value = ''; $('#dna-end').value = ''; runDna(); });
$('#dna-card').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-copy]'); if (!b || dnaText[b.dataset.copy] === undefined) return;
  navigator.clipboard?.writeText(dnaText[b.dataset.copy]).then(() => { const t = b.textContent; b.textContent = 'Copied'; setTimeout(() => { b.textContent = t; }, 1200); });
});

=======
>>>>>>> ac66c56ce937f2c151b7e614229cc017e20ba7af
/* ============================================================================
   Boot
   ========================================================================== */
setHelixSequence('', 'DNA');
layout();
observeReveals();
requestAnimationFrame(frame);
