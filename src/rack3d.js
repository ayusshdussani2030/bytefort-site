// bytefort.xyz hero: the real rack, in real time (three.js).
//
// Built into /rack3d.js by ./build.sh (esbuild). The page only loads it when
// WebGL works; otherwise the HTML rack in index.html stays.
//
// What is in the cabinet is the actual estate, top to bottom: patch panel,
// brush panel, Enterasys B5 (48 x 1G), Dell PC8024F (24 x 10G), OPNsense,
// pve and pve2 (R720, 8 x 2.5"), TrueNAS (R720xd, 12 x 3.5"), blanks, PDU.
// Every public service is a drive caddy in the host it usually runs on; its
// two LEDs are its live status (from api.bytefort.xyz/metrics) and its
// activity, which flickers for exactly as long as the last check took.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ── Real dimensions, in metres ───────────────────────────────────────────
const U = 0.04445, PANEL_W = 0.4826, BODY_W = 0.4445;
const RACK_U = 18, CAB_W = 0.60, CAB_D = 0.86, PLINTH = 0.075, BASE = 0.03;
const Y0 = PLINTH + BASE, RAIL_H = RACK_U * U, CAB_H = Y0 + RAIL_H + 0.05;
const ZF = CAB_D / 2 - 0.08;           // faceplate plane
const PX = 2600;
// Lights are scaled down and exposure up, so only LEDs (and the LCDs) pass the bloom threshold.
const LIGHT = 0.42;                        // texture pixels per metre
const C = { ink: '#17150f', paper: '#f3efe6', orange: '#ff5b14', green: '#22c55e', amber: '#f5b800', red: '#ff3b52' };

// Where each service usually runs, by its name in the status API. VMs move between pve and
// pve2; anything not listed fills the next free bay. A service listed under two hosts runs
// twice (Authentik: one server per node, either can sign you in) and gets a caddy in each.
const HOME = {
  pve: ['Authentik', 'Vaultwarden', 'Netbird', 'Ripper', 'Home Assistant', 'Frigate'],
  pve2: ['Authentik', 'Jellyfin', 'Jellyseerr', 'Grafana', 'NetBox', 'Speed Test', 'n8n'],
  truenas: ['code-server'],
};

const LAYOUT = [
  { type: 'patch', u: 16, h: 1 },
  { type: 'brush', u: 15, h: 1 },
  { type: 'enterasys', u: 14, h: 1 },
  { type: 'dell', u: 13, h: 1 },
  { type: 'opnsense', u: 12, h: 1 },
  { type: 'r720', u: 9, h: 2, host: 'pve' },
  { type: 'r720', u: 7, h: 2, host: 'pve2' },
  { type: 'r720xd', u: 5, h: 2, host: 'truenas' },
  { type: 'blank', u: 2, h: 2 },
  { type: 'pdu', u: 1, h: 1 },
];

// The non-server gear you can hover. Facts are read off the real boxes.
const DEVICES = {
  patch: { k: 'patch panel · 24 ports', name: 'Patch panel', m: 'Every run in the house lands here and jumps down to the Enterasys.' },
  enterasys: { k: 'switch · 48 × 1G', name: 'Enterasys B5', m: 'The standby path. Every server, the router and the management switch have a quiet second link here, so the rack keeps running if the Dell dies.' },
  dell: { k: 'core switch · 24 × 10G', name: 'Dell PC8024F', m: '10G to both Proxmox nodes, TrueNAS and the router. Spanning-tree root for the whole house.' },
  opnsense: { k: 'router · firewall', name: 'OPNsense', m: 'Two ISPs with automatic failover. Every request from the internet comes in through here.' },
  pdu: { k: 'power · PDU', name: 'Power', m: 'About 430 W at the wall for the two Proxmox nodes, around the clock.' },
};

// ── Canvas texture helpers (drawing in metres) ───────────────────────────
function canvas(wm, hm) {
  const c = document.createElement('canvas');
  c.width = Math.max(4, Math.round(wm * PX)); c.height = Math.max(4, Math.round(hm * PX));
  const g = c.getContext('2d');
  g.scale(c.width / wm, c.height / hm);
  return { c, g, w: wm, h: hm };
}
function tex(cv, renderer) {
  const t = new THREE.CanvasTexture(cv.c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
function rnd(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function text(g, s, x, y, size, opt = {}) {
  g.save();
  const m = g.getTransform();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = `${opt.weight || 600} ${size * m.a}px ${opt.font || '"IBM Plex Mono", ui-monospace, monospace'}`;
  g.fillStyle = opt.color || C.paper;
  g.textAlign = opt.align || 'left';
  g.textBaseline = opt.base || 'middle';
  if (opt.ls) g.letterSpacing = opt.ls * m.a + 'px';
  g.fillText(s, x * m.a, y * m.d);
  g.restore();
}
function rect(g, x, y, w, h, fill, r = 0) {
  g.fillStyle = fill; g.beginPath();
  if (r && g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
  g.fill();
}
function brushed(g, w, h, base, seed, strength = 0.05) {
  rect(g, 0, 0, w, h, base);
  const r = rnd(seed), n = Math.round(h * 1800);
  for (let i = 0; i < n; i++) {
    g.fillStyle = r() > 0.5 ? `rgba(255,255,255,${r() * strength})` : `rgba(0,0,0,${r() * strength * 1.4})`;
    g.fillRect(0, r() * h, w, 0.00008 + r() * 0.0002);
  }
}
function honey(g, x0, y0, w, h, r, gap, hole = '#050504') {
  const dx = r * 2 + gap, dy = dx * 0.866;
  g.fillStyle = hole;
  let row = 0;
  for (let y = y0 + r + gap / 2; y <= y0 + h - r; y += dy, row++) {
    for (let x = x0 + r + gap / 2 + (row % 2 ? dx / 2 : 0); x <= x0 + w - r; x += dx) {
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
  }
}
function screw(g, x, y, r = 0.0026) {
  const gr = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  gr.addColorStop(0, '#cfc9bb'); gr.addColorStop(0.6, '#7d786c'); gr.addColorStop(1, '#2b2924');
  g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#1a1814'; g.lineWidth = r * 0.28;
  g.beginPath(); g.moveTo(x - r * 0.6, y); g.lineTo(x + r * 0.6, y); g.moveTo(x, y - r * 0.6); g.lineTo(x, y + r * 0.6); g.stroke();
}
function ears(g, h, light = '#3b3832') {
  const e = (PANEL_W - BODY_W) / 2;
  rect(g, 0, 0, e, h, light); rect(g, PANEL_W - e, 0, e, h, light);
  g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(e - 0.0006, 0, 0.0006, h); g.fillRect(PANEL_W - e, 0, 0.0006, h);
  const n = Math.round(h / U);
  for (let i = 0; i < n; i++) { screw(g, e / 2, h - (i + 0.5) * U); screw(g, PANEL_W - e / 2, h - (i + 0.5) * U); }
}
function bevel(g, w, h) {
  g.fillStyle = 'rgba(255,255,255,.10)'; g.fillRect(0, 0, w, 0.0006);
  g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(0, h - 0.0007, w, 0.0007);
}
function rj45(g, x, y, w, h, flip) {
  rect(g, x, y, w, h, '#0a0908', 0.0006);
  g.fillStyle = '#1d1b17';
  const tw = w * 0.42, th = h * 0.22;
  g.fillRect(x + (w - tw) / 2, flip ? y + h - th : y, tw, th);
  g.fillStyle = '#b8932f';
  for (let i = 0; i < 8; i++) g.fillRect(x + w * 0.16 + i * w * 0.09, flip ? y + h * 0.12 : y + h * 0.82, w * 0.05, h * 0.06);
}

// ── Faceplates ───────────────────────────────────────────────────────────
function faceR720(host) {
  const h = 2 * U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#24221d', host.length * 7);
  ears(g, h);
  // control panel recess
  rect(g, 0.019, 0.006, 0.058, h - 0.012, '#121110', 0.002);
  text(g, 'R720', 0.024, 0.012, 0.0042, { color: '#8d8676' });
  // hostname sticker
  rect(g, 0.024, 0.071, 0.034, 0.010, C.paper, 0.0008);
  text(g, host, 0.041, 0.0762, 0.0062, { color: C.ink, align: 'center', weight: 700 });
  // drive bay recess
  rect(g, 0.081, 0.004, 0.218, h - 0.008, '#060605', 0.001);
  // vents
  rect(g, 0.304, 0.008, 0.150, h - 0.016, '#1a1915', 0.002);
  honey(g, 0.306, 0.010, 0.146, h - 0.020, 0.0016, 0.0009);
  // service-tag pull tab + VGA/USB on the right ear area
  rect(g, 0.441, 0.038, 0.016, 0.012, '#d8d1c0', 0.0008);
  rect(g, 0.444, 0.060, 0.012, 0.006, '#0b0a09', 0.0008);
  rect(g, 0.445, 0.020, 0.010, 0.0045, '#0b0a09', 0.0006);
  bevel(g, PANEL_W, h);
  return cv;
}
function faceR720xd(host) {
  const h = 2 * U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#24221d', 99);
  ears(g, h);
  rect(g, (PANEL_W - BODY_W) / 2, 0.002, BODY_W, h - 0.004, '#060605');
  rect(g, 0.0005, 0.036, 0.015, 0.016, C.paper, 0.0006);
  text(g, host.slice(0, 2).toUpperCase(), 0.008, 0.044, 0.0052, { color: C.ink, align: 'center', weight: 700 });
  bevel(g, PANEL_W, h);
  return cv;
}
function caddy25() {
  const w = 0.0245, h = 0.078, cv = canvas(w, h), g = cv.g;
  rect(g, 0, 0, w, h, '#12110f');
  rect(g, 0.0015, 0.004, w - 0.003, 0.046, '#1d1b17', 0.0008);
  honey(g, 0.002, 0.005, w - 0.004, 0.044, 0.0009, 0.0006);
  rect(g, 0.003, 0.054, w - 0.006, 0.013, '#2b2924', 0.001);
  rect(g, 0.005, 0.057, w - 0.010, 0.007, '#8d8676', 0.001);
  g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, 0, w, 0.0005);
  return cv;
}
function caddy35() {
  const w = 0.104, h = 0.0255, cv = canvas(w, h), g = cv.g;
  rect(g, 0, 0, w, h, '#12110f');
  rect(g, 0.003, 0.002, 0.062, h - 0.004, '#1d1b17', 0.0008);
  honey(g, 0.004, 0.003, 0.060, h - 0.006, 0.0011, 0.0007);
  rect(g, 0.070, 0.004, 0.028, h - 0.008, '#2b2924', 0.001);
  rect(g, 0.073, 0.0075, 0.022, h - 0.015, '#8d8676', 0.001);
  return cv;
}
function faceEnterasys() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#1e1d1a', 3);
  ears(g, h);
  text(g, 'enterasys B5', 0.022, 0.009, 0.0046, { color: '#bdb6a5', weight: 700 });
  text(g, 'B5G124-48', 0.022, 0.016, 0.0034, { color: '#7d786c' });
  rect(g, 0.024, 0.024, 0.010, 0.008, '#0a0908', 0.0008);   // console
  const pw = 0.0114, ph = 0.0095, x0 = 0.064;
  for (let i = 0; i < 24; i++) {
    const x = x0 + i * 0.0124 + Math.floor(i / 6) * 0.004;
    rj45(g, x, 0.0085, pw, ph, true);
    rj45(g, x, 0.0195, pw, ph, false);
  }
  for (let i = 0; i < 4; i++) rect(g, 0.392 + (i % 2) * 0.018, 0.010 + Math.floor(i / 2) * 0.012, 0.015, 0.009, '#0a0908', 0.0006);
  bevel(g, PANEL_W, h);
  return cv;
}
function faceDell() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#191816', 5);
  ears(g, h);
  text(g, 'PowerConnect', 0.022, 0.010, 0.0042, { color: '#bdb6a5', weight: 700 });
  text(g, 'PC8024F  ·  STP root', 0.022, 0.017, 0.0032, { color: '#7d786c' });
  rect(g, 0.024, 0.026, 0.010, 0.008, '#0a0908', 0.0008);
  for (let i = 0; i < 12; i++) {
    const x = 0.10 + i * 0.0236 + Math.floor(i / 4) * 0.006;
    for (let r = 0; r < 2; r++) {
      const y = 0.0085 + r * 0.0158;
      rect(g, x, y, 0.0205, 0.0118, '#4a4740', 0.0005);
      rect(g, x + 0.0012, y + 0.0014, 0.0181, 0.009, '#040403', 0.0003);
    }
  }
  bevel(g, PANEL_W, h);
  return cv;
}
function faceOpnsense() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#22201b', 11);
  ears(g, h);
  rect(g, 0.024, 0.009, 0.050, 0.010, C.paper, 0.0008);
  text(g, 'opnsense', 0.049, 0.0142, 0.0052, { color: C.ink, align: 'center', weight: 700 });
  text(g, 'router · 2 WAN · lagg0', 0.024, 0.028, 0.0034, { color: '#8d8676' });
  honey(g, 0.11, 0.008, 0.14, 0.028, 0.0013, 0.0008);
  for (let i = 0; i < 4; i++) rj45(g, 0.282 + i * 0.0145, 0.016, 0.0125, 0.0105, false);
  for (let i = 0; i < 2; i++) { rect(g, 0.352 + i * 0.024, 0.0145, 0.0205, 0.0118, '#4a4740', 0.0005); rect(g, 0.3532 + i * 0.024, 0.016, 0.0181, 0.009, '#040403'); }
  bevel(g, PANEL_W, h);
  return cv;
}
function facePatch() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#1b1a17', 13);
  ears(g, h);
  for (let i = 0; i < 24; i++) {
    const x = 0.040 + i * 0.0165 + Math.floor(i / 6) * 0.004;
    rect(g, x, 0.0045, 0.013, 0.0075, C.paper, 0.0005);
    text(g, String(i + 1), x + 0.0065, 0.0083, 0.0045, { color: C.ink, align: 'center', weight: 700 });
    rect(g, x, 0.0155, 0.013, 0.0155, '#e8e2d4', 0.0008);
    rj45(g, x + 0.0012, 0.017, 0.0106, 0.0115, false);
  }
  bevel(g, PANEL_W, h);
  return cv;
}
function faceBrush() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#1b1a17', 17);
  ears(g, h);
  rect(g, 0.03, 0.012, PANEL_W - 0.06, 0.020, '#050504', 0.004);
  const r = rnd(4);
  for (let x = 0.032; x < PANEL_W - 0.032; x += 0.00045) {
    g.fillStyle = `rgba(${40 + r() * 30},${38 + r() * 28},${34 + r() * 24},.9)`;
    g.fillRect(x, 0.012 + r() * 0.002, 0.00025, 0.0085); g.fillRect(x, 0.0235 - r() * 0.002, 0.00025, 0.0085);
  }
  bevel(g, PANEL_W, h);
  return cv;
}
function faceBlank(n) {
  const h = n * U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#1d1c18', 23 + n);
  ears(g, h, '#2c2a25');
  honey(g, 0.06, 0.010, PANEL_W - 0.12, h - 0.020, 0.0018, 0.0016, '#070706');
  bevel(g, PANEL_W, h);
  return cv;
}
function facePdu() {
  const h = U, cv = canvas(PANEL_W, h), g = cv.g;
  brushed(g, PANEL_W, h, '#1a1916', 29);
  ears(g, h);
  text(g, 'PDU', 0.022, 0.012, 0.0055, { color: C.orange, weight: 700 });
  text(g, '16A · 230V', 0.022, 0.020, 0.0032, { color: '#8d8676' });
  rect(g, 0.068, 0.009, 0.060, 0.026, '#050504', 0.002);    // display recess
  for (let i = 0; i < 8; i++) {
    const x = 0.150 + i * 0.036;
    rect(g, x, 0.008, 0.028, 0.028, '#0d0c0b', 0.003);
    g.fillStyle = '#000'; g.fillRect(x + 0.007, 0.018, 0.0025, 0.007); g.fillRect(x + 0.0125, 0.018, 0.0025, 0.007); g.fillRect(x + 0.018, 0.018, 0.0025, 0.007);
  }
  bevel(g, PANEL_W, h);
  return cv;
}
function railTex() {
  const w = 0.022, h = RAIL_H, cv = canvas(w, h), g = cv.g;
  brushed(g, w, h, '#8f8a7e', 31, 0.08);
  for (let u = 0; u < RACK_U; u++) {
    const top = h - (u + 1) * U;
    for (const off of [0.00635, 0.02223, 0.0381]) rect(g, 0.0025, top + off - 0.0048, 0.0095, 0.0095, '#0a0908', 0.0005);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, top, w, 0.0003);
    text(g, String(u + 1), 0.0175, top + U / 2, 0.0052, { color: '#1a1814', align: 'center', weight: 700 });
  }
  return cv;
}
function pcbTex(seed, w, d) {
  const cv = canvas(w, d), g = cv.g, r = rnd(seed);
  rect(g, 0, 0, w, d, '#0f2a1c');
  g.strokeStyle = 'rgba(160,200,120,.18)'; g.lineWidth = 0.0005;
  for (let i = 0; i < 160; i++) {
    let x = r() * w, y = r() * d; g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 4; k++) { (k % 2 ? (y += (r() - 0.5) * 0.08) : (x += (r() - 0.5) * 0.08)); g.lineTo(x, y); }
    g.stroke();
  }
  for (let i = 0; i < 60; i++) rect(g, r() * w, r() * d, 0.003 + r() * 0.006, 0.002 + r() * 0.004, r() > 0.5 ? '#1c1b18' : '#3a3a33');
  return cv;
}
function finsTex() {
  const cv = canvas(0.09, 0.10), g = cv.g;
  brushed(g, 0.09, 0.10, '#b7b2a6', 37, 0.08);
  for (let x = 0.002; x < 0.09; x += 0.003) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x, 0, 0.0008, 0.10); }
  return cv;
}

// ── Mount ────────────────────────────────────────────────────────────────
export function mount(fig, opt) {
  const reduced = !!opt.reduced;
  let live = { metrics: {}, latency: {}, uptime: {} };
  let pduShow = 0, needsRender = true;
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  const canvasEl = document.createElement('canvas');
  canvasEl.className = 'r3-canvas';
  canvasEl.setAttribute('aria-hidden', 'true');
  const stage = document.createElement('div');
  stage.className = 'r3-stage';
  stage.appendChild(canvasEl);
  const card = document.createElement('div');
  card.className = 'r3-card'; card.hidden = true;
  card.setAttribute('aria-hidden', 'true');
  stage.appendChild(card);
  const hint = document.createElement('p');
  hint.className = 'r3-hint mono';
  hint.textContent = (matchMedia('(pointer: fine)').matches ? 'hover a drive or switch' : 'tap a drive or switch') + (reduced ? '' : ' · scroll to pull pve out');
  stage.appendChild(hint);
  fig.insertBefore(stage, fig.firstChild);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (e) { stage.remove(); throw e; }
  // Up to 2x: at 1x a laptop panel shows stair-stepped edges.
  let dprCap = 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12 / LIGHT;
  renderer.shadowMap.enabled = !opt.lite;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(24, 1, 0.05, 30);

  // Lights: a soft key from the front-right, a cool fill, an orange rim from behind-left.
  const key = new THREE.DirectionalLight(0xfff4e6, 2.4);
  key.position.set(-1.6, 2.6, 2.4);
  key.castShadow = true;
  key.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  Object.assign(key.shadow.camera, { left: -1.1, right: 1.1, top: 1.4, bottom: -0.6, near: 0.5, far: 7 });
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.01; key.shadow.radius = 6;
  key.target.position.set(0, 0.4, 0);
  scene.add(key, key.target);
  const fill = new THREE.HemisphereLight(0xe8eef5, 0x2a241c, 0.35);
  scene.add(fill);
  const rim = new THREE.SpotLight(0xff6a24, 9, 6, 0.6, 0.8, 1.2);
  rim.position.set(1.9, 1.4, -1.5); rim.target.position.set(0, 0.45, 0);
  scene.add(rim, rim.target);
  const front = new THREE.SpotLight(0xfff6ea, 4, 5, 0.5, 0.9, 1.4);
  front.position.set(-0.5, 1.1, 1.9); front.target.position.set(0, 0.45, ZF);
  scene.add(front, front.target);

  // Floor: only the shadow.
  const floorMat = new THREE.ShadowMaterial({ opacity: 0.28 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  scene.add(floor);

  // Materials
  const M = {
    powder: new THREE.MeshPhysicalMaterial({ color: 0x1a1915, roughness: 0.62, metalness: 0.25, clearcoat: 0.3, clearcoatRoughness: 0.55 }),
    powderIn: new THREE.MeshStandardMaterial({ color: 0x0f0e0c, roughness: 0.8, metalness: 0.2 }),
    steel: new THREE.MeshPhysicalMaterial({ color: 0x9a958a, roughness: 0.34, metalness: 1, anisotropy: 0.7 }),
    chassis: new THREE.MeshStandardMaterial({ color: 0x4d4a43, roughness: 0.42, metalness: 0.85 }),
    chassisDark: new THREE.MeshStandardMaterial({ color: 0x23211d, roughness: 0.5, metalness: 0.7 }),
    black: new THREE.MeshStandardMaterial({ color: 0x0c0b0a, roughness: 0.6, metalness: 0.2 }),
    alu: new THREE.MeshStandardMaterial({ color: 0xb9b4a8, roughness: 0.35, metalness: 1 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x4d5b57, roughness: 0.1, metalness: 0, transparent: true, opacity: 0.12, envMapIntensity: 0.12, depthWrite: false, side: THREE.DoubleSide }),
    orange: new THREE.MeshStandardMaterial({ color: 0xff5b14, roughness: 0.45, metalness: 0.1 }),
  };
  const box = (w, h, d, mat, x = 0, y = 0, z = 0, parent) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = true;
    if (parent) parent.add(m);
    return m;
  };
  const faceMat = (cv) => new THREE.MeshStandardMaterial({ map: tex(cv, renderer), roughness: 0.5, metalness: 0.55 });
  const sideMats = (front) => [M.chassisDark, M.chassisDark, M.chassisDark, M.chassisDark, front, M.chassisDark];

  const world = new THREE.Group();
  scene.add(world);

  // ── Cabinet ─────────────────────────────────────────────────────────────
  const cab = new THREE.Group(); world.add(cab);
  const post = 0.035;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(post, CAB_H - PLINTH, post, M.powder, sx * (CAB_W / 2 - post / 2), PLINTH + (CAB_H - PLINTH) / 2, sz * (CAB_D / 2 - post / 2), cab);
  for (const y of [PLINTH + 0.015, CAB_H - 0.022]) for (const sz of [-1, 1]) box(CAB_W, 0.03, post, M.powder, 0, y, sz * (CAB_D / 2 - post / 2), cab);
  for (const sx of [-1, 1]) {
    box(0.012, CAB_H - PLINTH - 0.04, CAB_D - 2 * post, M.powder, sx * (CAB_W / 2 - 0.006), PLINTH + (CAB_H - PLINTH) / 2, 0, cab);
    box(0.002, CAB_H - PLINTH - 0.05, CAB_D - 2 * post, M.powderIn, sx * (CAB_W / 2 - 0.0135), PLINTH + (CAB_H - PLINTH) / 2, 0, cab);
  }
  box(CAB_W, 0.016, CAB_D, M.powder, 0, CAB_H - 0.008, 0, cab);           // roof
  box(CAB_W - 0.004, 0.004, CAB_D - 0.004, M.powderIn, 0, PLINTH + 0.002, 0, cab); // floor pan
  box(CAB_W - 0.02, CAB_H - PLINTH - 0.04, 0.008, M.powderIn, 0, PLINTH + (CAB_H - PLINTH) / 2, -CAB_D / 2 + 0.01, cab); // rear
  box(CAB_W - 0.03, PLINTH, CAB_D - 0.03, M.black, 0, PLINTH / 2, 0, cab); // plinth
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const f = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.012, 20), M.alu);
    f.position.set(sx * (CAB_W / 2 - 0.05), 0.006, sz * (CAB_D / 2 - 0.05)); cab.add(f);
  }
  // roof fans: two grilles with spinning blades under them
  const roofFans = [];
  for (const sz of [-0.12, 0.12]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.004, 8, 40), M.black);
    ring.rotation.x = Math.PI / 2; ring.position.set(0, CAB_H + 0.001, sz); cab.add(ring);
    const bars = box(0.118, 0.002, 0.003, M.black, 0, CAB_H + 0.002, sz, cab);
    const bars2 = bars.clone(); bars2.rotation.y = Math.PI / 2; cab.add(bars2);
    const fan = fanMesh(0.052, M.black); fan.rotation.x = -Math.PI / 2; fan.position.set(0, CAB_H - 0.004, sz); cab.add(fan);
    roofFans.push(fan);
  }
  // orange accent strip and label on the front top rail
  box(CAB_W - 0.08, 0.004, 0.002, M.orange, 0, CAB_H - 0.034, CAB_D / 2 + 0.0005, cab);
  {
    const cv = canvas(0.12, 0.018); rect(cv.g, 0, 0, 0.12, 0.018, C.paper, 0.002);
    text(cv.g, 'BF-RACK-01 · 18U', 0.06, 0.0095, 0.0075, { color: C.ink, align: 'center', weight: 700 });
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.018), new THREE.MeshStandardMaterial({ map: tex(cv, renderer), roughness: 0.7 }));
    lab.position.set(-0.17, CAB_H - 0.022, CAB_D / 2 + 0.002); cab.add(lab);
  }
  // interior LED strip
  const strip = box(CAB_W - 0.08, 0.004, 0.006, new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0dc).multiplyScalar(0.4), toneMapped: false }), 0, CAB_H - 0.045, CAB_D / 2 - 0.06, cab);
  strip.castShadow = false;

  // Rails: front and rear, square holes and U numbers
  const railMat = new THREE.MeshStandardMaterial({ map: tex(railTex(), renderer), roughness: 0.38, metalness: 0.9 });
  for (const sx of [-1, 1]) for (const z of [ZF - 0.004, ZF - 0.64]) {
    const flange = new THREE.Mesh(new THREE.BoxGeometry(0.022, RAIL_H, 0.002), [M.steel, M.steel, M.steel, M.steel, railMat, M.steel]);
    flange.position.set(sx * (BODY_W / 2 + 0.011), Y0 + RAIL_H / 2, z); cab.add(flange);
    if (sx > 0) flange.scale.x = -1;
    box(0.002, RAIL_H, 0.045, M.steel, sx * (BODY_W / 2 + 0.022), Y0 + RAIL_H / 2, z - 0.0225, cab);
  }

  // No front door: it hid the gear behind a pale glass slab, and racks at home run open.

  // ── Equipment ──────────────────────────────────────────────────────────
  const yOf = (u) => Y0 + (u - 1) * U;
  const units = [];      // { group, slide, slideGoal, host?, depth }
  const pick = [];       // meshes for raycasting
  const leds = [];       // { mat, kind, svc?, phase }
  const portLeds = [];   // instanced: { mesh, n, on[], rate[] }
  const lcds = [];       // { cv, tex, draw() }
  const fans = [...roofFans];
  const caddyByProbe = {};
  const hostInfo = {};
  const devices = {};    // network gear and PDU you can hover: { group, h, front, glow, glowGoal }

  const ledGeo = new THREE.BoxGeometry(0.0034, 0.0024, 0.0014);
  const ledGeoRound = new THREE.CylinderGeometry(0.0016, 0.0016, 0.0014, 12); ledGeoRound.rotateX(Math.PI / 2);
  function led(parent, x, y, z, kind, extra = {}, round) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
    const m = new THREE.Mesh(round ? ledGeoRound : ledGeo, mat);
    m.position.set(x, y, z); parent.add(m);
    const l = Object.assign({ mat, kind, phase: Math.random() * 10 }, extra);
    leds.push(l);
    return l;
  }
  function lcd(parent, w, h, x, y, z, draw) {
    const cv = canvas(w, h); const t = tex(cv, renderer);
    const mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 1.2, roughness: 0.2 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); m.position.set(x, y, z); parent.add(m);
    const o = { cv, t, draw }; lcds.push(o); draw(cv.g, w, h); t.needsUpdate = true;
    return o;
  }

  // Services into bays
  const probes = opt.services.filter((s) => s.probe);
  const bays = { pve: [], pve2: [], truenas: [] };
  const placed = new Set();
  for (const host of Object.keys(HOME)) for (const name of HOME[host]) {
    const s = probes.find((p) => p.probe === name);
    if (s && !bays[host].includes(s)) { bays[host].push(s); placed.add(s.probe); }
  }
  // The rest go wherever a bay is free (public services first), so a new service
  // always gets a caddy while any of the 28 bays is empty.
  // Past the 28 real bays, the 2U blank becomes an expansion shelf whose bay grid grows
  // (3 rows, as many columns as needed), so every probed service always gets a caddy.
  const CAP = { pve2: 8, pve: 8, truenas: 12, shelf: Infinity };
  bays.shelf = [];
  const rest = probes.filter((s) => !placed.has(s.probe));
  rest.sort((a, b) => (a.access === 'lan') - (b.access === 'lan'));
  for (const s of rest) {
    const host = Object.keys(CAP).find((h) => bays[h].length < CAP[h]);
    if (host === 'shelf' && window.console) console.info('3D rack: ' + s.name + ' goes on the expansion shelf');
    bays[host].push(s); placed.add(s.probe);
  }

  const caddyTex25 = tex(caddy25(), renderer), caddyTex35 = tex(caddy35(), renderer);
  const caddyMat25 = new THREE.MeshStandardMaterial({ map: caddyTex25, roughness: 0.55, metalness: 0.3 });
  const caddyMat35 = new THREE.MeshStandardMaterial({ map: caddyTex35, roughness: 0.55, metalness: 0.3 });

  function server(spec) {
    const g = new THREE.Group();
    const h = spec.h * U, depth = 0.70;
    g.position.set(0, yOf(spec.u), ZF);
    world.add(g);
    const shelf = spec.type === 'shelf', xd = spec.type === 'r720xd' || shelf;
    const face = new THREE.Mesh(new THREE.BoxGeometry(PANEL_W, h - 0.0008, 0.004), sideMats(faceMat(xd ? faceR720xd(spec.host) : faceR720(spec.host))));
    face.position.set(0, h / 2, -0.002); face.castShadow = true;
    face.userData = { kind: 'host', host: spec.host }; g.add(face); pick.push(face);
    // open tray (lid off, so pulling it out shows the inside)
    const tray = new THREE.Group(); tray.position.z = -0.004 - depth / 2; g.add(tray);
    box(BODY_W, 0.002, depth, M.chassis, 0, 0.002, 0, tray);
    box(0.002, h - 0.004, depth, M.chassis, -BODY_W / 2 + 0.001, h / 2, 0, tray);
    box(0.002, h - 0.004, depth, M.chassis, BODY_W / 2 - 0.001, h / 2, 0, tray);
    box(BODY_W, h - 0.004, 0.002, M.chassisDark, 0, h / 2, -depth / 2, tray);
    box(BODY_W - 0.004, 0.003, 0.10, M.chassis, 0, h - 0.0035, depth / 2 - 0.05, tray);   // front top cover
    const pcb = new THREE.Mesh(new THREE.PlaneGeometry(BODY_W - 0.006, depth - 0.24), new THREE.MeshStandardMaterial({ map: tex(pcbTex(spec.u, BODY_W, depth - 0.24), renderer), roughness: 0.6, metalness: 0.2 }));
    pcb.rotation.x = -Math.PI / 2; pcb.position.set(0, 0.0035, -0.11); tray.add(pcb);
    box(BODY_W - 0.01, h - 0.01, 0.004, M.chassisDark, 0, h / 2, depth / 2 - 0.16, tray);  // backplane
    // fan wall
    for (let i = 0; i < 6; i++) {
      const fx = -BODY_W / 2 + 0.04 + i * 0.0725;
      box(0.066, h - 0.012, 0.038, M.black, fx, h / 2, depth / 2 - 0.20, tray);
      const f = fanMesh(0.028, M.chassisDark); f.position.set(fx, h / 2, depth / 2 - 0.178); tray.add(f); fans.push(f);
    }
    // CPUs, DIMMs, PSUs (TrueNAS gets none of the GPU)
    const fins = new THREE.MeshStandardMaterial({ map: tex(finsTex(), renderer), roughness: 0.35, metalness: 1 });
    for (const cx of [-0.085, 0.085]) {
      box(0.09, h * 0.62, 0.10, fins, cx, h * 0.31 + 0.004, -0.05, tray);
      const dimm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.0013, h * 0.5, 0.13), M.black, 12);
      const mtx = new THREE.Matrix4();
      for (let i = 0; i < 12; i++) { const off = (i < 6 ? -1 : 1) * (0.052 + (i % 6) * 0.0045); mtx.makeTranslation(cx + off, h * 0.25 + 0.004, -0.05); dimm.setMatrixAt(i, mtx); }
      dimm.castShadow = true; tray.add(dimm);
    }
    for (const px of [-0.17, 0.17]) box(0.072, h * 0.48, 0.20, M.alu, px, h * 0.24 + 0.004, -depth / 2 + 0.11, tray);
    if (spec.host === 'pve') box(0.07, 0.003, 0.17, new THREE.MeshStandardMaterial({ color: 0x1b6b3a, roughness: 0.5 }), 0.0, h * 0.75, -0.24, tray).add(new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.016, 0.15), M.chassisDark));

    // control panel: power button with a green ring, the host LCD
    const info = { host: spec.host, services: bays[spec.host] || [], group: g, h };
    hostInfo[spec.host] = info;
    if (!xd) {
      const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.003, 24), M.black);
      btn.rotation.x = Math.PI / 2; btn.position.set(-PANEL_W / 2 + 0.030, h - 0.020, 0.0015); g.add(btn);
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0048, 0.0007, 8, 28), ringMat);
      ring.position.set(-PANEL_W / 2 + 0.030, h - 0.020, 0.0016); g.add(ring);
      leds.push({ mat: ringMat, kind: 'power', phase: 0 });
      info.lcd = lcd(g, 0.044, 0.016, -PANEL_W / 2 + 0.048, 0.030, 0.0005, (cg, w, hh) => drawHostLcd(cg, w, hh, info));
    } else {
      led(g, -PANEL_W / 2 + 0.008, h - 0.012, 0.001, 'power', {}, true);
    }
    // drive caddies
    const list = info.services;
    const cols = shelf ? Math.max(4, Math.ceil(list.length / 3)) : 4;
    const n = shelf ? cols * 3 : xd ? 12 : 8;
    const colW = (BODY_W - 0.006) / cols;
    for (let i = 0; i < n; i++) {
      const s = list[i];
      const cg = new THREE.Group();
      let cw, ch, cx, cy;
      if (xd) { cw = shelf ? colW - 0.0055 : 0.104; ch = 0.0255; cx = -BODY_W / 2 + 0.003 + (i % cols) * (shelf ? colW : 0.1095) + cw / 2; cy = h - 0.004 - Math.floor(i / cols) * 0.0275 - ch / 2; }
      else { cw = 0.0245; ch = 0.078; cx = -PANEL_W / 2 + 0.083 + i * 0.0267 + cw / 2; cy = h / 2; }
      cg.position.set(cx, cy, 0.0);
      g.add(cg);
      const body = new THREE.Mesh(new THREE.BoxGeometry(cw, ch, 0.14), [M.chassisDark, M.chassisDark, M.chassisDark, M.chassisDark, xd ? caddyMat35 : caddyMat25, M.chassisDark]);
      body.position.z = -0.066; body.castShadow = true; cg.add(body);
      const lx = xd ? cw / 2 - 0.005 : -cw / 2 + 0.006, ly = xd ? 0 : -ch / 2 + 0.006;
      const act = led(cg, lx, ly + (xd ? 0.005 : 0), 0.0045, s ? 'svcAct' : 'diskAct', { svc: s && s.probe });
      const stat = led(cg, xd ? lx : lx + 0.011, ly - (xd ? 0.005 : 0), 0.0045, s ? 'svcStat' : 'diskStat', { svc: s && s.probe });
      const rec = { group: cg, pull: 0, pullGoal: 0, svc: s, host: spec.host, act, stat, w: cw, h: ch };
      body.userData = s ? { kind: 'svc', rec } : { kind: 'host', host: spec.host };
      pick.push(body);
      if (s) caddyByProbe[s.probe] = rec;
      (info.caddies || (info.caddies = [])).push(rec);
    }
    const unit = { group: g, slide: 0, slideGoal: 0, host: spec.host, z0: ZF };
    units.push(unit); info.unit = unit;
    return unit;
  }

  function oneU(spec, cv, depth) {
    const g = new THREE.Group(); g.position.set(0, yOf(spec.u), ZF); world.add(g);
    const h = spec.h * U;
    const face = new THREE.Mesh(new THREE.BoxGeometry(PANEL_W, h - 0.0008, 0.004), sideMats(faceMat(cv)));
    face.position.set(0, h / 2, -0.002); face.castShadow = true; g.add(face);
    if (depth) box(BODY_W, h - 0.003, depth, M.chassisDark, 0, h / 2, -0.004 - depth / 2, g);
    if (DEVICES[spec.type]) {
      face.userData = { kind: 'dev', dev: spec.type }; pick.push(face);
      const front = face.material[4]; front.emissive = new THREE.Color(0xff5b14); front.emissiveIntensity = 0;
      devices[spec.type] = { group: g, h, front, glow: 0, glowGoal: 0 };
    }
    return g;
  }
  function ports(g, positions, color) {
    const im = new THREE.InstancedMesh(ledGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), positions.length);
    const mtx = new THREE.Matrix4();
    positions.forEach((p, i) => { mtx.makeTranslation(p[0], p[1], 0.0007); im.setMatrixAt(i, mtx); im.setColorAt(i, new THREE.Color(0)); });
    g.add(im);
    const r = rnd(positions.length);
    portLeds.push({ mesh: im, n: positions.length, color: new THREE.Color(color), on: positions.map(() => r() < 0.55), rate: positions.map(() => 0.4 + r() * 6), seed: positions.map(() => r() * 100) });
    return im;
  }

  const plugs = [];  // for cables: {from:[x,y,z], to:[x,y,z]}
  const layout = bays.shelf.length
    ? LAYOUT.map((l) => (l.type === 'blank' && l.h === 2 ? { type: 'shelf', u: l.u, h: 2, host: 'shelf' } : l))
    : LAYOUT;
  for (const spec of layout) {
    if (spec.type === 'r720' || spec.type === 'r720xd' || spec.type === 'shelf') { server(spec); continue; }
    if (spec.type === 'patch') {
      const g = oneU(spec, facePatch(), 0.12);
      const L = -PANEL_W / 2;
      for (let i = 0; i < 24; i++) { const x = L + 0.040 + i * 0.0165 + Math.floor(i / 6) * 0.004 + 0.0065; if (i % 3 !== 2 || i < 12) plugs.push({ from: [x, g.position.y + 0.044445 - 0.0225, ZF], idx: i }); }
    } else if (spec.type === 'brush') oneU(spec, faceBrush(), 0.02);
    else if (spec.type === 'enterasys') {
      const g = oneU(spec, faceEnterasys(), 0.25);
      const L = -PANEL_W / 2, pos = [];
      for (let i = 0; i < 24; i++) { const x = L + 0.064 + i * 0.0124 + Math.floor(i / 6) * 0.004; pos.push([x + 0.0028, U - 0.0068]); pos.push([x + 0.0085, U - 0.0068]); }
      for (let i = 0; i < 24; i++) { const x = L + 0.064 + i * 0.0124 + Math.floor(i / 6) * 0.004; pos.push([x + 0.0028, 0.0047]); pos.push([x + 0.0085, 0.0047]); }
      ports(g, pos.filter((_, k) => k % 2 === 0), 0x22c55e);
      ports(g, pos.filter((_, k) => k % 2 === 1), 0xf5b800);
      spec.portX = (i) => L + 0.064 + (i % 24) * 0.0124 + Math.floor((i % 24) / 6) * 0.004 + 0.0057;
      spec.g = g;
    } else if (spec.type === 'dell') {
      const g = oneU(spec, faceDell(), 0.30);
      const L = -PANEL_W / 2, pos = [];
      for (let i = 0; i < 12; i++) { const x = L + 0.10 + i * 0.0236 + Math.floor(i / 4) * 0.006; pos.push([x + 0.0045, U - 0.0055]); pos.push([x + 0.0045, 0.0050]); }
      ports(g, pos, 0x22c55e);
      // DAC cables in 8 ports, heading right and into the cabinet
      const dacs = [0, 1, 2, 3, 4, 5, 6, 7];
      for (const k of dacs) {
        const i = k >> 1, row = k & 1;
        const x = L + 0.10 + i * 0.0236 + Math.floor(i / 4) * 0.006 + 0.0102, y = g.position.y + (row ? 0.0144 : 0.0302);
        box(0.016, 0.0085, 0.03, M.alu, x, y, ZF + 0.012, world);
        cable([[x, y, ZF + 0.026], [x + 0.03, y + (row ? -0.004 : 0.004), ZF + 0.06], [0.24, y - 0.01, ZF + 0.05], [0.272, y - 0.03, ZF - 0.08], [0.272, y - 0.04, ZF - 0.3]], 0.0028, k % 3 === 0 ? 0x2b2924 : 0x101010);
      }
    } else if (spec.type === 'opnsense') {
      const g = oneU(spec, faceOpnsense(), 0.28);
      const L = -PANEL_W / 2;
      ports(g, [0, 1, 2, 3].map((i) => [L + 0.284 + i * 0.0145, 0.0115]).concat([[L + 0.36, 0.009], [L + 0.384, 0.009]]), 0x22c55e);
      led(g, L + 0.030, 0.012, 0.0008, 'power');
      for (const i of [0, 1, 2]) {
        const x = L + 0.284 + i * 0.0145 + 0.0062, y = g.position.y + 0.023;
        box(0.010, 0.008, 0.016, M.alu, x, y, ZF + 0.006, world);
        cable([[x, y, ZF + 0.014], [x, y - 0.01, ZF + 0.07], [0.22, y - 0.05, ZF + 0.06], [0.272, y - 0.06, ZF - 0.05], [0.272, y - 0.08, ZF - 0.3]], 0.0026, [0xff5b14, 0xf3efe6, 0x22c55e][i]);
      }
    } else if (spec.type === 'blank') oneU(spec, faceBlank(spec.h), 0);
    else if (spec.type === 'pdu') {
      const g = oneU(spec, facePdu(), 0.2);
      const L = -PANEL_W / 2;
      hostInfo.pdu = { lcd: lcd(g, 0.056, 0.022, L + 0.098, 0.0222, 0.0005, (cg, w, hh) => drawPdu(cg, w, hh)) };
      for (let i = 0; i < 8; i++) {
        const x = L + 0.150 + i * 0.036 + 0.014;
        box(0.020, 0.016, 0.022, M.black, x, g.position.y + 0.022, ZF + 0.011, world);
        cable([[x, g.position.y + 0.022, ZF + 0.022], [x, g.position.y - 0.01, ZF + 0.08], [x + 0.02, PLINTH + 0.01, ZF + 0.06], [0.25, PLINTH + 0.01, ZF - 0.05], [0.25, PLINTH + 0.02, ZF - 0.4]], 0.0032, 0x0c0c0b);
      }
    }
  }
  // patch cables: patch panel → Enterasys, looping out over the brush panel
  {
    const ent = LAYOUT.find((s) => s.type === 'enterasys');
    const colors = [0xff5b14, 0xf3efe6, 0x22c55e, 0xf3efe6, 0xff5b14, 0x3b82f6];
    plugs.forEach((p, k) => {
      const [x, y] = p.from;
      const tx = ent.portX(p.idx), ty = ent.g.position.y + (p.idx % 2 ? 0.0202 : 0.0312);
      const col = colors[k % colors.length];
      box(0.011, 0.009, 0.016, new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, transparent: true, opacity: 0.92 }), x, y, ZF + 0.008, world);
      box(0.011, 0.009, 0.016, new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, transparent: true, opacity: 0.92 }), tx, ty, ZF + 0.008, world);
      const sag = 0.018 + (k % 4) * 0.008;
      cable([[x, y, ZF + 0.016], [x, y - 0.008, ZF + 0.03 + sag], [(x + tx) / 2, (y + ty) / 2 - 0.004, ZF + 0.04 + sag], [tx, ty + 0.008, ZF + 0.03 + sag * 0.6], [tx, ty, ZF + 0.016]], 0.0024, col);
    });
  }
  // velcro on the bundle down the right side
  for (let i = 0; i < 5; i++) { const v = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.0025, 6, 20), M.orange); v.rotation.y = Math.PI / 2; v.position.set(0.272, yOf(13) - i * 0.04, ZF - 0.12); world.add(v); }

  function cable(pts, r, color) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.4);
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, r, 8, false), new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0 }));
    m.castShadow = true; world.add(m);
    return m;
  }
  function fanMesh(r, mat) {
    const parts = [new THREE.CylinderGeometry(r * 0.32, r * 0.32, r * 0.25, 16).rotateX(Math.PI / 2)];
    for (let i = 0; i < 7; i++) {
      const b = new THREE.BoxGeometry(r * 0.62, r * 0.26, r * 0.04);
      b.translate(r * 0.56, 0, 0); b.rotateX(0.5); b.rotateZ((i / 7) * Math.PI * 2);
      parts.push(b);
    }
    const g = mergeGeometries(parts.map((p) => p.toNonIndexed()));
    return new THREE.Mesh(g, mat);
  }

  // ── Live data → LCDs ───────────────────────────────────────────────────
  function counts(list) {
    let up = 0, down = 0, maint = 0, known = 0;
    list.forEach((s) => { const v = live.metrics[s.probe]; if (!v) return; known++; if (v === 'online') up++; else if (v === 'maintenance') maint++; else down++; });
    return { up, down, maint, known, n: list.length };
  }
  function lcdBg(g, w, h) {
    rect(g, 0, 0, w, h, '#120a04');
    g.fillStyle = 'rgba(255,140,60,.05)';
    for (let y = 0; y < h; y += 0.0007) g.fillRect(0, y, w, 0.0003);
  }
  function drawHostLcd(g, w, h, info) {
    lcdBg(g, w, h);
    const c = counts(info.services);
    text(g, info.host, 0.0025, h * 0.32, 0.0056, { color: '#ffb27a', weight: 700 });
    const line = !c.known ? 'booting' : c.down ? c.down + ' DOWN' : c.maint ? c.maint + ' MAINT' : c.up + '/' + c.n + ' UP';
    text(g, line, 0.0025, h * 0.74, 0.0050, { color: c.down ? '#ff6b7d' : c.maint ? '#ffd166' : '#ffb27a' });
  }
  function drawPdu(g, w, h) {
    lcdBg(g, w, h);
    const c = counts(probes);
    const lat = probes.map((s) => live.latency[s.probe]).filter((v) => typeof v === 'number');
    const avg = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null;
    const big = pduShow % 2 === 0 ? (c.known ? c.up + '/' + c.n : '--/--') : (avg != null ? avg + 'ms' : '---ms');
    const small2 = pduShow % 2 === 0 ? 'SERVICES UP' : 'AVG ROUND-TRIP';
    text(g, big, w / 2, h * 0.42, 0.0115, { color: '#ff7a3d', weight: 700, align: 'center' });
    text(g, small2, w / 2, h * 0.84, 0.0034, { color: '#c06a3a', align: 'center' });
  }
  function redrawLcds() { lcds.forEach((o) => { o.draw(o.cv.g, o.cv.w, o.cv.h); o.t.needsUpdate = true; }); needsRender = true; }

  // Each check: every caddy's activity LED flickers for as long as its check took.
  const bursts = {};
  function onLive(d) {
    live = d;
    const now = performance.now();
    probes.forEach((s, i) => {
      const lat = live.latency[s.probe];
      if (live.metrics[s.probe] && typeof lat === 'number') bursts[s.probe] = { t0: now + 300 + i * 90, dur: Math.max(120, Math.min(2500, lat)) };
    });
    redrawLcds();
    if (current) showCard(current);
  }

  // ── Picking, card, camera ──────────────────────────────────────────────
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let hover = null, current = null, pinned = null;
  function pickAt(cx, cy) {
    const r = canvasEl.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pick, false)[0];
    return hit ? hit.object.userData : null;
  }
  // Live line for a device, from what the status checks actually see.
  function devState(dev) {
    const pub = probes.filter((s) => s.access !== 'lan'), all = counts(probes), p = counts(pub);
    const lineFor = (c, what) => (!c.known ? { cls: '', text: 'checking' } : { cls: c.down ? (c.up ? 'wait' : 'bad') : c.maint ? 'wait' : 'ok', text: c.up + ' of ' + c.n + ' ' + what });
    if (dev === 'opnsense') return lineFor(p, 'reachable from the internet');
    if (dev === 'dell') return lineFor(all, 'services answering');
    if (dev === 'enterasys') return { cls: '', text: 'standby · idle' };
    if (dev === 'pdu') return lineFor(all, 'services up');
    return null;
  }
  const word = (v) => (v === 'online' ? 'online' : v === 'maintenance' ? 'maintenance' : v ? 'down' : 'checking');
  function showCard(sel) {
    while (card.firstChild) card.removeChild(card.firstChild);
    const add = (tag, cls, t) => { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = t; card.appendChild(e); return e; };
    if (sel.kind === 'svc') {
      const s = sel.rec.svc, v = live.metrics[s.probe], lat = live.latency[s.probe], up = live.uptime && live.uptime[s.probe];
      add('span', 'r3-k', sel.rec.host + ' · bay ' + (hostInfo[sel.rec.host].caddies.indexOf(sel.rec)));
      add('strong', null, s.name);
      const st = add('span', 'r3-s ' + (v === 'online' ? 'ok' : v === 'maintenance' ? 'wait' : v ? 'bad' : ''), word(v));
      st.setAttribute('data-led', '');
      if (s.access === 'lan') add('span', 'r3-k', 'home only · checked from inside');
      add('span', 'r3-m', (typeof lat === 'number' ? lat + ' ms round-trip' : 'no reading yet') + (typeof up === 'number' ? ' · ' + (up >= 99.995 ? '100' : up.toFixed(2)) + '% up' : ''));
      add('span', 'r3-k', 'click to jump to it');
    } else if (sel.kind === 'dev') {
      const d = DEVICES[sel.dev];
      add('span', 'r3-k', d.k);
      add('strong', null, d.name);
      const st = devState(sel.dev);
      if (st) add('span', 'r3-s ' + st.cls, st.text);
      add('span', 'r3-m', d.m);
    } else {
      const info = hostInfo[sel.host], c = counts(info.services);
      add('span', 'r3-k', sel.host === 'truenas' ? 'storage · R720xd' : sel.host === 'shelf' ? 'expansion shelf · more services than bays' : 'proxmox node · R720');
      add('strong', null, sel.host);
      add('span', 'r3-s ' + (c.down ? 'bad' : c.maint ? 'wait' : c.known ? 'ok' : ''), c.known ? c.up + ' of ' + c.n + ' up' : 'checking');
      add('span', 'r3-m', info.services.map((s) => s.name).join(', ') || 'disks only');
    }
    card.hidden = false;
  }
  function selKey(s) { return s ? (s.kind === 'svc' ? 'svc:' + s.rec.svc.probe : s.kind === 'dev' ? 'dev:' + s.dev : 'host:' + s.host) : ''; }
  function setCurrent(s) {
    if (selKey(s) === selKey(current)) return;
    current = s;
    Object.values(hostInfo).forEach((i) => i.caddies && i.caddies.forEach((c) => (c.pullGoal = 0)));
    if (s && s.kind === 'svc') s.rec.pullGoal = 0.028;
    Object.values(devices).forEach((d) => (d.glowGoal = 0));
    if (s && s.kind === 'dev') devices[s.dev].glowGoal = 0.07;
    if (s) showCard(s); else card.hidden = true;
    canvasEl.style.cursor = s ? 'pointer' : '';
    needsRender = true;
    if (reduced) kick();
  }
  canvasEl.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    hover = pickAt(e.clientX, e.clientY);
    setCurrent(hover || pinned);
    if (hover) hint.classList.add('gone');
  });
  canvasEl.addEventListener('pointerleave', () => { hover = null; setCurrent(pinned); });
  canvasEl.addEventListener('click', (e) => {
    const s = pickAt(e.clientX, e.clientY);
    hint.classList.add('gone');
    if (e.pointerType === 'mouse' || (e.pointerType === '' && matchMedia('(pointer: fine)').matches)) {
      if (s && s.kind === 'svc' && opt.onPick) opt.onPick(s.rec.svc.key);
      return;
    }
    pinned = s && selKey(s) !== selKey(pinned) ? s : null;
    setCurrent(pinned);
  });

  // pointer parallax
  const ptr = { x: 0, y: 0, sx: 0, sy: 0 };
  const onMove = (e) => { ptr.x = (e.clientX / window.innerWidth) * 2 - 1; ptr.y = (e.clientY / window.innerHeight) * 2 - 1; };
  if (!reduced) window.addEventListener('pointermove', onMove, { passive: true });

  // camera rig
  const target = new THREE.Vector3(0, 0.45, 0.1);
  const cam = { r: 2.45, az: 0.62, el: 0.2 };
  let intro = reduced ? 1 : 0;
  let scrollP = 0;
  function scrollProgress() {
    const r = fig.getBoundingClientRect();
    return Math.max(0, Math.min(1, -r.top / (r.height * 0.85)));
  }
  const ease = (t) => 1 - Math.pow(1 - t, 4);
  function fitRadius(aspect) {
    // keep the whole cabinet in frame for narrow canvases
    const v = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), h = v * Math.min(1, aspect);
    return 1.06 * Math.max(0.47 / Math.sin(Math.atan(v)), 0.64 / Math.sin(Math.atan(h)));
  }
  let baseR = 2.4, shiftY = 0;

  // ── Post-processing ────────────────────────────────────────────────────
  // The renderer's own antialias only covers the default framebuffer; the composer
  // renders into its own target, so that target needs MSAA or every edge stair-steps.
  // Lite mode (a GPU that choked on the full pipeline): no composer, no bloom, the
  // renderer's own MSAA straight to the screen.
  let composer = null, bloom = { enabled: false, resolution: new THREE.Vector2() };
  if (!opt.lite) {
    const msaa = Math.min(8, renderer.capabilities.maxSamples || 4);
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: msaa }));
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.65, 0.35, 1.3);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    // SMAA mops up what MSAA leaves on thin rails and cable edges at 1x screens.
    const smaa = new SMAAPass();
    smaa.enabled = (window.devicePixelRatio || 1) < 1.5;
    composer.addPass(smaa);
  }

  // ── Theme ──────────────────────────────────────────────────────────────
  function applyTheme() {
    const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    floorMat.opacity = dark ? 0.6 : 0.3;
    scene.environmentIntensity = (dark ? 0.55 : 0.95) * LIGHT;
    rim.intensity = (dark ? 14 : 5) * LIGHT;
    key.intensity = (dark ? 2.6 : 3.6) * LIGHT;
    fill.intensity = (dark ? 0.3 : 0.6) * LIGHT;
    front.intensity = 4 * LIGHT;
    needsRender = true;
  }
  const mo = new MutationObserver(applyTheme);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  // ── Size ───────────────────────────────────────────────────────────────
  let W = 1, H = 1;
  function resize() {
    const r = stage.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    renderer.setSize(W, H, false);
    if (composer) composer.setSize(W, H);
    bloom.resolution.set(W / 2, H / 2);
    camera.aspect = W / H; camera.updateProjectionMatrix();
    baseR = fitRadius(camera.aspect);
    needsRender = true;
  }
  const ro = new ResizeObserver(resize); ro.observe(stage);

  // ── Loop ───────────────────────────────────────────────────────────────
  let running = false, visible = true, raf = 0, last = performance.now(), t = 0, frames = 0, slow = 0, half = false, skip = false;
  const io = new IntersectionObserver((es) => { visible = es[0].isIntersecting; kick(); }, { threshold: 0 });
  io.observe(stage);
  document.addEventListener('visibilitychange', kick);
  function kick() {
    const want = visible && !document.hidden;
    if (want && !running) { running = true; last = performance.now(); raf = requestAnimationFrame(frame); }
    if (!want && running) { running = false; cancelAnimationFrame(raf); }
  }
  const col = new THREE.Color();
  const G = new THREE.Color(C.green), A = new THREE.Color(C.amber), R = new THREE.Color(C.red), O = new THREE.Color(C.orange);
  function setLed(mat, c, k) { mat.color.copy(c).multiplyScalar(k); }

  function updateLeds(now) {
    for (const l of leds) {
      const v = l.svc ? live.metrics[l.svc] : null;
      switch (l.kind) {
        case 'power': setLed(l.mat, G, 2.2); break;
        case 'svcStat':
          if (v === 'online') setLed(l.mat, G, 2.4);
          else if (v === 'maintenance') setLed(l.mat, A, reduced ? 2 : 0.6 + 1.8 * (0.5 + 0.5 * Math.sin(now / 520 + l.phase)));
          else if (v) setLed(l.mat, R, reduced || Math.floor(now / 480 + l.phase) % 2 ? 3 : 0.15);
          else setLed(l.mat, G, 0.08);
          break;
        case 'svcAct': {
          const b = bursts[l.svc];
          let on = false;
          if (b && now >= b.t0 && now <= b.t0 + b.dur) on = Math.floor((now - b.t0) / 45 + l.phase) % 3 !== 0;
          else if (v === 'online' && !reduced) on = Math.sin(now / 900 + l.phase * 7) > 0.985;
          setLed(l.mat, G, on ? 3 : v === 'online' ? 0.5 : 0.05);
          break;
        }
        case 'diskAct': setLed(l.mat, G, !reduced && Math.sin(now / 300 + l.phase * 13) > 0.8 ? 2.6 : 0.4); break;
        case 'diskStat': setLed(l.mat, G, 1.6); break;
      }
    }
    for (const p of portLeds) {
      for (let i = 0; i < p.n; i++) {
        let k = 0;
        if (p.on[i]) k = reduced ? 1.8 : Math.sin(now / 1000 * p.rate[i] + p.seed[i]) > 0.2 ? 2.2 : 0.25;
        col.copy(p.color).multiplyScalar(k);
        p.mesh.setColorAt(i, col);
      }
      p.mesh.instanceColor.needsUpdate = true;
    }
  }

  function frame(now) {
    if (!running) return;
    if (!reduced) raf = requestAnimationFrame(frame);
    if (half && (skip = !skip)) return;  // 30 fps on a weak GPU
    const dt = Math.min(0.05, (now - last) / 1000); last = now; t += dt;
    // Weak GPU: keep the image sharp and halve the frame rate instead of going
    // blurry. Bloom goes first, then 30 fps, then pixel ratio (never below 1.25).
    if (!reduced) {
      frames++; if (dt > (half ? 0.05 : 0.03)) slow++;
      if (frames >= 90) {
        if (slow > 40) {
          if (bloom.enabled) bloom.enabled = false;
          else if (!half) half = true;
          else if (dprCap > 1.25) { dprCap = 1.25; renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap)); resize(); }
        }
        frames = 0; slow = 0;
      }
    }
    if (!reduced) {
      intro = Math.min(1, intro + dt / 2.8);
      scrollP += (scrollProgress() - scrollP) * Math.min(1, dt * 6);
      ptr.sx += (ptr.x - ptr.sx) * Math.min(1, dt * 3); ptr.sy += (ptr.y - ptr.sy) * Math.min(1, dt * 3);
    }
    const e = ease(intro);
    // camera: swoop in on load, dolly toward pve as the page scrolls
    const pveY = hostInfo.pve.group.position.y + U;
    const sp = ease(Math.min(1, scrollP * 1.4));
    cam.r = baseR * (1.55 - 0.55 * e) * (1 - 0.42 * sp);
    cam.az = -(1.1 - 0.8 * e) + 0.18 * sp + ptr.sx * 0.16 + (reduced ? 0 : Math.sin(t * 0.13) * 0.03);
    cam.el = (0.04 + 0.16 * e) + 0.05 * sp - ptr.sy * 0.07;
    target.set(0.03, THREE.MathUtils.lerp(CAB_H * 0.5, pveY, sp), THREE.MathUtils.lerp(0.06, ZF, sp));
    camera.position.set(target.x + cam.r * Math.sin(cam.az) * Math.cos(cam.el), target.y + cam.r * Math.sin(cam.el), target.z + cam.r * Math.cos(cam.az) * Math.cos(cam.el));
    camera.lookAt(target);
    // keep the focus in the part of the canvas that is still on screen while the page scrolls
    const fr = stage.getBoundingClientRect();
    const visMid = (Math.max(0, -fr.top) + Math.min(H, window.innerHeight - fr.top)) / 2;
    const want = Math.max(0, Math.min(H * 0.45, visMid - H / 2));
    shiftY += (want - shiftY) * (reduced ? 1 : Math.min(1, dt * 8));
    if (Math.abs(shiftY) > 0.5) camera.setViewOffset(W, H, 0, -shiftY, W, H); else camera.clearViewOffset();
    // servers: hovered host or the scroll pulls a unit out on its rails
    for (const u of units) {
      let goal = 0;
      if (current && current.kind === 'host' && current.host === u.host) goal = 0.22;
      if (u.host === 'pve') goal = Math.max(goal, 0.30 * sp);
      if (!reduced) goal += (1 - e) * 0.25 * (u.host === 'pve' ? 1 : u.host === 'pve2' ? 1.3 : 1.6) * -1;
      u.slide += (goal - u.slide) * Math.min(1, dt * 5);
      if (reduced) u.slide = goal;
      u.group.position.z = u.z0 + u.slide;
    }
    for (const i of Object.values(hostInfo)) if (i.caddies) for (const c of i.caddies) {
      c.pull = reduced ? c.pullGoal : c.pull + (c.pullGoal - c.pull) * Math.min(1, dt * 9);
      c.group.position.z = c.pull;
    }
    for (const d of Object.values(devices)) {
      d.glow = reduced ? d.glowGoal : d.glow + (d.glowGoal - d.glow) * Math.min(1, dt * 9);
      d.front.emissiveIntensity = d.glow;
    }
    const spin = reduced ? 0 : dt * 22;
    for (const f of fans) f.rotation.z += spin;
    if (!reduced && Math.floor(t / 4) !== pduShow) { pduShow = Math.floor(t / 4); const p = hostInfo.pdu; p.lcd.draw(p.lcd.cv.g, p.lcd.cv.w, p.lcd.cv.h); p.lcd.t.needsUpdate = true; }
    updateLeds(now);
    if (current) {
      const anchor = new THREE.Vector3();
      if (current.kind === 'svc') current.rec.group.getWorldPosition(anchor), anchor.y += current.rec.h / 2, anchor.z += 0.02;
      else if (current.kind === 'dev') devices[current.dev].group.getWorldPosition(anchor), anchor.x += PANEL_W / 2, anchor.y += devices[current.dev].h, anchor.z += 0.02;
      else hostInfo[current.host].group.getWorldPosition(anchor), anchor.x += PANEL_W / 2, anchor.y += hostInfo[current.host].h, anchor.z += 0.02;
      anchor.project(camera);
      const x = (anchor.x * 0.5 + 0.5) * W, y = (-anchor.y * 0.5 + 0.5) * H;
      card.style.transform = `translate(${Math.round(Math.min(W - 230, Math.max(8, x + 14)))}px, ${Math.round(Math.min(H - 120, Math.max(8, y - 40)))}px)`;
    }
    if (reduced) running = false;
    if (reduced && !needsRender) return;
    if (composer) composer.render(dt); else renderer.render(scene, camera);
    needsRender = false;
  }

  canvasEl.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    running = false; cancelAnimationFrame(raf);
    stage.remove(); fig.classList.remove('is-3d');
    if (opt.onLost) opt.onLost();
  });

  applyTheme();
  resize();
  // A broken pipeline must not leave a blank stage: render once, and if WebGL
  // reports an error, undo and let the page try lite mode or keep the HTML rack.
  if (composer) composer.render(0); else renderer.render(scene, camera);
  const err = renderer.getContext().getError();
  if (err && !opt.lite) { renderer.dispose(); stage.remove(); throw new Error('WebGL error 0x' + err.toString(16) + ' on first frame'); }
  fig.classList.add('is-3d');
  kick();
  if (reduced) { const r = () => { needsRender = true; kick(); }; window.addEventListener('resize', r); }

  // for tests: where a service's caddy is on screen
  fig.r3Where = (probe) => {
    const c = caddyByProbe[probe]; if (!c) return null;
    const v = new THREE.Vector3(); c.group.getWorldPosition(v); v.project(camera);
    const r = canvasEl.getBoundingClientRect();
    return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height];
  };
  return {
    update(d) { onLive(d); if (reduced) { needsRender = true; kick(); } },
    destroy() {
      running = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); mo.disconnect();
      window.removeEventListener('pointermove', onMove);
      renderer.dispose(); stage.remove(); fig.classList.remove('is-3d');
    },
  };
}
