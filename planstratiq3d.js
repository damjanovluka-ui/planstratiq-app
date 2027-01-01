// Planstratiq 3D engine (Three.js) – v2
// Flutter šalje tlocrt kao JSON (setPlan). Engine gradi zidove s otvorima, podove s
// teksturama, krov i namještaj; nudi orbit pregled s odabirom/povlačenjem objekata,
// šetnju u prvom licu (miš + tipkovnica ili dodir), doba dana, snimku i sličice kataloga.
//
// Koordinate: tlocrt (x, y) u metrima -> 3D (x, 0, z = y); y je visina. Sjever = -z.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const EYE = 1.65;
const RADIUS = 0.22;
const WALK = 1.5;
const RUN = 3.2;
const ACCENT = 0x0e6b66;
const FLOOR = 0.03; // visina gotovog poda iznad ploče
let lampBudget = 12; // najviše toliko stvarnih svjetala u lampama (zbog brzine)

const rgb = (c) => Number(c) & 0xffffff;
const norm2 = (x, y) => { const l = Math.hypot(x, y) || 1; return { x: x / l, y: y / l }; };
// Sutherland–Hodgman: zadrži dio poligona gdje je f(u, v) ≤ 0
function clipPoly(pts, f) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const fa = f(a[0], a[1]), fb = f(b[0], b[1]);
    if (fa <= 0) out.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      const k = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
    }
  }
  return out;
}
const STAIRS = new Set(['stairs', 'stairs_l', 'stairs_spiral']);
// L-stubište: širina kraka (lokalno: prvi krak uz desni rub od naprijed prema natrag, podest straga desno, drugi krak ulijevo)
function stairL(W, D) {
  const fw = clamp(Math.min(W, D) * 0.45, 0.7, Math.max(0.7, Math.min(W, D) - 0.3));
  const L1 = Math.max(0.3, D - fw), L2 = Math.max(0.3, W - fw);
  return { fw, L1, L2, r1: L1 / (L1 + L2) };
}
const SPIRAL_SWEEP = Math.PI * 1.5;
// napredak uz stubište 0 (dno) … 1 (vrh) za lokalnu točku, ili null ako točka nije na stubama
function stairProgress(it, lx, lz, upper) {
  const W = it.w, D = it.d;
  if (Math.abs(lx) > W / 2 || Math.abs(lz) > D / 2) return null;
  if (it.shape === 'stairs_l') {
    const g = stairL(W, D);
    if (lx >= W / 2 - g.fw) {
      if (lz > -D / 2 + g.fw) return (g.r1 * (D / 2 - lz)) / g.L1;
      return g.r1; // podest
    }
    if (lz <= -D / 2 + g.fw) return g.r1 + ((1 - g.r1) * (W / 2 - g.fw - lx)) / g.L2;
    return null;
  }
  if (it.shape === 'stairs_spiral') {
    const R = Math.min(W, D) / 2;
    if (Math.hypot(lx, lz) > R) return null;
    let a = Math.atan2(lx, lz);
    if (a < 0) a += Math.PI * 2;
    if (a > SPIRAL_SWEEP) return upper ? 1 : 0;
    return a / SPIRAL_SWEEP;
  }
  return (D / 2 - lz) / D;
}
// rasvjeta: stropna (visi sa stropa), zidna, stolna (stoji na stolu/komodi)
const CEILING = new Set(['chandelier', 'chandelier_ring', 'pendant', 'pendant_row', 'ceiling_light', 'light_point']);
const ELECTRIC = new Set(['socket', 'socket_double', 'socket_high', 'switch', 'tv_socket', 'lan_socket']);
const SURFACES = new Set(['table', 'table_round', 'dresser', 'tv_stand', 'kitchen', 'island', 'vanity', 'shelf', 'bench']);
// sitni predmeti koji stoje na stolu/komodi/radnoj ploči
const ON_TOP = new Set(['table_lamp', 'vase', 'decor_set', 'small_appliances']);
// zidna dekoracija i elementi na zidu (ne smetaju hodanju)
const WALL_DECOR = new Set(['mirror', 'mirror_round', 'mirror_cabinet', 'wall_art', 'wall_shelf', 'curtain', 'curtain_sheer', 'wall_clock', 'wall_cabinet', 'hood']);
const BALCONY = new Set(['balcony', 'balcony_rail', 'balcony_wall']);
function inPolygon(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
// točka (x, y) tlocrta u lokalnim koordinatama objekta (x širina, z dubina)
function toLocal(it, x, y) {
  const r = it.rotation || 0, dx = x - it.x, dz = y - it.y;
  return { x: dx * Math.cos(r) + dz * Math.sin(r), z: -dx * Math.sin(r) + dz * Math.cos(r) };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/// Položaj sunca (NOAA): visina i azimut (od sjevera, u smjeru kazaljke) u stupnjevima; h = lokalno zonsko vrijeme.
function solarPosition(lat, lon, doy, h) {
  const g = (2 * Math.PI / 365) * (doy - 1 + (h - 12) / 24);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const zone = Math.round(lon / 15) + (lat > 0 && doy >= 88 && doy <= 300 ? 1 : 0);
  const tst = h * 60 + eq + 4 * lon - 60 * zone;
  const ha = ((tst / 4 - 180) * Math.PI) / 180, la = (lat * Math.PI) / 180;
  const cz = clamp(Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha), -1, 1);
  const az = (Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(decl) * Math.cos(la)) * 180) / Math.PI + 180;
  return { elevation: 90 - (Math.acos(cz) * 180) / Math.PI, azimuth: ((az % 360) + 360) % 360 };
}
let _poolTex = null;
/// mekani kružni sjaj (svjetlo ulične svjetiljke / izloga na tlu)
function glowPoolTex() {
  if (_poolTex) return _poolTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.15)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  _poolTex = new THREE.CanvasTexture(c);
  _poolTex.colorSpace = THREE.SRGBColorSpace;
  return _poolTex;
}

// ------------------------------------------------------------------ teksture
const texCache = new Map();
function canvasTex(key, size, draw, repeatMeters) {
  const k = key + ':' + repeatMeters;
  if (texCache.has(k)) return texCache.get(k);
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  draw(g, size);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.repeat.set(1 / repeatMeters, 1 / repeatMeters);
  texCache.set(k, t);
  return t;
}
// UV kvadra u metrima (teksture zidova se ne rastežu; x0/y0 poravnavaju fuge među komadima zida)
function scaleBoxUV(geo, w, h, d, x0 = 0, y0 = 0) {
  const uv = geo.attributes.uv;
  const dims = [[d, h, 0, y0], [d, h, 0, y0], [w, d, x0, 0], [w, d, x0, 0], [w, h, x0, y0], [w, h, -x0 - w, y0]];
  for (let f = 0; f < 6; f++) {
    const [su, sv, ou, ov] = dims[f];
    for (let i = f * 4; i < f * 4 + 4; i++) uv.setXY(i, uv.getX(i) * su + ou, uv.getY(i) * sv + ov);
  }
  uv.needsUpdate = true;
}
function rnd(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function noise(g, n, a, alpha, r) {
  for (let i = 0; i < a; i++) {
    const v = Math.floor(r() * 60) + 160;
    g.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    g.fillRect(r() * n, r() * n, 1 + r() * 2, 1 + r() * 2);
  }
}
const textures = {
  weave: () => canvasTex('weave', 256, (g, n) => {
    // tkanina presvlake: gusto tkanje (osnova i potka) s laganim mrljama tona
    const r = rnd(29);
    g.fillStyle = '#dcdcdc';
    g.fillRect(0, 0, n, n);
    for (let y = 0; y < n; y += 2) {
      for (let x = 0; x < n; x += 2) {
        const v = 214 + Math.floor(r() * 22) + (((x + y) >> 1) % 2 ? 6 : -6);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(x, y, 2, 2);
      }
    }
    for (let i = 0; i < 60; i++) {
      const x = r() * n, y = r() * n, l = 4 + r() * 14;
      g.strokeStyle = `rgba(150,150,150,${0.15 + r() * 0.2})`;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() < 0.5 ? l : 0), y + (r() < 0.5 ? 0 : l));
      g.stroke();
    }
  }, 0.18),
  grain: () => canvasTex('grain', 512, (g, n) => {
    // godovi drva za namještaj: bez spojeva dasaka, sivo (boja dolazi od materijala)
    const r = rnd(17);
    g.fillStyle = '#e6e6e6';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 140; i++) {
      const y0 = r() * n, amp = 2 + r() * 7, f = 0.004 + r() * 0.01, ph = r() * 6;
      const v = 150 + Math.floor(r() * 70);
      g.strokeStyle = `rgba(${v},${v},${v},${0.25 + r() * 0.35})`;
      g.lineWidth = 0.6 + r() * 1.8;
      g.beginPath();
      for (let x = -4; x <= n + 4; x += 8) {
        const y = y0 + Math.sin(x * f * 6.28 + ph) * amp + Math.sin(x * 0.05 + ph) * 0.8;
        if (x < 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    for (let k = 0; k < 2; k++) {
      const x = r() * n, y = r() * n;
      for (let j = 6; j > 0; j--) {
        g.strokeStyle = `rgba(120,120,120,${0.08 * j})`;
        g.beginPath();
        g.ellipse(x, y, j * 4, j * 1.6, 0, 0, Math.PI * 2);
        g.stroke();
      }
    }
  }, 1),
  wood: () => canvasTex('wood', 512, (g, n) => {
    const r = rnd(3);
    const rows = 8;
    for (let i = 0; i < rows; i++) {
      const y = (i * n) / rows;
      let x = -r() * n;
      while (x < n) {
        const len = n * (0.45 + r() * 0.4);
        const v = Math.floor(200 + r() * 45);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(x, y, len, n / rows);
        g.strokeStyle = 'rgba(0,0,0,0.05)';
        for (let k = 0; k < 6; k++) {
          g.beginPath();
          const yy = y + r() * (n / rows);
          g.moveTo(x, yy);
          g.bezierCurveTo(x + len * 0.3, yy + (r() - 0.5) * 6, x + len * 0.7, yy + (r() - 0.5) * 6, x + len, yy);
          g.stroke();
        }
        g.fillStyle = 'rgba(0,0,0,0.18)';
        g.fillRect(x + len - 1, y, 1.5, n / rows);
        x += len;
      }
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(0, y, n, 1.5);
    }
  }, 1.2),
  tile: () => canvasTex('tile', 256, (g, n) => {
    const r = rnd(5);
    const k = 4;
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      const v = Math.floor(232 + r() * 18);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect((i * n) / k, (j * n) / k, n / k, n / k);
    }
    g.fillStyle = 'rgba(120,120,120,0.55)';
    for (let i = 0; i <= k; i++) { g.fillRect((i * n) / k - 1, 0, 2, n); g.fillRect(0, (i * n) / k - 1, n, 2); }
  }, 1.2),
  largeTile: () => canvasTex('largeTile', 512, (g, n) => {
    const r = rnd(9);
    const k = 2;
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      const v = Math.floor(225 + r() * 20);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect((i * n) / k, (j * n) / k, n / k, n / k);
    }
    noise(g, n, 4000, 0.15, r);
    g.fillStyle = 'rgba(90,90,90,0.5)';
    for (let i = 0; i <= k; i++) { g.fillRect((i * n) / k - 1, 0, 2, n); g.fillRect(0, (i * n) / k - 1, n, 2); }
  }, 1.2),
  stone: () => canvasTex('stone', 512, (g, n) => {
    const r = rnd(11);
    g.fillStyle = '#e0e0e0';
    g.fillRect(0, 0, n, n);
    for (let y = 0; y < n;) {
      const h = n * (0.18 + r() * 0.12);
      let x = -r() * 80;
      while (x < n) {
        const w = n * (0.25 + r() * 0.3);
        const v = Math.floor(205 + r() * 40);
        g.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
        g.fillRect(x + 2, y + 2, w - 4, h - 4);
        x += w;
      }
      y += h;
    }
    noise(g, n, 6000, 0.12, r);
  }, 1.6),
  concrete: () => canvasTex('concrete', 512, (g, n) => {
    const r = rnd(13);
    g.fillStyle = '#d8d8d8';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 90; i++) {
      const v = Math.floor(190 + r() * 50);
      g.fillStyle = `rgba(${v},${v},${v},0.25)`;
      g.beginPath();
      g.arc(r() * n, r() * n, 10 + r() * 60, 0, Math.PI * 2);
      g.fill();
    }
    noise(g, n, 9000, 0.2, r);
  }, 3),
  carpet: () => canvasTex('carpet', 256, (g, n) => {
    const r = rnd(17);
    g.fillStyle = '#d4d4d4';
    g.fillRect(0, 0, n, n);
    noise(g, n, 14000, 0.35, r);
  }, 0.8),
  plain: () => null,
  grass: () => canvasTex('grass', 512, (g, n) => {
    // livada: mrlje tona, vlati u više nijansi, sitno cvijeće
    const r = rnd(21);
    g.fillStyle = '#8a9c62';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 40; i++) {
      const gr = g.createRadialGradient(r() * n, r() * n, 0, r() * n, r() * n, 40 + r() * 80);
      gr.addColorStop(0, `hsla(${60 + r() * 35},${25 + r() * 15}%,${32 + r() * 18}%,0.3)`);
      gr.addColorStop(1, 'hsla(90,40%,40%,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, n, n);
    }
    for (let i = 0; i < 42000; i++) {
      const h = 62 + r() * 40;
      const x = r() * n, y = r() * n, l = 2 + r() * 6, a = -Math.PI / 2 + (r() - 0.5) * 1.1;
      g.strokeStyle = `hsla(${h},${22 + r() * 22}%,${28 + r() * 28}%,0.6)`;
      g.lineWidth = 0.7 + r() * 0.6;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
    for (let i = 0; i < 140; i++) {
      g.fillStyle = ['#f4f1e6', '#f2d46b', '#d9a0c8'][i % 3];
      g.fillRect(r() * n, r() * n, 1.6, 1.6);
    }
  }, 4),
  roof: () => canvasTex('roof', 256, (g, n) => {
    const r = rnd(23);
    const rows = 8;
    for (let i = 0; i < rows; i++) {
      const y = (i * n) / rows;
      for (let j = 0; j < 9; j++) {
        const v = Math.floor(190 + r() * 50);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect((j * n) / 8 - (i % 2) * (n / 16), y, n / 8, n / rows);
      }
      g.fillStyle = 'rgba(0,0,0,0.3)';
      g.fillRect(0, y + n / rows - 3, n, 3);
    }
  }, 2),
  // zidne obloge (UV na zidovima je u metrima)
  wallTile: () => canvasTex('wallTile', 256, (g, n) => {
    const r = rnd(41), k = 4;
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      const v = Math.floor(236 + r() * 16);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect((i * n) / k, (j * n) / k, n / k, n / k);
    }
    g.fillStyle = 'rgba(150,150,150,0.7)';
    for (let i = 0; i <= k; i++) { g.fillRect((i * n) / k - 1.5, 0, 3, n); g.fillRect(0, (i * n) / k - 1.5, n, 3); }
  }, 0.8),
  wallTileL: () => canvasTex('wallTileL', 256, (g, n) => {
    const r = rnd(43);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 2; i++) {
      const v = Math.floor(225 + r() * 22);
      g.fillStyle = `rgb(${v},${v},${v})`;
      const off = j % 2 ? n / 4 : 0;
      g.fillRect(((i * n) / 2 + off) % n, (j * n) / 4, n / 2, n / 4);
      if (off) g.fillRect(-n / 4, (j * n) / 4, n / 2, n / 4);
    }
    noise(g, n, 1500, 0.08, r);
    g.fillStyle = 'rgba(120,120,120,0.6)';
    for (let j = 0; j <= 4; j++) g.fillRect(0, (j * n) / 4 - 1, n, 2);
    for (let j = 0; j < 4; j++) for (let i = 0; i <= 2; i++) g.fillRect(((i * n) / 2 + (j % 2 ? n / 4 : 0)) % (n + 1) - 1, (j * n) / 4, 2, n / 4);
  }, 1.2),
  metroTile: () => canvasTex('metroTile', 256, (g, n) => {
    const r = rnd(47), rows = 8, cols = 4;
    for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) {
      const x = (i * n) / cols + (j % 2 ? n / cols / 2 : 0), y = (j * n) / rows;
      const v = Math.floor(238 + r() * 14);
      g.fillStyle = 'rgb(150,150,150)';
      g.fillRect(x, y, n / cols, n / rows);
      const grd = g.createLinearGradient(0, y, 0, y + n / rows);
      grd.addColorStop(0, `rgb(${v + 3},${v + 3},${v + 3})`);
      grd.addColorStop(1, `rgb(${v - 14},${v - 14},${v - 14})`);
      g.fillStyle = grd;
      g.fillRect(x + 1.5, y + 1.5, n / cols - 3, n / rows - 3);
    }
  }, 0.6),
  woodPanel: () => canvasTex('woodPanel', 256, (g, n) => {
    const r = rnd(53), k = 8;
    for (let i = 0; i < k; i++) {
      const v = Math.floor(200 + r() * 45);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect((i * n) / k, 0, n / k, n);
      g.strokeStyle = 'rgba(0,0,0,0.06)';
      for (let q = 0; q < 5; q++) {
        g.beginPath();
        const x = (i * n) / k + r() * (n / k);
        g.moveTo(x, 0);
        g.bezierCurveTo(x + (r() - 0.5) * 6, n * 0.3, x + (r() - 0.5) * 6, n * 0.7, x, n);
        g.stroke();
      }
      g.fillStyle = 'rgba(0,0,0,0.28)';
      g.fillRect((i * n) / k, 0, 1.5, n);
    }
  }, 0.8),
  brick: () => canvasTex('brick', 256, (g, n) => {
    const r = rnd(59), rows = 14, cols = 4;
    g.fillStyle = '#cfc8bd';
    g.fillRect(0, 0, n, n);
    for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) {
      const x = (i * n) / cols + (j % 2 ? n / cols / 2 : 0), y = (j * n) / rows;
      const h = 14 + r() * 10, sat = 0.45 + r() * 0.15, l = 0.38 + r() * 0.12;
      g.fillStyle = `hsl(${h},${sat * 100}%,${l * 100}%)`;
      g.fillRect(x + 1.5, y + 1.5, n / cols - 3, n / rows - 3);
    }
    noise(g, n, 3000, 0.12, r);
  }, 1.0),
  stoneWall: () => canvasTex('stoneWall', 512, (g, n) => {
    // kamena obloga: nepravilni redovi lomljenog kamena
    const r = rnd(83);
    g.fillStyle = '#8e877b';
    g.fillRect(0, 0, n, n);
    let y = 0;
    while (y < n) {
      const rh = 34 + r() * 30;
      let x = -r() * 40;
      while (x < n) {
        const w = 50 + r() * 70;
        const l = 52 + r() * 18, h = 30 + r() * 14, sat = 8 + r() * 12;
        g.fillStyle = `hsl(${h},${sat}%,${l}%)`;
        g.beginPath();
        const j = () => (r() - 0.5) * 6;
        g.moveTo(x + 3 + j(), y + 3 + j());
        g.lineTo(x + w - 3 + j(), y + 3 + j());
        g.lineTo(x + w - 3 + j(), y + rh - 3 + j());
        g.lineTo(x + 3 + j(), y + rh - 3 + j());
        g.closePath();
        g.fill();
        x += w;
      }
      y += rh;
    }
    noise(g, n, 9000, 0.16, r);
  }, 1.6),
  slats: () => canvasTex('slats', 64, (g, n) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(0, (i * n) / 4, n, 2);
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.fillRect(0, (i * n) / 4 + 2, n, 1);
    }
  }, 0.16),
  wallpaper: () => canvasTex('wallpaper', 256, (g, n) => {
    g.fillStyle = '#f4f1ea';
    g.fillRect(0, 0, n, n);
    g.strokeStyle = 'rgba(160,140,110,0.35)';
    g.lineWidth = 2;
    for (let x = 0; x < n; x += n / 4) {
      g.beginPath();
      for (let y = 0; y <= n; y += 4) g.lineTo(x + n / 8 + Math.sin((y / n) * Math.PI * 4) * 10, y);
      g.stroke();
    }
    g.fillStyle = 'rgba(160,140,110,0.3)';
    for (let x = 0; x < n; x += n / 4) for (let y = 0; y < n; y += n / 4) {
      g.beginPath();
      g.arc(x, y + n / 8, 4, 0, Math.PI * 2);
      g.fill();
    }
  }, 0.53),
  asphalt: () => canvasTex('asphalt', 256, (g, n) => {
    const r = rnd(61);
    g.fillStyle = '#8c8c8c';
    g.fillRect(0, 0, n, n);
    noise(g, n, 16000, 0.35, r);
  }, 2),
  paving: () => canvasTex('paving', 256, (g, n) => {
    const r = rnd(67), k = 8;
    g.fillStyle = '#9a9a9a';
    g.fillRect(0, 0, n, n);
    for (let j = 0; j < k; j++) for (let i = 0; i < k / 2; i++) {
      const v = Math.floor(200 + r() * 40);
      g.fillStyle = `rgb(${v},${v - 3},${v - 8})`;
      const off = j % 2 ? n / k : 0;
      g.fillRect(((i * 2 * n) / k + off) % n + 1, (j * n) / k + 1, (2 * n) / k - 2, n / k - 2);
      if (off && i === k / 2 - 1) g.fillRect(1, (j * n) / k + 1, n / k - 2, n / k - 2);
    }
  }, 1.6),
  lawn: () => canvasTex('lawn', 512, (g, n) => {
    // pokošeni travnjak: blage pruge košnje, tisuće vlati i pokoja djetelina
    const r = rnd(71);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 2 ? '#dcdcdc' : '#ececec';
      g.fillRect(0, (i * n) / 4, n, n / 4);
    }
    for (let i = 0; i < 38000; i++) {
      const x = r() * n, y = r() * n, l = 2 + r() * 5, a = -Math.PI / 2 + (r() - 0.5) * 0.9;
      const v = 150 + Math.floor(r() * 105);
      g.strokeStyle = `rgba(${v},${v},${v},${0.35 + r() * 0.4})`;
      g.lineWidth = 0.6 + r() * 0.8;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
    for (let i = 0; i < 60; i++) {
      const x = r() * n, y = r() * n;
      g.fillStyle = 'rgba(120,120,120,0.35)';
      for (let k = 0; k < 3; k++) { g.beginPath(); g.arc(x + Math.cos(k * 2.1) * 2.2, y + Math.sin(k * 2.1) * 2.2, 2, 0, Math.PI * 2); g.fill(); }
    }
  }, 4),
  field: () => canvasTex('field', 256, (g, n) => {
    const r = rnd(73);
    g.fillStyle = '#e6e6e6';
    g.fillRect(0, 0, n, n);
    for (let x = 0; x < n; x += 8) {
      g.fillStyle = 'rgba(0,0,0,0.12)';
      g.fillRect(x, 0, 3, n);
    }
    noise(g, n, 6000, 0.2, r);
  }, 6),
  facadeWin: () => canvasTex('facadeWin', 256, (g, n) => {
    g.fillStyle = '#f0f0f0';
    g.fillRect(0, 0, n, n);
    g.fillStyle = '#3d4a55';
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) g.fillRect(i * 128 + 30, j * 128 + 24, 68, 78);
  }, 6),
  plaster: () => canvasTex('plaster', 256, (g, n) => {
    const r = rnd(29);
    g.fillStyle = '#f2f2f2';
    g.fillRect(0, 0, n, n);
    noise(g, n, 5000, 0.08, r);
  }, 2),
};

// ------------------------------------------------------------------ materijali
const matCache = new Map();
function mat(color, opts = {}) {
  const key = rgb(color) + '|' + JSON.stringify(opts);
  let m = matCache.get(key);
  if (m) return m;
  if (opts.glass) {
    m = new THREE.MeshPhysicalMaterial({ color: 0xcfe6ee, transparent: true, opacity: 0.22, roughness: 0.03, metalness: 0, depthWrite: false, envMapIntensity: 1.2 });
  } else {
    const map = opts.tex ? textures[opts.tex]?.() : null;
    m = new THREE.MeshStandardMaterial({
      color: rgb(color),
      map: map || null,
      roughness: opts.roughness ?? 0.85,
      metalness: opts.metalness ?? 0,
      side: opts.double ? THREE.DoubleSide : opts.side === 'back' ? THREE.BackSide : THREE.FrontSide,
      emissive: opts.emissive ? rgb(opts.emissive) : 0x000000,
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: !!opts.opacity,
      opacity: opts.opacity ?? 1,
      envMapIntensity: opts.env ?? 1,
    });
  }
  matCache.set(key, m);
  return m;
}
const lighter = (c, f = 0.25) => new THREE.Color(rgb(c)).lerp(new THREE.Color(0xffffff), f).getHex();
const darker = (c, f = 0.35) => new THREE.Color(rgb(c)).lerp(new THREE.Color(0x000000), f).getHex();

// ------------------------------------------------------------------ rezanje kosim krovom (potkrovlje)
// Zidovi potkrovlja idu visoko i režu se u shaderu po stvarnoj plohi krova: najviša od krovnih ploha
// svih krila (L, T, U kuće), tako da svaki dio zida završi točno ispod krila nad sobom.
const ROOF_MAX = 16;
const roofU = {
  uRA: { value: Array.from({ length: ROOF_MAX }, () => new THREE.Vector4()) },
  uRB: { value: Array.from({ length: ROOF_MAX }, () => new THREE.Vector4()) },
  uRP: { value: Array.from({ length: ROOF_MAX * 4 }, () => new THREE.Vector4()) },
  uRN: { value: 0 },
  // krovne kućice: rupa u krovu (središte x,z, pola širine, dubina od prednje strane prema sljemenu)
  uDA: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
  uDB: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
  uDN: { value: 0 },
};
const ROOF_GLSL = `
uniform vec4 uRA[${ROOF_MAX}];
uniform vec4 uRB[${ROOF_MAX}];
uniform vec4 uRP[${ROOF_MAX * 4}];
uniform int uRN;
uniform float uRoofOff;
uniform float uRoofMode;
uniform vec4 uDA[8];
uniform vec4 uDB[8];
uniform int uDN;
varying vec3 vPsqW;
bool psqInDormer(vec2 p) {
  for (int i = 0; i < 8; i++) {
    if (i >= uDN) break;
    vec4 a = uDA[i];
    vec4 b = uDB[i];
    vec2 d = p - a.xy;
    float lf = d.x * b.x + d.y * b.y;
    float lat = -d.x * b.y + d.y * b.x;
    if (abs(lat) < a.z && lf < b.z && lf > -a.w) return true;
  }
  return false;
}
float psqRoofH(vec2 p) {
  float best = -1e5;
  for (int i = 0; i < ${ROOF_MAX}; i++) {
    if (i >= uRN) break;
    vec4 a = uRA[i];
    vec4 b = uRB[i];
    float u = b.x * p.x + b.y * p.y;
    float v = -b.y * p.x + b.x * p.y;
    if (u < a.x - 0.001 || u > a.y + 0.001 || v < a.z - 0.001 || v > a.w + 0.001) continue;
    float h = 1e5;
    for (int k = 0; k < 4; k++) {
      if (float(k) >= b.w) break;
      vec4 q = uRP[i * 4 + k];
      h = min(h, q.x * u + q.y * v + q.z);
    }
    best = max(best, b.z + h);
  }
  return best;
}
`;
// mode 0: odreži sve iznad krova (zidovi); mode 1: odreži sve ispod najviše krovne plohe
// (dijelovi krila koji su ušli u susjedno krilo L/T kuće ne smiju se vidjeti iznutra)
function roofCut(m, off, mode = 0) {
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, roofU);
    sh.uniforms.uRoofOff = { value: off };
    sh.uniforms.uRoofMode = { value: mode };
    sh.vertexShader = 'varying vec3 vPsqW;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vPsqW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = ROOF_GLSL + sh.fragmentShader.replace('void main() {', 'void main() {\n  { float rh = psqRoofH(vPsqW.xz); if (rh > -1e4 && (uRoofMode < 0.5 ? vPsqW.y > rh + uRoofOff : vPsqW.y < rh + uRoofOff - 0.002)) discard; if (uRoofMode > 0.5 && uRoofMode < 1.5 && psqInDormer(vPsqW.xz)) discard; }');
  };
  m.customProgramCacheKey = () => 'psqroof';
  m.userData = { ...m.userData, roofOff: off };
  return m;
}
// materijal fasade: žbuka (u boji), kamen, opeka, drvo
function facadeMat(kind, color, double = false) {
  const c = color ?? null;
  switch (kind) {
    case 'stone': return mat(c ?? 0xffffffff, { tex: 'stoneWall', roughness: 0.92, double });
    case 'brick': return mat(c ?? 0xffffffff, { tex: 'brick', roughness: 0.9, double });
    case 'wood': return mat(c ?? 0xffc9a27a, { tex: 'woodPanel', roughness: 0.8, double });
    case 'concrete': return mat(c ?? 0xffffffff, { tex: 'concrete', roughness: 0.9, double });
    default: return mat(c ?? 0xece7df, { tex: 'plaster', roughness: 0.95, double });
  }
}
// teren na nagibu: sve izvan zaravni oko kuće leži na nagnutoj ravnini (smicanje po visini),
// a unutar zaravni se ne crta (zaravan je ravna, na ±0)
const padU = { uPad: { value: new THREE.Vector4(0, 0, 0, 0) } };
function padCut(m) {
  const c = m.clone();
  c.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, padU);
    sh.vertexShader = 'varying vec3 vPsqP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vPsqP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = 'uniform vec4 uPad;\nvarying vec3 vPsqP;\n' + sh.fragmentShader.replace('void main() {', 'void main() {\n  if (vPsqP.x > uPad.x && vPsqP.x < uPad.z && vPsqP.z > uPad.y && vPsqP.z < uPad.w) discard;');
  };
  c.customProgramCacheKey = () => 'psqpad';
  return c;
}
const roofDepthMats = new Map();
function roofDepth(off) {
  if (!roofDepthMats.has(off)) roofDepthMats.set(off, roofCut(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }), off));
  return roofDepthMats.get(off);
}

// ------------------------------------------------------------------ namještaj
// mali pomak po objektu (0–6 mm) da se tepisi koji se preklapaju ne „bore” (z-fighting)
function jitter(id) {
  let h = 0;
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h % 7) * 0.001;
}
// Gradi objekt u lokalnim koordinatama: središte na podu, stražnja strana na -z.
// ------------------------------------------------------------------ okolina: šum, krajolik, trava, oblaci
// glatki 2D value-noise i fBm (deterministički po seed-u)
function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s = 0, oct = 4) {
  let f = 0, amp = 0.5, tot = 0;
  for (let i = 0; i < oct; i++) {
    f += vnoise(x, y, s + i * 17) * amp;
    tot += amp;
    x *= 2.03;
    y *= 2.03;
    amp *= 0.5;
  }
  return f / tot;
}

/// Tlo bez vidljivog ponavljanja: druga, zakrenuta i krupnija kopija teksture + velike mrlje tona u metrima svijeta.
function detailGround(base, strength = 1) {
  const m = base.clone();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uDS = { value: strength };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWP;
uniform float uDS;
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1,0)), f.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), f.x), f.y); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
{
  vec2 wp = vWP.xz;
  vec2 r = mat2(0.8, -0.6, 0.6, 0.8) * wp;
  vec4 t2 = texture2D(map, r * 0.073 + vec2(0.37, 0.11));
  float bl = vn(wp * 0.045);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.5 + t2.rgb * diffuse * 0.5, 0.5 * uDS);
  float n = vn(wp * 0.018) * 0.55 + vn(wp * 0.07) * 0.3 + vn(wp * 0.31) * 0.15;
  vec3 tint = mix(vec3(0.80, 0.84, 0.74), vec3(1.10, 1.05, 0.90), n);
  tint = mix(tint, tint * vec3(1.06, 1.0, 0.82), smoothstep(0.62, 0.8, bl));
  diffuseColor.rgb *= mix(vec3(1.0), tint, uDS);
}
#endif`);
  };
  m.customProgramCacheKey = () => 'detailGround' + strength;
  return m;
}

/// Prstić trave: 7 tankih vlati (trokuti) s prijelazom boje od korijena prema vrhu.
let tuftGeo = null;
function grassTuftGeo() {
  if (tuftGeo) return tuftGeo;
  const pos = [], col = [];
  const r = rnd(5);
  for (let i = 0; i < 7; i++) {
    const a = r() * Math.PI * 2, d = r() * 0.12, w = 0.025 + r() * 0.02, h = 0.35 + r() * 0.35;
    const bx = Math.cos(a) * d, bz = Math.sin(a) * d;
    const ta = r() * Math.PI * 2, px = Math.cos(ta) * w, pz = Math.sin(ta) * w;
    const lean = 0.08 + r() * 0.12, la = r() * Math.PI * 2;
    pos.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, bx + Math.cos(la) * lean, h, bz + Math.sin(la) * lean);
    col.push(0.5, 0.52, 0.4, 0.5, 0.52, 0.4, 0.88, 0.9, 0.74);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  // normale prema gore – trava se sjenča kao tlo (bez crnih stražnjih strana)
  const nr = g.attributes.normal;
  for (let i = 0; i < nr.count; i++) nr.setXYZ(i, 0, 1, 0);
  tuftGeo = g;
  return g;
}

/// Daleko drvo (šuma na brdima): dva niskopoligonska klupka i deblo, boja po vrhovima.
let farTreeGeo = null;
function farTree() {
  if (farTreeGeo) return farTreeGeo;
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.04, 0.06, 0.4, 5).translate(0, 0.2, 0);
  paint(trunk, () => [0.35, 0.28, 0.22]);
  parts.push(trunk.toNonIndexed());
  for (const [y, rr] of [[0.5, 0.32], [0.76, 0.23]]) {
    const b = new THREE.IcosahedronGeometry(rr, 1);
    const p = b.attributes.position, nr = b.attributes.normal;
    const rq = rnd(Math.floor(y * 100));
    for (let i = 0; i < p.count; i++) {
      const f = 1 + (hash2(Math.round(p.getX(i) * 1000), Math.round(p.getZ(i) * 1000), Math.round(p.getY(i) * 1000)) - 0.5) * 0.3;
      p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * 1.2, p.getZ(i) * f);
    }
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3(p.getX(i), p.getY(i) / 1.2, p.getZ(i)).normalize();
      nr.setXYZ(i, v.x, v.y, v.z);
    }
    rq();
    b.translate(0, y, 0);
    paint(b, (x, yy) => { const v = 0.45 + (yy - 0.3) * 0.9; return [v, v, v]; });
    parts.push(b);
  }
  for (const p of parts) p.deleteAttribute('uv');
  farTreeGeo = mergeGeometries(parts);
  return farTreeGeo;
}

/// Tekstura oblaka (meke nakupine) za plakate na nebu.
let cloudTexs = null;
function cloudTextures() {
  if (cloudTexs) return cloudTexs;
  cloudTexs = [];
  for (let k = 0; k < 4; k++) {
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 256;
    const g = cv.getContext('2d');
    const r = rnd(300 + k);
    for (let i = 0; i < 46; i++) {
      const x = 90 + r() * 332, y = 110 + (r() - 0.35) * 70 * (1 - Math.abs(x - 256) / 300);
      const rad = 30 + r() * 60;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      const shade = 225 + Math.floor(r() * 30);
      gr.addColorStop(0, `rgba(${shade},${shade},${shade + 2},0.55)`);
      gr.addColorStop(0.6, `rgba(${shade},${shade},${shade + 2},0.22)`);
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    }
    // sjenovita donja strana
    const sh = g.createLinearGradient(0, 120, 0, 220);
    sh.addColorStop(0, 'rgba(160,170,185,0)');
    sh.addColorStop(1, 'rgba(150,160,178,0.35)');
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = sh;
    g.fillRect(0, 0, 512, 256);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    cloudTexs.push(t);
  }
  return cloudTexs;
}

// ------------------------------------------------------------------ drveće i grmlje
// Krošnja = tamna jezgra + stotinjak „kartica” s teksturom lišća (alpha), pa se vide pojedinačni listovi,
// rubovi krošnje su razigrani, a sjena je lisnata. Geometrije su u jedinici visine (1) i dijele se.
let leafTexture = null;
function leafTex() {
  if (leafTexture) return leafTexture;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  const r = rnd(11);
  for (let i = 0; i < 90; i++) {
    const a0 = r() * Math.PI * 2, rr = Math.sqrt(r()) * 96;
    const x = 128 + Math.cos(a0) * rr, y = 128 + Math.sin(a0) * rr;
    const L = 13 + r() * 12;
    const v = 175 + Math.floor(r() * 80);
    g.save();
    g.translate(x, y);
    g.rotate(r() * Math.PI * 2);
    g.fillStyle = `rgb(${v - 12},${v},${v - 34})`;
    g.beginPath();
    g.moveTo(-L, 0);
    g.quadraticCurveTo(0, -L * 0.5, L, 0);
    g.quadraticCurveTo(0, L * 0.5, -L, 0);
    g.fill();
    g.strokeStyle = 'rgba(70,90,50,0.45)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-L * 0.9, 0);
    g.lineTo(L * 0.9, 0);
    g.stroke();
    g.restore();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  leafTexture = t;
  return t;
}
const leafMats = new Map();
function leafMat(color) {
  const k = rgb(color);
  if (leafMats.has(k)) return leafMats.get(k);
  const m = new THREE.MeshStandardMaterial({ color: k, map: leafTex(), alphaTest: 0.5, side: THREE.DoubleSide, vertexColors: true, roughness: 0.8 });
  const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex(), alphaTest: 0.5 });
  const res = { m, dm };
  leafMats.set(k, res);
  return res;
}
const vcMats = new Map();
function vcMat(color, rough = 0.95) {
  const k = rgb(color) + '|' + rough;
  if (!vcMats.has(k)) vcMats.set(k, new THREE.MeshStandardMaterial({ color: rgb(color), vertexColors: true, roughness: rough }));
  return vcMats.get(k);
}
const paint = (geo, f) => {
  const pos = geo.attributes.position, n = pos.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = f(pos.getX(i), pos.getY(i), pos.getZ(i), i);
    col[i * 3] = v[0];
    col[i * 3 + 1] = v[1];
    col[i * 3 + 2] = v[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
};
const plantGeoCache = new Map();
/// kind: 'tree' (listopadno), 'conifer' (crnogorica), 'column' (čempres), 'bush' (grm)
function plantParts(kind, seed) {
  const key = kind + ':' + seed;
  if (plantGeoCache.has(key)) return plantGeoCache.get(key);
  const r = rnd(seed * 7919 + 17);
  const woods = [], cards = [], cores = [];
  const up = new THREE.Vector3(0, 1, 0);
  const limb = (a, b2, r0, r1) => {
    const d = b2.clone().sub(a);
    const geo = new THREE.CylinderGeometry(r1, r0, d.length(), 7, 1);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.clone().normalize()));
    geo.translate((a.x + b2.x) / 2, (a.y + b2.y) / 2, (a.z + b2.z) / 2);
    woods.push(geo);
  };
  const clumps = [];
  if (kind === 'tree') {
    const th = 0.32 + r() * 0.08;
    limb(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, th + 0.2, 0), 0.042, 0.022);
    const nb = 4 + Math.floor(r() * 3);
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * Math.PI * 2 + r() * 0.7;
      const y0 = th * (0.75 + r() * 0.3), len = 0.2 + r() * 0.12, tilt = 0.55 + r() * 0.4;
      const s0 = new THREE.Vector3(0, y0, 0);
      const e = s0.clone().add(new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt)).multiplyScalar(len));
      limb(s0, e, 0.018, 0.008);
      clumps.push([e.x * 1.15, e.y + 0.1 + r() * 0.06, e.z * 1.15, 0.2 + r() * 0.07]);
    }
    clumps.push([0, 0.76 + r() * 0.04, 0, 0.23 + r() * 0.04]);
    clumps.push([(r() - 0.5) * 0.1, 0.56, (r() - 0.5) * 0.1, 0.27]);
  } else if (kind === 'column') {
    limb(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.2, 0), 0.03, 0.02);
    for (let y = 0.15; y < 0.95; y += 0.09) clumps.push([(r() - 0.5) * 0.04, y, (r() - 0.5) * 0.04, 0.13 * Math.sin(Math.PI * Math.min(1, (y + 0.05) / 1.02)) + 0.03]);
  } else if (kind === 'bush') {
    const n = 5 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, d = r() * 0.22;
      clumps.push([Math.cos(a) * d, 0.3 + r() * 0.25, Math.sin(a) * d, 0.24 + r() * 0.08]);
    }
  }
  if (kind === 'conifer') {
    limb(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.98, 0), 0.035, 0.008);
    const tiers = 7;
    for (let i = 0; i < tiers; i++) {
      const t = i / (tiers - 1);
      const y = 0.16 + t * 0.7, rad = 0.34 * (1 - t) + 0.05, h = 0.26 - t * 0.08;
      const geo = new THREE.ConeGeometry(rad, h, 14, 2, true);
      const pos = geo.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        if (pos.getY(k) < h / 2 - 1e-4) {
          const f = 1 + (r() - 0.5) * 0.35;
          pos.setX(k, pos.getX(k) * f);
          pos.setZ(k, pos.getZ(k) * f);
          pos.setY(k, pos.getY(k) - r() * 0.04);
        }
      }
      geo.computeVertexNormals();
      geo.rotateY(r() * Math.PI);
      geo.translate(0, y + h / 2, 0);
      paint(geo, (x, yy) => { const v = 0.55 + 0.45 * yy + (r() - 0.5) * 0.12; return [v, v, v]; });
      cores.push(geo);
    }
  }
  for (const [cx, cy, cz, R] of clumps) {
    const core = new THREE.IcosahedronGeometry(R * 0.78, 1);
    const pos = core.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const f = 1 + (r() - 0.5) * 0.25;
      pos.setXYZ(k, pos.getX(k) * f, pos.getY(k) * f, pos.getZ(k) * f);
    }
    core.computeVertexNormals();
    core.translate(cx, cy, cz);
    paint(core, () => [0.42, 0.45, 0.4]);
    cores.push(core);
    const n = Math.round(30 * (R / 0.2) ** 2) + 8;
    for (let i = 0; i < n; i++) {
      const u = r() * 2 - 1, th = r() * Math.PI * 2, rr = R * (0.65 + 0.4 * Math.cbrt(r()));
      const s2 = Math.sqrt(1 - u * u);
      const px = cx + Math.cos(th) * s2 * rr, py = cy + u * rr * 0.9, pz = cz + Math.sin(th) * s2 * rr;
      const sz = R * (0.75 + r() * 0.5);
      const q = new THREE.PlaneGeometry(sz, sz);
      q.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * Math.PI, r() * Math.PI, r() * Math.PI)));
      q.translate(px, py, pz);
      const light = clamp(0.62 + 0.4 * ((py - 0.25) / 0.75) + (u > 0 ? 0.08 : -0.06) + (r() - 0.5) * 0.14, 0.4, 1);
      paint(q, () => [light * (0.95 + r() * 0.05), light, light * (0.9 + r() * 0.08)]);
      cards.push(q);
    }
  }
  const res = {
    wood: woods.length ? mergeGeometries(woods) : null,
    leaves: cards.length ? mergeGeometries(cards) : null,
    core: cores.length ? mergeGeometries(cores) : null,
  };
  for (const g of Object.values(res)) if (g) g.userData.shared = true;
  plantGeoCache.set(key, res);
  return res;
}
/// Instancirane biljke (grmlje, tuje…) s pravim lišćem: list = [{ x, y, z, w, h, rot, seed, color }].
function plantInstances(parent, kind, list) {
  const bySeed = new Map();
  for (const t of list) {
    const sd = t.seed % 3;
    if (!bySeed.has(sd)) bySeed.set(sd, []);
    bySeed.get(sd).push(t);
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color();
  for (const [sd, L] of bySeed) {
    const p = plantParts(kind, sd + 11);
    const meshes = [];
    if (p.wood) meshes.push(['w', new THREE.InstancedMesh(p.wood, mat(0x5b4634, { roughness: 1 }), L.length)]);
    if (p.core) meshes.push(['c', new THREE.InstancedMesh(p.core, vcMat(0xffffff), L.length)]);
    if (p.leaves) {
      const lm = leafMat(0xffffff);
      const lf = new THREE.InstancedMesh(p.leaves, lm.m, L.length);
      lf.customDepthMaterial = lm.dm;
      lf.userData.noAO = true;
      meshes.push(['l', lf]);
    }
    L.forEach((t, i) => {
      q.setFromEuler(new THREE.Euler(0, t.rot || 0, 0));
      m4.compose(pos.set(t.x, t.y || 0, t.z), q, sc.set(t.w, t.h, t.w));
      col.set(t.color);
      for (const [k, m] of meshes) {
        m.setMatrixAt(i, m4);
        if (k !== 'w') m.setColorAt(i, col);
      }
    });
    for (const [, m] of meshes) {
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
    }
  }
}
/// Biljka kao skupina mreža (za katalog): boja lišća = color.
function plantMeshes(kind, seed, color, sx, sy, sz) {
  const p = plantParts(kind, seed);
  const out = [];
  if (p.wood) out.push(new THREE.Mesh(p.wood, mat(0x5b4634, { roughness: 1 })));
  if (p.core) out.push(new THREE.Mesh(p.core, vcMat(kind === 'conifer' ? color : darker(color, 0.1))));
  if (p.leaves) {
    const lm = leafMat(lighter(color, 0.12));
    const m = new THREE.Mesh(p.leaves, lm.m);
    m.customDepthMaterial = lm.dm;
    m.userData.noAO = true;
    out.push(m);
  }
  for (const m of out) {
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    m.receiveShadow = true;
  }
  return out;
}

const UPHOLSTERED = new Set(['sofa', 'sofa_corner', 'lounger', 'pouf', 'bed', 'bunk']);
const WOOD_SHAPES = new Set(['table', 'table_round', 'chair', 'bench', 'shelf', 'dresser', 'tv_stand', 'wardrobe', 'bed', 'bunk', 'crib', 'stool', 'vitrine', 'tall', 'box', 'wall_shelf', 'coat_rack', 'screen']);
function isWoodColor(c) {
  const hsl = {};
  new THREE.Color(rgb(c)).getHSL(hsl);
  return hsl.h > 0.03 && hsl.h < 0.15 && hsl.s > 0.18 && hsl.l > 0.15 && hsl.l < 0.8;
}

// Kvadri s blago zaobljenim bridovima: rubovi hvataju svjetlo pa namještaj izgleda kao pravi, a ne kao kocka.
// Geometrije se dijele (ista mjera = ista geometrija); tanke ploče i staklo ostaju oštri.
const boxGeoCache = new Map();
function boxGeo(w, h, d, opts) {
  const mn = Math.min(w, h, d);
  if (mn < 0.012 || (opts && opts.glass) || Math.max(w, h, d) > 12) return new THREE.BoxGeometry(w, h, d);
  const r = Math.min(0.018, mn * 0.22);
  const key = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
  let g = boxGeoCache.get(key);
  if (!g) {
    if (boxGeoCache.size > 6000) boxGeoCache.clear();
    g = new RoundedBoxGeometry(w, h, d, 2, r);
    g.userData.shared = true;
    boxGeoCache.set(key, g);
  }
  return g;
}

function buildItem(it, g, loader) {
  // drveni namještaj: tijelo u boji drva dobije finu teksturu godova (umjesto glatke plastike)
  const woodBody = WOOD_SHAPES.has(it.shape) && isWoodColor(it.color);
  const woody = (c, opts) => (woodBody && c === it.color && (!opts || (!opts.tex && !opts.glass && !opts.metalness && !opts.emissive)) ? { ...(opts || {}), tex: 'grain', roughness: opts?.roughness ?? 0.6 } : opts);
  const W = it.w, D = it.d, H = it.h;
  const color = it.color;
  let tgt = g;
  const b = (w, h, d, x, y, z, c = color, opts) => {
    const m = new THREE.Mesh(boxGeo(Math.max(w, 0.002), Math.max(h, 0.002), Math.max(d, 0.002), opts), mat(c, woody(c, opts)));
    m.position.set(x, y, z);
    m.castShadow = h > 0.03;
    m.receiveShadow = true;
    tgt.add(m);
    return m;
  };
  const cyl = (rt, rbot, h, x, y, z, c, seg = 24, opts) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rbot, h, seg), mat(c, woody(c, opts)));
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    tgt.add(m);
    return m;
  };
  const sphere = (r, x, y, z, c, sy = 1, opts = { roughness: 1 }) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 22, 16), mat(c, opts));
    m.position.set(x, y, z);
    m.scale.y = sy;
    m.castShadow = true;
    tgt.add(m);
    return m;
  };
  const metal = { metalness: 0.6, roughness: 0.35 };

  // pomični dijelovi (vrata ormara, ladice, svjetla) – engine ih otvara/pali na klik ili E
  const ud = g.userData || (g.userData = {});
  const parts = [];
  const interactive = (noun, def = 0, light = false) => { ud.parts = parts; ud.inter = { noun, def, light }; };
  const part = (o, prop, delta) => parts.push({ o, prop, delta });
  const inside = lighter(color, 0.18);
  const inGroup = (grp, f) => { const prev = tgt; tgt = grp; f(); tgt = prev; };
  // krilo s šarkom na x=hx (lokalno), otvara se prema +z; dir=+1 krilo ide u +x od šarke
  const hinged = (w, h, x, y, z, dir, c = color, opts, handleY = null, open = 1.75) => {
    const pv = new THREE.Group();
    pv.position.set(x, y, z);
    tgt.add(pv);
    inGroup(pv, () => {
      b(w, h, 0.02, (dir * w) / 2, h / 2, 0.01, c, opts);
      if (handleY !== null) b(0.015, 0.22, 0.025, dir * (w - 0.05), handleY, 0.032, 0x9a9a9a, metal);
    });
    part(pv, 'ry', -dir * open);
    return pv;
  };
  // ograda stubišta: stupići na točkama (gornja ploha gazišta) i rukohvat 90 cm iznad
  const railing = (pts, c = 0x3a3a3a, everyN = 1) => {
    const top = pts.map((p) => new THREE.Vector3(p.x, p.y + 0.9, p.z));
    pts.forEach((p, i) => {
      if (i % everyN && i !== pts.length - 1) return;
      cyl(0.012, 0.012, 0.9, p.x, p.y + 0.45, p.z, c, 6, { metalness: 0.6, roughness: 0.35 });
    });
    for (let i = 1; i < top.length; i++) {
      const a = top[i - 1], b2 = top[i];
      const len = a.distanceTo(b2);
      if (len < 0.01) continue;
      const rr = cyl(0.022, 0.022, len, (a.x + b2.x) / 2, (a.y + b2.y) / 2, (a.z + b2.z) / 2, 0x6b4a33, 8, { roughness: 0.5 });
      rr.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b2.clone().sub(a).normalize());
    }
  };
  // mekani (zaobljeni) kvadar: jastuci, presvlake, madraci – rubovi zaobljeni polumjerom r
  const soft = (w, h, d, x, y, z, c = color, r = 0.035, opts = { roughness: 1 }) => {
    if (UPHOLSTERED.has(it.shape) && !opts.tex && !opts.metalness && !opts.glass) opts = { ...opts, tex: 'weave' };
    r = Math.min(r, w / 2 - 0.002, h / 2 - 0.002, d / 2 - 0.002);
    if (r < 0.004) return b(w, h, d, x, y, z, c, opts);
    const iw = w - 2 * r, ih = h - 2 * r;
    const sh = new THREE.Shape();
    sh.moveTo(-iw / 2, -ih / 2);
    sh.lineTo(iw / 2, -ih / 2);
    sh.lineTo(iw / 2, ih / 2);
    sh.lineTo(-iw / 2, ih / 2);
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.001, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 3, curveSegments: 4 });
    geo.translate(0, 0, -(d - 2 * r) / 2);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat(c, opts));
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    tgt.add(m);
    return m;
  };
  // šuplji korpus (stranice, strop, dno, leđa) – da se pri otvaranju vidi unutrašnjost
  const carcass = (w, h, d, c = color, inC = inside) => {
    const t = 0.02;
    for (const sx of [-1, 1]) b(t, h, d, sx * (w / 2 - t / 2), h / 2, 0, c);
    b(w, t, d, 0, h - t / 2, 0, c);
    b(w, 0.06, d, 0, 0.03, 0, c);
    b(w - 2 * t, h - 0.08, 0.01, 0, h / 2, -d / 2 + 0.005, inC);
  };
  // ormar s vratima u mreži cols × rows (splits: visine prijeloma redova)
  const cabinet = (w, h, d, cols, splits = [], opts) => {
    const dd = d - 0.02;
    const grp = new THREE.Group();
    grp.position.z = -0.01;
    tgt.add(grp);
    inGroup(grp, () => {
      carcass(w, h, dd);
      for (const y of splits) b(w - 0.04, 0.02, dd - 0.02, 0, y, 0.01, inside);
      if (h > 1.2) b(w - 0.04, 0.02, dd - 0.04, 0, h * 0.78, 0.01, inside);
    });
    const ys = [0, ...splits, h];
    const dw = w / cols;
    for (let r = 0; r + 1 < ys.length; r++) {
      const y0 = ys[r] + 0.003, hh = ys[r + 1] - ys[r] - 0.006;
      for (let i = 0; i < cols; i++) {
        const left = cols === 1 || i % 2 === 0;
        const hx = left ? -w / 2 + i * dw + 0.002 : -w / 2 + (i + 1) * dw - 0.002;
        const hy = r === 0 && ys.length > 2 ? hh - 0.2 : Math.min(hh / 2, 1.05 - y0);
        hinged(dw - 0.004, hh, hx, y0, d / 2 - 0.02, left ? 1 : -1, color, opts, Math.max(0.15, hy));
      }
    }
  };

  // noge prema izvedbi i stilu
  const legType = it.legs || 'wood';
  const legColor = legType === 'metal' ? 0x2a2a2a
    : legType === 'chrome' ? 0xcfd2d4
    : ({ klasicni: 0x5a3e2b, rustikalni: 0x7a5236, retro: 0x8a5a3a, industrijski: 0x6b4a33 })[it.style] || 0xc9a77c;
  const legOpts = legType === 'metal' || legType === 'chrome' ? { metalness: 0.7, roughness: 0.3 } : { roughness: 0.6 };
  const legs = (w, d, h, inset = 0.05, t = 0.045, c = null) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x = sx * (w / 2 - inset), z = sz * (d / 2 - inset);
      if (c !== null) { b(t, h, t, x, h / 2, z, c); continue; }
      if (legType === 'metal' || legType === 'chrome') b(Math.min(t, 0.03), h, Math.min(t, 0.03), x, h / 2, z, legColor, legOpts);
      else cyl(t * 0.6, t * 0.38, h, x, h / 2, z, legColor, 10, legOpts);
    }
  };
  // podigni tijelo objekta na noge (ili na uvučeno postolje)
  const lift = (h, w, d) => {
    if (legType === 'plinth') {
      const ph = h > 0.25 ? h : Math.min(h, 0.06);
      b(w - 0.08, ph, d - 0.08, 0, ph / 2, 0, h > 0.25 ? color : 0x2a2a2a);
      const sub = new THREE.Group(); sub.position.y = ph; g.add(sub); tgt = sub;
      return ph;
    }
    legs(w, d, h, 0.07, 0.045);
    const sub = new THREE.Group(); sub.position.y = h; g.add(sub); tgt = sub;
    return h;
  };

  if (it.modelUrl && loader) {
    loadModel(loader, it.modelUrl, g, W, D, H, color);
    return;
  }

  switch (it.shape) {
    case 'bed':
    case 'bunk': {
      if (it.shape === 'bed' && it.legs) lift(0.12, W - 0.1, D - 0.1);
      const levels = it.shape === 'bunk' ? [0, 1.1] : [0];
      for (const y0 of levels) {
        // okvir kreveta, madrac, pokrivač s prebačenim rubom, jastuci
        soft(W, 0.28, D, 0, y0 + 0.14, 0, color, 0.03, { roughness: 0.8 });
        soft(W - 0.06, 0.22, D - 0.12, 0, y0 + 0.39, 0.04, 0xf4f1ea, 0.06);
        const duvet = lighter(color, 0.55);
        soft(W - 0.02, 0.08, D * 0.62, 0, y0 + 0.5, D * 0.18, duvet, 0.04);
        soft(W - 0.01, 0.03, D * 0.18, 0, y0 + 0.535, -D * 0.1, lighter(duvet, 0.35), 0.015); // preklopljeni rub
        for (const sx of [-1, 1]) soft(0.04, 0.32, D * 0.62, sx * (W / 2 - 0.005), y0 + 0.4, D * 0.18, duvet, 0.02); // pokrivač pada preko ruba
        const pw = Math.min(0.62, W * 0.42);
        for (const sx of W > 1.2 ? [-1, 1] : [0]) {
          const pil = soft(pw, 0.14, 0.4, sx * W * 0.23, y0 + 0.57, -D / 2 + 0.33, 0xffffff, 0.06);
          pil.rotation.x = -0.25;
        }
        if (W > 1.2) soft(W * 0.3, 0.12, 0.12, 0, y0 + 0.6, -D / 2 + 0.5, lighter(color, 0.2), 0.05); // ukrasni jastuk
      }
      const hb = it.shape === 'bunk' ? H : Math.min(H, 1.1);
      if (it.shape === 'bunk') b(W, hb, 0.08, 0, hb / 2, -D / 2 + 0.04);
      else {
        // tapecirano uzglavlje s kopčama
        soft(W + 0.04, hb, 0.1, 0, hb / 2, -D / 2 + 0.05, darker(color, 0.05), 0.04);
        for (let x = -W / 2 + 0.25; x < W / 2 - 0.15; x += 0.3) for (const yy of [hb * 0.62, hb * 0.82]) cyl(0.012, 0.012, 0.01, x, yy, -D / 2 + 0.103, darker(color, 0.3), 8).rotation.x = Math.PI / 2;
      }
      if (it.shape === 'bunk') for (const sx of [-1, 1]) b(0.06, H, 0.06, sx * (W / 2 - 0.03), H / 2, D / 2 - 0.03);
      break;
    }
    case 'sofa': {
      const lh = lift(it.legs ? 0.1 : 0.0001, W - 0.1, D - 0.15);
      const Hs = H - lh;
      const sh = 0.2;
      soft(W, sh, D, 0, sh / 2, 0, darker(color, 0.12), 0.03);
      const arm = Math.min(0.18, W * 0.2);
      const seatW = W - arm * 2;
      const n = Math.max(1, Math.round(seatW / 0.7));
      const cw = seatW / n;
      // leđa (okvir), sjedeći i naslonski jastuci
      soft(W, Hs - sh, 0.16, 0, sh + (Hs - sh) / 2, -D / 2 + 0.08, color, 0.05);
      for (let i = 0; i < n; i++) {
        const x = -seatW / 2 + cw * (i + 0.5);
        soft(cw - 0.012, 0.17, D - 0.3, x, sh + 0.085, 0.12, lighter(color, 0.08), 0.05);
        const back = soft(cw - 0.02, Math.min(0.45, Hs - sh - 0.15), 0.17, x, sh + 0.17 + Math.min(0.45, Hs - sh - 0.15) / 2, -D / 2 + 0.24, lighter(color, 0.04), 0.07);
        back.rotation.x = -0.12;
      }
      for (const sx of [-1, 1]) soft(arm, Math.min(0.62, Hs - 0.18), D, sx * (W / 2 - arm / 2), Math.min(0.62, Hs - 0.18) / 2, 0, color, 0.06);
      // ukrasni jastuci uz naslone za ruke
      if (seatW > 1.0) {
        for (const sx of [-1, 1]) {
          const pc = soft(0.4, 0.4, 0.12, sx * (seatW / 2 - 0.25), sh + 0.38, -D / 2 + 0.38, lighter(color, 0.35), 0.06);
          pc.rotation.set(-0.3, sx * 0.25, sx * 0.1);
        }
      }
      break;
    }
    case 'sofa_corner': {
      const n0 = g.children.length;
      const lh = lift(it.legs ? 0.1 : 0.0001, W - 0.1, D - 0.1);
      const sd = Math.min(0.95, D), cw = Math.min(0.95, W), sh = 0.22;
      // L-oblik: noga u praznom kutu premješta se u unutarnji kut
      for (const o of g.children.slice(n0)) {
        if (o.isMesh && o.position.x < -W / 2 + 0.35 && o.position.z > D / 2 - 0.35) o.position.set(W / 2 - cw + 0.05, o.position.y, -D / 2 + sd - 0.05);
      }
      soft(W, sh, sd, 0, sh / 2, -D / 2 + sd / 2, darker(color, 0.12), 0.03);
      soft(cw, sh, D - sd, W / 2 - cw / 2, sh / 2, -D / 2 + sd + (D - sd) / 2, darker(color, 0.12), 0.03);
      const nS = Math.max(1, Math.round((W - 0.4) / 0.7)), sw = (W - 0.4) / nS;
      for (let i = 0; i < nS; i++) soft(sw - 0.012, 0.17, sd - 0.24, -W / 2 + 0.18 + sw * (i + 0.5), sh + 0.085, -D / 2 + 0.22 + (sd - 0.24) / 2, lighter(color, 0.08), 0.05);
      soft(cw - 0.24, 0.17, D - sd - 0.01, W / 2 - 0.22 - (cw - 0.24) / 2, sh + 0.085, -D / 2 + sd + (D - sd) / 2, lighter(color, 0.08), 0.05);
      soft(W, H - lh - sh, 0.22, 0, sh + (H - lh - sh) / 2, -D / 2 + 0.11, color, 0.05);
      soft(0.22, H - lh - sh, D, W / 2 - 0.11, sh + (H - lh - sh) / 2, 0, color, 0.05);
      soft(0.18, 0.5, sd, -W / 2 + 0.09, 0.25, -D / 2 + sd / 2, color, 0.06);
      for (const [x, z, ry] of [[-W / 2 + 0.45, -D / 2 + 0.36, 0.2], [W / 2 - 0.4, -D / 2 + 0.36, -0.6]]) {
        const pc = soft(0.42, 0.42, 0.12, x, sh + 0.4, z, lighter(color, 0.35), 0.06);
        pc.rotation.set(-0.3, ry, 0);
      }
      break;
    }
    case 'table':
    case 'island': {
      if (it.shape === 'island') {
        b(W, H - 0.04, D - 0.3, 0, (H - 0.04) / 2, -0.15);
        b(W, 0.04, D, 0, H - 0.02, 0, 0x3f4244, { roughness: 0.35 });
      } else if (legType === 'plinth') {
        b(W, 0.04, D, 0, H - 0.02, 0);
        b(Math.max(0.12, W * 0.18), H - 0.04, Math.max(0.12, D * 0.5), 0, (H - 0.04) / 2, 0, legColor === 0xc9a77c ? darker(color, 0.15) : legColor);
      } else {
        soft(W, 0.04, D, 0, H - 0.02, 0, color, 0.012, { roughness: 0.55 });
        // okvir ispod ploče (cargi)
        for (const sz of [-1, 1]) b(W - 0.2, 0.08, 0.025, 0, H - 0.08, sz * (D / 2 - 0.08), darker(color, 0.08));
        for (const sx of [-1, 1]) b(0.025, 0.08, D - 0.2, sx * (W / 2 - 0.08), H - 0.08, 0, darker(color, 0.08));
        legs(W, D, H - 0.04, 0.07, 0.05);
      }
      break;
    }
    case 'table_round': {
      cyl(W / 2, W / 2, 0.04, 0, H - 0.02, 0, color, 40);
      cyl(0.05, 0.05, H - 0.04, 0, (H - 0.04) / 2, 0, darker(color, 0.3), 12);
      cyl(0.28, 0.3, 0.03, 0, 0.015, 0, darker(color, 0.3), 24);
      break;
    }
    case 'chair': {
      const seat = Math.min(0.46, H * 0.5);
      soft(W, 0.05, D, 0, seat, 0, color, 0.015, { roughness: 0.7 });
      soft(W - 0.05, 0.03, D - 0.06, 0, seat + 0.035, 0.01, lighter(color, 0.12), 0.012); // jastučić sjedala
      if (legType === 'plinth') b(0.05, seat - 0.025, 0.05, 0, (seat - 0.025) / 2, 0, 0x555555, metal);
      else legs(W, D, seat - 0.025, 0.03, 0.035);
      // naslon: dvije stražnje letve i zaobljena ploča, lagano nagnut
      const bh = H - seat;
      for (const sx of [-1, 1]) {
        const st = b(0.03, bh, 0.03, sx * (W / 2 - 0.03), seat + bh / 2, -D / 2 + 0.03);
        st.rotation.x = -0.08;
      }
      const bp = soft(W - 0.02, bh * 0.45, 0.03, 0, seat + bh * 0.72, -D / 2 + 0.01, color, 0.012, { roughness: 0.7 });
      bp.rotation.x = -0.1;
      break;
    }
    case 'stool': {
      cyl(W / 2, W / 2, 0.05, 0, H - 0.025, 0, color, 24);
      cyl(0.025, 0.025, H - 0.05, 0, (H - 0.05) / 2, 0, 0x777777, 10, metal);
      cyl(W * 0.4, W * 0.42, 0.02, 0, 0.01, 0, 0x555555, 24, metal);
      break;
    }
    case 'wardrobe': {
      cabinet(W, H, D, Math.max(2, Math.round(W / 0.5)));
      b(W - 0.02, 0.07, 0.015, 0, 0.035, D / 2 - 0.004, darker(color, 0.3), { roughness: 0.7 });
      b(W + 0.02, 0.025, D + 0.015, 0, H + 0.0125, 0.004, lighter(color, 0.04));
      // šipka i nešto odjeće
      const rod = cyl(0.012, 0.012, W - 0.06, 0, H * 0.74, -0.02, 0x9a9a9a, 8, metal);
      rod.rotation.z = Math.PI / 2;
      const r = rnd(Math.round(W * 100));
      const cl = [0x40505e, 0xb9a88f, 0x7d3b3b, 0xd8d4cc, 0x2f2f33, 0x6f7f68];
      for (let x = -W / 2 + 0.12; x < W / 2 - 0.1; x += 0.09 + r() * 0.05) b(0.03, 0.75 + r() * 0.25, Math.min(0.42, D - 0.16), x, H * 0.74 - 0.45 - r() * 0.1, -0.02, cl[Math.floor(r() * cl.length)], { roughness: 1 });
      interactive('ormar');
      break;
    }
    case 'dresser':
    case 'tv_stand':
    case 'box': {
      const lh = it.legs && H > 0.3 ? lift(Math.min(0.14, H * 0.2), W, D) : 0;
      const Hb = H - lh;
      if (it.shape === 'dresser') {
        b(W, Hb, D - 0.02, 0, Hb / 2, -0.01);
        const rows = Math.max(1, Math.round(Hb / 0.22));
        const rh = Hb / rows;
        for (let i = 0; i < rows; i++) {
          const dr = new THREE.Group();
          tgt.add(dr);
          const yc = (i + 0.5) * rh;
          inGroup(dr, () => {
            b(W - 0.012, rh - 0.008, 0.02, 0, yc, D / 2 - 0.01);
            b(Math.min(0.2, W * 0.3), 0.015, 0.02, 0, yc, D / 2 + 0.01, 0x9a9a9a, metal);
            b(W - 0.06, Math.max(0.04, rh - 0.06), D * 0.62, 0, yc, D / 2 - 0.02 - D * 0.31, inside);
          });
          part(dr, 'pz', D * (0.5 - 0.08 * (rows - 1 - i) / Math.max(1, rows - 1)));
        }
        interactive('ladice');
      } else {
        b(W, Hb, D, 0, Hb / 2, 0);
      }
      if (it.shape === 'tv_stand') {
        const n = Math.max(2, Math.round(W / 0.5));
        for (let i = 1; i < n; i++) b(0.006, Hb - 0.04, 0.006, -W / 2 + (i * W) / n, Hb / 2, D / 2 + 0.003, darker(color, 0.35));
        b(W * 0.3, Hb * 0.5, 0.01, 0, Hb / 2, D / 2 + 0.004, 0x222222, { roughness: 0.4 });
      }
      break;
    }
    case 'pouf': {
      if (Math.abs(W - D) < 0.05) {
        // okrugli pouf: zaobljeni rubovi, porub i gumbi
        const R = W / 2, e = Math.min(0.06, H * 0.2);
        const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(R - e * 0.6, 0)];
        for (let i = 0; i <= 6; i++) { const a = -Math.PI / 2 + (i / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(R - e + Math.cos(a) * e, e + Math.sin(a) * e)); }
        for (let i = 0; i <= 6; i++) { const a = (i / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(R - e + Math.cos(a) * e, H - e + Math.sin(a) * e * 0.8)); }
        pts.push(new THREE.Vector2(R * 0.3, H + 0.008), new THREE.Vector2(0, H));
        const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 40), mat(color, { tex: 'carpet', roughness: 1 }));
        m.castShadow = m.receiveShadow = true;
        tgt.add(m);
        for (const y of [e * 0.35, H - e * 0.2]) {
          const t = new THREE.Mesh(new THREE.TorusGeometry(R - e * 0.15, 0.007, 6, 48), mat(darker(color, 0.15)));
          t.rotation.x = Math.PI / 2;
          t.position.y = y;
          tgt.add(t);
        }
        for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; sphere(0.012, Math.cos(a) * R * 0.45, H + 0.002, Math.sin(a) * R * 0.45, darker(color, 0.2), 0.6); }
        sphere(0.014, 0, H + 0.006, 0, darker(color, 0.2), 0.6);
      } else {
        soft(W, H, D, 0, H / 2, 0, color, Math.min(0.06, H * 0.25), { tex: 'carpet', roughness: 1 });
        for (let i = 1; i < 3; i++) for (let j = 1; j < 3; j++) sphere(0.012, -W / 2 + (i * W) / 3, H + 0.003, -D / 2 + (j * D) / 3, darker(color, 0.2), 0.6);
      }
      break;
    }
    case 'bench': {
      const lh = lift(H - 0.08, W - 0.04, D - 0.04);
      b(W, 0.06, D, 0, 0.03, 0);
      if (it.style) b(W - 0.04, 0.05, D - 0.04, 0, 0.085, 0, lighter(color, 0.08), { roughness: 1 });
      break;
    }
    case 'vitrine': {
      b(W, H, 0.02, 0, H / 2, -D / 2 + 0.01);
      for (const sx of [-1, 1]) b(0.03, H, D, sx * (W / 2 - 0.015), H / 2, 0);
      b(W, 0.04, D, 0, 0.02, 0);
      b(W, 0.04, D, 0, H - 0.02, 0);
      const n = Math.max(2, Math.round(H / 0.4));
      for (let i = 1; i < n; i++) b(W - 0.06, 0.012, D - 0.04, 0, (i * H) / n, 0, 0, { glass: true });
      for (const dir of [1, -1]) {
        const pv = new THREE.Group();
        pv.position.set(-dir * (W / 2 - 0.03), 0.04, D / 2 - 0.01);
        tgt.add(pv);
        inGroup(pv, () => {
          b((W - 0.06) / 2 - 0.002, H - 0.08, 0.01, (dir * ((W - 0.06) / 2)) / 2, (H - 0.08) / 2, 0, 0, { glass: true });
          b(0.008, 0.18, 0.015, dir * ((W - 0.06) / 2 - 0.03), (H - 0.08) / 2, 0.012, darker(color, 0.3));
        });
        part(pv, 'ry', -dir * 1.6);
      }
      interactive('vitrinu');
      break;
    }
    case 'crib': {
      b(W, 0.04, D, 0, 0.35, 0);
      b(W - 0.04, 0.1, D - 0.04, 0, 0.42, 0, 0xf4f1ea, { roughness: 1 });
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) b(0.04, H, 0.04, sx * (W / 2 - 0.02), H / 2, sz * (D / 2 - 0.02));
      for (const sx of [-1, 1]) b(0.03, 0.03, D, sx * (W / 2 - 0.02), H - 0.015, 0);
      for (const sz of [-1, 1]) b(W, 0.03, 0.03, 0, H - 0.015, sz * (D / 2 - 0.02));
      const bars = Math.round(D / 0.08);
      for (let i = 1; i < bars; i++) for (const sx of [-1, 1]) b(0.015, H - 0.4, 0.015, sx * (W / 2 - 0.02), 0.4 + (H - 0.4) / 2, -D / 2 + (i * D) / bars);
      break;
    }
    case 'dishwasher': {
      b(W, H, D - 0.03, 0, H / 2, -0.015, 0xd9d9d6, { roughness: 0.4 });
      for (const [yy, plates] of [[H * 0.28, true], [H * 0.62, false]]) {
        b(W - 0.06, 0.008, D - 0.12, 0, yy, -0.02, 0x9a9a9a, metal);
        for (const sx of [-1, 1]) b(0.006, 0.1, D - 0.12, sx * (W / 2 - 0.035), yy + 0.05, -0.02, 0x9a9a9a, metal);
        let i = 0;
        for (let x = -W / 2 + 0.07; x < W / 2 - 0.06; x += plates ? 0.035 : 0.08, i++) {
          if (plates) { const pl = cyl(0.11, 0.11, 0.006, x, yy + 0.115, -0.02, 0xf4f4f2, 24, { roughness: 0.2 }); pl.rotation.z = Math.PI / 2; }
          else cyl(0.03, 0.026, 0.11, x, yy + 0.06, i % 2 ? 0.06 : -0.08, 0xdfe7ea, 14, { glass: true });
        }
      }
      const pv = new THREE.Group();
      pv.position.set(0, 0.06, D / 2 - 0.03);
      tgt.add(pv);
      inGroup(pv, () => {
        b(W - 0.006, H - 0.07, 0.03, 0, (H - 0.07) / 2, 0.015, color, { roughness: 0.3 });
        b(W - 0.02, 0.1, 0.01, 0, H - 0.07 - 0.06, 0.032, darker(color, 0.25));
        for (let i = 0; i < 4; i++) cyl(0.008, 0.008, 0.006, -W * 0.3 + i * 0.05, H - 0.13, 0.04, 0xdcdcdc, 12).rotation.x = Math.PI / 2;
        b(0.05, 0.015, 0.003, W * 0.25, H - 0.13, 0.039, 0x7fd6ff, { emissive: 0x7fd6ff, emissiveIntensity: 0.6 });
        b(W * 0.5, 0.02, 0.025, 0, H - 0.07 - 0.15, 0.04, 0x888888, metal);
      });
      part(pv, 'rx', 1.45);
      interactive('perilicu posuđa');
      break;
    }
    case 'tall': {
      cabinet(W, H, D, 1, [H * 0.45]);
      interactive('ormarić');
      break;
    }
    case 'shelf': {
      const t = 0.025;
      for (const sx of [-1, 1]) b(t, H, D, sx * (W / 2 - t / 2), H / 2, 0);
      b(W, H, 0.01, 0, H / 2, -D / 2 + 0.005);
      const n = Math.max(2, Math.round(H / 0.38));
      const r = rnd(Math.floor(W * 1000 + H * 100));
      for (let i = 0; i <= n; i++) b(W - 2 * t, t, D, 0, t / 2 + (i * (H - t)) / n, 0);
      for (let i = 0; i < n; i++) {
        const y0 = t + (i * (H - t)) / n;
        let x = -W / 2 + t + 0.02;
        while (x < W / 2 - t - 0.06) {
          const bw = 0.025 + r() * 0.03, bh = Math.min(0.18 + r() * 0.1, (H - t) / n - 0.04);
          b(bw, bh, D * 0.75, x + bw / 2, y0 + bh / 2, 0.01, [0x8a3b2f, 0x2f5a8a, 0xd9b25a, 0x4e7a4a, 0x555555, 0xe8e2d4][Math.floor(r() * 6)]);
          x += bw + 0.004;
          if (r() < 0.08) x += 0.12;
        }
      }
      break;
    }
    case 'kitchen':
    case 'vanity': {
      const base = Math.min(H, 0.9);
      b(W, base - 0.1, D - 0.03, 0, 0.1 + (base - 0.1) / 2, -0.015);
      b(W - 0.02, 0.1, D - 0.08, 0, 0.05, -0.04, 0x2a2a2a);
      b(W, 0.04, D, 0, base - 0.02, 0, it.shape === 'vanity' ? 0xf4f4f2 : 0x4a4d4f, { roughness: 0.35 });
      const n = Math.max(1, Math.round(W / 0.6));
      for (let i = 1; i < n; i++) b(0.006, base - 0.16, 0.005, -W / 2 + (i * W) / n, 0.1 + (base - 0.14) / 2, D / 2 - 0.028, darker(color, 0.25));
      for (let i = 0; i < n; i++) b(Math.min(0.3, (W / n) * 0.6), 0.015, 0.02, -W / 2 + ((i + 0.5) * W) / n, base - 0.12, D / 2 - 0.015, 0x8a8a8a, metal);
      if (it.shape === 'vanity') {
        const xs = W >= 1.3 ? [-W / 4, W / 4] : [0];
        for (const bx of xs) {
          const basin = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(0.22, (W / xs.length) * 0.3), Math.min(0.18, (W / xs.length) * 0.25), 0.12, 32), mat(0xffffff, { roughness: 0.2 }));
          basin.scale.z = 0.75;
          basin.position.set(bx, base + 0.06, 0.02);
          g.add(basin);
          cyl(0.012, 0.012, 0.2, bx, base + 0.1, -D / 2 + 0.06, 0xcccccc, 10, metal);
        }
        b(Math.min(W, 0.8) - 0.1, 0.7, 0.02, 0, base + 0.75, -D / 2 + 0.01, 0xdde8ea, { roughness: 0.05, metalness: 0.8 });
      } else if (W >= 1.7 && it.legs !== 'plain') {
        b(0.6, 0.012, D * 0.62, -W * 0.18, base + 0.002, 0, 0xb5b7b8, metal);
        cyl(0.012, 0.012, 0.3, -W * 0.18, base + 0.15, -D / 2 + 0.08, 0xcccccc, 10, metal);
        b(0.6, 0.008, 0.52, W * 0.22, base + 0.004, 0, 0x111111, { roughness: 0.2 });
      }
      if (H > 1.5) {
        b(W, 0.72, 0.35, 0, H - 0.36, -D / 2 + 0.175);
        for (let i = 1; i < n; i++) b(0.006, 0.68, 0.005, -W / 2 + (i * W) / n, H - 0.36, -D / 2 + 0.353, darker(color, 0.25));
        b(W, 0.6, 0.01, 0, base + 0.31, -D / 2 + 0.005, 0xe6e2da, { tex: 'tile' });
        if (W >= 1.7 && it.legs !== 'plain') b(0.6, 0.12, 0.35, W * 0.22, H - 0.78, -D / 2 + 0.175, 0x9a9a9a, metal);
      }
      break;
    }
    case 'stove': {
      b(W, H - 0.02, D, 0, (H - 0.02) / 2, 0);
      b(W, 0.02, D, 0, H - 0.01, 0, 0x111111, { roughness: 0.12 });
      for (const [zx, zz, rr] of [[-W * 0.22, -D * 0.2, 0.09], [W * 0.22, -D * 0.2, 0.075], [-W * 0.22, D * 0.18, 0.075], [W * 0.22, D * 0.18, 0.1]]) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(rr - 0.004, rr, 40), mat(0x6a6a6a, { roughness: 0.4 }));
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(zx, H + 0.001, zz);
        tgt.add(ring);
      }
      b(W - 0.02, 0.09, 0.012, 0, H - 0.07, D / 2 + 0.004, 0x2a2b2d, { roughness: 0.3 });
      for (let i = 0; i < 5; i++) {
        const k = cyl(0.016, 0.018, 0.022, -W * 0.36 + (i * W * 0.72) / 4, H - 0.07, D / 2 + 0.018, 0xc8ccd0, 20, metal);
        k.rotation.x = Math.PI / 2;
      }
      b(W - 0.12, 0.01, D - 0.1, 0, H * 0.35, 0, 0x555555, metal);
      b(W - 0.14, H * 0.4, 0.01, 0, H * 0.34, -D / 2 + 0.06, 0x2a2a2a, { roughness: 0.6 });
      b(0.04, 0.03, 0.01, W / 2 - 0.1, H * 0.5, -D / 2 + 0.07, 0xffe6b0, { emissive: 0xffd28a, emissiveIntensity: 0.8 });
      const pv = new THREE.Group();
      pv.position.set(0, H * 0.175, D / 2);
      tgt.add(pv);
      inGroup(pv, () => {
        b(W - 0.04, H * 0.5, 0.025, 0, H * 0.25, 0.012, 0x1a1b1d, { roughness: 0.15, metalness: 0.2 });
        b(W - 0.2, H * 0.28, 0.01, 0, H * 0.24, 0.026, 0x3a3f44, { roughness: 0.05, opacity: 0.6 });
        b(W * 0.7, 0.02, 0.02, 0, H * 0.46, 0.05, 0xb9bdc0, metal);
        for (const sx of [-1, 1]) b(0.02, 0.02, 0.035, sx * W * 0.33, H * 0.46, 0.035, 0xb9bdc0, metal);
      });
      part(pv, 'rx', 1.4);
      b(W - 0.02, 0.05, 0.01, 0, 0.04, D / 2 + 0.002, 0x2a2b2d);
      interactive('pećnicu');
      break;
    }
    case 'fridge': {
      cabinet(W, H, D, 1, [H * 0.62], { roughness: 0.3, metalness: 0.3 });
      // unutrašnjost: bijela obloga, police, namirnice, svjetlo (vidi se kad se otvori)
      const iz = -0.02, idp = D - 0.12;
      b(W - 0.05, H * 0.36, 0.005, 0, H * 0.81, -D / 2 + 0.04, 0xf4f6f7, { emissive: 0xeaf4ff, emissiveIntensity: 0.35 });
      for (let k = 0; k < 3; k++) b(W - 0.06, 0.008, idp, 0, H * (0.68 + k * 0.1), iz, 0xdfe7ea, { glass: true });
      const r = rnd(Math.floor(W * 100 + H * 10));
      const food = [0xd94a3a, 0xf2d24b, 0x4f8a3c, 0xf4f1ea, 0x3a6fb0, 0xe8823a];
      for (let k = 0; k < 3; k++) {
        const y = H * (0.68 + k * 0.1) + 0.006;
        for (let x = -W / 2 + 0.08; x < W / 2 - 0.08; x += 0.07 + r() * 0.05) {
          if (r() < 0.3) continue;
          if (r() < 0.45) cyl(0.03, 0.03, 0.06 + r() * 0.15, x, y + 0.04, iz - r() * 0.1, food[Math.floor(r() * food.length)], 14, { roughness: 0.3 });
          else b(0.05 + r() * 0.06, 0.04 + r() * 0.06, 0.05 + r() * 0.08, x, y + 0.03, iz - r() * 0.12, food[Math.floor(r() * food.length)], { roughness: 0.6 });
        }
      }
      for (let k = 0; k < 3; k++) b(W - 0.08, H * 0.17, idp - 0.04, 0, H * (0.06 + k * 0.19) + H * 0.085, iz, 0xdfe7ea, { glass: true });
      for (const [y0, y1] of [[H * 0.64, H * 0.8], [H * 0.42, H * 0.58]]) b(0.02, y1 - y0, 0.03, W / 2 - 0.05, (y0 + y1) / 2, D / 2 + 0.035, 0xb9bdc0, metal);
      b(0.1, 0.012, 0.002, 0, H * 0.97, D / 2 + 0.021, darker(color, 0.35));
      interactive('hladnjak');
      break;
    }
    case 'washer': {
      b(W, H, D, 0, H / 2, 0, color, { roughness: 0.3 });
      const rr = Math.min(W, H) * 0.3, cy = H * 0.45;
      const drum = cyl(rr * 0.95, rr * 0.95, 0.04, 0, cy, D / 2 - 0.015, 0x6f7477, 32, metal);
      drum.rotation.x = Math.PI / 2;
      const hole = cyl(rr * 0.8, rr * 0.8, 0.01, 0, cy, D / 2 + 0.006, 0x2a2e31, 32, { roughness: 0.4, metalness: 0.6 });
      hole.rotation.x = Math.PI / 2;
      const pv = new THREE.Group();
      pv.position.set(-rr, cy, D / 2);
      tgt.add(pv);
      inGroup(pv, () => {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(rr * 0.9, rr * 0.1, 12, 40), mat(0xd0d4d7, { roughness: 0.25, metalness: 0.8 }));
        ring.position.set(rr, 0, 0.03);
        tgt.add(ring);
        const glass = cyl(rr * 0.82, rr * 0.82, 0.02, rr, 0, 0.03, 0x2f3a42, 32, { roughness: 0.05, metalness: 0.2, opacity: 0.55 });
        glass.rotation.x = Math.PI / 2;
        b(0.05, 0.1, 0.03, rr * 1.9, 0, 0.04, 0xd0d4d7, metal);
      });
      part(pv, 'ry', -1.5);
      interactive('perilicu');
      b(W - 0.04, 0.12, 0.01, 0, H - 0.08, D / 2 + 0.005, lighter(color, 0.04), { roughness: 0.3 });
      b(W * 0.32, 0.09, 0.012, -W / 2 + W * 0.2, H - 0.08, D / 2 + 0.01, darker(color, 0.06), { roughness: 0.35 });
      b(0.1, 0.035, 0.004, W * 0.05, H - 0.08, D / 2 + 0.012, 0x10161b, { roughness: 0.2 });
      b(0.05, 0.012, 0.002, W * 0.05, H - 0.08, D / 2 + 0.015, 0x7fd6ff, { emissive: 0x7fd6ff, emissiveIntensity: 0.7 });
      const kn = cyl(0.03, 0.03, 0.025, W / 2 - 0.09, H - 0.08, D / 2 + 0.02, 0xd0d4d7, 24, metal);
      kn.rotation.x = Math.PI / 2;
      b(W - 0.02, 0.04, 0.01, 0, 0.02, D / 2 + 0.002, darker(color, 0.25));
      break;
    }
    case 'tv': {
      b(W, 0.5, D, 0, 0.25, 0);
      const sw = Math.min(W * 0.8, 1.45), sh = sw * 0.57;
      const scr = b(sw, sh, 0.035, 0, 0.58 + sh / 2, -D / 2 + 0.12, 0x0d0d0d, { roughness: 0.15 });
      scr.material = scr.material.clone();
      scr.material.emissive = new THREE.Color(0x8fb6ff);
      parts.push({ mat: scr.material, emi: 0.55 });
      interactive('TV', 0, true);
      b(0.3, 0.05, 0.2, 0, 0.525, -D / 2 + 0.12, 0x222222);
      break;
    }
    case 'radiator': {
      // pločasti radijator 15 cm od poda, s rebrima i ventilom
      const y0 = 0.15, z = -D / 2 + 0.05;
      b(W, H, 0.05, 0, y0 + H / 2, z, color, { roughness: 0.45 });
      const n = Math.max(4, Math.floor(W / 0.05));
      for (let i = 0; i < n; i++) b(0.012, H - 0.04, 0.012, -W / 2 + (i + 0.5) * (W / n), y0 + H / 2, z + 0.029, lighter(color, 0.05), { roughness: 0.45 });
      b(W - 0.02, 0.025, 0.06, 0, y0 + H - 0.012, z, color, { roughness: 0.45 });
      cyl(0.015, 0.015, 0.08, W / 2 - 0.04, y0 - 0.04, z, 0xd0d2d4, 10, metal);
      cyl(0.022, 0.022, 0.05, W / 2 - 0.04, y0 - 0.1, z, 0xf0f0f0, 12);
      break;
    }
    case 'towel_radiator': {
      const y0 = 0.25, z = -D / 2 + 0.05;
      for (const sx of [-1, 1]) cyl(0.017, 0.017, H, sx * (W / 2 - 0.02), y0 + H / 2, z, color, 10, { roughness: 0.4 });
      const n = Math.max(6, Math.round(H / 0.07));
      for (let i = 0; i < n; i++) {
        if (i % 6 === 5) continue;
        const bar = cyl(0.011, 0.011, W - 0.04, 0, y0 + 0.04 + (i * (H - 0.08)) / (n - 1), z, color, 8, { roughness: 0.4 });
        bar.rotation.z = Math.PI / 2;
      }
      break;
    }
    case 'ac_indoor': {
      // unutarnja jedinica klime visoko na zidu (gornji rub 2,35 m): zaobljeno kućište, rešetka gore, lamela dolje
      const yt = Math.min(2.35, (it.ceil ?? 2.57) - 0.15), z = 0;
      const body = new THREE.Mesh(new RoundedBoxGeometry(W, H, D, 3, Math.min(0.05, D * 0.35)), mat(color, { roughness: 0.3 }));
      body.position.set(0, yt - H / 2, z);
      body.castShadow = true;
      tgt.add(body);
      // prednja ploča i razdjelna linija
      b(W - 0.03, H * 0.62, 0.004, 0, yt - H * 0.36, z + D / 2 + 0.001, lighter(color, 0.05), { roughness: 0.2 });
      b(W - 0.04, 0.003, 0.004, 0, yt - H * 0.68, z + D / 2 + 0.003, darker(color, 0.25));
      // usisna rešetka na vrhu
      for (let x = -W / 2 + 0.05; x < W / 2 - 0.04; x += 0.025) b(0.008, 0.004, D * 0.6, x, yt + 0.001, z, darker(color, 0.35));
      // ispuhna lamela (blago otvorena)
      const fl = b(W * 0.86, 0.012, 0.06, 0, yt - H + 0.03, z + D / 2 - 0.02, lighter(color, 0.02), { roughness: 0.3 });
      fl.rotation.x = -0.35;
      b(W * 0.86, 0.03, D * 0.5, 0, yt - H + 0.04, z + 0.02, darker(color, 0.55));
      // zaslon s temperaturom
      b(0.07, 0.022, 0.003, W / 2 - 0.1, yt - H * 0.45, z + D / 2 + 0.004, 0x10161b, { roughness: 0.2 });
      b(0.04, 0.01, 0.002, W / 2 - 0.1, yt - H * 0.45, z + D / 2 + 0.006, 0x7fd6ff, { emissive: 0x7fd6ff, emissiveIntensity: 0.8 });
      break;
    }
    case 'ac_outdoor':
    case 'heat_pump': {
      b(W, H - 0.06, D, 0, 0.06 + (H - 0.06) / 2, 0, color, { roughness: 0.6 });
      for (const sx of [-1, 1]) b(0.06, 0.06, D + 0.04, sx * (W / 2 - 0.08), 0.03, 0, 0x555555);
      const fans = it.shape === 'heat_pump' && H > 1.1 ? 2 : 1;
      for (let i = 0; i < fans; i++) {
        const fy = 0.06 + (H - 0.06) * (fans === 1 ? 0.5 : 0.28 + i * 0.44);
        const r = Math.min(W * 0.3, (H - 0.06) / (fans * 2.3));
        const g2 = cyl(r, r, 0.02, -W * 0.12, fy, D / 2 + 0.005, 0x2e3236, 28);
        g2.rotation.x = Math.PI / 2;
        for (let k = 0; k < 4; k++) {
          const bar = b(r * 2, 0.01, 0.01, -W * 0.12, fy, D / 2 + 0.02, 0x6a6e72);
          bar.rotation.z = (k * Math.PI) / 4;
        }
      }
      break;
    }
    case 'boiler': {
      const yc = 1.55, r = Math.min(W, D) / 2;
      cyl(r, r, H, 0, yc, -D / 2 + r, color, 28, { roughness: 0.35 });
      sphere(r, 0, yc - H / 2, -D / 2 + r, color, 0.35, { roughness: 0.35 });
      for (const dx of [-0.05, 0.05]) cyl(0.012, 0.012, 0.3, dx, yc - H / 2 - 0.2, -D / 2 + r, 0xb9b9b9, 8, metal);
      b(0.08, 0.05, 0.01, 0, yc - H * 0.25, -D / 2 + 2 * r + 0.004, 0x333333);
      break;
    }
    case 'drain_stack': {
      // instalacijski kanal (obloženi gips) od poda do stropa s revizijskim otvorom
      const C = it.ceil ?? 2.57;
      b(W, C, D, 0, C / 2, 0, color, { roughness: 0.9 });
      b(0.16, 0.16, 0.006, 0, 0.55, D / 2 + 0.003, 0xe2e2df, { roughness: 0.6 });
      b(0.03, 0.01, 0.008, 0, 0.6, D / 2 + 0.007, 0x9a9a9a, metal);
      break;
    }
    case 'floor_drain': {
      b(W, 0.006, D, 0, 0.003, 0, color, metal);
      const n = Math.max(2, Math.round(Math.max(W, D) / 0.025));
      for (let i = 1; i < n; i++) {
        const f = -0.5 + i / n;
        if (W >= D) b(0.006, 0.002, D * 0.7, f * W, 0.007, 0, 0x1a1a1a);
        else b(W * 0.7, 0.002, 0.006, 0, 0.007, f * D, 0x1a1a1a);
      }
      break;
    }
    case 'water_manifold': {
      const y0 = 0.35;
      b(W, H, D, 0, y0 + H / 2, 0, color, { roughness: 0.5 });
      b(W - 0.04, H - 0.04, 0.004, 0, y0 + H / 2, D / 2 + 0.002, darker(color, 0.04), { roughness: 0.5 });
      b(0.05, 0.015, 0.012, W / 2 - 0.06, y0 + H / 2, D / 2 + 0.008, 0x888888, metal);
      for (const dx of [-W * 0.3, -W * 0.1, W * 0.1, W * 0.3]) cyl(0.012, 0.012, y0, dx, y0 / 2, 0, 0xc9c9c9, 8, metal);
      break;
    }
    case 'manhole': {
      b(W, 0.05, D, 0, 0.025, 0, color, { roughness: 0.95 });
      cyl(Math.min(W, D) * 0.36, Math.min(W, D) * 0.36, 0.012, 0, 0.056, 0, 0x3a3a3a, 32, metal);
      break;
    }
    case 'wood_stove': {
      b(W, H * 0.12, D, 0, H * 0.06, 0, darker(color, 0.2));
      b(W, H * 0.78, D, 0, H * 0.12 + H * 0.39, 0, color, { roughness: 0.6 });
      const fire = b(W * 0.6, H * 0.35, 0.01, 0, H * 0.45, D / 2 + 0.006, 0xff8a3d, { emissive: 0xff6a1a, emissiveIntensity: 1.2 });
      fire.material = fire.material.clone();
      b(W * 0.66, H * 0.4, 0.012, 0, H * 0.45, D / 2 + 0.002, 0x111111);
      parts.push({ mat: fire.material, emi: 1.2 });
      const C = it.ceil ?? 2.57;
      cyl(0.075, 0.075, C - H * 0.9, 0, H * 0.9 + (C - H * 0.9) / 2, -D * 0.15, 0x2a2a2a, 16, metal);
      interactive('vatru', 1, true);
      break;
    }
    case 'socket':
    case 'socket_double':
    case 'socket_high':
    case 'switch':
    case 'tv_socket':
    case 'lan_socket': {
      if (it.shape === 'switch' && it.links?.length) { ud.parts = []; ud.inter = { noun: 'svjetlo', def: 0, light: true, links: it.links }; }
      // pločica na zidu (stražnja strana objekta je uz zid)
      const y = { socket_high: 1.1, switch: 1.1 }[it.shape] ?? 0.3;
      const n = it.shape === 'socket_double' || it.shape === 'socket_high' ? 2 : 1;
      const z = -D / 2 + 0.006;
      for (let i = 0; i < n; i++) {
        const x = n === 1 ? 0 : (i - 0.5) * 0.075;
        b(0.07, 0.07, 0.012, x, y, z, color, { roughness: 0.4 });
        if (it.shape === 'switch') b(0.05, 0.05, 0.006, x, y, z + 0.009, lighter(color, 0.08), { roughness: 0.3 });
        else if (it.shape === 'tv_socket' || it.shape === 'lan_socket') b(0.016, 0.014, 0.004, x, y, z + 0.008, 0x222222);
        else {
          cyl(0.02, 0.02, 0.004, x, y, z + 0.008, darker(color, 0.12), 20).rotation.x = Math.PI / 2;
          for (const dx of [-0.009, 0.009]) cyl(0.0025, 0.0025, 0.004, x + dx, y, z + 0.01, 0x111111, 6).rotation.x = Math.PI / 2;
        }
      }
      break;
    }
    case 'light_point': {
      const C = it.ceil ?? 2.57;
      cyl(0.05, 0.05, 0.02, 0, C - 0.01, 0, color, 20);
      cyl(0.004, 0.004, 0.2, 0, C - 0.11, 0, 0x222222, 6);
      const bulb = mat(0xfff4e0, { emissive: 0xffd9a0, emissiveIntensity: 1 }).clone();
      const s = sphere(0.04, 0, C - 0.24, 0, 0xffffff);
      s.material = bulb;
      s.castShadow = false;
      parts.push({ mat: bulb, emi: 1 });
      interactive('svjetlo', 0, true);
      break;
    }
    case 'chandelier':
    case 'chandelier_ring':
    case 'pendant':
    case 'pendant_row':
    case 'ceiling_light':
    case 'wall_lamp':
    case 'table_lamp':
    case 'lamp_arc': {
      const C = it.ceil ?? 2.57; // strop iznad poda objekta
      const bulb = mat(0xfff4e0, { emissive: 0xffd9a0, emissiveIntensity: 1.2 }).clone();
      const glow = { mat: bulb, emi: 1.2 };
      const addLight = (x, y, z, li, dist = 7) => {
        if (lampBudget > 0 && g.userData?.kind) {
          lampBudget--;
          const L = new THREE.PointLight(0xffd6a0, 0, dist, 1.5);
          L.position.set(x, y, z);
          tgt.add(L);
          if (!glow.light) { glow.light = L; glow.li = li; }
          else parts.push({ light: L, li });
        }
      };
      const lit = (m) => { m.material = bulb; m.castShadow = false; return m; };
      const cable = (x, z, y0, y1) => cyl(0.004, 0.004, y0 - y1, x, (y0 + y1) / 2, z, 0x222222, 6);
      const canopy = (x, z, r = 0.06) => cyl(r, r, 0.04, x, C - 0.02, z, color, 20, metal);
      if (it.shape === 'chandelier') {
        const drop = Math.min(H, C - 1.95);
        canopy(0, 0, 0.08);
        cyl(0.012, 0.012, drop * 0.45, 0, C - (drop * 0.45) / 2, 0, color, 8, metal);
        sphere(0.07, 0, C - drop * 0.5, 0, color, 1.3, metal);
        const ringY = C - drop * 0.75, R = W * 0.4;
        const ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.012, 8, 40), mat(color, metal));
        ring.rotation.x = Math.PI / 2;
        ring.position.y = ringY;
        tgt.add(ring);
        const n = 6;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2, x = Math.sin(a) * R, z = Math.cos(a) * R;
          const arm = b(R, 0.012, 0.012, x / 2, ringY + 0.02, z / 2, color, metal);
          arm.rotation.y = a - Math.PI / 2;
          cyl(0.025, 0.02, 0.04, x, ringY + 0.03, z, color, 12, metal); // čašica
          cyl(0.01, 0.01, 0.1, x, ringY + 0.1, z, 0xf4efe6, 8);         // svijeća
          lit(sphere(0.022, x, ringY + 0.17, z, 0xffffff, 1.4));
          // kristali
          for (let k = 0; k < 2; k++) {
            const ca = a + Math.PI / n + k * 0.25;
            sphere(0.012, Math.sin(ca) * (R * 0.85), ringY - 0.08 - k * 0.05, Math.cos(ca) * (R * 0.85), 0xffffff, 1.6, { glass: true });
          }
        }
        addLight(0, ringY + 0.1, 0, 9, 9);
      } else if (it.shape === 'chandelier_ring') {
        const drop = Math.min(H, C - 1.95);
        canopy(0, 0, 0.1);
        const ringY = C - drop;
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2;
          cable(Math.sin(a) * W * 0.45, Math.cos(a) * W * 0.45, C, ringY);
        }
        const r1 = new THREE.Mesh(new THREE.TorusGeometry(W / 2, 0.025, 10, 64), mat(color, metal));
        r1.rotation.x = Math.PI / 2;
        r1.position.y = ringY;
        tgt.add(r1);
        const strip = new THREE.Mesh(new THREE.TorusGeometry(W / 2, 0.012, 8, 64), bulb);
        strip.rotation.x = Math.PI / 2;
        strip.position.y = ringY - 0.022;
        tgt.add(strip);
        if (W >= 0.8) {
          const r2 = new THREE.Mesh(new THREE.TorusGeometry(W * 0.3, 0.02, 10, 48), mat(color, metal));
          r2.rotation.x = Math.PI / 2;
          r2.position.y = ringY + 0.12;
          tgt.add(r2);
          cable(0, W * 0.3, C, ringY + 0.12);
        }
        addLight(0, ringY - 0.05, 0, 8, 9);
      } else if (it.shape === 'pendant' || it.shape === 'pendant_row') {
        const n = it.shape === 'pendant_row' ? 3 : 1;
        const r = it.shape === 'pendant_row' ? Math.min(D / 2, W / 7) : W / 2;
        if (n > 1) b(W * 0.9, 0.03, 0.08, 0, C - 0.015, 0, color, metal);
        const drop = Math.min(H, C - 1.5);
        for (let i = 0; i < n; i++) {
          const x = n === 1 ? 0 : -W * 0.35 + (i * W * 0.7) / (n - 1);
          if (n === 1) canopy(x, 0);
          const yb = C - drop;
          cable(x, 0, C, yb + r * 0.9);
          const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.03, r, r * 0.9, 28, 1, true), mat(color, { roughness: 0.6, double: true }));
          shade.position.set(x, yb + r * 0.45, 0);
          shade.castShadow = true;
          tgt.add(shade);
          lit(sphere(r * 0.25, x, yb + r * 0.25, 0, 0xffffff));
          addLight(x, yb, 0, n > 1 ? 3 : 5, 6);
        }
      } else if (it.shape === 'ceiling_light') {
        const pl = cyl(W / 2, W / 2 - 0.02, Math.max(0.04, H * 0.4), 0, C - Math.max(0.04, H * 0.4) / 2, 0, color, 32, metal);
        pl.castShadow = false;
        const dome = sphere(W / 2 - 0.02, 0, C - H * 0.4, 0, 0xffffff, (H * 0.6) / (W / 2));
        lit(dome);
        dome.geometry = new THREE.SphereGeometry(W / 2 - 0.02, 28, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
        addLight(0, C - H - 0.1, 0, 6, 8);
      } else if (it.shape === 'wall_lamp') {
        const y = 1.75;
        b(0.1, 0.16, 0.02, 0, y, -D / 2 + 0.01, color, metal);
        const arm = b(0.015, 0.015, D * 0.7, 0, y, -D / 2 + D * 0.35, color, metal);
        arm.castShadow = false;
        const shade = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.3, W * 0.45, H * 0.5, 24, 1, true), mat(0xf2ede2, { roughness: 0.9, double: true, emissive: 0xffd9a0, emissiveIntensity: 0.4 }));
        shade.position.set(0, y + 0.05, D / 2 - W * 0.45);
        tgt.add(shade);
        lit(sphere(0.03, 0, y + 0.02, D / 2 - W * 0.45, 0xffffff));
        addLight(0, y, D / 2 - W * 0.45, 2.5, 5);
      } else if (it.shape === 'table_lamp') {
        const e = it.elev || 0; // stoji na stolu/komodi
        cyl(W * 0.22, W * 0.26, 0.03, 0, e + 0.015, 0, darker(color, 0.4), 24);
        const base = sphere(W * 0.2, 0, e + H * 0.22, 0, color, 1.2, { roughness: 0.4 });
        base.castShadow = true;
        cyl(0.01, 0.01, H * 0.35, 0, e + H * 0.5, 0, 0xb8b8b8, 8, metal);
        const shade = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.32, W * 0.5, H * 0.38, 28, 1, true), mat(0xf2ede2, { roughness: 0.95, double: true, emissive: 0xffd9a0, emissiveIntensity: 0.5 }));
        shade.position.y = e + H * 0.8;
        shade.castShadow = true;
        tgt.add(shade);
        lit(sphere(0.035, 0, e + H * 0.72, 0, 0xffffff));
        addLight(0, e + H * 0.72, 0, 2.5, 5);
      } else {
        // lučna podna lampa: teška baza straga, luk prema naprijed, kupola nad sjedalom
        cyl(0.17, 0.19, 0.06, 0, 0.03, -D / 2 + 0.18, 0xe8e4dc, 32, { roughness: 0.4 }); // mramorna baza
        const zb = -D / 2 + 0.18, L = D - 0.4;
        const curve = new THREE.CubicBezierCurve3(
          new THREE.Vector3(0, 0.06, zb),
          new THREE.Vector3(0, H * 0.95, zb - 0.05),
          new THREE.Vector3(0, H + 0.2, zb + L * 0.75),
          new THREE.Vector3(0, H - 0.05, zb + L),
        );
        const pts = curve.getPoints(32);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.013, 8), mat(color, metal));
        tube.castShadow = true;
        tgt.add(tube);
        const end = pts[pts.length - 1];
        const dome = new THREE.Mesh(new THREE.SphereGeometry(0.2, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(color, { ...metal, double: true }));
        dome.position.set(0, end.y - 0.12, end.z);
        dome.castShadow = true;
        tgt.add(dome);
        lit(sphere(0.04, 0, end.y - 0.12, end.z, 0xffffff));
        addLight(0, end.y - 0.2, end.z, 4, 6);
      }
      parts.push(glow);
      interactive('svjetlo', 1, true);
      break;
    }
    case 'lamp': {
      cyl(0.15, 0.15, 0.03, 0, 0.015, 0, 0x2a2a2a);
      cyl(0.012, 0.012, H - 0.3, 0, (H - 0.3) / 2, 0, 0x2a2a2a, 8);
      const shade = cyl(W * 0.35, W * 0.48, 0.3, 0, H - 0.15, 0, color, 24, { emissive: 0xffd9a0, emissiveIntensity: 0.7, double: true });
      shade.material = shade.material.clone();
      const pt = { mat: shade.material, emi: 0.7 };
      if (lampBudget > 0 && g.userData?.kind) {
        lampBudget--;
        const L = new THREE.PointLight(0xffd6a0, 0, 6, 1.5);
        L.position.set(0, H - 0.25, 0);
        tgt.add(L);
        pt.light = L;
        pt.li = 3.5;
      }
      parts.push(pt);
      interactive('svjetlo', 1, true);
      break;
    }
    case 'plant': {
      // keramička tegla s rubom, zemlja i lisnata biljka
      const ph = Math.min(H * 0.32, 0.45), pr = Math.min(W, D) * 0.3;
      const pot = new THREE.Mesh(new THREE.LatheGeometry([
        new THREE.Vector2(0, 0), new THREE.Vector2(pr * 0.78, 0), new THREE.Vector2(pr * 0.82, 0.02), new THREE.Vector2(pr, ph - 0.03),
        new THREE.Vector2(pr * 1.06, ph - 0.02), new THREE.Vector2(pr * 1.06, ph), new THREE.Vector2(pr * 0.95, ph), new THREE.Vector2(pr * 0.92, ph - 0.03),
      ], 32), mat(0xd9cfc2, { roughness: 0.55, double: true }));
      pot.castShadow = pot.receiveShadow = true;
      tgt.add(pot);
      cyl(pr * 0.92, pr * 0.92, 0.01, 0, ph - 0.035, 0, 0x4a3426, 24, { roughness: 1 });
      const leafH = H - ph * 0.8;
      for (const m of plantMeshes('bush', Math.floor(W * 31 + H * 7) % 4, color, W / 0.95, leafH / 0.62, D / 0.95)) {
        m.position.y = ph * 0.8;
        tgt.add(m);
      }
      // stabljike
      const r = rnd(Math.floor(W * 31));
      for (let i = 0; i < 5; i++) {
        const st = cyl(0.006, 0.008, leafH * 0.5, (r() - 0.5) * pr, ph + leafH * 0.2, (r() - 0.5) * pr, 0x5e6b3a, 5);
        st.rotation.set((r() - 0.5) * 0.5, 0, (r() - 0.5) * 0.5);
      }
      break;
    }
    case 'rug':
    case 'path': {
      const h = Math.max(H, 0.01);
      b(W, h, D, 0, h / 2 + 0.004 + jitter(it.id), 0, color, it.shape === 'path' ? { tex: 'stone' } : { tex: 'carpet', roughness: 1 });
      break;
    }
    case 'rug_round': {
      cyl(W / 2, W / 2, 0.012, 0, 0.01 + jitter(it.id), 0, color, 48, { tex: 'carpet', roughness: 1 });
      break;
    }
    case 'balcony':
    case 'balcony_rail':
    case 'balcony_wall': {
      // ploča (gornja ploha = gotovi pod), ograda na tri strane; stražnja strana (-z) je uz zid
      const st = 0.18;
      b(W, 0.02, D, 0, -0.01, 0, color, { tex: 'tile', roughness: 0.7 });
      b(W, st - 0.02, D, 0, -0.02 - (st - 0.02) / 2, 0, 0xe4ded4, { tex: 'plaster', roughness: 0.95 });
      const Hr = Math.max(0.6, H);
      const wallT = it.shape === 'balcony_wall' ? 0.12 : 0.06;
      // dijelovi ograde: prednja (os x) i bočne (os z); bočne završavaju prije prednje (bez preklapanja)
      const segs = [
        { ax: 'x', a0: -W / 2, a1: W / 2, f: D / 2 - wallT / 2 },
        { ax: 'z', a0: -D / 2, a1: D / 2 - wallT, f: -W / 2 + wallT / 2 },
        { ax: 'z', a0: -D / 2, a1: D / 2 - wallT, f: W / 2 - wallT / 2 },
      ];
      const seg = (sg, y, h, th, c, opts, a0 = sg.a0, a1 = sg.a1) => sg.ax === 'x'
        ? b(a1 - a0, h, th, (a0 + a1) / 2, y, sg.f, c, opts)
        : b(th, h, a1 - a0, sg.f, y, (a0 + a1) / 2, c, opts);
      for (const sg of segs) {
        if (it.shape === 'balcony_wall') {
          seg(sg, Hr / 2, Hr, wallT, 0xece7df, { tex: 'plaster', roughness: 0.95 });
          seg(sg, Hr + 0.02, 0.04, wallT + 0.04, 0xd8d2c8, { tex: 'stone' }, sg.a0, sg.ax === 'z' ? sg.a1 - 0.021 : sg.a1);
        } else if (it.shape === 'balcony_rail') {
          const rc = 0x2e3236;
          seg(sg, Hr - 0.02, 0.04, 0.05, rc, metal);
          seg(sg, 0.1, 0.03, 0.03, rc, metal);
          const len = sg.a1 - sg.a0, n = Math.max(2, Math.round(len / 0.12));
          for (let k = 0; k <= n; k++) {
            const a = sg.a0 + (k * len) / n;
            seg(sg, 0.06 + (Hr - 0.12) / 2, Hr - 0.12, 0.018, rc, metal, a - 0.009, a + 0.009);
          }
        } else {
          seg(sg, 0.04, 0.08, 0.06, 0x9a9a9a, metal);
          seg(sg, 0.06 + (Hr - 0.1) / 2, Hr - 0.1, 0.015, 0, { glass: true }, sg.a0 + 0.005, sg.a1 - 0.005);
          seg(sg, Hr - 0.02, 0.04, 0.06, 0xbfc3c6, metal);
        }
      }
      break;
    }
    case 'fireplace': {
      // klasični kamin: kameni okvir, ložište s drvima i vatrom, polica, ispust do stropa
      const fw = W * 0.56, fh = Math.min(H * 0.62, 0.75), pw = (W - fw) / 2;
      b(W + 0.3, 0.06, D + 0.3, 0, 0.03, 0.15, 0x9a958d, { tex: 'stone', roughness: 0.8 }); // podložna ploča
      for (const sx of [-1, 1]) b(pw, H, D, sx * (W / 2 - pw / 2), 0.06 + H / 2 - 0.03, 0, color, { tex: 'stone' });
      b(fw, H - fh - 0.06, D, 0, 0.06 + fh + (H - fh - 0.06) / 2, 0, color, { tex: 'stone' });
      b(fw, fh, 0.04, 0, 0.06 + fh / 2, -D / 2 + 0.1, 0x161412); // stražnja stijena ložišta
      for (const sx of [-1, 1]) b(0.03, fh, D - 0.12, sx * (fw / 2 - 0.015), 0.06 + fh / 2, 0.04, 0x262220);
      b(fw, 0.03, D - 0.12, 0, 0.06 + fh - 0.015, 0.04, 0x262220);
      // drva
      for (const [x, y, rz] of [[-0.08, 0.12, 0.1], [0.08, 0.12, -0.1], [0, 0.18, 0]]) {
        const log = cyl(0.045, 0.05, fw * 0.6, x, y, -0.02, 0x5a3b22, 10, { roughness: 1 });
        log.rotation.z = Math.PI / 2 + rz;
      }
      const flame = mat(0xff8a3d, { emissive: 0xff6a1a, emissiveIntensity: 1.4 });
      const fl = flame.clone();
      for (const [x, h] of [[-0.1, 0.22], [0.04, 0.3], [0.13, 0.2]]) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.06, h, 8), fl);
        c.position.set(x, 0.2 + h / 2, 0);
        tgt.add(c);
      }
      parts.push({ mat: fl, emi: 1.4 });
      interactive('vatru', 1, true);
      soft(W + 0.2, 0.07, D + 0.08, 0, 0.06 + H + 0.035, 0.02, 0xd8d2c8, 0.015, { roughness: 0.6 }); // polica
      // ispust (dimnjak) do stropa
      const C = it.ceil ?? 2.57;
      if (C > H + 0.2) b(W * 0.7, C - H - 0.13, D * 0.85, 0, 0.06 + H + 0.07 + (C - H - 0.13) / 2, -D * 0.075, 0xeeebe5, { roughness: 0.95 });
      break;
    }
    case 'fireplace_modern': {
      // ugradbeni kamin: žbukani blok do stropa, široko vodoravno ložište sa staklom
      const C = it.ceil ?? 2.57;
      const fy = 0.45, fh = Math.min(0.5, H * 0.35), fw = W * 0.8;
      b(W, fy, D, 0, fy / 2, 0, color, { roughness: 0.9 });
      b(W, C - fy - fh, D, 0, fy + fh + (C - fy - fh) / 2, 0, color, { roughness: 0.9 });
      for (const sx of [-1, 1]) b((W - fw) / 2, fh, D, sx * (W / 2 - (W - fw) / 4), fy + fh / 2, 0, color, { roughness: 0.9 });
      b(fw, fh, 0.03, 0, fy + fh / 2, -D / 2 + 0.08, 0x121110);
      b(fw, 0.02, D - 0.1, 0, fy + 0.01, 0.02, 0x2a2725);
      const fl = mat(0xff9a4d, { emissive: 0xff6a1a, emissiveIntensity: 1.3 }).clone();
      for (let i = 0; i < 7; i++) {
        const h = 0.12 + ((i * 37) % 10) / 60;
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.05, h, 6), fl);
        c.position.set(-fw / 2 + 0.1 + (i * (fw - 0.2)) / 6, fy + 0.03 + h / 2, -0.02);
        tgt.add(c);
      }
      parts.push({ mat: fl, emi: 1.3 });
      interactive('vatru', 1, true);
      const fg = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, 0.008), new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, roughness: 0.05 }));
      fg.position.set(0, fy + fh / 2, D / 2 - 0.004);
      tgt.add(fg);
      b(W + 0.04, 0.04, D + 0.04, 0, fy - 0.02, 0, darker(color, 0.4), { roughness: 0.5 });
      break;
    }
    case 'chimney': {
      // zidani dimnjak u prostoriji (od poda do stropa); kroz katove i krov ide sam
      const C = it.ceil ?? 2.57;
      b(W, C, D, 0, C / 2, 0, color, { roughness: 0.95 });
      b(0.14, 0.14, 0.01, 0, 0.45, D / 2 + 0.005, 0x9a9a9a, metal); // vratašca za čišćenje
      break;
    }
    case 'stairs_l': {
      const g = stairL(W, D);
      const n = Math.max(4, Math.round(H / 0.175));
      const n1 = clamp(Math.round(n * g.r1), 2, n - 2);
      const rise = H / n;
      const run1 = g.L1 / n1, run2 = g.L2 / (n - n1);
      const xs = W / 2 - g.fw / 2; // os prvog kraka
      const zs = -D / 2 + g.fw / 2; // os drugog kraka
      for (let j = 1; j < n1; j++) {
        const y = j * rise;
        b(g.fw, 0.04, run1 + 0.02, xs, y - 0.02, D / 2 - run1 * (j - 0.5), color);
        b(g.fw, rise - 0.04, 0.02, xs, y - rise / 2 - 0.02, D / 2 - run1 * (j - 1), 0xf2f0ec);
      }
      // podest
      b(g.fw, 0.06, g.fw, xs, n1 * rise - 0.03, zs, color);
      b(g.fw, rise - 0.04, 0.02, xs, n1 * rise - rise / 2 - 0.02, -D / 2 + g.fw, 0xf2f0ec);
      b(g.fw, n1 * rise - 0.06, 0.08, xs, (n1 * rise - 0.06) / 2, -D / 2 + 0.04, 0xe9e5de); // nosivi zidić ispod podesta
      for (let j = 1; j <= n - n1; j++) {
        const y = (n1 + j) * rise;
        b(run2 + 0.02, 0.04, g.fw, W / 2 - g.fw - run2 * (j - 0.5), y - 0.02, zs, color);
        b(0.02, rise - 0.04, g.fw, W / 2 - g.fw - run2 * (j - 1), y - rise / 2 - 0.02, zs, 0xf2f0ec);
      }
      // ograda na unutarnjoj strani krakova (stupići na svakom gazištu i rukohvat)
      const p1 = [], p2 = [];
      for (let j = 1; j <= n1; j++) p1.push({ x: W / 2 - g.fw + 0.04, y: j * rise, z: D / 2 - run1 * (j - 0.5) });
      p1.push({ x: W / 2 - g.fw + 0.04, y: n1 * rise, z: -D / 2 + g.fw - 0.04 });
      for (let j = 1; j <= n - n1; j++) p2.push({ x: W / 2 - g.fw - run2 * (j - 0.5), y: (n1 + j) * rise, z: -D / 2 + g.fw - 0.04 });
      railing([...p1, ...p2], 0x3a3a3a, 1);
      break;
    }
    case 'stairs_spiral': {
      const R = Math.min(W, D) / 2;
      const n = Math.max(8, Math.round(H / 0.19));
      const rise = H / n, dA = SPIRAL_SWEEP / n;
      cyl(0.06, 0.06, H + 0.95, 0, (H + 0.95) / 2, 0, 0x3a3a3a, 16, metal);
      let prev = null;
      for (let j = 1; j <= n; j++) {
        const a0 = (j - 1) * dA;
        const geo = new THREE.CylinderGeometry(R, R, 0.04, 8, 1, false, a0, dA * 1.08);
        const m = new THREE.Mesh(geo, mat(color));
        m.position.y = j * rise - 0.02;
        m.castShadow = true;
        m.receiveShadow = true;
        tgt.add(m);
        // rukohvat: stupić na vanjskom rubu i spoj s prethodnim
        const am = a0 + dA / 2;
        const px = (R - 0.04) * Math.sin(am), pz = (R - 0.04) * Math.cos(am);
        cyl(0.012, 0.012, 0.9, px, j * rise + 0.45, pz, 0x3a3a3a, 6, metal);
        const top = new THREE.Vector3(px, j * rise + 0.9, pz);
        if (prev) {
          const len = prev.distanceTo(top);
          const rail = cyl(0.02, 0.02, len, (prev.x + top.x) / 2, (prev.y + top.y) / 2, (prev.z + top.z) / 2, 0x3a3a3a, 6, metal);
          rail.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), top.clone().sub(prev).normalize());
        }
        prev = top;
      }
      break;
    }
    case 'stairs': {
      const steps = Math.max(3, Math.round(H / 0.175));
      const run = D / steps;
      const pts = [];
      for (let i = 0; i < steps; i++) {
        const y = ((i + 1) * H) / steps;
        const zc = D / 2 - run * (i + 0.5);
        b(W - 0.08, 0.045, run + 0.03, 0, y - 0.0225, zc + 0.015, color, { roughness: 0.6 }); // gazište s prepustom
        b(W - 0.08, H / steps - 0.045, 0.02, 0, y - H / steps / 2 - 0.0225, D / 2 - run * i, 0xf2f0ec);
        pts.push({ x: W / 2 - 0.08, y, z: zc });
      }
      // obrazi (nosači) s obje strane
      const ang = Math.atan2(H, D), sl = Math.hypot(D, H);
      for (const sx of [-1, 1]) {
        const st = b(0.04, 0.26, sl, sx * (W / 2 - 0.02), H / 2 + 0.02, 0, darker(color, 0.15), { roughness: 0.6 });
        st.rotation.x = ang;
      }
      railing(pts, 0x3a3a3a, 1);
      break;
    }
    case 'bath': {
      // ugradbena kada: obloga, široki rub, udubljena posuda, slavina s izljevom
      const white = { roughness: 0.18 };
      const rim = 0.08;
      // obloga: šuplja (vidi se posuda)
      for (const sz of [-1, 1]) b(W, H - 0.02, 0.02, 0, (H - 0.02) / 2, sz * (D / 2 - 0.01), 0xfafafa, white);
      for (const sx of [-1, 1]) b(0.02, H - 0.02, D - 0.04, sx * (W / 2 - 0.01), (H - 0.02) / 2, 0, 0xfafafa, white);
      for (const sz of [-1, 1]) b(W, 0.03, rim, 0, H - 0.015, sz * (D / 2 - rim / 2), 0xffffff, white);
      for (const sx of [-1, 1]) b(rim, 0.03, D - 2 * rim, sx * (W / 2 - rim / 2), H - 0.015, 0, 0xffffff, white);
      const bw = W - 2 * rim, bd = D - 2 * rim, depth = Math.min(H - 0.1, 0.42);
      const basin = new THREE.Mesh(new THREE.SphereGeometry(0.5, 40, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat(0xf4f6f7, { roughness: 0.15, double: true }));
      basin.scale.set(bw, depth * 2, bd);
      basin.position.y = H - 0.005;
      tgt.add(basin);
      // otvor posude prekriva gornju plohu obloge
      const lip = new THREE.Mesh(new THREE.RingGeometry(0.47, 0.5, 40), mat(0xffffff, white));
      lip.rotation.x = -Math.PI / 2;
      lip.scale.set(bw, bd, 1);
      lip.position.y = H + 0.001;
      tgt.add(lip);
      const tapX = -W / 2 + rim / 2;
      cyl(0.018, 0.02, 0.12, tapX, H + 0.06, 0, 0xcfd2d4, 12, metal);
      const sp = cyl(0.012, 0.012, 0.14, tapX + 0.06, H + 0.12, 0, 0xcfd2d4, 10, metal);
      sp.rotation.z = Math.PI / 2;
      for (const sz of [-1, 1]) { const k = cyl(0.02, 0.02, 0.03, tapX, H + 0.03, sz * 0.09, 0xcfd2d4, 12, metal); k.rotation.x = Math.PI / 2; }
      break;
    }
    case 'shower': {
      b(W, 0.05, D, 0, 0.025, 0, 0xffffff, { roughness: 0.3 });
      b(W, H, 0.01, 0, H / 2, D / 2 - 0.005, 0, { glass: true });
      b(0.01, H, D, W / 2 - 0.005, H / 2, 0, 0, { glass: true });
      b(0.02, H, 0.02, W / 2 - 0.01, H / 2, D / 2 - 0.01, 0xbbbbbb, metal);
      cyl(0.1, 0.1, 0.02, 0, H - 0.1, -D / 2 + 0.2, 0xcccccc, 20, metal);
      b(0.02, 0.02, 0.2, 0, H - 0.08, -D / 2 + 0.1, 0xcccccc, metal);
      break;
    }
    case 'toilet': {
      const wh = { roughness: 0.15 };
      // školjka: tokareni oblik, spljošten u jaje
      const bowl = new THREE.Mesh(new THREE.LatheGeometry([
        new THREE.Vector2(0, 0), new THREE.Vector2(0.13, 0), new THREE.Vector2(0.14, 0.05), new THREE.Vector2(0.15, 0.2), new THREE.Vector2(0.19, 0.33),
        new THREE.Vector2(0.2, 0.39), new THREE.Vector2(0.17, 0.4), new THREE.Vector2(0.12, 0.33),
      ], 36), mat(0xffffff, { ...wh, double: true }));
      bowl.scale.set(W / 0.4, 1, (D * 0.68) / 0.4);
      bowl.position.z = D * 0.08;
      bowl.castShadow = true;
      tgt.add(bowl);
      // daska i poklopac
      const seat = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.025, 8, 36), mat(0xf7f7f5, { roughness: 0.3 }));
      seat.rotation.x = Math.PI / 2;
      seat.scale.set(W / 0.4, (D * 0.68) / 0.4, 0.6);
      seat.position.set(0, 0.415, D * 0.08);
      tgt.add(seat);
      // vodokotlić (ako ga ima) ili ugradbena tipka
      if (!(it.catalogId || '').startsWith('wc_viseci')) {
        const tank = b(W * 0.92, 0.36, 0.17, 0, 0.6, -D / 2 + 0.09, 0xffffff, wh);
        b(W * 0.96, 0.03, 0.19, 0, 0.795, -D / 2 + 0.095, 0xffffff, wh);
        cyl(0.025, 0.025, 0.01, 0, 0.815, -D / 2 + 0.09, 0xcfd2d4, 16, metal);
        tank.castShadow = true;
      } else {
        b(0.22, 0.15, 0.012, 0, 1.0, -D / 2 + 0.006, 0xe9eaeb, { roughness: 0.3 });
        for (const sx of [-1, 1]) b(0.09, 0.11, 0.006, sx * 0.052, 1.0, -D / 2 + 0.015, 0xffffff, { roughness: 0.2 });
      }
      break;
    }
    case 'tree': {
      for (const m of plantMeshes('tree', Math.floor(W * 97) % 5, color, W / 0.8, H, W / 0.8)) tgt.add(m);
      break;
    }
    case 'cypress': {
      for (const m of plantMeshes('column', Math.floor(H * 13) % 3, color, W / 0.32, H, W / 0.32)) tgt.add(m);
      break;
    }
    case 'hedge': {
      // živica: niz lisnatih grmova uz tamnu jezgru (oblikovana, ravnog vrha)
      const n = Math.max(1, Math.round(W / Math.max(0.5, Math.min(H, D) * 0.9)));
      const step = W / n;
      const core = new THREE.Mesh(new RoundedBoxGeometry(W * 0.94, H * 0.8, D * 0.7, 2, Math.min(0.15, D * 0.3)), mat(darker(color, 0.4), { roughness: 1 }));
      core.position.y = H * 0.42;
      core.castShadow = core.receiveShadow = true;
      tgt.add(core);
      for (let i = 0; i < n; i++) {
        for (const m of plantMeshes('bush', (i * 7 + Math.floor(W * 10)) % 4, color, step / 0.62, H / 0.6, D / 0.7)) {
          m.position.x = -W / 2 + step * (i + 0.5);
          tgt.add(m);
        }
      }
      break;
    }
    case 'flowerbed': {
      // obrub od drvenih greda, zemlja, lisnate trajnice i cvjetovi
      for (const sz of [-1, 1]) b(W, 0.25, 0.06, 0, 0.125, sz * (D / 2 - 0.03), 0x8a6b4f, { tex: 'grain', roughness: 0.8 });
      for (const sx of [-1, 1]) b(0.06, 0.25, D - 0.12, sx * (W / 2 - 0.03), 0.125, 0, 0x8a6b4f, { tex: 'grain', roughness: 0.8 });
      b(W - 0.1, 0.2, D - 0.1, 0, 0.12, 0, 0x4a3626, { roughness: 1 });
      const r = rnd(Math.floor(W * 31 + D * 7));
      const n = Math.max(1, Math.round(W / 0.55)), m = Math.max(1, Math.round(D / 0.55));
      const pal = [0xe8506a, 0xf2d24b, 0xb48ad6, 0xf6f4ee, 0xf08a3c];
      for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        const x = -W / 2 + 0.08 + (i + 0.5) * ((W - 0.16) / n), z = -D / 2 + 0.08 + (j + 0.5) * ((D - 0.16) / m);
        for (const pm of plantMeshes('bush', (i * 3 + j) % 4, 0xFF5E8A4A, ((W - 0.16) / n) / 0.95, 0.45 / 0.62, ((D - 0.16) / m) / 0.95)) {
          pm.position.set(x, 0.2, z);
          tgt.add(pm);
        }
        const col = pal[Math.floor(r() * pal.length)];
        for (let k = 0; k < 7; k++) sphere(0.028 + r() * 0.015, x + (r() - 0.5) * 0.3, 0.42 + r() * 0.2, z + (r() - 0.5) * 0.3, col, 0.8);
      }
      break;
    }
    case 'fence': {
      const n = Math.max(1, Math.round(W / 1.0));
      for (let i = 0; i <= n; i++) b(0.07, H, 0.07, -W / 2 + (i * W) / n, H / 2, 0);
      const slats = Math.round(W / 0.12);
      for (let i = 0; i < slats; i++) b(0.08, H * 0.85, 0.02, -W / 2 + (i + 0.5) * (W / slats), H * 0.45, 0.03);
      break;
    }
    case 'pool': {
      b(W, 0.06, D, 0, 0.0, 0, color, { roughness: 0.05, metalness: 0.1, opacity: 0.9 });
      const rim = 0xe9e6df;
      b(W + 0.6, 0.06, 0.3, 0, 0.03, -D / 2 - 0.15, rim, { tex: 'stone' });
      b(W + 0.6, 0.06, 0.3, 0, 0.03, D / 2 + 0.15, rim, { tex: 'stone' });
      b(0.3, 0.06, D, -W / 2 - 0.15, 0.03, 0, rim, { tex: 'stone' });
      b(0.3, 0.06, D, W / 2 + 0.15, 0.03, 0, rim, { tex: 'stone' });
      break;
    }
    case 'terrace':
    case 'terrace_wood':
    case 'terrace_tile': {
      // terasa uz kuću: ploča u razini poda, stražnja strana (-z) uz zid, rubnjak sprijeda i sa strana
      const T = Math.max(0.03, H);
      const tex = it.shape === 'terrace_wood' ? null : it.shape === 'terrace_tile' ? 'stone' : 'paving';
      b(W, T - 0.012, D, 0, (T - 0.012) / 2 - 0.005, 0, 0x9c978e, { roughness: 1 });
      if (tex) {
        const top = b(W, 0.012, D, 0, T - 0.006, 0, color, { tex, roughness: 0.9 });
        scaleBoxUV(top.geometry, W, 0.012, D);
      } else {
        const n = Math.max(2, Math.round(W / 0.145));
        for (let i = 0; i < n; i++) b(W / n - 0.006, 0.025, D - 0.02, -W / 2 + (i + 0.5) * (W / n), T - 0.0125, 0, i % 3 ? color : lighter(color, 0.07), { roughness: 0.75 });
      }
      // rubnjak
      const curb = 0xb7b2a8;
      b(W + 0.1, T + 0.02, 0.08, 0, (T + 0.02) / 2 - 0.02, D / 2 + 0.04, curb, { roughness: 0.95 });
      for (const sx of [-1, 1]) b(0.08, T + 0.02, D, sx * (W / 2 + 0.04), (T + 0.02) / 2 - 0.02, 0, curb, { roughness: 0.95 });
      break;
    }
    case 'terrace_roof':
    case 'terrace_glass':
    case 'pergola': {
      // nadstrešnica terase: stupovi sprijeda, greda uz zid i sprijeda, rogovi s blagim padom prema van
      const wood = it.shape === 'terrace_glass' ? darker(color, 0) : color;
      const Hb = H, Hf = H - D * 0.1; // visina uz zid i sprijeda
      const nPosts = Math.max(2, Math.ceil(W / 3.5) + 1);
      for (let i = 0; i < nPosts; i++) {
        const x = -W / 2 + 0.07 + (i * (W - 0.14)) / (nPosts - 1);
        b(0.12, Hf, 0.12, x, Hf / 2, D / 2 - 0.08, wood, { roughness: 0.7 });
        b(0.2, 0.04, 0.2, x, 0.02, D / 2 - 0.08, 0x8a8a86, { roughness: 0.6, metalness: 0.4 });
      }
      b(W + 0.1, 0.18, 0.1, 0, Hf + 0.09, D / 2 - 0.08, wood, { roughness: 0.7 });
      b(W, 0.16, 0.08, 0, Hb + 0.08, -D / 2 + 0.04, wood, { roughness: 0.7 });
      const ang = Math.atan2(Hb - Hf, D);
      const L = Math.hypot(D + 0.25, Hb - Hf);
      const nr = Math.max(2, Math.round(W / 0.65) + 1);
      for (let i = 0; i < nr; i++) {
        const x = -W / 2 + 0.04 + (i * (W - 0.08)) / (nr - 1);
        const r = b(0.07, 0.14, L, x, (Hb + Hf) / 2 + 0.25, 0.12, wood, { roughness: 0.7 });
        r.rotation.x = ang;
      }
      const yTop = (Hb + Hf) / 2 + 0.33;
      if (it.shape === 'terrace_roof') {
        const roof = new THREE.Mesh(new THREE.BoxGeometry(W + 0.3, 0.05, L + 0.1), mat(it.roofColor ?? 0xa5533a, { tex: 'roof', roughness: 0.85 }));
        scaleBoxUV(roof.geometry, W + 0.3, 0.05, L + 0.1);
        roof.position.set(0, yTop, 0.12);
        roof.rotation.x = ang;
        roof.castShadow = true;
        roof.receiveShadow = true;
        tgt.add(roof);
      } else if (it.shape === 'terrace_glass') {
        const gl = new THREE.Mesh(new THREE.BoxGeometry(W + 0.2, 0.012, L), new THREE.MeshPhysicalMaterial({ color: 0xdfeaf0, roughness: 0.05, transparent: true, opacity: 0.35, metalness: 0 }));
        gl.position.set(0, yTop - 0.02, 0.12);
        gl.rotation.x = ang;
        tgt.add(gl);
      } else {
        // pergola: letvice poprijeko
        const nl = Math.max(3, Math.round(L / 0.25));
        for (let i = 0; i < nl; i++) {
          const zz = -D / 2 + 0.1 + (i * (D + 0.1)) / (nl - 1);
          const yy = Hb - (zz + D / 2) * Math.tan(ang) + 0.36;
          b(W + 0.2, 0.05, 0.04, 0, yy, zz, wood, { roughness: 0.7 });
        }
      }
      break;
    }
    case 'deck': {
      const n = Math.max(2, Math.round(D / 0.15));
      for (let i = 0; i < n; i++) b(W, H, D / n - 0.01, 0, H / 2, -D / 2 + (i + 0.5) * (D / n), i % 2 ? color : lighter(color, 0.06), { roughness: 0.8 });
      break;
    }
    case 'lounger': {
      // ležaljka: okvir od drva/pletera na nogama, kotačići, madrac s podignutim naslonom
      const fh = 0.28;
      for (const sx of [-1, 1]) b(0.05, 0.06, D, sx * (W / 2 - 0.025), fh, 0, 0x8c6a48, { tex: 'grain', roughness: 0.7 });
      b(W, 0.06, 0.05, 0, fh, D / 2 - 0.025, 0x8c6a48, { tex: 'grain', roughness: 0.7 });
      for (let z = -D / 2 + 0.1; z < D / 2 - 0.05; z += 0.09) b(W - 0.1, 0.02, 0.06, 0, fh + 0.02, z, 0x9c7a56, { tex: 'grain', roughness: 0.7 });
      for (const sx of [-1, 1]) {
        b(0.05, fh, 0.05, sx * (W / 2 - 0.025), fh / 2, D / 2 - 0.06, 0x8c6a48, { tex: 'grain' });
        const wh = cyl(0.07, 0.07, 0.04, sx * (W / 2 - 0.02), 0.07, -D / 2 + 0.1, 0x2a2a2a, 16);
        wh.rotation.z = Math.PI / 2;
      }
      soft(W - 0.06, 0.07, D * 0.66, 0, fh + 0.07, D * 0.15, color, 0.03, { roughness: 1 });
      const back = soft(W - 0.06, 0.07, D * 0.36, 0, fh + 0.22, -D / 2 + 0.24, color, 0.03, { roughness: 1 });
      back.rotation.x = 0.6;
      const bf = b(W - 0.02, 0.04, D * 0.36, 0, fh + 0.17, -D / 2 + 0.25, 0x8c6a48, { tex: 'grain' });
      bf.rotation.x = 0.6;
      soft(0.4, 0.1, 0.18, 0, fh + 0.4, -D / 2 + 0.12, lighter(color, 0.2), 0.04).rotation.x = 0.6;
      break;
    }
    case 'umbrella': {
      cyl(0.25, 0.25, 0.05, 0, 0.025, 0, 0x555555);
      cyl(0.02, 0.02, H, 0, H / 2, 0, 0x777777, 8);
      const top = new THREE.Mesh(new THREE.ConeGeometry(W / 2, 0.45, 8, 1, true), mat(color, { double: true }));
      top.position.y = H - 0.15;
      top.castShadow = true;
      g.add(top);
      break;
    }
    case 'grill': {
      const steel = { roughness: 0.35, metalness: 0.6 };
      if (W < 0.85) {
        // kuglasti roštilj na tri noge
        const R = Math.min(W, D) / 2, y0 = Math.max(0.55, H - R * 1.6);
        const bowl = new THREE.Mesh(new THREE.SphereGeometry(R, 28, 14, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat(color, { ...steel, double: true }));
        bowl.position.y = y0;
        tgt.add(bowl);
        const lid = new THREE.Mesh(new THREE.SphereGeometry(R * 1.01, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(color, steel));
        lid.position.y = y0 + 0.01;
        lid.scale.y = 0.85;
        tgt.add(lid);
        b(0.12, 0.02, 0.03, 0, y0 + R * 0.85 + 0.03, 0, 0x2a2a2a);
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2;
          const leg = cyl(0.014, 0.014, y0 + 0.05, Math.cos(a) * R * 0.55, (y0 - R * 0.6) / 2, Math.sin(a) * R * 0.55, 0x2a2a2a, 8, metal);
          leg.rotation.set(Math.sin(a) * 0.18, 0, -Math.cos(a) * 0.18);
        }
        for (const sx of [-1, 1]) { const wh = cyl(0.07, 0.07, 0.03, sx * R * 0.6, 0.07, -R * 0.3, 0x1a1a1a, 16); wh.rotation.z = Math.PI / 2; }
      } else {
        // plinski roštilj: ormarić s vratima, bočne police, poklopac s ručkom, gumbi
        const cw = W * 0.62, ch = 0.82;
        b(cw, ch - 0.06, D * 0.9, 0, 0.06 + (ch - 0.06) / 2, 0, darker(color, 0.1), { roughness: 0.5, metalness: 0.3 });
        for (const sx of [-1, 1]) b(cw / 2 - 0.01, ch - 0.18, 0.015, sx * (cw / 4), 0.06 + (ch - 0.12) / 2, D * 0.45 + 0.008, color, steel);
        for (const sx of [-1, 1]) b(0.012, 0.18, 0.02, sx * 0.04, 0.5, D * 0.45 + 0.025, 0xb9bdc0, metal);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const w2 = cyl(0.035, 0.035, 0.03, sx * (cw / 2 - 0.06), 0.035, sz * (D * 0.45 - 0.06), 0x1a1a1a, 12); w2.rotation.z = Math.PI / 2; }
        b(W, 0.03, D * 0.85, 0, ch, 0, 0x2b2d30, { roughness: 0.6 });
        for (const sx of [-1, 1]) b((W - cw) / 2 - 0.02, 0.02, D * 0.7, sx * (cw / 2 + (W - cw) / 4), ch + 0.005, 0, 0x3a3c3f, { tex: 'slats' });
        b(cw, 0.12, 0.04, 0, ch - 0.07, D * 0.45 + 0.02, 0x2b2d30);
        for (let i = 0; i < 4; i++) { const k = cyl(0.018, 0.018, 0.03, -cw * 0.3 + i * cw * 0.2, ch - 0.07, D * 0.45 + 0.05, 0xb9bdc0, 16, metal); k.rotation.x = Math.PI / 2; }
        const hood = cyl(D * 0.4, D * 0.4, cw - 0.02, 0, ch + 0.02, -D * 0.02, color, 24, steel);
        hood.rotation.z = Math.PI / 2;
        hood.scale.set(1, 1, 0.9);
        b(cw * 0.7, 0.025, 0.025, 0, ch + D * 0.3, D * 0.38, 0xb9bdc0, metal);
        for (const sx of [-1, 1]) b(0.02, 0.06, 0.025, sx * cw * 0.33, ch + D * 0.27, D * 0.34, 0xb9bdc0, metal);
      }
      break;
    }
    case 'trampoline': {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(W / 2 - 0.05, 0.05, 8, 48), mat(0x2f6fb0));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = H;
      g.add(ring);
      cyl(W / 2 - 0.1, W / 2 - 0.1, 0.01, 0, H - 0.02, 0, 0x1a1a1a, 48);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        cyl(0.025, 0.025, H, Math.cos(a) * (W / 2 - 0.08), H / 2, Math.sin(a) * (W / 2 - 0.08), 0x777777, 8, metal);
      }
      break;
    }
    case 'swing': {
      for (const sx of [-1, 1]) {
        const l1 = b(0.08, H * 1.06, 0.08, sx * (W / 2), H / 2, -D * 0.16, color);
        l1.rotation.x = 0.3;
        const l2 = b(0.08, H * 1.06, 0.08, sx * (W / 2), H / 2, D * 0.16, color);
        l2.rotation.x = -0.3;
      }
      b(W + 0.1, 0.1, 0.1, 0, H, 0, color);
      for (const sx of [-0.25, 0.25]) {
        b(0.012, H - 0.45, 0.012, sx * W - 0.18, (H + 0.45) / 2, 0, 0x777777);
        b(0.012, H - 0.45, 0.012, sx * W + 0.18, (H + 0.45) / 2, 0, 0x777777);
        b(0.45, 0.04, 0.2, sx * W, 0.45, 0, 0x2f6fb0);
      }
      break;
    }
    case 'shed': {
      // vrtna kućica: obloga od dasaka, vrata s okvirom i ručkom, prozor, strehe s daskama, temelj
      const wallH = H * 0.72;
      b(W + 0.06, 0.1, D + 0.06, 0, 0.05, 0, 0x9a968c, { tex: 'concrete' });
      b(W, wallH - 0.1, D, 0, 0.1 + (wallH - 0.1) / 2, 0, color, { tex: 'slats', roughness: 0.9 });
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) b(0.08, wallH - 0.1, 0.08, sx * (W / 2 - 0.02), 0.1 + (wallH - 0.1) / 2, sz * (D / 2 - 0.02), darker(color, 0.2));
      const rh = H - wallH;
      const half = Math.hypot(W / 2 + 0.2, rh);
      for (const sx of [-1, 1]) {
        const pnl = b(half, 0.04, D + 0.35, sx * (W / 4 + 0.05), wallH + rh / 2, 0, 0x4a4a4a, { tex: 'roof', roughness: 0.9 });
        pnl.rotation.z = -sx * Math.atan2(rh, W / 2 + 0.2);
      }
      // zabati (trokut) u boji obloge
      const tri = new THREE.Shape();
      tri.moveTo(-W / 2, 0);
      tri.lineTo(W / 2, 0);
      tri.lineTo(0, rh);
      tri.closePath();
      for (const sz of [-1, 1]) {
        const gm = new THREE.Mesh(new THREE.ExtrudeGeometry(tri, { depth: 0.03, bevelEnabled: false }), mat(color, { tex: 'slats', roughness: 0.9 }));
        gm.position.set(0, wallH, sz * (D / 2) - (sz > 0 ? 0.03 : 0));
        gm.castShadow = true;
        tgt.add(gm);
      }
      // vrata
      const dw = Math.min(0.9, W * 0.4);
      b(dw + 0.1, 1.9, 0.03, -W * 0.12, 1.0, D / 2 + 0.01, lighter(color, 0.15));
      b(dw, 1.82, 0.03, -W * 0.12, 0.98, D / 2 + 0.02, darker(color, 0.25), { tex: 'slats' });
      const zb = b(dw * 1.05, 0.08, 0.02, -W * 0.12, 0.98, D / 2 + 0.04, darker(color, 0.35));
      zb.rotation.z = Math.atan2(1.6, dw) * 0.5;
      b(0.02, 0.12, 0.03, -W * 0.12 + dw / 2 - 0.08, 1.0, D / 2 + 0.05, 0x2a2a2a, metal);
      // prozor
      if (W > 1.6) {
        b(0.6, 0.5, 0.04, W * 0.25, wallH * 0.62, D / 2 + 0.01, 0xf4f4f2);
        b(0.5, 0.4, 0.02, W * 0.25, wallH * 0.62, D / 2 + 0.03, 0x33404b, { roughness: 0.1, metalness: 0.2 });
        b(0.03, 0.4, 0.03, W * 0.25, wallH * 0.62, D / 2 + 0.04, 0xf4f4f2);
        b(0.7, 0.04, 0.1, W * 0.25, wallH * 0.62 - 0.27, D / 2 + 0.05, darker(color, 0.2));
      }
      break;
    }
    case 'mirror_round': {
      const yc = Math.max(1.0 + H / 2, 1.55);
      const fr = cyl(W / 2, W / 2, Math.max(0.02, D * 0.6), 0, yc, 0, color, 48, metal);
      fr.rotation.x = Math.PI / 2;
      const gl = cyl(W / 2 - Math.min(0.03, W * 0.05), W / 2 - Math.min(0.03, W * 0.05), 0.006, 0, yc, D * 0.3 + 0.002, 0xdde8ea, 48, { roughness: 0.04, metalness: 0.92 });
      gl.rotation.x = Math.PI / 2;
      break;
    }
    case 'mirror':
    case 'mirror_cabinet': {
      const cab = it.shape === 'mirror_cabinet';
      const y0 = cab ? 1.15 : Math.max(0.95, 1.55 - H / 2);
      if (cab) {
        b(W, H, D, 0, y0 + H / 2, 0, 0xf4f4f2);
        for (const sx of (W > 0.7 ? [-1, 1] : [0])) b(sx ? W / 2 - 0.006 : W - 0.01, H - 0.01, 0.006, sx * W / 4, y0 + H / 2, D / 2 + 0.003, 0xdde8ea, { roughness: 0.04, metalness: 0.9 });
        b(W - 0.04, 0.02, 0.03, 0, y0 - 0.01, D / 2 - 0.015, 0xfff4e0, { emissive: 0xffe6b8, emissiveIntensity: 0.5 });
        interactive('ormarić');
      } else {
        const f = Math.min(0.03, W * 0.05);
        b(W, H, Math.max(0.02, D * 0.6), 0, y0 + H / 2, 0, color, metal);
        b(W - 2 * f, H - 2 * f, 0.006, 0, y0 + H / 2, D * 0.3 + 0.002, 0xdde8ea, { roughness: 0.04, metalness: 0.92 });
      }
      break;
    }
    case 'mirror_floor': {
      // podno ogledalo naslonjeno na zid
      const lean = 0.12;
      const grp = new THREE.Group();
      grp.position.set(0, 0, D / 2 - 0.05);
      grp.rotation.x = -lean;
      tgt.add(grp);
      inGroup(grp, () => {
        b(W, H, 0.035, 0, H / 2, 0, color, metal);
        b(W - 0.05, H - 0.05, 0.006, 0, H / 2, 0.02, 0xdde8ea, { roughness: 0.04, metalness: 0.92 });
      });
      break;
    }
    case 'wall_art': {
      const yc = 1.5;
      const n = W / H > 2.2 ? 3 : 1;
      const gap = 0.06, pw = (W - gap * (n - 1)) / n;
      const r = rnd(Math.floor(W * 977 + H * 131 + (color % 997)));
      for (let i = 0; i < n; i++) {
        const x = -W / 2 + pw / 2 + i * (pw + gap);
        const ph = n > 1 ? H * (i === 1 ? 1 : 0.78) : H;
        b(pw, ph, D, x, yc, 0, 0x2a2a2a, { roughness: 0.6 });
        b(pw - 0.05, ph - 0.05, 0.004, x, yc, D / 2 + 0.002, 0xf4f1ea, { roughness: 1 });
        // apstraktni motiv u boji varijante
        for (let k = 0; k < 4; k++) {
          const sw = (pw - 0.12) * (0.25 + r() * 0.5), sh = (ph - 0.12) * (0.2 + r() * 0.45);
          const sx = (r() - 0.5) * (pw - 0.12 - sw), sy = (r() - 0.5) * (ph - 0.12 - sh);
          b(sw, sh, 0.003, x + sx, yc + sy, D / 2 + 0.005 + k * 0.0008, k % 2 ? color : lighter(color, 0.35 + k * 0.1), { roughness: 1 });
        }
      }
      break;
    }
    case 'wall_shelf': {
      const y = 1.35, t = Math.max(0.025, H);
      b(W, t, D, 0, y, 0);
      for (const sx of [-1, 1]) b(0.02, 0.12, D * 0.7, sx * (W / 2 - 0.1), y - 0.07, -D * 0.15, 0x2a2a2a, metal);
      const r = rnd(Math.floor(W * 313));
      let x = -W / 2 + 0.06;
      while (x < W / 2 - 0.1) {
        const k = r();
        if (k < 0.45) { const bw = 0.03 + r() * 0.02; b(bw, 0.16 + r() * 0.06, D * 0.7, x, y + t / 2 + 0.09, 0, [0x8a3b2f, 0x2f5a8a, 0xd9b25a, 0x4e7a4a, 0xe8e2d4][Math.floor(r() * 5)]); x += bw + 0.005; }
        else if (k < 0.7) { cyl(0.04, 0.035, 0.12, x + 0.04, y + t / 2 + 0.06, 0, 0xd8cfc2, 16); sphere(0.06, x + 0.04, y + t / 2 + 0.16, 0, 0x5e7a55, 0.8); x += 0.12; }
        else { cyl(0.035, 0.035, 0.14, x + 0.04, y + t / 2 + 0.07, 0, [0xb4664b, 0xf1efea, 0x33455e][Math.floor(r() * 3)], 16, { roughness: 0.4 }); x += 0.14; }
      }
      break;
    }
    case 'curtain':
    case 'curtain_sheer': {
      const C = it.ceil ?? 2.57;
      const sheer = it.shape === 'curtain_sheer';
      const top = C - 0.06, len = Math.max(0.5, Math.min(H, top - 0.01));
      cyl(0.012, 0.012, W + 0.1, 0, top + 0.02, 0, 0x3a3a3a, 8, metal).rotation.z = Math.PI / 2;
      for (const sx of [-1, 1]) sphere(0.022, sx * (W / 2 + 0.05), top + 0.02, 0, 0x3a3a3a, 1, metal);
      // dva krila, nabrana (naizmjenični nabori), razmaknuta da se vidi prozor
      const opts = sheer ? { roughness: 1, opacity: 0.55, double: true } : { roughness: 1, double: true };
      const panelW = W * 0.3;
      for (const side of [-1, 1]) {
        const folds = Math.max(4, Math.round(panelW / 0.07));
        const fw = panelW / folds;
        for (let i = 0; i < folds; i++) {
          const x = side * (W / 2 - panelW + fw / 2 + i * fw);
          const m = b(fw * 1.15, len, 0.012, x, top - len / 2, (i % 2 ? 0.025 : -0.015), i % 2 ? color : darker(color, 0.08), opts);
          m.rotation.y = (i % 2 ? 0.5 : -0.5);
          m.castShadow = !sheer;
        }
      }
      break;
    }
    case 'wall_clock': {
      const R = W / 2;
      const c1 = cyl(R, R, D, 0, 1.9, 0, color, 40, { roughness: 0.5 });
      c1.rotation.x = Math.PI / 2;
      const face = cyl(R * 0.9, R * 0.9, 0.004, 0, 1.9, D / 2 + 0.002, 0xf6f4ef, 40, { roughness: 1 });
      face.rotation.x = Math.PI / 2;
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6;
        b(0.008, i % 3 ? 0.02 : 0.04, 0.003, Math.sin(a) * R * 0.78, 1.9 + Math.cos(a) * R * 0.78, D / 2 + 0.005, 0x222222).rotation.z = -a;
      }
      const h1 = b(0.012, R * 0.5, 0.003, 0, 1.9 + R * 0.25, D / 2 + 0.008, 0x222222);
      const h2 = b(0.008, R * 0.72, 0.003, R * 0.25, 1.9 + R * 0.1, D / 2 + 0.01, 0x222222);
      h1.castShadow = h2.castShadow = false;
      h2.rotation.z = -1.2;
      h2.position.set(Math.sin(1.2) * R * 0.36, 1.9 + Math.cos(1.2) * R * 0.36, D / 2 + 0.01);
      break;
    }
    case 'vase':
    case 'decor_set':
    case 'small_appliances': {
      const e = it.elev || 0; // stoji na stolu/komodi/radnoj ploči
      if (it.shape === 'vase') {
        const v = new THREE.Mesh(new THREE.LatheGeometry([0.05, 0.08, 0.1, 0.1, 0.085, 0.055, 0.04, 0.05].map((rr, i, a) => new THREE.Vector2(rr * W * 3.2, (i / (a.length - 1)) * H * 0.7)), 28), mat(color, { roughness: 0.35, double: true }));
        v.position.y = e;
        v.castShadow = true;
        tgt.add(v);
        const r = rnd(Math.floor(H * 1000));
        for (let i = 0; i < 9; i++) {
          const a = r() * Math.PI * 2, s = r() * W * 0.35;
          const st = cyl(0.003, 0.003, H * 0.45, Math.cos(a) * s * 0.4, e + H * 0.85 - H * 0.25, Math.sin(a) * s * 0.4, 0x4e7a4a, 5);
          st.rotation.set(Math.sin(a) * 0.25, 0, Math.cos(a) * 0.25);
          sphere(0.025 + r() * 0.02, Math.cos(a) * s, e + H * (0.88 + r() * 0.12), Math.sin(a) * s, [0xd94f5c, 0xf2d06b, 0xf4f1ea, 0xc988c4][Math.floor(r() * 4)], 0.8);
        }
      } else if (it.shape === 'decor_set') {
        // knjige, svijeće i zdjelica
        b(W * 0.45, 0.035, D * 0.8, -W * 0.22, e + 0.0175, 0, 0x33455e);
        b(W * 0.42, 0.03, D * 0.75, -W * 0.22, e + 0.05, 0.005, 0xd8cfc2);
        b(W * 0.4, 0.028, D * 0.72, -W * 0.22, e + 0.079, -0.005, 0x8a3b2f);
        for (const [x, h] of [[W * 0.12, H * 0.8], [W * 0.24, H * 0.55]]) {
          cyl(0.025, 0.025, h, x, e + h / 2, -D * 0.15, 0xf1ece0, 16, { roughness: 0.7 });
          cyl(0.003, 0.003, 0.015, x, e + h + 0.008, -D * 0.15, 0x222222, 5);
        }
        const bowl = new THREE.Mesh(new THREE.SphereGeometry(Math.min(W, D) * 0.25, 20, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat(color, { roughness: 0.4, double: true }));
        bowl.position.set(W * 0.2, e + Math.min(W, D) * 0.25, D * 0.18);
        tgt.add(bowl);
      } else {
        // kuhalo, toster i aparat za kavu
        const s = Math.min(1, W / 0.9);
        cyl(0.075 * s, 0.085 * s, 0.22 * s, -W * 0.34, e + 0.11 * s, 0, color, 24, { roughness: 0.3, metalness: 0.4 });
        b(0.05 * s, 0.03, 0.03, -W * 0.34 + 0.09 * s, e + 0.16 * s, 0, 0x222222);
        b(0.26 * s, 0.18 * s, 0.16 * s, 0, e + 0.09 * s, 0, color, { roughness: 0.3, metalness: 0.4 });
        for (const sx of [-1, 1]) b(0.1 * s, 0.01, 0.03, sx * 0.06 * s, e + 0.181 * s, 0, 0x111111);
        b(0.22 * s, 0.32 * s, 0.3 * s, W * 0.32, e + 0.16 * s, -0.02, 0x2a2b2d, { roughness: 0.4 });
        b(0.12 * s, 0.03, 0.12 * s, W * 0.32, e + 0.05 * s, 0.07 * s, 0x777777, metal);
        cyl(0.03, 0.025, 0.07, W * 0.32, e + 0.11 * s, 0.07 * s, 0xf4f4f2, 16);
      }
      break;
    }
    case 'screen': {
      // paravan: tri krila u cik-cak
      const n = 3, pw = W / n;
      for (let i = 0; i < n; i++) {
        const pg = new THREE.Group();
        pg.position.set(-W / 2 + pw / 2 + i * pw, 0, i % 2 ? D * 0.25 : -D * 0.25);
        pg.rotation.y = i % 2 ? 0.35 : -0.35;
        tgt.add(pg);
        inGroup(pg, () => {
          for (const sx of [-1, 1]) b(0.03, H, 0.03, sx * (pw / 2 - 0.015), H / 2, 0, darker(color, 0.25));
          b(pw - 0.06, H - 0.12, 0.01, 0, H / 2 + 0.02, 0, color, { tex: 'slats', roughness: 0.9 });
        });
      }
      break;
    }
    case 'basket': {
      const v = new THREE.Mesh(new THREE.CylinderGeometry(W / 2, W / 2 * 0.85, H, 28, 4, true), mat(color, { tex: 'slats', roughness: 1, double: true }));
      v.position.y = H / 2;
      v.castShadow = true;
      tgt.add(v);
      cyl(W / 2 * 0.85, W / 2 * 0.85, 0.01, 0, 0.005, 0, color, 28);
      const tor = new THREE.Mesh(new THREE.TorusGeometry(W / 2, 0.012, 6, 32), mat(darker(color, 0.15)));
      tor.rotation.x = Math.PI / 2;
      tor.position.y = H;
      tgt.add(tor);
      break;
    }
    case 'coat_rack': {
      cyl(0.18, 0.2, 0.03, 0, 0.015, 0, color, 24, metal);
      cyl(0.018, 0.018, H, 0, H / 2, 0, color, 10, metal);
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        const hk = cyl(0.008, 0.008, 0.16, Math.cos(a) * 0.06, H - 0.12, Math.sin(a) * 0.06, color, 6, metal);
        hk.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
      }
      soft(0.38, 0.75, 0.14, 0.1, H - 0.55, 0.06, 0x8c5a35, 0.05);
      break;
    }
    // ---------------------------------------------------------------- kupaonica i kuhinja
    case 'shower_walkin': {
      b(W, 0.03, D, 0, 0.015, 0, 0xe8e6e1, { tex: 'tile', roughness: 0.5 });
      b(0.008, 2.0, D * 0.75, W / 2 - 0.004, 1.0 + 0.03, -D * 0.125, 0, { glass: true });
      b(0.02, 0.02, D * 0.75, W / 2 - 0.004, 2.03, -D * 0.125, color, metal);
      b(0.02, 2.0, 0.02, W / 2 - 0.004, 1.03, D * 0.25, color, metal);
      cyl(0.11, 0.11, 0.012, 0, 2.1, -D / 2 + 0.25, color, 24, metal);
      b(0.02, 0.02, 0.24, 0, 2.12, -D / 2 + 0.13, color, metal);
      b(0.07, 0.12, 0.03, -W * 0.25, 1.1, -D / 2 + 0.02, color, metal);
      b(0.14, 0.01, 0.1, 0, 0.035, 0, 0x9a9a9a, metal);
      break;
    }
    case 'bath_free': {
      const shapePts = [0, 0.6, 0.85, 0.95, 1.0, 1.0].map((rr, i, a) => new THREE.Vector2(rr * 0.5, (i / (a.length - 1)) * H));
      const outer = new THREE.Mesh(new THREE.LatheGeometry(shapePts, 48), mat(color, { roughness: 0.25, double: true }));
      outer.scale.set(W, 1, D);
      outer.castShadow = true;
      tgt.add(outer);
      const water = cyl(0.5, 0.5, 0.01, 0, H * 0.7, 0, 0xbfe1ee, 48, { roughness: 0.05, opacity: 0.7 });
      water.scale.set(W * 0.9, 1, D * 0.9);
      cyl(0.015, 0.02, 1.0, -W / 2 - 0.12, 0.5, 0, 0xcfd2d4, 12, metal);
      b(0.18, 0.02, 0.03, -W / 2 - 0.04, 0.98, 0, 0xcfd2d4, metal);
      break;
    }
    case 'bidet': {
      const v = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.15, 0.38, 28), mat(color, { roughness: 0.2 }));
      v.scale.z = D / 0.38;
      v.position.set(0, 0.2, 0.02);
      v.castShadow = true;
      tgt.add(v);
      b(W, 0.04, 0.12, 0, 0.38, -D / 2 + 0.06, color, { roughness: 0.2 });
      cyl(0.012, 0.015, 0.1, 0, 0.44, -D / 2 + 0.07, 0xcfd2d4, 10, metal);
      break;
    }
    case 'wall_cabinet': {
      const y0 = 1.45;
      b(W, H, D - 0.02, 0, y0 + H / 2, -0.01, inside);
      const n = Math.max(1, Math.round(W / 0.6));
      for (let i = 0; i < n; i++) {
        const pw = W / n;
        hinged(pw - 0.004, H - 0.004, -W / 2 + i * pw + (i % 2 ? pw : 0), y0 + 0.002, D / 2 - 0.02, i % 2 ? -1 : 1, color, { roughness: 0.5 }, 0.08);
      }
      interactive('ormarić');
      break;
    }
    case 'hood': {
      const C = it.ceil ?? 2.57;
      const y0 = 1.55;
      const lo = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.5, 0.14, 4, 1), mat(color, { roughness: 0.3, metalness: 0.6 }));
      lo.rotation.y = Math.PI / 4;
      lo.scale.set(W / 0.7, 1, D / 0.7);
      lo.position.set(0, y0 + 0.07, 0);
      lo.castShadow = true;
      tgt.add(lo);
      b(W * 0.35, Math.max(0.2, C - y0 - 0.14), D * 0.45, 0, y0 + 0.14 + (C - y0 - 0.14) / 2, -D / 2 + D * 0.225, color, { roughness: 0.3, metalness: 0.6 });
      b(W * 0.7, 0.006, D * 0.6, 0, y0 + 0.002, 0, 0x555555, metal);
      break;
    }
    case 'oven_tall': {
      cabinet(W, H, D, 1, [0.72, 1.5]);
      b(W - 0.04, 0.58, 0.02, 0, 0.75 + 0.29, D / 2 + 0.012, 0x1d1e20, { roughness: 0.15 });
      b(W - 0.1, 0.02, 0.03, 0, 1.3, D / 2 + 0.03, 0xb9bdc0, metal);
      b(W - 0.04, 0.36, 0.02, 0, 1.36 + 0.18 + 0.02, D / 2 + 0.012, 0x1d1e20, { roughness: 0.15 });
      interactive('ormarić');
      break;
    }
    // ---------------------------------------------------------------- okućnica i vrt
    case 'garden_light': {
      const bollard = H < 1.2;
      cyl(0.06, 0.07, H - 0.12, 0, (H - 0.12) / 2, 0, color, 16, metal);
      const glow = mat(0xfff4e0, { emissive: 0xffd9a0, emissiveIntensity: 0.9 }).clone();
      const lamp = new THREE.Mesh(bollard ? new THREE.CylinderGeometry(0.065, 0.065, 0.1, 16) : new THREE.SphereGeometry(0.13, 20, 14), glow);
      lamp.position.y = H - (bollard ? 0.07 : 0.06);
      tgt.add(lamp);
      cyl(bollard ? 0.08 : 0.06, bollard ? 0.08 : 0.06, 0.03, 0, H - 0.005, 0, color, 16, metal);
      const pt = { mat: glow, emi: 0.9 };
      if (lampBudget > 0 && g.userData?.kind) {
        lampBudget--;
        const L = new THREE.PointLight(0xffd6a0, 0, bollard ? 5 : 9, 1.5);
        L.position.set(0, H - 0.1, 0);
        tgt.add(L);
        pt.light = L;
        pt.li = bollard ? 1.5 : 3;
      }
      parts.push(pt);
      interactive('svjetlo', 1, true);
      break;
    }
    case 'gazebo': {
      const ph = H - 0.9;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) b(0.14, ph, 0.14, sx * (W / 2 - 0.12), ph / 2, sz * (D / 2 - 0.12), color, { tex: 'wood' });
      for (const sz of [-1, 1]) b(W, 0.16, 0.1, 0, ph - 0.08, sz * (D / 2 - 0.12), color, { tex: 'wood' });
      for (const sx of [-1, 1]) b(0.1, 0.16, D, sx * (W / 2 - 0.12), ph - 0.08, 0, color, { tex: 'wood' });
      const hyp = Math.hypot(W, D);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(hyp / 2 + 0.3, 0.9, 4, 1), mat(0x6e4535, { tex: 'roof', roughness: 0.9 }));
      roof.rotation.y = Math.PI / 4;
      roof.scale.set((W / hyp) * 1.414, 1, (D / hyp) * 1.414);
      roof.position.y = ph + 0.45;
      roof.castShadow = true;
      tgt.add(roof);
      b(W - 0.3, 0.02, D - 0.3, 0, 0.01, 0, darker(color, 0.1), { tex: 'wood' });
      // ograda do pola visine na tri strane
      for (const sx of [-1, 1]) b(0.04, 0.06, D - 0.3, sx * (W / 2 - 0.12), 0.9, 0, color, { tex: 'wood' });
      b(W - 0.3, 0.06, 0.04, 0, 0.9, -(D / 2 - 0.12), color, { tex: 'wood' });
      for (const sx of [-1, 1]) for (let k = 1; k < 6; k++) b(0.03, 0.88, 0.03, sx * (W / 2 - 0.12), 0.44, -D / 2 + 0.12 + (k * (D - 0.24)) / 6, color);
      break;
    }
    case 'hot_tub': {
      const t = 0.12;
      for (const sz of [-1, 1]) b(W, H, t, 0, H / 2, sz * (D / 2 - t / 2), color, { tex: 'slats', roughness: 0.8 });
      for (const sx of [-1, 1]) b(t, H, D - 2 * t, sx * (W / 2 - t / 2), H / 2, 0, color, { tex: 'slats', roughness: 0.8 });
      b(W - 2 * t, H * 0.5, D - 2 * t, 0, H * 0.25, 0, 0xe9eef0);
      b(W - 2 * t, 0.02, D - 2 * t, 0, H - 0.14, 0, 0x6fc6e0, { roughness: 0.05, emissive: 0x2a7f9a, emissiveIntensity: 0.25, opacity: 0.85 });
      b(W + 0.02, 0.03, t + 0.02, 0, H + 0.015, -(D / 2 - t / 2), 0x9a9c9a);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) sphere(0.1, sx * (W / 2 - 0.25), H - 0.25, sz * (D / 2 - 0.25), 0xeeeeee, 0.6);
      break;
    }
    case 'garden_shower': {
      b(0.9, 0.05, 0.9, 0, 0.025, 0, 0x9c7350, { tex: 'slats' });
      cyl(0.03, 0.03, H, 0, H / 2, -0.3, color, 12, metal);
      b(0.03, 0.03, 0.35, 0, H - 0.02, -0.15, color, metal);
      cyl(0.11, 0.11, 0.02, 0, H - 0.05, 0.02, color, 24, metal);
      b(0.08, 0.1, 0.04, 0, 1.05, -0.27, color, metal);
      break;
    }
    case 'fire_pit': {
      const R = W / 2;
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 1.05, H, 32, 1, true), mat(color, { tex: 'stone', double: true }));
      ring.position.y = H / 2;
      ring.castShadow = true;
      tgt.add(ring);
      const top = new THREE.Mesh(new THREE.RingGeometry(R * 0.72, R, 32), mat(color, { tex: 'stone', double: true }));
      top.rotation.x = -Math.PI / 2;
      top.position.y = H;
      tgt.add(top);
      cyl(R * 0.72, R * 0.72, 0.02, 0, H * 0.4, 0, 0x2a2420, 32);
      for (let i = 0; i < 4; i++) {
        const lg = cyl(0.04, 0.04, R * 0.9, 0, H * 0.45, 0, 0x5a3a22, 8);
        lg.rotation.set(0, (i * Math.PI) / 4, Math.PI / 2);
      }
      const flame = mat(0xff8a3d, { emissive: 0xff6a1a, emissiveIntensity: 1.4 }).clone();
      const fl = [];
      for (let i = 0; i < 5; i++) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.07 + (i % 2) * 0.03, 0.3 + (i % 3) * 0.08, 10), flame);
        c.position.set(Math.cos(i * 1.3) * R * 0.25, H * 0.45 + 0.17, Math.sin(i * 1.3) * R * 0.25);
        tgt.add(c);
        fl.push(c);
      }
      parts.push({ mat: flame, emi: 1.4 });
      interactive('vatru', 1, true);
      break;
    }
    case 'sandbox': {
      for (const sz of [-1, 1]) b(W, H, 0.08, 0, H / 2, sz * (D / 2 - 0.04), color, { tex: 'wood' });
      for (const sx of [-1, 1]) b(0.08, H, D, sx * (W / 2 - 0.04), H / 2, 0, color, { tex: 'wood' });
      b(W - 0.16, 0.02, D - 0.16, 0, H * 0.7, 0, 0xe6d2a0, { roughness: 1 });
      cyl(0.08, 0.06, 0.1, W * 0.2, H * 0.7 + 0.05, D * 0.1, 0xd94f5c, 16);
      break;
    }
    case 'raised_bed': {
      for (const sz of [-1, 1]) b(W, H, 0.05, 0, H / 2, sz * (D / 2 - 0.025), color, { tex: 'wood' });
      for (const sx of [-1, 1]) b(0.05, H, D, sx * (W / 2 - 0.025), H / 2, 0, color, { tex: 'wood' });
      b(W - 0.1, 0.02, D - 0.1, 0, H - 0.06, 0, 0x4a3426, { roughness: 1 });
      const r = rnd(Math.floor(W * 101 + D * 7));
      const rows = Math.max(1, Math.round(D / 0.35));
      for (let j = 0; j < rows; j++) for (let x = -W / 2 + 0.15; x < W / 2 - 0.1; x += 0.22) {
        sphere(0.07 + r() * 0.04, x, H - 0.02, -D / 2 + (j + 0.5) * (D / rows), [0x5e8a4a, 0x6e9a55, 0x4f7f4a][j % 3], 0.7);
        if (j === 0 && r() < 0.4) sphere(0.025, x + 0.04, H + 0.04, -D / 2 + 0.5 * (D / rows), 0xd9452f);
      }
      break;
    }
    case 'planter': {
      b(W, H * 0.45, D, 0, H * 0.225, 0, color, { roughness: 0.8 });
      b(W - 0.06, 0.02, D - 0.06, 0, H * 0.45, 0, 0x4a3426, { roughness: 1 });
      const r = rnd(Math.floor(W * 53 + H * 11));
      cyl(0.03, 0.04, H * 0.35, 0, H * 0.45 + H * 0.17, 0, 0x6b4a33, 8);
      for (let i = 0; i < 9; i++) sphere(Math.min(W, D) * (0.2 + r() * 0.12), (r() - 0.5) * W * 0.45, H * (0.72 + r() * 0.2), (r() - 0.5) * D * 0.45, i % 2 ? 0x5f7f4a : 0x7a9a5c, 0.9);
      break;
    }
    case 'shrub':
    case 'shrub_flower': {
      for (const m of plantMeshes('bush', Math.floor(W * 71 + H * 17) % 4, color, W / 0.95, H / 0.62, D / 0.95)) tgt.add(m);
      if (it.shape === 'shrub_flower') {
        const r = rnd(Math.floor(W * 71 + H * 17));
        for (let i = 0; i < 26; i++) {
          const a = r() * Math.PI * 2, u = r();
          sphere(0.028 + r() * 0.015, Math.cos(a) * W * 0.36 * Math.sqrt(1 - u * u), H * (0.5 + u * 0.42), Math.sin(a) * D * 0.36 * Math.sqrt(1 - u * u), [0xd94f8c, 0xe87aa8, 0xf2f0f6][i % 3], 0.8);
        }
      }
      break;
    }
    case 'fountain': {
      const R = W / 2;
      const basin = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 1.05, 0.4, 36, 1, true), mat(color, { tex: 'stone', double: true }));
      basin.position.y = 0.2;
      basin.castShadow = true;
      tgt.add(basin);
      cyl(R * 0.97, R * 0.97, 0.01, 0, 0.32, 0, 0x6fb6cc, 36, { roughness: 0.05 });
      cyl(0.1, 0.14, H - 0.4, 0, 0.4 + (H - 0.4) / 2 - 0.2, 0, color, 16, { tex: 'stone' });
      cyl(R * 0.4, R * 0.25, 0.12, 0, H - 0.1, 0, color, 24, { tex: 'stone' });
      cyl(R * 0.36, R * 0.36, 0.01, 0, H - 0.05, 0, 0x6fb6cc, 24, { roughness: 0.05 });
      const jet = cyl(0.02, 0.04, 0.35, 0, H + 0.12, 0, 0xcfe9f2, 10, { opacity: 0.6, roughness: 0.05 });
      jet.castShadow = false;
      break;
    }
    case 'hammock': {
      for (const sz of [-1, 1]) {
        const p = cyl(0.04, 0.05, H, 0, H / 2, sz * (D / 2 - 0.05), 0x6b4a33, 10, { tex: 'wood' });
        p.castShadow = true;
      }
      b(0.05, 0.05, D, 0, 0.06, 0, 0x6b4a33, { tex: 'wood' });
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, H - 0.25, -D / 2 + 0.1), new THREE.Vector3(0, -0.15, 0), new THREE.Vector3(0, H - 0.25, D / 2 - 0.1));
      const pts = curve.getPoints(16);
      for (let i = 2; i < pts.length - 3; i++) {
        const a = pts[i], c = pts[i + 1];
        const seg = b(W * 0.9, 0.02, a.distanceTo(c) + 0.01, 0, (a.y + c.y) / 2, (a.z + c.z) / 2, color, { roughness: 1, double: true });
        seg.rotation.x = -Math.atan2(c.y - a.y, c.z - a.z);
      }
      for (const [a, c] of [[pts[0], pts[2]], [pts[pts.length - 3], pts[pts.length - 1]]]) {
        const rope = cyl(0.006, 0.006, a.distanceTo(c), 0, (a.y + c.y) / 2, (a.z + c.z) / 2, 0xd8cfc2, 5);
        rope.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.clone().sub(a).normalize());
      }
      break;
    }
    case 'bins': {
      const n = Math.max(1, Math.round(W / 0.62));
      const cols = [0x3f6b3a, 0x2f5a8a, 0xd9b25a, 0x5a5a5a];
      for (let i = 0; i < n; i++) {
        const x = -W / 2 + (i + 0.5) * (W / n), bw = W / n - 0.06;
        b(bw, H - 0.05, D - 0.05, x, (H - 0.05) / 2, 0, cols[i % cols.length], { roughness: 0.6 });
        b(bw + 0.03, 0.05, D, x, H - 0.025, 0.01, darker(cols[i % cols.length], 0.2), { roughness: 0.6 });
        for (const sx of [-1, 1]) { const wh = cyl(0.08, 0.08, 0.04, x + sx * (bw / 2 - 0.05), 0.08, -D / 2 + 0.06, 0x1a1a1a, 14); wh.rotation.z = Math.PI / 2; }
      }
      break;
    }
    case 'mailbox': {
      // sandučić na stupu: betonska stopa, kutija s kosim krovićem, otvor s poklopcem, pločica s imenom, bravica
      const top = H - 0.32;
      b(0.2, 0.06, 0.2, 0, 0.03, 0, 0x9a9a96, { tex: 'concrete' });
      b(0.06, top, 0.06, 0, top / 2, 0, 0x2a2a2a, { roughness: 0.4, metalness: 0.5 });
      const box = b(W, 0.3, D, 0, top + 0.15, 0, color, { roughness: 0.35, metalness: 0.4 });
      box.castShadow = true;
      const roof = b(W + 0.03, 0.02, D + 0.05, 0, top + 0.31, 0.01, darker(color, 0.15), { roughness: 0.35, metalness: 0.4 });
      roof.rotation.x = 0.12;
      b(W * 0.62, 0.035, 0.012, 0, top + 0.24, D / 2 + 0.006, darker(color, 0.25), { roughness: 0.4, metalness: 0.4 });
      b(W * 0.55, 0.008, 0.004, 0, top + 0.24, D / 2 + 0.013, 0x111111);
      b(0.11, 0.035, 0.004, 0, top + 0.1, D / 2 + 0.003, 0xd8d4cc, { roughness: 0.5 });
      const lk = cyl(0.009, 0.009, 0.01, W / 2 - 0.05, top + 0.06, D / 2 + 0.005, 0xc9a55a, 12, metal);
      lk.rotation.x = Math.PI / 2;
      break;
    }
    case 'carport': {
      // nadstrešnica za auto: stupovi s papučama, grede, rogovi, krovne ploče, oluk
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        b(0.12, H, 0.12, sx * (W / 2 - 0.06), H / 2, sz * (D / 2 - 0.06), color, { tex: 'grain' });
        b(0.16, 0.04, 0.16, sx * (W / 2 - 0.06), 0.02, sz * (D / 2 - 0.06), 0x555555, metal);
      }
      for (const sx of [-1, 1]) b(0.08, 0.2, D + 0.3, sx * (W / 2 - 0.06), H - 0.1, 0, color, { tex: 'grain' });
      for (let z = -D / 2 - 0.1; z <= D / 2 + 0.1; z += 0.6) b(W + 0.3, 0.14, 0.06, 0, H + 0.07, z, darker(color, 0.08), { tex: 'grain' });
      const roof = b(W + 0.4, 0.03, D + 0.4, 0, H + 0.16, 0, 0x8a9096, { tex: 'slats', roughness: 0.5, metalness: 0.3 });
      roof.rotation.x = 0.03;
      const gt = cyl(0.06, 0.06, W + 0.4, 0, H + 0.08, D / 2 + 0.22, 0x8a8d8f, 10, metal);
      gt.rotation.z = Math.PI / 2;
      cyl(0.04, 0.04, H, W / 2 + 0.1, H / 2, D / 2 + 0.22, 0x8a8d8f, 8, metal);
      break;
    }
    case 'car': {
      // osobni auto: profil karoserije izvučen po širini, staklo, kotači s felgama, svjetla
      const L = D, HH = H;
      const sh = new THREE.Shape();
      const P = [[-L / 2 + 0.06, 0.22], [L / 2 - 0.06, 0.22], [L / 2, 0.38], [L / 2 - 0.03, 0.66], [L / 2 - 0.25, 0.74], [L / 2 - 1.0, 0.84], [L / 2 - 1.6, HH - 0.03],
        [-L / 2 + 1.05, HH], [-L / 2 + 0.4, 0.9], [-L / 2 + 0.05, 0.82], [-L / 2, 0.42]];
      // donji rub s lukovima blatobrana iznad kotača
      sh.moveTo(P[0][0], P[0][1]);
      for (const cz of [-(L / 2 - 0.78), L / 2 - 0.78]) {
        sh.lineTo(cz - 0.38, 0.22);
        sh.lineTo(cz - 0.38, 0.32);
        sh.absarc(cz, 0.32, 0.38, Math.PI, 0, true);
        sh.lineTo(cz + 0.38, 0.22);
      }
      for (const [x, y] of P.slice(1)) sh.lineTo(x, y);
      sh.closePath();
      const bodyW = W - 0.08;
      const geo = new THREE.ExtrudeGeometry(sh, { depth: bodyW, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 3, curveSegments: 4 });
      geo.rotateY(-Math.PI / 2);
      geo.translate(bodyW / 2, 0, 0);
      const body = new THREE.Mesh(geo, mat(color, { roughness: 0.22, metalness: 0.55 }));
      body.castShadow = body.receiveShadow = true;
      tgt.add(body);
      // stakla (malo izvan karoserije: vjetrobran, krov ostaje u boji)
      const gs = new THREE.Shape();
      const G = [[L / 2 - 0.98, 0.86], [L / 2 - 1.56, HH - 0.06], [-L / 2 + 1.06, HH - 0.05], [-L / 2 + 0.43, 0.92]];
      gs.moveTo(G[0][0] + 0.02, G[0][1]);
      for (const [x, y] of G.slice(1)) gs.lineTo(x, y);
      gs.closePath();
      const gw = W + 0.004;
      const gg = new THREE.ExtrudeGeometry(gs, { depth: gw, bevelEnabled: false });
      gg.rotateY(-Math.PI / 2);
      gg.translate(gw / 2, 0.012, 0);
      const glass = new THREE.Mesh(gg, mat(0x1b2530, { roughness: 0.05, metalness: 0.6 }));
      tgt.add(glass);
      // srednji stup
      for (const sx of [-1, 1]) b(0.012, HH - 0.95, 0.08, sx * (gw / 2 + 0.002), 0.9 + (HH - 0.95) / 2, -0.15, color, { roughness: 0.3, metalness: 0.5 });
      // kotači
      for (const sz of [-1, 1]) for (const sx of [-1, 1]) {
        const z = sz * (L / 2 - 0.78), x = sx * (W / 2 - 0.15);
        const tyre = cyl(0.32, 0.32, 0.22, x, 0.32, z, 0x151515, 28, { roughness: 0.9 });
        tyre.rotation.z = Math.PI / 2;
        const rim = cyl(0.2, 0.2, 0.02, x + sx * 0.11, 0.32, z, 0xc4c8cc, 20, { roughness: 0.25, metalness: 0.9 });
        rim.rotation.z = Math.PI / 2;
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2;
          const sp = b(0.012, 0.15, 0.035, x + sx * 0.122, 0.32 + Math.cos(a) * 0.08, z + Math.sin(a) * 0.08, 0x8d9296, metal);
          sp.rotation.x = -a;
        }
      }
      // svjetla, maska, tablice, retrovizori
      for (const sx of [-1, 1]) {
        b(0.32, 0.08, 0.04, sx * (W / 2 - 0.25), 0.62, L / 2 - 0.02, 0xf4f6f8, { emissive: 0xffffff, emissiveIntensity: 0.15, roughness: 0.1 });
        b(0.3, 0.07, 0.04, sx * (W / 2 - 0.24), 0.7, -L / 2 + 0.03, 0xb3161b, { emissive: 0x7a0a0a, emissiveIntensity: 0.3, roughness: 0.2 });
        b(0.05, 0.08, 0.14, sx * (W / 2 + 0.03), 0.93, L / 2 - 1.08, color, { roughness: 0.25, metalness: 0.5 });
      }
      b(W * 0.42, 0.1, 0.03, 0, 0.48, L / 2 + 0.005, 0x1a1a1a, { roughness: 0.6 });
      for (const sz of [-1, 1]) b(0.52, 0.11, 0.01, 0, 0.42, sz * (L / 2 + 0.012), 0xf2f2f2, { roughness: 0.5 });
      break;
    }
    default:
      b(W, H, D, 0, H / 2, 0);
  }
}

const gltfCache = new Map();
function loadModel(loader, url, g, W, D, H, color) {
  const ph = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), mat(color));
  ph.position.y = H / 2;
  g.add(ph);
  let p = gltfCache.get(url);
  if (!p) {
    p = loader.loadAsync(url).then((gl) => gl.scene);
    gltfCache.set(url, p);
  }
  p.then((src) => {
    const obj = src.clone(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const s = Math.min(W / (size.x || 1), H / (size.y || 1), D / (size.z || 1));
    obj.scale.setScalar(s);
    const b2 = new THREE.Box3().setFromObject(obj);
    const c = b2.getCenter(new THREE.Vector3());
    obj.position.set(-c.x, -b2.min.y, -c.z);
    obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    g.remove(ph);
    g.add(obj);
  }).catch((e) => console.warn('[Planstratiq3D] model nije učitan', url, e));
}

// ------------------------------------------------------------------ engine
class Engine {
  constructor() {
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.localClippingEnabled = true; // zidovi potkrovlja odrezani kosim krovom
    Object.assign(r.domElement.style, { display: 'block', width: '100%', height: '100%', outline: 'none', touchAction: 'none' });

    const scene = (this.scene = new THREE.Scene());
    const pm = new THREE.PMREMGenerator(r);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;
    scene.fog = new THREE.Fog(0xcfdbe3, 160, 1050);

    this.sky = new Sky();
    this.sky.scale.setScalar(900);
    this.sky.userData.noAO = true;
    const u = this.sky.material.uniforms;
    u.turbidity.value = 3.5;
    u.rayleigh.value = 1.1;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.8;
    scene.add(this.sky);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1200);
    this.camera.position.set(14, 7, 20);

    this.hemi = new THREE.HemisphereLight(0xdfeeff, 0x6b6250, 0.55);
    scene.add(this.hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xfff1dc, 2.6));
    sun.castShadow = true;
    const hq = !matchMedia('(pointer: coarse)').matches;
    this.hq = hq;
    sun.shadow.mapSize.set(hq ? 4096 : 2048, hq ? 4096 : 2048);
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.025;
    Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 160 });
    scene.add(sun, sun.target);
    this.indoor = new THREE.PointLight(0xffe7c4, 0, 14, 1.6);
    scene.add(this.indoor);
    this.ambient = new THREE.AmbientLight(0xfff6ea, 0);
    scene.add(this.ambient);

    const ground = new THREE.Mesh(new THREE.CircleGeometry(400, 64).rotateX(-Math.PI / 2), mat(0xa9bb92, { tex: 'grass', roughness: 1 }));
    ground.position.y = -0.01;
    ground.receiveShadow = true;
    scene.add(ground);
    this.ground = ground;

    this.world = new THREE.Group();
    scene.add(this.world);
    this._clouds();

    this.orbit = new OrbitControls(this.camera, r.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.maxPolarAngle = Math.PI / 2.05;
    this.orbit.minDistance = 0.6;
    this.orbit.maxDistance = 260;
    this.orbit.screenSpacePanning = false;
    // zoom ide prema mjestu ispod miša (ne uvijek u središte), pa se slobodno „putuje” po cijeloj okolini
    this.orbit.zoomToCursor = true;
    this.orbit.zoomSpeed = 1.2;
    this.orbit.panSpeed = 1.1;

    this.fpv = new PointerLockControls(this.camera, r.domElement);
    this.fpv.addEventListener('lock', () => this._updateHint());
    this.fpv.addEventListener('unlock', () => { this.keys.clear(); this._updateHint(); });

    this.avatar = this._makeAvatar();
    this.avatar.root.visible = false;
    scene.add(this.avatar.root);
    this.tp = { x: 0, z: 0, heading: 0, yaw: 0, pitch: 0.78, dist: 5.2, speed: 0, phase: 0 };
    this.kbd = false;
    this.wallMeshes = [];

    this.mode = 'orbit';
    this.keys = new Set();
    this.colliders = [];
    this.ceilings = [];
    this.roofs = [];
    this.itemGroups = new Map();
    this.wallGroups = new Map();
    this.plan = null;
    this.fy = 0; // visina poda aktivne etaže
    this.showAll = false; // u pogledu izvana prikaži i etaže iznad aktivne
    this.levelGroups = [];
    this.inters = []; // vrata, prozori, ormari, svjetla…
    this.openState = new Map(); // id -> 0/1 (pamti se kroz ponovnu izgradnju scene)
    this.aim = null;
    this.aimAt = 0;
    this._tgt = null;
    this._passive = false;
    this.framed = false;
    this.savedOrbit = null;
    this.selection = { kind: '', id: '' };
    this.selHelper = null;
    this.loader = new GLTFLoader();
    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.time = 15;
    this.touch = { move: null, look: null, vx: 0, vz: 0 };
    this.lastPose = 0;
    this.onEvent = null;
    this.setTime(this.time);

    const moveKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyC']);
    const keyCodes = { ' ': 'Space', c: 'KeyC', w: 'KeyW', a: 'KeyA', s: 'KeyS', d: 'KeyD', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Shift: 'ShiftLeft' };
    const codeOf = (e) => e.code || keyCodes[e.key] || keyCodes[(e.key || '').toLowerCase()] || '';
    window.addEventListener('keydown', (e) => {
      const code = codeOf(e);
      const fp = this.mode === 'walk' && (this.fpv.isLocked || (this.kbd && moveKeys.has(code) && !e.ctrlKey && !e.metaKey));
      const tp = this.mode === 'third' && this.kbd && moveKeys.has(code) && !e.ctrlKey && !e.metaKey;
      // izvana: W A S D (i strelice kad ništa nije odabrano) pomiču pogled po terenu
      const panKeys = this.selection.kind ? ['KeyW', 'KeyA', 'KeyS', 'KeyD'] : ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
      const op = this.mode === 'orbit' && this.kbd && panKeys.includes(code) && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (op) {
        this.keys.add(code);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      if ((fp || (this.mode === 'third' && this.kbd)) && (code === 'KeyE' || e.key === 'e' || e.key === 'E') && !e.ctrlKey && !e.metaKey) {
        if (!e.repeat) this._interact();
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      if (fp || tp) {
        this.keys.add(code);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('blur', () => { this.keys.clear(); this._shift = false; });
    const trackShift = (e) => { this._shift = e.shiftKey; };
    window.addEventListener('keydown', trackShift);
    window.addEventListener('keyup', trackShift);
    document.addEventListener('pointerdown', (e) => {
      if (e.target !== this.renderer.domElement) { this.kbd = false; this.keys.clear(); }
    }, true);
    window.addEventListener('keyup', (e) => {
      const code = codeOf(e);
      if (this.keys.has(code)) {
        this.keys.delete(code);
        if (this.mode === 'third' && this.kbd) { e.preventDefault(); e.stopPropagation(); }
      }
    }, true);
    this._bindPointer();

    this.hint = this._div({
      position: 'absolute', left: '50%', bottom: '16px', transform: 'translateX(-50%)', padding: '8px 14px',
      borderRadius: '8px', background: 'rgba(28,34,38,.78)', color: '#fff', font: '500 12.5px Archivo, system-ui, sans-serif',
      pointerEvents: 'none', whiteSpace: 'nowrap', maxWidth: '92%', overflow: 'hidden', textOverflow: 'ellipsis',
    });
    this.cross = this._div({
      position: 'absolute', left: '50%', top: '50%', width: '6px', height: '6px', margin: '-3px 0 0 -3px', borderRadius: '50%',
      background: 'rgba(255,255,255,.95)', boxShadow: '0 0 0 1px rgba(0,0,0,.35)', pointerEvents: 'none', display: 'none',
    });
    this.stick = this._div({
      position: 'absolute', width: '96px', height: '96px', margin: '-48px 0 0 -48px', borderRadius: '50%',
      border: '2px solid rgba(255,255,255,.7)', background: 'rgba(28,34,38,.25)', pointerEvents: 'none', display: 'none',
    });
    this.knob = this._div({
      position: 'absolute', width: '40px', height: '40px', margin: '-20px 0 0 -20px', borderRadius: '50%',
      background: 'rgba(255,255,255,.85)', pointerEvents: 'none', display: 'none',
    });

    this._loop = this._loop.bind(this);
    this.running = false;
  }

  _div(style) {
    const d = document.createElement('div');
    Object.assign(d.style, style);
    return d;
  }

  emit(type, data) {
    try { if (this.onEvent) this.onEvent(type, JSON.stringify(data ?? null)); } catch (e) { console.warn(e); }
  }

  // ------------------------------------------------------------------ API
  mount(el) {
    this.container = el;
    el.style.position = 'relative';
    el.style.overflow = 'hidden';
    el.appendChild(this.renderer.domElement);
    for (const d of [this.hint, this.cross, this.stick, this.knob]) el.appendChild(d);
    this.ro?.disconnect();
    this.ro = new ResizeObserver(() => this._resize());
    this.ro.observe(el);
    this._resize();
    this._updateHint();
    if (!this.running) {
      this.running = true;
      requestAnimationFrame(this._loop);
    }
  }

  setPlan(json) {
    try { this.plan = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { console.error('[Planstratiq3D] JSON', e); return; }
    {
      const S = this.plan.sun || {};
      const key = JSON.stringify(S);
      if (key !== this._sunKey) {
        this._sunKey = key;
        this.sunLoc = S;
        if (this.time != null) queueMicrotask(() => this.setTime(this.time));
      }
    }
    const fy = this.plan.elevation || 0;
    if (Math.abs(fy - this.fy) > 0.001) {
      const d = fy - this.fy;
      this.fy = fy;
      if (this._stairOff != null) this._stairOff -= d; // isti položaj u prostoru, nova etaža
      if (this.tp && this.tp.off != null) this.tp.off -= d;
      // prebaci promatrača na novu etažu
      this.camera.position.y += d;
      if (this.mode === 'orbit') this.orbit.target.y += d;
    }
    if (this.plan.projectId !== this.projectId) {
      this.projectId = this.plan.projectId;
      this.framed = false;
    }
    this._rebuild();
    if (!this.framed && (this.plan.walls?.length || this.plan.items?.length)) {
      this.framed = true;
      this.frame();
    }
  }

  setSelection(kind, id) {
    this.selection = { kind: kind || '', id: id || '' };
    this._updateSelectionHelper();
  }

  setOptions(json) {
    const o = typeof json === 'string' ? JSON.parse(json) : json;
    if (o.doy != null) this.doy = o.doy;
    if (o.time != null) this.setTime(o.time);
    if (o.showAll != null) { this.showAll = !!o.showAll; this._applyVisibility(); }
    if (o.measure != null) this._setMeasure(!!o.measure);
  }

  // ------------------------------------------------------------------ mjerenje u 3D-u
  _setMeasure(on) {
    const m = (this.meas ||= { on: false, pts: [] });
    m.on = on;
    this._clearMeasure();
    if (!m.label) {
      m.label = document.createElement('div');
      Object.assign(m.label.style, {
        position: 'absolute', transform: 'translate(-50%, -130%)', padding: '4px 9px', borderRadius: '7px',
        background: '#b0562b', color: '#fff', font: '700 13px Archivo, system-ui, sans-serif', pointerEvents: 'none',
        whiteSpace: 'nowrap', display: 'none', boxShadow: '0 2px 8px rgba(0,0,0,.25)',
      });
      this.renderer.domElement.parentElement?.appendChild(m.label);
    }
    this._updateHint();
  }

  _clearMeasure() {
    const m = this.meas;
    if (!m) return;
    m.pts = [];
    if (m.group) { this.scene.remove(m.group); m.group = null; }
    if (m.label) m.label.style.display = 'none';
  }

  // točka na površini ispod zrake (zidovi, pod, namještaj; staklo i nevidljivo se preskače)
  _surfacePoint(ray) {
    const hits = ray.intersectObjects(this.world.children, true);
    for (const h of hits) {
      const o = h.object;
      if (!o.visible || o.isPoints || o.isLine || this._cutAway(h)) continue;
      let vis = true;
      for (let q = o.parent; q; q = q.parent) if (!q.visible) { vis = false; break; }
      if (!vis) continue;
      if (o.material?.transparent && (o.material.opacity ?? 1) < 0.5) continue;
      return h.point.clone();
    }
    const p = new THREE.Vector3();
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.fy), p) ? p : null;
  }

  _measureAt(ndc) {
    const m = this.meas;
    if (!m?.on) return false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const p = this._surfacePoint(this.raycaster);
    if (!p) return true;
    if (m.pts.length >= 2) this._clearMeasure();
    m.pts.push(p);
    if (!m.group) { m.group = new THREE.Group(); this.scene.add(m.group); }
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 10), new THREE.MeshBasicMaterial({ color: 0xb0562b, depthTest: false }));
    dot.position.copy(p);
    dot.renderOrder = 999;
    m.group.add(dot);
    if (m.pts.length === 2) {
      const [a, b] = m.pts;
      const mk = (pts, color, dashed) => {
        const g = new THREE.BufferGeometry().setFromPoints(pts);
        const mt = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.08, gapSize: 0.06, depthTest: false }) : new THREE.LineBasicMaterial({ color, depthTest: false });
        const l = new THREE.Line(g, mt);
        if (dashed) l.computeLineDistances();
        l.renderOrder = 998;
        m.group.add(l);
      };
      mk([a, b], 0xb0562b, false);
      const dy = b.y - a.y;
      if (Math.abs(dy) > 0.05) {
        const c = new THREE.Vector3(b.x, a.y, b.z);
        mk([a, c, b], 0x5f6b73, true);
      }
    }
    this._updateHint();
    return true;
  }

  _updateMeasureLabel() {
    const m = this.meas;
    if (!m?.label) return;
    if (!m.on || m.pts.length < 2) { m.label.style.display = 'none'; return; }
    const [a, b] = m.pts;
    const mid = a.clone().add(b).multiplyScalar(0.5).project(this.camera);
    if (mid.z > 1) { m.label.style.display = 'none'; return; }
    const el = this.renderer.domElement;
    const f = (v) => v.toFixed(2).replace('.', ',');
    const d = a.distanceTo(b), dy = Math.abs(b.y - a.y), dh = Math.hypot(b.x - a.x, b.z - a.z);
    m.label.textContent = dy > 0.05 && dh > 0.05 ? `${f(d)} m  ·  vodoravno ${f(dh)}  ·  visina ${f(dy)}` : `${f(d)} m`;
    m.label.style.left = ((mid.x + 1) / 2) * el.clientWidth + 'px';
    m.label.style.top = ((1 - mid.y) / 2) * el.clientHeight + 'px';
    m.label.style.display = 'block';
  }

  setMode(mode) {
    this.body = null;
    if (this.seated && this.avatar) this.avatar.root.rotation.set(0, 0, 0);
    this.seated = null;
    if (mode === this.mode) return;
    queueMicrotask(() => { this._applyNight(); this._occlusion(); });
    if (this.mode === 'orbit') this.savedOrbit = { pos: this.camera.position.clone(), target: this.orbit.target.clone() };
    if (this.fpv.isLocked) this.fpv.unlock();
    this.keys.clear();
    if (mode === 'walk' || mode === 'third') {
      this.orbit.enabled = false;
      const from = this.mode;
      this.mode = mode;
      if (mode === 'third' && from === 'walk') {
        const d = new THREE.Vector3();
        this.camera.getWorldDirection(d);
        this._placeAvatar(this.camera.position.x, this.camera.position.z, Math.atan2(d.x, d.z));
      } else if (mode === 'walk' && from === 'third') {
        this.camera.position.set(this.tp.x, EYE + this.fy, this.tp.z);
        this.camera.quaternion.setFromEuler(new THREE.Euler(-0.05, this.tp.heading + Math.PI, 0, 'YXZ'));
        this._emitPose(true);
      } else {
        this._spawn();
      }
    } else {
      if (this.fpv.isLocked) this.fpv.unlock();
      this.mode = 'orbit';
      this.orbit.enabled = true;
      if (this.savedOrbit) {
        this.camera.position.copy(this.savedOrbit.pos);
        this.orbit.target.copy(this.savedOrbit.target);
      }
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.orbit.target);
      this.emit('pose', null);
    }
    this.avatar.root.visible = mode === 'third';
    this.camera.fov = mode === 'walk' ? 72 : mode === 'third' ? 62 : 60;
    this.camera.updateProjectionMatrix();
    this._applyVisibility();
    this._updateHint();
    this._updateSelectionHelper();
  }

  walkTo(x, y) {
    this.body = null;
    this.seated = null;
    if (this.mode === 'orbit') this.setMode('walk');
    // odmah se može hodati tipkama (bez dodatnog klika u prostoriju)
    this.kbd = true;
    this.keys.clear();
    if (this.mode === 'third') {
      const v = this._bestView(x, y);
      this._placeAvatar(v.x, v.z, Math.atan2(v.dx, v.dz));
    } else {
      this._placeViewer(x, y);
    }
    this._emitPose(true);
  }

  // najbolje mjesto i smjer pogleda oko točke (najduži slobodan pogled)
  _bestView(x, z) {
    let best = { d: -1, dx: 0, dz: -1 };
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const dx = Math.sin(a), dz = -Math.cos(a);
      const d = this._rayDist(x, z, dx, dz);
      if (d > best.d) best = { d, dx, dz };
    }
    const back = Math.min(1.6, Math.max(0, this._rayDist(x, z, -best.dx, -best.dz) - 0.5));
    return { x: x - best.dx * back, z: z - best.dz * back, dx: best.dx, dz: best.dz };
  }

  _placeAvatar(x, z, heading) {
    Object.assign(this.tp, { x, z, heading, yaw: heading + Math.PI, speed: 0 });
    this.avatar.root.position.set(x, this.fy, z);
    this.avatar.root.rotation.y = heading;
    this._thirdCamera(1, true);
    this._emitPose(true);
  }

  // udaljenost do najbližeg zida u smjeru (dx, dz)
  _rayDist(x, z, dx, dz, max = 15) {
    for (let d = 0.1; d < max; d += 0.1) if (this._blocked(x + dx * d, z + dz * d)) return d;
    return max;
  }

  // postavi promatrača: okreni ga prema najduljem slobodnom pogledu i odmakni unatrag
  _placeViewer(x, z) {
    let best = { d: -1, dx: 0, dz: -1 };
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const dx = Math.sin(a), dz = -Math.cos(a);
      const d = this._rayDist(x, z, dx, dz);
      if (d > best.d) best = { d, dx, dz };
    }
    const back = Math.min(1.6, Math.max(0, this._rayDist(x, z, -best.dx, -best.dz) - 0.5));
    x -= best.dx * back;
    z -= best.dz * back;
    this.camera.position.set(x, EYE + this.fy, z);
    this.camera.up.set(0, 1, 0);
    this.camera.quaternion.setFromEuler(new THREE.Euler(-0.08, Math.atan2(-best.dx, -best.dz), 0, 'YXZ'));
  }

  frame() {
    // kadriraj zgradu (zidove); ako zidova nema, sve objekte
    const b = this._bounds(true);
    const w = b.max.x - b.min.x, d = b.max.z - b.min.z;
    const size = Math.max(w, d, 6);
    const c = new THREE.Vector3((b.min.x + b.max.x) / 2, this.fy, (b.min.z + b.max.z) / 2);
    this.orbit.target.copy(c);
    const r = 0.5 * Math.hypot(w, d) + 2;
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const dist = (r / Math.sin(Math.min(vfov, hfov) / 2)) * 0.9;
    const dir = new THREE.Vector3(0.42, 0.62, 0.72).normalize();
    this.camera.position.copy(c).addScaledVector(dir, dist);
    this.camera.lookAt(c);
    this.center = c;
    this.extent = Math.max(size, this._bounds(false).max.distanceTo(this._bounds(false).min) / 1.4);
    this.setTime(this.time);
  }

  setTime(h) {
    this.time = h;
    const L = this.sunLoc || {};
    const doy = this.doy || 172;
    let elevDeg, dir, az, elev;
    // smjer azimuta A (od sjevera, u smjeru kazaljke) u sceni: sjever je za „north” zakrenut od vrha tlocrta (−z)
    const north = THREE.MathUtils.degToRad(L.north || 0);
    const azDir = (A, el) => {
      const th = north + A;
      return new THREE.Vector3(Math.cos(el) * Math.sin(th), Math.sin(el), -Math.cos(el) * Math.cos(th));
    };
    if (L.lat != null && L.lon != null) {
      // stvarni položaj sunca za lokaciju, datum i sat (NOAA)
      const P = solarPosition(L.lat, L.lon, doy, h);
      elevDeg = P.elevation;
      elev = THREE.MathUtils.degToRad(Math.max(3, elevDeg));
      dir = azDir(THREE.MathUtils.degToRad(P.azimuth), elev);
      az = Math.atan2(dir.z, dir.x);
    } else {
      // bez lokacije: tipičan dan (izlazak 6, zalazak 20), visina ovisi o godišnjem dobu (~45° N)
      const t = (h - 6) / 14;
      const decl = 23.44 * Math.sin((2 * Math.PI * (doy - 81)) / 365);
      elevDeg = (45 + decl) * Math.sin(Math.PI * t);
      elev = THREE.MathUtils.degToRad(Math.max(3, elevDeg));
      dir = azDir(Math.PI * (0.5 + clamp(t, 0, 1)), elev);
      az = Math.atan2(dir.z, dir.x);
    }
    // noć: 0 danju, 1 kad je sunce ~8° ispod obzora
    const night = clamp((2 - elevDeg) / 10, 0, 1);
    this.night = night;
    const skyDir = new THREE.Vector3(Math.cos(az), Math.sin(THREE.MathUtils.degToRad(elevDeg)), Math.sin(az)).normalize();
    this.sky.material.uniforms.sunPosition.value.copy(night > 0 ? skyDir : dir);
    const c = this.center || new THREE.Vector3();
    const warm = new THREE.Color(0xffb27a), white = new THREE.Color(0xfff4e6), moon = new THREE.Color(0x9fb4ff);
    const k = clamp(Math.sin(elev) / Math.sin(THREE.MathUtils.degToRad(35)), 0, 1);
    if (night > 0) {
      // mjesečina s istoka-jugoistoka
      const md = new THREE.Vector3(-0.4, 0.75, 0.5).normalize();
      this.sun.position.copy(c).addScaledVector(night > 0.5 ? md : dir, 60);
    } else {
      this.sun.position.copy(c).addScaledVector(dir, 60);
    }
    this.sun.target.position.copy(c);
    this.sun.color.copy(warm).lerp(white, k).lerp(moon, night);
    this.sun.intensity = (0.8 + 2.2 * k) * (1 - night) + 0.22 * night;
    this.hemi.intensity = (0.25 + 0.35 * k) * (1 - night) + 0.05 * night;
    this.hemi.color.set(0xdfeeff).lerp(new THREE.Color(0x3a4a70), night);
    this.scene.environmentIntensity = 0.45 * (1 - night) + 0.04 * night;
    this.scene.fog.color.set(0xcfdbe3).lerp(new THREE.Color(0x0d1524), night);
    const half = Math.max(20, (this.extent || 20) * 0.9);
    const sc = this.sun.shadow.camera;
    Object.assign(sc, { left: -half, right: half, top: half, bottom: -half });
    sc.updateProjectionMatrix();
    this.renderer.toneMappingExposure = (0.75 + 0.25 * k) * (1 - night) + 1.05 * night;
    // zvijezde
    if (!this.stars) {
      const pts = [];
      const rr = rnd(99);
      for (let i = 0; i < 1500; i++) {
        const u = rr() * Math.PI * 2, v = Math.acos(rr() * 0.95);
        pts.push(Math.sin(v) * Math.cos(u) * 800, Math.cos(v) * 800, Math.sin(v) * Math.sin(u) * 800);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
      this.scene.add(this.stars);
    }
    this.stars.material.opacity = clamp((night - 0.4) / 0.6, 0, 1) * 0.9;
    for (const m of this.cloudMats || []) {
      m.opacity = 0.85 * (1 - night * 0.85);
      m.color.set(0xffffff).lerp(new THREE.Color(0xffd2a8), (1 - k) * (1 - night) * 0.6).lerp(new THREE.Color(0x2a3550), night);
    }
    this.stars.visible = night > 0.4;
    this._applyNight();
  }

  // noću svijetle prozori, ulična rasvjeta i prozori susjeda
  _applyNight() {
    const n = this.night || 0;
    const glass = mat(0, { glass: true });
    glass.emissive = glass.emissive || new THREE.Color();
    glass.emissive.set(0xffcf8f);
    glass.emissiveIntensity = this.mode === 'orbit' ? 0.55 * n : 0;
    for (const { m, e, op } of this.nightMats || []) {
      m.emissiveIntensity = e * n;
      if (op !== undefined) {
        m.opacity = op * n;
        m.visible = n > 0.05;
      }
    }
  }

  screenshot() {
    this._render();
    return this.renderer.domElement.toDataURL('image/png');
  }

  groundPoint(x, y) {
    const el = this.renderer.domElement;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return null;
    const ndc = new THREE.Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.fy), p)) return null;
    return JSON.stringify([p.x, p.z]);
  }

  thumbnail(json) {
    const it = typeof json === 'string' ? JSON.parse(json) : json;
    if (!this.thumb) {
      const tr = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      tr.setSize(160, 160, false);
      tr.setPixelRatio(1);
      tr.outputColorSpace = THREE.SRGBColorSpace;
      tr.toneMapping = THREE.ACESFilmicToneMapping;
      tr.toneMappingExposure = 1.05;
      const sc = new THREE.Scene();
      const pm = new THREE.PMREMGenerator(tr);
      sc.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      sc.environmentIntensity = 0.7;
      sc.add(new THREE.HemisphereLight(0xffffff, 0x8a8a80, 0.9));
      const l = new THREE.DirectionalLight(0xffffff, 1.6);
      l.position.set(3, 6, 4);
      sc.add(l);
      const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 200);
      this.thumb = { tr, sc, cam };
    }
    const { tr, sc, cam } = this.thumb;
    const g = new THREE.Group();
    buildItem({ ...it, modelUrl: null }, g, null);
    sc.add(g);
    const box = new THREE.Box3().setFromObject(g);
    const size = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    const r = Math.max(size.length() / 2, 0.1);
    const dir = new THREE.Vector3(0.75, 0.62, 1).normalize();
    const dist = (r / Math.sin(THREE.MathUtils.degToRad(15))) * 0.98;
    cam.position.copy(ctr).addScaledVector(dir, dist);
    cam.near = dist / 50;
    cam.far = dist * 4;
    cam.updateProjectionMatrix();
    cam.lookAt(ctr);
    tr.render(sc, cam);
    const url = tr.domElement.toDataURL('image/png');
    sc.remove(g);
    g.traverse((o) => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); });
    return url;
  }

  // ------------------------------------------------------------------ izgradnja scene
  _resize() {
    const el = this.container;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) this.composer.setSize(w, h);
  }

  /// Sjenčanje u kutovima i pregibima (ambient occlusion) – na računalu; ako je prespor, isključi se sam.
  _setupPost() {
    if (!this.hq || this.composer) return;
    try {
      const r = this.renderer;
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      const c = new EffectComposer(r, rt);
      c.addPass(new RenderPass(this.scene, this.camera));
      const ao = new GTAOPass(this.scene, this.camera, 1, 1);
      ao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.2, thickness: 1.2, scale: 1.25, samples: 12, distanceFallOff: 1 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
      ao.blendIntensity = 0.9;
      c.addPass(ao);
      c.addPass(new OutputPass());
      this.composer = c;
      this.gtao = ao;
      this.aoOn = true;
      this._perf = { t: 0, n: 0, skip: 2 };
      this._resize();
    } catch (e) {
      console.warn('AO nije dostupan', e);
      this.composer = null;
    }
  }

  _render(dt = 0) {
    if (this.composer && this.aoOn) {
      this.composer.render(dt);
      // ako je prosječno ispod ~24 sl/s tijekom 3 s, ugasi AO (slabija grafička kartica)
      const pf = this._perf;
      if (pf && dt > 0 && (pf.skip -= dt) < 0) {
        pf.t += dt;
        pf.n++;
        if (pf.t > 3) {
          if (pf.t / pf.n > 0.042) { this.aoOn = false; console.info('AO isključen zbog brzine'); }
          this._perf = null;
        }
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _updateHint() {
    const touch = matchMedia('(pointer: coarse)').matches;
    let text = '';
    if (this.mode === 'orbit') {
      text = touch
        ? 'Jedan prst okreće pogled, dva prsta pomiču i zumiraju. Dodirni objekt za odabir.'
        : 'Povuci za okretanje, desni klik ili Shift + povuci za pomak, kotačić zumira prema mišu, W A S D za kretanje. Klikni objekt za odabir.';
    } else if (this.mode === 'third') {
      text = touch
        ? (this.touch.move || this.touch.look ? '' : 'Lijevi palac za hodanje, desni za okretanje kamere.')
        : 'Klikni u prikaz, pa W A S D za hodanje (Shift trčanje, razmak skok, C čučanj). Povuci mišem za okretanje kamere, kotačić za udaljenost.';
    } else if (touch) {
      text = this.touch.move || this.touch.look ? '' : 'Lijevi palac za hodanje, desni za gledanje okolo.';
    } else if (!this.fpv.isLocked) {
      text = 'Klikni u prikaz za šetnju. W A S D za hodanje, Shift trčanje, razmak skok, C čučanj, Esc za izlaz.';
    }
    if (this.meas?.on) {
      const n = this.meas.pts.length;
      const how = touch ? 'Dodirni' : this.mode === 'walk' ? 'Klikni (križić)' : 'Klikni';
      text = n === 1 ? `Mjerenje: ${how.toLowerCase()} drugu točku.` : `Mjerenje: ${how.toLowerCase()} prvu točku (zid, pod, namještaj).`;
    } else if (this.aim && this.mode !== 'orbit') {
      text = touch ? `Dodirni – ${this.aim}` : this.mode === 'walk' ? `E ili klik – ${this.aim}` : `E – ${this.aim}`;
    } else if (this.mode === 'orbit' && !touch && text) {
      text += ' Dvoklik otvara vrata, prozore i ormare.';
    }
    this.hint.textContent = text;
    this.hint.style.display = text ? 'block' : 'none';
    this.cross.style.display = this.mode === 'walk' && this.fpv.isLocked ? 'block' : 'none';
  }

  _bounds(structureOnly = false) {
    const p = this.plan || {};
    const b = new THREE.Box3();
    let any = false;
    const add = (x, z) => {
      if (!any) { b.min.set(x, 0, z); b.max.set(x, 0, z); any = true; } else b.expandByPoint(new THREE.Vector3(x, 0, z));
    };
    for (const n of Object.values(p.nodes || {})) add(n.x, n.y);
    if (!(structureOnly && any)) for (const it of p.items || []) {
      const r = Math.max(it.w, it.d) / 2;
      add(it.x - r, it.y - r);
      add(it.x + r, it.y + r);
    }
    if (!any) { b.min.set(-5, 0, -5); b.max.set(5, 0, 5); }
    return b;
  }

  _clearWorld() {
    this.world.traverse((o) => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); });
    this.world.clear();
    this.colliders = [];
    this.ceilings = [];
    this.roofs = [];
    this.wallMeshes = [];
    this.itemGroups.clear();
    this.wallGroups.clear();
    this.levelGroups = [];
    this.inters = [];
    this.selHelper = null;
  }

  _rebuild() {
    this._clearWorld();
    lampBudget = 12;
    const p = this.plan;
    if (!p) return;
    this.roofClip = [];
    this._tgt = this.world;
    // visina terena (nagib) za objekte u dvorištu izvan zaravni oko kuće
    const st = p.site;
    this._terrainAt = null;
    if (st && st.slope && st.pad) {
      const [px0, pz0, px1, pz1] = st.pad, [dx, dz] = st.down || [0, 1];
      const cx = (px0 + px1) / 2, cz = (pz0 + pz1) / 2;
      this._terrainAt = (x, z) => (x > px0 && x < px1 && z > pz0 && z < pz1 ? 0 : -st.slope * (dx * (x - cx) + dz * (z - cz)));
    }
    if (p.roof && p.roofLevel) this._buildRoofs({ outlines: p.roofLevel.outlines }, p.roofLevel.y, { ...(p.roofStyle || {}), attic: p.roofLevel.attic, wt: p.roofLevel.wt });
    this._roofUniforms();
    this._dormerUniforms([p, ...(p.others || [])]);
    // ostale etaže (samo za prikaz, bez odabira i sudara)
    const built = [];
    for (const L of p.others || []) {
      const g = new THREE.Group();
      g.position.y = L.elevation || 0;
      this.world.add(g);
      this._tgt = g;
      this._passive = true;
      this._buildLevel(L);
      this.levelGroups.push({ g, above: (L.elevation || 0) > this.fy + 0.01 });
      built.push({ L, g });
    }
    // aktivna etaža
    const lv = new THREE.Group();
    lv.position.y = this.fy;
    this.world.add(lv);
    this._tgt = lv;
    this._passive = false;
    this._buildLevel(p);
    built.push({ L: p, g: lv });
    this._chimneys(built, p);
    this._tgt = this.world;
    this._passive = false;
    const ground = [p, ...(p.others || [])].find((L) => Math.abs(L.elevation || 0) < 0.1);
    this._buildSite(p.site, p.projectId, ground ? ground.items : []);
    this._applyVisibility();
    this._updateSelectionHelper();
  }

  // dimnjaci: od kamina, peći ili zidanog dimnjaka kroz sve etaže iznad i kroz krov
  _chimneys(built, p) {
    const SRC = new Set(['fireplace', 'fireplace_modern', 'wood_stove', 'chimney']);
    // dio iznad krova je u svjetskim koordinatama i skriva se zajedno s krovom
    let roofG = null;
    if (this.roofs && this.roofs.length) {
      roofG = new THREE.Group();
      this.world.add(roofG);
      this.roofs.push(roofG);
    }
    const top = built.reduce((a, b) => ((b.L.elevation || 0) > (a.L.elevation || 0) ? b : a), built[0]);
    const brick = mat(0xffffffff, { tex: 'brick', roughness: 0.9 });
    const plaster = this._facade ? facadeMat(this._facade.hi, this._facade.hiColor) : mat(0xece7df, { tex: 'plaster', roughness: 0.95 });
    const inner = mat(0xf2efe9, { roughness: 0.95 });
    const jobs = [];
    for (const { L } of built) for (const it of L.items || []) if (SRC.has(it.shape)) jobs.push({ L, it });
    // bez kamina/peći: zidani dimnjak za kotlovnicu, blizu sljemena na jednoj trećini kuće
    if (!jobs.length && roofG && (p.roofStyle || {}).chimney !== false && (p.roofStyle || {}).type !== 'flat') {
      const b = this._bounds(true);
      const lx = b.max.x - b.min.x, lz = b.max.z - b.min.z;
      const along = lx >= lz;
      const turn = !!(p.roofStyle || {}).turn;
      const ridgeX = along !== turn;
      const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
      const x = ridgeX ? b.min.x + lx * 0.68 : cx + Math.min(0.6, lx * 0.1);
      const z = ridgeX ? cz + Math.min(0.6, lz * 0.1) : b.min.z + lz * 0.68;
      jobs.push({ L: top.L, it: { shape: 'chimney', x, y: z, w: 0.55, d: 0.55, rotation: 0, auto: true } });
    }
    for (const { L, it } of jobs) {
      {
        // položaj dimovodne cijevi
        const r = it.rotation || 0;
        const back = it.shape === 'fireplace' || it.shape === 'fireplace_modern' ? -(it.d || 0.5) / 2 + 0.25 : 0;
        const x = it.x - Math.sin(r) * back, z = it.y + Math.cos(r) * back;
        const w = it.shape === 'chimney' ? it.w : 0.5, d = it.shape === 'chimney' ? it.d : 0.5;
        const e0 = L.elevation || 0;
        const col = (g, y0, y1, m) => {
          if (y1 - y0 < 0.02) return;
          const box = new THREE.Mesh(new THREE.BoxGeometry(w, y1 - y0, d), m);
          box.position.set(x, (y0 + y1) / 2, z);
          box.rotation.y = -r;
          box.castShadow = true;
          box.receiveShadow = true;
          g.add(box);
          return box;
        };
        // etaže iznad: stup dimnjaka kroz ploču do stropa
        for (const { L: K, g } of built) {
          const ek = K.elevation || 0;
          if (ek <= e0 + 0.5 || K.attic) continue;
          col(g, -0.25, (K.wallHeight || 2.6) + (K.slabAbove ? 0.25 : 0), inner);
        }
        // iznad krova (ili iznad ravnog krova najviše etaže)
        const tl = top.L;
        const base = p.roofLevel ? p.roofLevel.y : (tl.elevation || 0) + (tl.wallHeight || 2.6);
        let roofY = this._roofTop(x, z);
        if (!Number.isFinite(roofY) || roofY < base) roofY = base + 0.3;
        const yTop = roofY + 0.9;
        const g = roofG || this.world;
        const startY = it.auto ? roofY - 0.45 : tl.attic ? (tl.elevation || 0) : base - 0.3;
        const stack = col(g, startY, yTop, tl.attic && !it.auto ? plaster : brick);
        if (stack && tl.attic && !it.auto) {
          // u potkrovlju ožbukan, iznad krova opeka
          col(g, roofY - 0.05, yTop, brick);
        }
        // kapa i dvije dimovodne kape
        const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, 0.07, d + 0.12), mat(0x8f8b84, { roughness: 0.9 }));
        cap.position.set(x, yTop + 0.035, z);
        cap.rotation.y = -r;
        cap.castShadow = true;
        g.add(cap);
        for (const k of [-1, 1]) {
          const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.25, 12), mat(0xa0522d, { roughness: 0.8 }));
          pot.position.set(x + Math.cos(r) * k * w * 0.22, yTop + 0.19, z + Math.sin(r) * k * w * 0.22);
          pot.castShadow = true;
          g.add(pot);
        }
      }
    }
  }

  _buildLevel(p) {
    const nodes = p.nodes || {};
    this._attic = p.attic ? { knee: p.kneeWall || 1.2, y: p.elevation || 0 } : null;
    this._facade = p.facade || null;
    this._slabAbove = p.slabAbove ? 0.25 : 0;
    this._joinery = p.joinery ?? null;
    this._elev = p.elevation || 0;
    // smjerovi zidova iz svakog čvora
    const dirs = {};
    for (const w of p.walls || []) {
      const A = nodes[w.a], B = nodes[w.b];
      if (!A || !B) continue;
      const ang = Math.atan2(B.y - A.y, B.x - A.x);
      (dirs[w.a] ||= []).push({ w, ang, T: w.thickness || 0.2 });
      (dirs[w.b] ||= []).push({ w, ang: ang + Math.PI, T: w.thickness || 0.2 });
    }
    // produžetak kraja zida u čvor: samo na kutu/T-spoju, i to do lica poprečnog zida (−2 mm)
    const ext = (w, nodeId, ang) => {
      const others = (dirs[nodeId] || []).filter((d) => d.w !== w);
      let collinear = null, cross = 0;
      for (const d of others) {
        const sn = Math.abs(Math.sin(d.ang - ang));
        if (sn < 0.2 && Math.cos(d.ang - ang) < 0) collinear = d.w;
        else if (sn >= 0.2) cross = Math.max(cross, d.T / 2 / sn);
      }
      // ravni nastavak: jedan od dvaju zidova uđe 1,5 mm u drugi (bez pukotine na spoju)
      if (collinear) return String(w.id) < String(collinear.id) ? 0.0015 : 0;
      if (!cross) return 0;
      return Math.max(0, cross - 0.002);
    };
    let maxH = p.wallHeight || 2.6;
    for (const w of p.walls || []) {
      maxH = Math.max(maxH, w.height || 2.6);
      const A = nodes[w.a], B = nodes[w.b];
      const ang = A && B ? Math.atan2(B.y - A.y, B.x - A.x) : 0;
      this._buildWall(w, nodes, { ea: ext(w, w.a, ang), eb: ext(w, w.b, ang + Math.PI) }, (p.openings || []).filter((o) => o.wallId === w.id));
    }
    this._buildFloors(p, nodes, maxH);
    // tlocrtni obrisi i balkoni – namještaj unutra stoji na gotovom podu (+3 cm)
    const outs = (p.outlines || []).filter((o) => o.length >= 3).map((o) => o.map(([x, y]) => ({ x, y })));
    const balconies = (p.items || []).filter((q) => BALCONY.has(q.shape));
    const onFloor = (it) => {
      if (BALCONY.has(it.shape)) return true;
      if (outs.some((o) => inPolygon(it.x, it.y, o))) return true;
      return balconies.some((q) => { const l = toLocal(q, it.x, it.y); return Math.abs(l.x) <= q.w / 2 && Math.abs(l.z) <= q.d / 2; });
    };
    const surfaces = (p.items || []).filter((q) => SURFACES.has(q.shape));
    for (let it of p.items || []) {
      if (it.shape === 'roof_window') { this._roofWindow(it, p); continue; }
      if (it.shape === 'dormer') { this._dormer(it, p); continue; }
      if (CEILING.has(it.shape) || ['ac_indoor', 'wood_stove', 'drain_stack', 'fireplace', 'fireplace_modern', 'chimney', 'curtain', 'curtain_sheer', 'hood'].includes(it.shape)) it = { ...it, ceil: maxH - FLOOR };
      if (ON_TOP.has(it.shape)) {
        // stolna lampa i sitni ukrasi stoje na stolu/komodi ispod sebe
        let elev = 0;
        for (const q of surfaces) {
          const l = toLocal(q, it.x, it.y);
          if (Math.abs(l.x) <= q.w / 2 && Math.abs(l.z) <= q.d / 2) elev = Math.max(elev, q.shape === 'kitchen' || q.shape === 'island' ? 0.9 : q.h);
        }
        it = { ...it, elev };
      }
      const g = new THREE.Group();
      g.position.set(it.x, onFloor(it) ? FLOOR : 0, it.y);
      if (this._terrainAt && Math.abs(p.elevation || 0) < 0.05) g.position.y += this._terrainAt(it.x, it.y);
      g.rotation.y = -(it.rotation || 0);
      if (!this._passive) {
        g.userData = { kind: 'item', id: it.id, data: it };
        this.itemGroups.set(it.id, g);
      }
      buildItem(it, g, this.loader);
      this._tgt.add(g);
      if (g.userData.inter) this._register(it.id, [g], g.userData.inter, g.userData.parts || []);
      if (!this._passive) this._itemColliders(it);
    }
  }

  // krovna kućica: lokalni okvir (x širina, z prema van), prednja strana na item.pos + z·d/2;
  // dubina do mjesta gdje glavni krov dosegne strehu kućice
  _dormerFrame(it, base) {
    const r = it.rotation || 0;
    const ux = Math.cos(r), uz = Math.sin(r); // lokalni x u svijetu (x, z)
    const fx = -Math.sin(r), fz = Math.cos(r); // lokalni +z (prema van)
    const front = { x: it.x + fx * (it.d / 2), z: it.y + fz * (it.d / 2) };
    const He = base + (it.h || 2.4); // streha kućice (svjetska y)
    let back = 0.3;
    for (let t = 0.05; t < 8; t += 0.05) {
      const y = this._roofTop(front.x - fx * t, front.z - fz * t);
      back = t;
      if (y >= He) break;
    }
    return { ux, uz, fx, fz, front, He, back };
  }

  _dormerUniforms(levels) {
    let n = 0;
    for (const L of levels) {
      if (!L || !L.attic) continue;
      for (const it of L.items || []) {
        if (it.shape !== 'dormer' || n >= 8) continue;
        const F = this._dormerFrame(it, L.elevation || 0);
        // središte = prednja strana; lz < 1.2 (preko prepusta), lz > -dubina
        roofU.uDA.value[n].set(F.front.x, F.front.z, (it.w || 1.6) / 2, F.back);
        roofU.uDB.value[n].set(F.fx, F.fz, 1.2, 0);
        n++;
      }
    }
    roofU.uDN.value = n;
  }

  _dormer(it, p) {
    const base = p.elevation || 0;
    const F = this._dormerFrame(it, base);
    const g = new THREE.Group();
    if (!this._passive) {
      g.userData = { kind: 'item', id: it.id, data: it };
      this.itemGroups.set(it.id, g);
    }
    // grupa u lokalnom okviru: x širina, z prema van; ishodište na prednjoj strani, y = pod etaže
    g.position.set(F.front.x, 0, F.front.z);
    g.rotation.y = -(it.rotation || 0);
    const W = it.w || 1.6, He = F.He - base, back = F.back;
    const knee = this._attic ? this._attic.knee : 1.2;
    const pitch = 0.75; // ~37°
    const Hr = He + (W / 2 + 0.25) * pitch;
    const facade = this._facade ? facadeMat(this._facade.hi, this._facade.hiColor) : mat(0xece7df, { tex: 'plaster', roughness: 0.95 });
    const inner = roofCut(mat(0xf7f5f0, { roughness: 0.95, double: true }).clone(), -0.21, 2);
    // krov kućice ne smije se vidjeti ispod glavnog krova (iza kućice, u dolu)
    const roofM = roofCut(mat(this._roofColor ?? 0xa5533a, { tex: 'roof', roughness: 0.85, double: true }).clone(), -0.01, 2);
    const T = 0.14;
    const roofAt = (lx, lz) => {
      const x = F.front.x + F.ux * lx + F.fx * lz, z = F.front.z + F.uz * lx + F.fz * lz;
      return this._roofTop(x, z) - base;
    };
    // bočni zidovi (obrazi): od glavnog krova do strehe kućice
    for (const sx of [-1, 1]) {
      const pts = [];
      const steps = 24;
      for (let i = 0; i <= steps; i++) {
        const lz = -back * (i / steps);
        pts.push([lz, Math.min(He, roofAt(sx * (W / 2 - T / 2), lz) - 0.22)]); // do obloge kosog stropa
      }
      const shape = new THREE.Shape();
      shape.moveTo(0, Math.min(knee, pts[0][1]));
      for (const [lz, y] of pts) shape.lineTo(-lz, y);
      shape.lineTo(back, He);
      shape.lineTo(0, He);
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: T, bevelEnabled: false });
      // oblik je u (z prema unutra, y); okreni u lokalni okvir
      geo.rotateY(Math.PI / 2);
      geo.translate(sx * (W / 2) - (sx > 0 ? T : 0), 0, 0);
      const m = new THREE.Mesh(geo, [facade, facade]);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    // prednji zid s prozorom i zabatom
    const ww = Math.min(W - 0.5, 1.2), wy0 = Math.max(knee + 0.05, 0.9), wy1 = He - 0.15;
    const fb = (x0, x1, y0, y1) => {
      if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return;
      const b = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, T), facade);
      b.position.set((x0 + x1) / 2, (y0 + y1) / 2, -T / 2);
      b.castShadow = true;
      g.add(b);
    };
    fb(-W / 2, -ww / 2, knee, He);
    fb(ww / 2, W / 2, knee, He);
    fb(-ww / 2, ww / 2, knee, wy0);
    fb(-ww / 2, ww / 2, wy1, He);
    const gab = new THREE.Shape();
    gab.moveTo(-W / 2, He);
    gab.lineTo(W / 2, He);
    gab.lineTo(0, Hr - 0.05);
    gab.closePath();
    const gg = new THREE.ExtrudeGeometry(gab, { depth: T, bevelEnabled: false });
    gg.translate(0, 0, -T);
    g.add(new THREE.Mesh(gg, [facade, facade]));
    // prozor
    const frameM = mat(0xf7f7f5, { roughness: 0.5 });
    const fr = (w, h, x, y) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.07), frameM);
      b.position.set(x, y, -T / 2);
      g.add(b);
    };
    fr(ww, 0.05, 0, wy0 + 0.025);
    fr(ww, 0.05, 0, wy1 - 0.025);
    fr(0.05, wy1 - wy0, -ww / 2 + 0.025, (wy0 + wy1) / 2);
    fr(0.05, wy1 - wy0, ww / 2 - 0.025, (wy0 + wy1) / 2);
    fr(0.04, wy1 - wy0, 0, (wy0 + wy1) / 2);
    const gl = new THREE.Mesh(new THREE.BoxGeometry(ww - 0.1, wy1 - wy0 - 0.1, 0.012), mat(0, { glass: true }));
    gl.position.set(0, (wy0 + wy1) / 2, -T / 2);
    g.add(gl);
    // klupčica
    const sill = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.06, 0.04, T + 0.08), mat(0xd9d4ca, { roughness: 0.6 }));
    sill.position.set(0, wy0 - 0.02, -T / 2 + 0.02);
    g.add(sill);
    // krov kućice: dvije plohe od strehe do sljemena, od prepusta naprijed do glavnog krova
    const ov = 0.3, L = back + ov + 0.6;
    const half = W / 2 + 0.25;
    const slopeLen = Math.hypot(half, Hr - (He - 0.05));
    const ang = Math.atan2(Hr - (He - 0.05), half);
    for (const sx of [-1, 1]) {
      const pl = new THREE.Mesh(new THREE.BoxGeometry(slopeLen, 0.05, L), roofM);
      pl.position.set((sx * half) / 2, (He - 0.05 + Hr) / 2, ov - L / 2);
      pl.rotation.z = sx > 0 ? -ang : ang;
      pl.castShadow = true;
      pl.receiveShadow = true;
      g.add(pl);
      const ceil = new THREE.Mesh(new THREE.BoxGeometry(slopeLen - 0.1, 0.02, back), inner);
      ceil.position.set((sx * (half - 0.25)) / 2, (He - 0.2 + Hr - 0.2) / 2 - 0.02, -back / 2);
      ceil.rotation.z = sx > 0 ? -ang : ang;
      g.add(ceil);
    }
    this._tgt.add(g);
  }

  // krovni prozor: okvir i staklo u ravnini krova iznad mjesta prozora (prati nagib plohe)
  _roofWindow(it, p) {
    const R = this._roofPlaneAt(it.x, it.y);
    const base = p.elevation || 0;
    const g = new THREE.Group();
    if (!this._passive) {
      g.userData = { kind: 'item', id: it.id, data: it };
      this.itemGroups.set(it.id, g);
    }
    const w = it.w || 0.78, d = it.d || 1.18;
    if (!R || Math.hypot(R.A, R.B) < 1e-3) {
      // nema kosog krova iznad: samo oznaka na stropu
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), mat(0xdfe9ef, { emissive: 0xdfe9ef, emissiveIntensity: 0.3 }));
      g.position.set(it.x, (p.wallHeight || 2.6) - 0.01, it.y);
      g.rotation.y = -(it.rotation || 0);
      g.add(m);
      this._tgt.add(g);
      return;
    }
    const n = new THREE.Vector3(-R.A, 1, -R.B).normalize();
    const xAx = new THREE.Vector3(-R.B, 0, R.A).normalize(); // vodoravno, okomito na pad
    const zAx = new THREE.Vector3().crossVectors(xAx, n).normalize(); // uz pad
    g.matrixAutoUpdate = true;
    g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAx, n, zAx));
    g.position.set(it.x, R.y - base, it.y);
    const frameMat = mat(it.color ?? 0xff5a5f63, { roughness: 0.5, metalness: 0.3 });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x6f8fa6, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.55, envMapIntensity: 1.5 });
    const fr = 0.07;
    const bar = (bw, bd, x, z, y = 0.05, h = 0.1) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(bw, h, bd), frameMat);
      m.position.set(x, y, z);
      m.castShadow = true;
      g.add(m);
    };
    // vanjski okvir (malo iznad pokrova) i opšav
    bar(w, fr, 0, -d / 2 + fr / 2);
    bar(w, fr, 0, d / 2 - fr / 2);
    bar(fr, d - 2 * fr, -w / 2 + fr / 2, 0);
    bar(fr, d - 2 * fr, w / 2 - fr / 2, 0);
    const gl = new THREE.Mesh(new THREE.BoxGeometry(w - 2 * fr, 0.012, d - 2 * fr), glass);
    gl.position.y = 0.07;
    g.add(gl);
    // unutra: svijetla špaleta kroz debljinu krova i „nebo” na kosom stropu
    if (this._attic) {
      const lining = mat(0xf7f5f0, { roughness: 0.9, double: true });
      const depth = 0.2;
      for (const [bw, bd, x, z] of [[w, 0.02, 0, -d / 2], [w, 0.02, 0, d / 2], [0.02, d, -w / 2, 0], [0.02, d, w / 2, 0]]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(bw, depth, bd), lining);
        m.position.set(x, -depth / 2 - 0.005, z);
        g.add(m);
      }
      const sky = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.04, d - 0.04), mat(0xcfe3f2, { emissive: 0xcfe3f2, emissiveIntensity: this.night ? 0.05 : 0.9, double: true }));
      sky.rotation.x = -Math.PI / 2;
      sky.position.y = -depth - 0.006;
      g.add(sky);
      // ručka na donjem rubu
      const hd = new THREE.Mesh(new THREE.BoxGeometry(w * 0.4, 0.03, 0.03), frameMat);
      hd.position.set(0, -depth - 0.03, d / 2 - 0.06);
      g.add(hd);
    }
    this._tgt.add(g);
  }

  // sudari u šetnji: namještaj (orijentirani pravokutnik) i ograde balkona
  _itemColliders(it) {
    const sh = it.shape;
    if (['rug', 'rug_round', 'path', 'deck', 'carport', 'wall_lamp'].includes(sh) || ON_TOP.has(sh) || WALL_DECOR.has(sh) || STAIRS.has(sh) || CEILING.has(sh) || ELECTRIC.has(sh) || sh === 'ac_indoor' || sh === 'boiler') return;
    if (sh === 'lamp_arc') {
      // samo baza blokira prolaz (luk je iznad glave)
      const r = it.rotation || 0;
      const bz = -it.d / 2 + 0.18;
      this.colliders.push({ obb: true, cx: it.x - Math.sin(r) * bz, cz: it.y + Math.cos(r) * bz, hw: 0.19, hd: 0.19, ux: { x: Math.cos(r), z: Math.sin(r) }, uz: { x: -Math.sin(r), z: Math.cos(r) } });
      return;
    }
    const r = it.rotation || 0;
    const ux = { x: Math.cos(r), z: Math.sin(r) }, uz = { x: -Math.sin(r), z: Math.cos(r) };
    const W = (x, z) => ({ x: it.x + ux.x * x + uz.x * z, z: it.y + ux.z * x + uz.z * z });
    if (BALCONY.has(sh)) {
      const t = sh === 'balcony_wall' ? 0.06 : 0.03;
      const pts = [W(-it.w / 2 + t, -it.d / 2), W(-it.w / 2 + t, it.d / 2 - t), W(it.w / 2 - t, it.d / 2 - t), W(it.w / 2 - t, -it.d / 2)];
      for (let i = 0; i < 3; i++) this.colliders.push({ ax: pts[i].x, az: pts[i].z, bx: pts[i + 1].x, bz: pts[i + 1].z, r: t });
      return;
    }
    if ((it.h || 0) < 0.12) return;
    const trunk = sh === 'tree' || sh === 'umbrella' || sh === 'cypress';
    this.colliders.push({ obb: true, cx: it.x, cz: it.y, hw: trunk ? 0.12 : it.w / 2, hd: trunk ? 0.12 : it.d / 2, ux, uz });
  }

  _applyVisibility() {
    const showAbove = this.mode === 'orbit' && this.showAll;
    let hiddenAbove = false;
    for (const L of this.levelGroups) {
      L.g.visible = !L.above || showAbove;
      if (L.above && !showAbove) hiddenAbove = true;
    }
    for (const c of this.ceilings) c.visible = this.mode === 'walk' && !hiddenAbove ? true : this.mode === 'walk';
    for (const r of this.roofs) r.visible = this.mode !== 'third' && !hiddenAbove;
    // katovi zgrade iznad stana: izvana samo kad se prikazuju sve etaže, u šetnji uvijek
    if (this.aptUpper) this.aptUpper.visible = this.mode === 'walk' || (this.mode === 'orbit' && !!this.showAll);
    // podrum se izvana ne vidi ispod trave: tlo se tada sakrije, a razina terena ostane kao prozirna ploha
    if (this.ground) this.ground.visible = !(this.mode === 'orbit' && this.fy < -0.1);
    if (!this.groundGhost && this.ground) {
      const gg = new THREE.Mesh(new THREE.CircleGeometry(60, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x7d9a5a, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }));
      gg.position.y = 0.001;
      gg.renderOrder = 5;
      this.scene.add(gg);
      this.groundGhost = gg;
    }
    if (this.groundGhost) this.groundGhost.visible = !!this.ground && !this.ground.visible;
    if (this.siteGroup) this.siteGroup.visible = this.ground.visible;
    if (this.padGroup) this.padGroup.visible = this.ground.visible;
  }

  _buildWall(w, nodes, ends, openings) {
    const A = nodes[w.a], B = nodes[w.b];
    if (!A || !B) return;
    const dx = B.x - A.x, dz = B.y - A.y;
    const L = Math.hypot(dx, dz);
    if (L < 0.01) return;
    const ang = Math.atan2(dz, dx);
    const T = w.thickness || 0.2;
    let H = w.height || 2.6;
    // potkrovlje: svi zidovi idu do krova i režu se njegovom plohom – unutarnji do kosog stropa
    // (20 cm ispod pokrova), vanjski do pokrova (zabat je tako pravi zid, s prozorima do vrha)
    let roofOff = null;
    if (this._attic && (this.roofClip || []).some((R) => R.type !== 'flat')) {
      roofOff = (w.inside || 0) !== 0 ? -0.01 : -0.2;
      H = Math.max(H, this._roofTopOver(A, B) - this._attic.y + 0.05);
    } else if (this._attic && (w.inside || 0) !== 0) H = this._attic.knee;
    // vanjski zid ide kroz međukatnu ploču do poda etaže iznad – fasada bez trake između katova
    if (!this._attic && (w.inside || 0) !== 0 && this._slabAbove) H += this._slabAbove;
    const clipCache = new Map();
    const cl = (m) => {
      if (roofOff == null || !m) return m;
      if (!clipCache.has(m)) clipCache.set(m, roofCut(m.clone(), roofOff));
      return clipCache.get(m);
    };
    const ea = ends.ea, eb = ends.eb;
    const g = new THREE.Group();
    g.position.set(A.x, 0, A.y);
    g.rotation.y = -ang;
    g.userData = this._passive ? { L, H, T, ea, eb } : { kind: 'wall', id: w.id, L, H, T, ea, eb };

    // strana interijera: +1 (lokalni +z), -1 (lokalni -z), 0 (unutarnji zid)
    const side = w.inside || 0;
    const paint = mat(w.color, { roughness: 0.92 });
    const facade = mat(0xece7df, { tex: 'plaster', roughness: 0.95 });
    const top = mat(0xd9d6d0, { roughness: 1 });
    // strane zida: obloga prostorije (pločice, drvo…) do visine h, iznad boja prostorije
    const sides = w.sides || {};
    const sideMats = (si, fallback) => {
      if (!si) return { lo: fallback, hi: fallback, h: 0 };
      const hi = mat(si.paint ?? w.color, { roughness: 0.92 });
      if (!si.tex && si.color == null) return { lo: hi, hi, h: 0 };
      const tiled = si.tex && /Tile/.test(si.tex);
      const lo = mat(si.color ?? 0xffffffff, { tex: si.tex, roughness: tiled ? 0.35 : 0.8 });
      return si.h > 0 && si.h < H - 0.01 ? { lo, hi, h: si.h } : { lo, hi: lo, h: 0 };
    };
    // fasada: donja zona (cokl/kamen u prizemlju) i gornja obloga po etaži
    const F = this._facade;
    const extMats = () => {
      if (!F) return { lo: facade, hi: facade, h: 0 };
      const lo = facadeMat(F.lo, F.loColor), hi = facadeMat(F.hi, F.hiColor);
      if (F.h >= H - 0.01) return { lo, hi: lo, h: 0 };
      if (F.h > 0) return { lo, hi, h: F.h };
      return { lo: hi, hi, h: 0 };
    };
    const P = side === -1 && !sides.p ? extMats() : sideMats(sides.p, side === -1 ? facade : paint);
    const N = side === 1 && !sides.n ? extMats() : sideMats(sides.n, side === 1 ? facade : paint);
    const faces = [paint, paint, top, paint, P.hi, N.hi];
    const bands = [...new Set([P.h, N.h].filter((h) => h > 0))].sort((a, b) => a - b);
    const facesAt = (yMid) => [paint, paint, top, paint, P.h && yMid < P.h ? P.lo : P.hi, N.h && yMid < N.h ? N.lo : N.hi];

    const box = (x0, x1, y0, y1, material = faces, depth = T, z = 0, parent = g) => {
      if (x1 - x0 < 0.002 || y1 - y0 < 0.002) return null;
      if (material === faces) {
        // komad zida podijeli na visinama obloga (bez preklapanja => bez treperenja)
        const cuts = [y0, ...bands.filter((h) => h > y0 + 0.005 && h < y1 - 0.005), y1];
        let last = null;
        for (let i = 0; i + 1 < cuts.length; i++) {
          const a = cuts[i], b = cuts[i + 1];
          const geo = new THREE.BoxGeometry(x1 - x0, b - a, depth);
          scaleBoxUV(geo, x1 - x0, b - a, depth, x0, a);
          const m = new THREE.Mesh(geo, facesAt((a + b) / 2).map(cl));
          m.position.set((x0 + x1) / 2, (a + b) / 2, z);
          m.castShadow = true;
          m.receiveShadow = true;
          parent.add(m);
          if (!this._passive) this.wallMeshes.push(m);
          last = m;
        }
        return last;
      }
      const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, depth), Array.isArray(material) ? material.map(cl) : cl(material));
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      if (!this._passive && !Array.isArray(material)) this.wallMeshes.push(m);
      return m;
    };
    const ops = openings.map((o) => ({ ...o, s: o.t * L - o.width / 2, e: o.t * L + o.width / 2 })).sort((a, b) => a.s - b.s);
    const solids = [];
    const gaps = [];
    let cur = -ea;
    let solidStart = -ea;
    let frameMat = mat(0xf7f7f5, { roughness: 0.5 });
    const sillMat = mat(0xd9d4ca, { roughness: 0.6 });
    const sillIn = mat(0xf4f2ee, { roughness: 0.5 });
    const glassMat = mat(0, { glass: true });
    const sideN0 = side === 0 ? 1 : side;
    for (const o of ops) {
      // boja stolarije: po otvoru, inače zadana za kuću
      frameMat = mat(o.frameColor ?? this._joinery ?? 0xf7f7f5, { roughness: 0.45 });
      const s = Math.max(o.s, cur), e = Math.min(o.e, L + eb);
      if (e <= s) continue;
      box(cur, s, 0, H);
      const topY = Math.min(o.sill + o.height, H);
      box(s, e, topY, H);
      const W = e - s;
      const low = o.sill < 0.3;
      let I = null;
      if (o.type === 'window' || o.type === 'balcony') {
        if (o.sill > 0) {
          box(s, e, 0, o.sill - 0.04);
          box(s, e, o.sill - 0.04, o.sill, sillIn, T * 0.55, sideN0 * T * 0.225); // unutarnja klupčica
          if (side !== 0) {
            // vanjska klupčica (kamen/lim) s prepustom i okapnicom
            box(s - 0.03, e + 0.03, o.sill - 0.05, o.sill - 0.01, sillMat, T * 0.5 + 0.05, -sideN0 * (T * 0.25 + 0.025));
          }
        }
        // fiksni okvir
        const fd = 0.08;
        box(s, s + 0.05, o.sill, topY, frameMat, fd);
        box(e - 0.05, e, o.sill, topY, frameMat, fd);
        box(s + 0.05, e - 0.05, topY - 0.05, topY, frameMat, fd);
        const y0 = o.sill + (o.sill > 0 ? 0 : 0.03), y1 = topY - 0.05;
        if (o.sill <= 0) box(s + 0.05, e - 0.05, 0, 0.03, frameMat, fd); // prag
        const x0 = s + 0.05, x1 = e - 0.05;
        const style = o.style || '';
        const sf = 0.055;
        const sash = (pv, lx0, lx1, hx) => {
          box(lx0, lx0 + sf, y0, y1, frameMat, 0.06, 0, pv);
          box(lx1 - sf, lx1, y0, y1, frameMat, 0.06, 0, pv);
          box(lx0 + sf, lx1 - sf, y0, y0 + sf, frameMat, 0.06, 0, pv);
          box(lx0 + sf, lx1 - sf, y1 - sf, y1, frameMat, 0.06, 0, pv);
          box(lx0 + sf, lx1 - sf, y0 + sf, y1 - sf, glassMat, 0.012, 0, pv);
          if (hx !== null) {
            const hy = o.type === 'balcony' ? 1.05 : (y0 + y1) / 2;
            box(hx - 0.01, hx + 0.01, hy - 0.08, hy + 0.04, mat(0xd9d9d9, { metalness: 0.6, roughness: 0.3 }), 0.02, sideN0 * 0.045, pv);
          }
        };
        const noun = o.type === 'balcony' ? 'balkonska vrata' : 'prozor';
        if (style === 'fixed') {
          const pv = new THREE.Group();
          g.add(pv);
          sash(pv, x0, x1, null);
        } else if (style === 'sliding') {
          // dva krila u dvije ravnine; jedno klizi preko drugoga
          const half = (x1 - x0) / 2;
          const a = new THREE.Group(), b2 = new THREE.Group();
          a.position.set(x0, 0, -0.03);
          b2.position.set(x0 + half - 0.03, 0, 0.03);
          g.add(a, b2);
          sash(a, 0, half + 0.03, half - 0.02);
          sash(b2, 0, half + 0.03, 0.04);
          I = this._register(o.id, [a, b2], { noun, def: 0 }, [{ o: b2, prop: 'px', delta: -(half - 0.08) }]);
        } else {
          const n = o.type === 'balcony' ? 2 : Math.max(1, Math.round(W / 0.9));
          const pw = (x1 - x0) / n;
          const sashes = [], partsW = [];
          for (let i = 0; i < n; i++) {
            const hingeRight = n > 1 && i >= n / 2;
            const dir = hingeRight ? -1 : 1;
            const pv = new THREE.Group();
            pv.position.set(hingeRight ? x0 + (i + 1) * pw : x0 + i * pw, 0, 0);
            g.add(pv);
            const lx0 = Math.min(0, dir * pw), lx1 = Math.max(0, dir * pw);
            sash(pv, lx0, lx1, dir > 0 ? lx1 - 0.035 : lx0 + 0.035);
            sashes.push(pv);
            partsW.push({ o: pv, prop: 'ry', delta: -dir * sideN0 * 1.25 });
          }
          I = this._register(o.id, sashes, { noun, def: 0 }, partsW);
        }
        if (side !== 0 && o.shade) this._shade(o, g, s, e, o.sill, topY, T, sideN0);
        // podrum: prozor ispod razine terena dobije svjetlarnik (betonsko okno s rešetkom)
        if (side !== 0 && this._elev < -0.5 && o.sill + o.height > -this._elev - 1.2) {
          const ground = -this._elev; // razina terena u koordinatama etaže
          const y0 = Math.max(0, o.sill - 0.15);
          if (ground > y0 + 0.1) {
            const ext = -sideN0, dep = 0.65, wellW = e - s + 0.3, t = 0.12;
            const conc = mat(0xb9b4aa, { tex: 'concrete', roughness: 0.95 });
            const add = (w2, h2, d2, x, y, z, m) => {
              const mm = new THREE.Mesh(new THREE.BoxGeometry(w2, h2, d2), m);
              mm.position.set(x, y, z);
              mm.castShadow = true;
              mm.receiveShadow = true;
              g.add(mm);
            };
            const zf = ext * (T / 2 + dep), cx = (s + e) / 2, hh = ground - y0 + 0.05;
            add(wellW + 2 * t, hh, t, cx, y0 + hh / 2, zf + ext * t / 2, conc);
            for (const sx of [-1, 1]) add(t, hh, dep, cx + sx * (wellW / 2 + t / 2), y0 + hh / 2, ext * (T / 2 + dep / 2), conc);
            add(wellW, 0.06, dep, cx, y0, ext * (T / 2 + dep / 2), conc);
            // rešetka na razini terena
            const grate = mat(0x4a4d50, { roughness: 0.4, metalness: 0.6 });
            for (let k = 0; k <= Math.round(wellW / 0.06); k++) add(0.012, 0.03, dep, s - 0.15 + k * 0.06, ground + 0.03, ext * (T / 2 + dep / 2), grate);
          }
        }
      } else {
        box(s, s + 0.04, 0, topY, frameMat, T + 0.02);
        box(e - 0.04, e, 0, topY, frameMat, T + 0.02);
        box(s + 0.04, e - 0.04, topY - 0.04, topY, frameMat, T + 0.02);
        if (o.sill > 0) box(s, e, 0, o.sill);
        if (o.type === 'door') {
          let sideN = sideN0;
          if (o.swingOut) sideN = -sideN;
          const style = o.style || '';
          const leafMat = mat(0xece6dc, { roughness: 0.55 });
          const hm = mat(0x8a8a8a, { metalness: 0.7, roughness: 0.3 });
          const LH = topY - 0.05;
          // krilo širine lw u grupi pv; ide od x=0 u smjeru dir; kvaka blizu slobodnog ruba
          const leaf = (pv, lw, dir, z = sideN * 0.02, handle = true) => {
            const m = new THREE.Mesh(new RoundedBoxGeometry(lw, LH, 0.04, 2, 0.006), leafMat);
            m.position.set((dir * lw) / 2, LH / 2, z);
            m.castShadow = true;
            pv.add(m);
            // kazetirano krilo: dvije plitke ploče s utorom na obje strane
            if (lw > 0.45) {
              const pm = mat(0xe4ddd1, { roughness: 0.6 });
              const mg = 0.11, gap = 0.12, ph1 = (LH - 2 * mg - gap) * 0.62, ph2 = LH - 2 * mg - gap - ph1;
              for (const sz of [-1, 1]) for (const [py, ph] of [[mg + ph2 / 2, ph2], [mg + ph2 + gap + ph1 / 2, ph1]]) {
                const pnl = new THREE.Mesh(new RoundedBoxGeometry(lw - 2 * mg, ph, 0.008, 2, 0.003), pm);
                pnl.position.set((dir * lw) / 2, py, z + sz * 0.021);
                pv.add(pnl);
              }
            }
            if (handle) {
              // kvaka s rozetom
              for (const sz of [-1, 1]) {
                const ros = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.01, 16), hm);
                ros.rotation.x = Math.PI / 2;
                ros.position.set(dir * (lw - 0.07), 1.02, z + sz * 0.025);
                pv.add(ros);
                const h = new THREE.Mesh(new RoundedBoxGeometry(0.13, 0.018, 0.018, 2, 0.006), hm);
                h.position.set(dir * (lw - 0.12), 1.02, z + sz * 0.045);
                pv.add(h);
                const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.03, 8), hm);
                neck.rotation.x = Math.PI / 2;
                neck.position.set(dir * (lw - 0.07), 1.02, z + sz * 0.035);
                pv.add(neck);
                const key = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.008, 12), hm);
                key.rotation.x = Math.PI / 2;
                key.position.set(dir * (lw - 0.07), 0.86, z + sz * 0.022);
                pv.add(key);
              }
            }
          };
          const W2 = Math.max(0.2, W - 0.09);
          if (style === 'double') {
            const a = new THREE.Group(), b2 = new THREE.Group();
            a.position.set(s + 0.045, 0, sideN * (T / 2 - 0.03));
            b2.position.set(e - 0.045, 0, sideN * (T / 2 - 0.03));
            leaf(a, W2 / 2 - 0.003, 1);
            leaf(b2, W2 / 2 - 0.003, -1);
            g.add(a, b2);
            I = this._register(o.id, [a, b2], { noun: 'vrata', def: 1 }, [
              { o: a, prop: 'ry', delta: -sideN * 1.4 },
              { o: b2, prop: 'ry', delta: sideN * 1.4 },
            ]);
          } else if (style === 'sliding' || style === 'pocket') {
            // klizna: po licu zida (s vodilicom) ili u zid
            const toE = !!o.flip;
            const pv = new THREE.Group();
            const z = style === 'sliding' ? sideN * (T / 2 + 0.035) : 0;
            const lw = style === 'sliding' ? W + 0.06 : W2;
            pv.position.set(toE ? e + (style === 'sliding' ? 0.03 : -0.045) : s - (style === 'sliding' ? 0.03 : -0.045), 0, z);
            leaf(pv, lw, toE ? -1 : 1, 0);
            g.add(pv);
            if (style === 'sliding') {
              const rail = new THREE.Mesh(new THREE.BoxGeometry(2 * W + 0.1, 0.05, 0.05), hm);
              const rx = toE ? e - W + 0.03 : s + W - 0.03;
              rail.position.set(rx, LH + 0.03, sideN * (T / 2 + 0.035));
              g.add(rail);
            }
            I = this._register(o.id, [pv], { noun: 'vrata', def: 1 }, [{ o: pv, prop: 'px', delta: (toE ? 1 : -1) * (lw - (style === 'sliding' ? 0.1 : 0.05)) }]);
          } else if (style === 'folding') {
            const hingeAtE = !!o.flip;
            const dir = hingeAtE ? -1 : 1;
            const a = new THREE.Group();
            a.position.set(hingeAtE ? e - 0.045 : s + 0.045, 0, sideN * (T / 2 - 0.03));
            leaf(a, W2 / 2, dir, sideN * 0.02, false);
            const b2 = new THREE.Group();
            b2.position.set((dir * W2) / 2, 0, 0);
            leaf(b2, W2 / 2, dir, sideN * 0.02);
            a.add(b2);
            g.add(a);
            const d1 = -dir * sideN * 1.35;
            I = this._register(o.id, [a, b2], { noun: 'vrata', def: 1 }, [
              { o: a, prop: 'ry', delta: d1 },
              { o: b2, prop: 'ry', delta: -2 * d1 },
            ]);
          } else {
            const hingeAtE = !!o.flip;
            const pivot = new THREE.Group();
            pivot.position.set(hingeAtE ? e - 0.045 : s + 0.045, 0, sideN * (T / 2 - 0.03));
            leaf(pivot, W2, hingeAtE ? -1 : 1);
            g.add(pivot);
            I = this._register(o.id, [pivot], { noun: 'vrata', def: 1 }, [{ o: pivot, prop: 'ry', delta: hingeAtE ? sideN * 1.4 : -sideN * 1.4 }]);
          }
        }
      }
      if (I) {
        // nevidljiva ploha u otvoru – cilj za klik ili tipku E
        const proxy = new THREE.Mesh(new THREE.BoxGeometry(W, Math.max(0.1, topY - o.sill), T + 0.04), frameMat);
        proxy.position.set((s + e) / 2, (o.sill + topY) / 2, 0);
        proxy.visible = false;
        proxy.userData.inter = I;
        g.add(proxy);
      }
      if (low) {
        solids.push([solidStart, s]);
        solidStart = e;
        if (I) gaps.push([s, e, I]);
      }
      cur = Math.max(cur, e);
    }
    box(cur, L + eb, 0, H);
    solids.push([solidStart, L + eb]);
    // unutarnja obrada: lajsne uz pod i okviri (pervajzi) oko vrata i prozora
    {
      const trim = cl(mat(0xf6f4ef, { roughness: 0.5 }));
      const zs = side === 0 ? [1, -1] : [side];
      const tiled = (z) => { const si = z > 0 ? sides.p : sides.n; return !!(si && si.tex && /Tile/.test(si.tex)); };
      const piece = (x0, x1, y0, y1, d, z) => {
        if (x1 - x0 < 0.01 || y1 - y0 < 0.005) return;
        const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, d), trim);
        m.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
        m.receiveShadow = true;
        g.add(m);
      };
      for (const zsg of zs) {
        const zf = zsg * (T / 2);
        // lajsna: preskače vrata i prolaze, ne ide preko pločica
        if (!tiled(zsg)) {
          let x = -ea + 0.002;
          for (const o of ops) {
            if (o.sill > 0.02) continue;
            piece(x, Math.max(x, o.s - 0.07), 0, 0.075, 0.014, zf + zsg * 0.007);
            x = Math.max(x, o.e + 0.07);
          }
          piece(x, L + eb - 0.002, 0, 0.075, 0.014, zf + zsg * 0.007);
        }
        // pervajzi
        for (const o of ops) {
          const topY = Math.min(o.sill + o.height, H);
          if (topY > H - 0.08 && o.type !== 'window') continue;
          const cw = 0.07, d = 0.018, z = zf + zsg * (d / 2);
          const y0 = o.sill > 0.02 ? o.sill - 0.04 : 0;
          piece(o.s - cw, o.s, y0, Math.min(H, topY + cw), d, z);
          piece(o.e, o.e + cw, y0, Math.min(H, topY + cw), d, z);
          if (topY + cw <= H) piece(o.s - cw, o.e + cw, topY, topY + cw, d, z);
          if (o.sill > 0.12) piece(o.s - cw * 0.6, o.e + cw * 0.6, o.sill - 0.12, o.sill - 0.04, d, z); // podložna letvica ispod klupčice
        }
      }
    }
    if (roofOff != null) g.traverse((o) => { if (o.isMesh && o.material?.userData?.roofOff != null) o.customDepthMaterial = roofDepth(Math.min(roofOff, -0.3)); });
    this._tgt.add(g);
    if (this._passive) return;
    this.wallGroups.set(w.id, g);
    const ux = dx / L, uz = dz / L;
    for (const [s0, s1] of solids) {
      if (s1 - s0 < 0.01) continue;
      this.colliders.push({ ax: A.x + ux * s0, az: A.y + uz * s0, bx: A.x + ux * s1, bz: A.y + uz * s1, r: T / 2 });
    }
    // zatvorena vrata i balkonska vrata ne propuštaju
    for (const [s0, s1, I] of gaps) {
      this.colliders.push({ ax: A.x + ux * s0, az: A.y + uz * s0, bx: A.x + ux * s1, bz: A.y + uz * s1, r: 0.05, inter: I });
    }
  }

  _shapeFrom(points) {
    const shape = new THREE.Shape();
    points.forEach((pt, i) => (i ? shape.lineTo(pt.x, -pt.y) : shape.moveTo(pt.x, -pt.y)));
    shape.closePath();
    return shape;
  }

  _buildFloors(p, nodes, maxH) {
    if (!this.slabMat) {
      this.slabMat = mat(0xbab5ad, { tex: 'concrete', double: true }).clone();
      this.slabMat.polygonOffset = true;
      this.slabMat.polygonOffsetFactor = 2;
      this.slabMat.polygonOffsetUnits = 2;
    }
    const slabMat = this.slabMat;
    const toPts = (h) => h.map(([x, y]) => ({ x, y }));
    const inPoly = (x, y, poly) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
      }
      return c;
    };
    let curPts = null;
    const withHoles = (shape, holes) => {
      for (const h of holes || []) if (!curPts || inPoly(h.reduce((a, q) => a + q[0], 0) / h.length, h.reduce((a, q) => a + q[1], 0) / h.length, curPts)) shape.holes.push(new THREE.Path(toPts(h).map((q) => new THREE.Vector2(q.x, -q.y))));
      return shape;
    };
    const mk = (pts, material, y, opts = {}) => {
      curPts = pts;
      const geo = new THREE.ShapeGeometry(withHoles(this._shapeFrom(pts), opts.holes)).rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, material);
      m.position.y = y;
      m.receiveShadow = true;
      if (opts.ceiling) this.ceilings.push(m);
      if (opts.userData && !this._passive) m.userData = opts.userData;
      this._tgt.add(m);
      return m;
    };
    const elev = this._tgt === this.world ? 0 : this._tgt.position.y;
    for (const o of p.outlines || []) {
      if (o.length < 3) continue;
      const pts = o.map(([x, y]) => ({ x, y }));
      if (Math.abs(elev) <= 0.05) mk(pts, slabMat, 0.004, { holes: p.holes });
      else {
        // međukatna ploča (25 cm) – vidi se izvana između etaža; otvor za stubište
        // ploča je malo uvučena: rub je skriven u vanjskim zidovima etaže ispod
        const inset = this._offsetPoly(pts, -0.03);
        curPts = inset;
        const geo = new THREE.ExtrudeGeometry(withHoles(this._shapeFrom(inset), p.holes), { depth: 0.25 - 0.006, bevelEnabled: false }).rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(geo, mat(0xd8d2c8, { tex: 'plaster', roughness: 0.95 }));
        m.position.y = -0.25 + 0.004; // dno 4 mm iznad stropa etaže ispod, vrh 2 mm ispod poda
        m.castShadow = true;
        m.receiveShadow = true;
        this._tgt.add(m);
      }
    }
    for (const r of p.rooms || []) {
      const pts = (r.nodeIds || []).map((id) => nodes[id]).filter(Boolean);
      if (pts.length < 3) continue;
      mk(pts, mat(r.floorColor, { tex: r.floorTexture, roughness: r.floorTexture === 'wood' ? 0.82 : 0.86, env: 0.3, double: true }), 0.03,
        { userData: { kind: 'room', id: r.id }, holes: p.holes });
      if (!this._passive && !p.attic) mk(pts, mat(0xfbfaf8, { double: true, roughness: 1 }), maxH, { ceiling: true, holes: p.ceilHoles });
    }
  }

  // ------------------------------------------------------------------ parcela i okolina
  // Sve je u koordinatama „uz ulicu” (a) i „prema ulici” (o): rub parcele prema ulici je na o = e.
  /// Travnjak u dvorištu: kratke vlati po cijelom travnjaku (ne ispod kuće, staza i predmeta)
  /// i cvjetna gredica od trajnica uz stražnju i bočne ograde.
  /// Okućnica vlastite kuće: gredice uz pročelje i bokove (malč, grmlje, cvijeće, tuje na kutovima) i terasa iza kuće.
  /// Gredice zaobilaze vrata, prilaz, stazu i objekte postavljene na parcelu. Vraća popločene/zauzete pravokutnike.
  _houseGarden(G, toW, toA, hc, door, slab, paved, items, site, r) {
    const out = [];
    const ha0 = Math.min(...hc.map((c) => c.a)), ha1 = Math.max(...hc.map((c) => c.a));
    const hBack = Math.min(...hc.map((c) => c.o)), hFront = Math.max(...hc.map((c) => c.o));
    const circles = [];
    let hasTerrace = false;
    for (const it of items || []) {
      if (!it || it.x == null) continue;
      if (['deck', 'pergola', 'carport'].includes(it.shape)) hasTerrace = true;
      if (['rug', 'rug_round'].includes(it.shape)) continue;
      const c = toA(it.x, it.y);
      if (c.a > ha0 && c.a < ha1 && c.o > hBack && c.o < hFront) continue; // namještaj u kući
      circles.push([c.a, c.o, Math.hypot(it.w || 0.5, it.d || 0.5) / 2 + 0.3]);
    }
    const hitsItem = (a, o) => circles.some(([ca, co, cr]) => (a - ca) ** 2 + (o - co) ** 2 < cr * cr);
    const hitsPaved = (a, o, m) => paved.some(([A0, A1, O0, O1]) => a > A0 - m && a < A1 + m && o > O0 - m && o < O1 + m);
    if (site.flowerbeds !== false) {
      const mulch = mat(0x4e3a2a, { tex: 'concrete', roughness: 1 });
      const edge = mat(0xb9b2a4, { tex: 'stone', roughness: 0.9 });
      const shrubs = [], flowers = [], thujas = [];
      // gredica: niz uzoraka uzduž stranice, prekida se kod vrata, staza i objekata
      const bed = (along, fixed, from, to, side) => {
        const D = 0.9, step = 0.25;
        let run = null;
        const flush = () => {
          if (!run || run[1] - run[0] < 1.2) { run = null; return; }
          const [s0, s1] = run;
          const [A0, A1, O0, O1] = along === 'a' ? [s0, s1, side > 0 ? fixed : fixed - D, side > 0 ? fixed + D : fixed] : [side > 0 ? fixed : fixed - D, side > 0 ? fixed + D : fixed, s0, s1];
          slab(A0, A1, O0, O1, -0.01, 0.06, mulch);
          // rubnik od kamena s vanjske strane
          if (along === 'a') slab(A0, A1, side > 0 ? O1 - 0.06 : O0, side > 0 ? O1 : O0 + 0.06, -0.01, 0.1, edge);
          else slab(side > 0 ? A1 - 0.06 : A0, side > 0 ? A1 : A0 + 0.06, O0, O1, -0.01, 0.1, edge);
          out.push([A0, A1, O0, O1]);
          // dva reda: straga uz zid veći grmovi, sprijeda niže grmlje i cvijeće (boje u skupinama)
          let fc = Math.floor(r() * 5);
          for (let t = s0 + 0.4; t < s1 - 0.25; t += 0.55 + r() * 0.2) {
            const [ab, ob] = along === 'a' ? [t, fixed + side * 0.3] : [fixed + side * 0.3, t];
            shrubs.push([ab, ob, 0.26 + r() * 0.16]);
            const [af, of] = along === 'a' ? [t + 0.25, fixed + side * 0.65] : [fixed + side * 0.65, t + 0.25];
            if (r() < 0.25) fc = Math.floor(r() * 5);
            if (r() < 0.4) shrubs.push([af, of, 0.14 + r() * 0.08]);
            else {
              shrubs.push([af, of, 0.09 + r() * 0.04]);
              for (let k = 0; k < 7; k++) flowers.push([af + (r() - 0.5) * 0.45, of + (r() - 0.5) * 0.3, fc]);
            }
          }
          if (s1 - s0 > 3) {
            const [a, o] = along === 'a' ? [s0 + 0.35, fixed + side * D * 0.5] : [fixed + side * D * 0.5, s0 + 0.35];
            thujas.push([a, o]);
          }
          run = null;
        };
        for (let t = from; t <= to; t += step) {
          const mid = fixed + side * 0.45;
          const [a, o] = along === 'a' ? [t, mid] : [mid, t];
          const nearDoor = door && Math.abs(door.o - hFront) < 0.6 && along === 'a' && side > 0 && Math.abs(t - door.a) < 1.1;
          const blocked = nearDoor || hitsPaved(a, o, 0.5) || hitsItem(a, o);
          if (blocked) flush();
          else if (!run) run = [t, t];
          else run[1] = t;
        }
        flush();
      };
      bed('a', hFront, ha0, ha1, 1);
      bed('o', ha0, hBack + (hFront - hBack) * 0.45, hFront, -1);
      bed('o', ha1, hBack + (hFront - hBack) * 0.45, hFront, 1);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
      if (shrubs.length) {
        const c = new THREE.Color();
        plantInstances(G, 'bush', shrubs.map(([a, o, sz], i) => {
          const w = toW(a, o);
          c.setHSL(0.24 + r() * 0.1, 0.38 + r() * 0.2, 0.3 + r() * 0.1);
          return { x: w.x, z: w.z, w: sz * 2.6, h: sz * 2.3, rot: r() * 6, seed: i, color: c.getHex() };
        }));
      }
      if (flowers.length) {
        const pal = [0xe8d04a, 0xd8485a, 0xf2f2f2, 0xa86ad0, 0xf09040];
        const stem = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 4), mat(0x4f7a34), flowers.length);
        const bloom = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), mat(0xffffff, { roughness: 0.8 }), flowers.length);
        flowers.forEach(([a, o, c], i) => {
          const w = toW(a, o), h = 0.25 + r() * 0.2;
          m4.compose(p.set(w.x, h / 2, w.z), q.identity(), sc.set(1, h, 1));
          stem.setMatrixAt(i, m4);
          m4.compose(p.set(w.x, h, w.z), q, sc.set(0.05, 0.035, 0.05));
          bloom.setMatrixAt(i, m4);
          bloom.setColorAt(i, col.set(pal[c]));
        });
        G.add(stem, bloom);
      }
      if (thujas.length) plantInstances(G, 'column', thujas.map(([a, o], i) => {
        const w = toW(a, o);
        return { x: w.x, z: w.z, w: 0.9, h: 1.7 + r() * 0.4, rot: r() * 6, seed: i, color: 0x3f6e3a };
      }));
    }
    // terasa iza kuće (popločena), samo na ravnom terenu i ako nema terase iz kataloga
    if (site.terrace !== false && !hasTerrace && !(site.slope > 0)) {
      const tw = Math.min(7, (ha1 - ha0) * 0.6), td = 3.4;
      const tm = (ha0 + ha1) / 2;
      const T = [tm - tw / 2, tm + tw / 2, hBack - td, hBack];
      const clash = circles.some(([ca, co, cr]) => ca + cr > T[0] && ca - cr < T[1] && co + cr > T[2] && co - cr < T[3]);
      if (!clash) {
        slab(T[0], T[1], T[2], T[3], -0.01, 0.12, mat(0xc9c0b0, { tex: 'paving', roughness: 0.85 }), false);
        slab(T[0] - 0.06, T[1] + 0.06, T[2] - 0.06, T[2], -0.01, 0.14, mat(0xb0a896, { tex: 'stone', roughness: 0.9 }), false);
        out.push(T);
      }
    }
    return out;
  }

  _lawnDetail(G, toW, toA, a0, a1, oB, e, hb, paved, items, seed, fence) {
    const r = rnd(seed * 17 + 3);
    const [hx0, hz0, hx1, hz1] = hb;
    const circles = [];
    for (const it of items || []) {
      if (!it || it.x == null || ['tree', 'cypress', 'shrub', 'shrub_flower', 'rug', 'rug_round'].includes(it.shape)) continue;
      circles.push([it.x, it.y, Math.hypot(it.w || 0.5, it.d || 0.5) / 2 + 0.12]);
    }
    const blocked = (x, z, m = 0.25) => {
      if (x > hx0 - m && x < hx1 + m && z > hz0 - m && z < hz1 + m) return true;
      const { a, o } = toA(x, z);
      if (paved.some(([A0, A1, O0, O1]) => a > A0 - 0.08 && a < A1 + 0.08 && o > O0 - 0.08 && o < O1 + 0.08)) return true;
      return circles.some(([cx, cz, cr]) => (x - cx) ** 2 + (z - cz) ** 2 < cr * cr);
    };
    const area = (a1 - a0) * (e - oB);
    const maxT = Math.min(this.hq ? 45000 : 9000, Math.round(area * (this.hq ? 70 : 15)));
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
    // kratka trava
    const turf = [];
    for (let i = 0; i < maxT * 1.6 && turf.length < maxT; i++) {
      const a = a0 + 0.1 + r() * (a1 - a0 - 0.2), o = oB + 0.1 + r() * (e - oB - 0.2);
      const w = toW(a, o);
      if (!blocked(w.x, w.z)) turf.push([w.x, w.z]);
    }
    if (turf.length) {
      const im = new THREE.InstancedMesh(grassTuftGeo(), new THREE.MeshStandardMaterial({ color: 0x7f9c52, vertexColors: true, side: THREE.DoubleSide, roughness: 0.95 }), turf.length);
      turf.forEach(([x, z], i) => {
        const k = 0.08 + r() * 0.06;
        q.setFromEuler(new THREE.Euler(0, r() * 6.28, 0));
        m4.compose(p.set(x, -0.005, z), q, s.set(k * 1.8, k * (0.7 + r() * 0.5), k * 1.8));
        im.setMatrixAt(i, m4);
        const v = 0.85 + r() * 0.3;
        im.setColorAt(i, c.setRGB(v, v * (0.95 + r() * 0.1), v * 0.85));
      });
      im.receiveShadow = true;
      im.userData.noAO = true;
      im.frustumCulled = false;
      G.add(im);
    }
    if (!fence) return;
    // trajnice i cvijeće uz ogradu (stražnja i bočne strane; ulična ostaje čista)
    const tall = [], blooms = [];
    const edge = (A0, O0, A1, O1, inA, inO) => {
      const len = Math.hypot(A1 - A0, O1 - O0);
      for (let t = 0.6; t < len - 0.6; t += 0.22 + r() * 0.25) {
        if (fbm(t * 0.35, A0 + O0, seed + 3, 2) < 0.35) continue; // prekidi u gredici
        const a = A0 + ((A1 - A0) * t) / len + inA * (0.25 + r() * 0.55), o = O0 + ((O1 - O0) * t) / len + inO * (0.25 + r() * 0.55);
        const w = toW(a, o);
        if (blocked(w.x, w.z, 0.4)) continue;
        tall.push([w.x, w.z]);
        if (r() < 0.55) blooms.push([w.x + (r() - 0.5) * 0.3, w.z + (r() - 0.5) * 0.3]);
      }
    };
    edge(a0, oB, a1, oB, 0, 1);
    edge(a0, oB, a0, e - 1.5, 1, 0);
    edge(a1, oB, a1, e - 1.5, -1, 0);
    if (tall.length) {
      const im = new THREE.InstancedMesh(grassTuftGeo(), new THREE.MeshStandardMaterial({ color: 0x6f8f48, vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 }), tall.length);
      tall.forEach(([x, z], i) => {
        const k = 0.7 + r() * 0.6;
        q.setFromEuler(new THREE.Euler(0, r() * 6.28, 0));
        m4.compose(p.set(x, -0.01, z), q, s.set(k * 1.5, k, k * 1.5));
        im.setMatrixAt(i, m4);
        im.setColorAt(i, c.setRGB(0.8 + r() * 0.3, 0.9 + r() * 0.15, 0.7));
      });
      im.receiveShadow = true;
      im.userData.noAO = true;
      im.frustumCulled = false;
      G.add(im);
    }
    if (blooms.length) {
      const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.045, 1), new THREE.MeshStandardMaterial({ roughness: 0.7 }), blooms.length * 3);
      const pal = [0xe8506a, 0xf2d24b, 0xb48ad6, 0xf6f4ee, 0xf08a3c, 0x6f8fd6];
      let n = 0;
      blooms.forEach(([x, z]) => {
        const col = pal[Math.floor(r() * pal.length)];
        for (let k = 0; k < 3; k++) {
          m4.makeTranslation(x + (r() - 0.5) * 0.18, 0.35 + r() * 0.35, z + (r() - 0.5) * 0.18);
          im.setMatrixAt(n, m4);
          im.setColorAt(n++, c.set(col));
        }
      });
      im.frustumCulled = false;
      G.add(im);
    }
  }

  /// Gradske zgrade: stvarni prozori s okvirima i klupčicama, balkoni, prizemlje s izlozima i nadstrešnicama,
  /// vijenci, ravni krov s atikom i strojarnicom ili kosi krov. Ponavljajući dijelovi su instancirani (brzo).
  _cityBuildings(G, toW, ang, blocks, r, target) {
    const parts = {};
    const put = (key, m4) => (parts[key] || (parts[key] = [])).push(m4.clone());
    const dummy = new THREE.Object3D();
    const facadeCols = [0xe9e2d4, 0xd9c7a8, 0xc9d3d6, 0xe8d4c6, 0xd6d0c4, 0xb9b3a8, 0xf0ece4, 0xc7b39a];
    const accentCols = [0x8a5a44, 0x5e7a8a, 0x6f7f68, 0xa8704a, 0x3f4347];
    const litKey = () => { const x = r(); return x < 0.2 ? 'glassLit' : x < 0.29 ? 'glassLit2' : x < 0.36 ? 'glassLit3' : 'glassDark'; };
    const beacons = [];
    const bReg = [];
    for (const [ba, bo, bw, bd] of blocks) {
      const snap = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.length]));
      const kind = r() < 0.45 ? 'classic' : r() < 0.8 ? 'modern' : 'tower';
      const floors = kind === 'classic' ? 4 + Math.floor(r() * 2) : kind === 'modern' ? 5 + Math.floor(r() * 3) : 9 + Math.floor(r() * 4);
      const fh = 3.0, gh = 3.8, H = gh + (floors - 1) * fh;
      const c = toW(ba + bw / 2, bo + bd / 2);
      const grp = new THREE.Group();
      grp.position.set(c.x, 0, c.z);
      grp.rotation.y = -ang;
      G.add(grp);
      grp.updateMatrix();
      const col = facadeCols[Math.floor(r() * facadeCols.length)];
      const acc = accentCols[Math.floor(r() * accentCols.length)];
      const box = (w, h, d, x, y, z, m, cast = true) => {
        const geo = new THREE.BoxGeometry(w, h, d);
        scaleBoxUV(geo, w, h, d);
        const o = new THREE.Mesh(geo, m);
        o.position.set(x, y, z);
        o.castShadow = cast;
        o.receiveShadow = true;
        grp.add(o);
        return o;
      };
      const wallM = mat(col, { tex: kind === 'classic' && r() < 0.25 ? 'brick' : 'plaster', roughness: 0.95 });
      box(bw, H, bd, 0, H / 2, 0, wallM);
      // prizemlje: tamnija obloga (kamen/klinker), razdjelni vijenac
      box(bw + 0.06, gh, bd + 0.06, 0, gh / 2, 0, mat(darker(col, 0.28), { tex: 'stone', roughness: 0.9 }));
      box(bw + 0.2, 0.18, bd + 0.2, 0, gh + 0.09, 0, mat(lighter(col, 0.3), { roughness: 0.8 }));
      if (kind === 'classic') for (let f = 2; f < floors; f++) box(bw + 0.08, 0.1, bd + 0.08, 0, gh + (f - 1) * fh, 0, mat(lighter(col, 0.25), { roughness: 0.8 }), false);
      // lice zgrade prema ulici/parceli
      const toT = target ? (() => { const dx = target.x - c.x, dz = target.z - c.z; const lx = dx * Math.cos(ang) + dz * Math.sin(ang), lz = -dx * Math.sin(ang) + dz * Math.cos(ang); return Math.abs(lx) / bw > Math.abs(lz) / bd ? [Math.sign(lx), 0] : [0, Math.sign(lz)]; })() : [0, -1];
      const faces = [[0, 1], [0, -1], [1, 0], [-1, 0]];
      const winW = kind === 'classic' ? 1.2 : 1.5, winH = kind === 'classic' ? 1.6 : 1.5, step = kind === 'classic' ? 2.8 : 3.0;
      const balc = kind !== 'classic' && r() < 0.8;
      for (const [nx, nz] of faces) {
        const len = nx ? bd : bw, half = (nx ? bw : bd) / 2;
        const rot = Math.atan2(nx, nz); // lice gleda u (nx, nz)
        const nCol = Math.max(1, Math.floor((len - 1.6) / step));
        const off = (len - (nCol - 1) * step) / 2;
        const front = nx === toT[0] && nz === toT[1];
        const pos = (t, y, out) => [nx ? nx * (half + out) : -len / 2 + t, y, nz ? nz * (half + out) : -len / 2 + t];
        const place = (key, t, y, out, sx, sy, sz) => {
          const [x, yy, z] = pos(t, y, out);
          dummy.position.set(nx ? x : x, yy, z);
          dummy.rotation.set(0, rot, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          put(key, grp.matrix.clone().multiply(dummy.matrix));
        };
        for (let i = 0; i < nCol; i++) {
          const t = off + i * step;
          // prizemlje
          if (front) {
            if (i % 3 === 1) {
              place('door', t, 1.15, 0.05, 1.4, 2.3, 0.1);
              place('canopy', t, 2.55, 0.6, 1.9, 0.08, 1.2);
            } else {
              place('shop', t, 1.55, 0.06, step - 0.5, 2.5, 0.05);
              place('spill', t, 0.02, 2.2, step + 1.5, 1, 4.2);
              place('frame', t, 1.55, 0.03, step - 0.35, 2.65, 0.08);
              if (r() < 0.5) place('awning', t, 3.15, 0.55, step - 0.3, 0.06, 1.1);
            }
          } else if (r() < 0.6) {
            place('frame', t, 1.8, 0.03, winW + 0.12, winH * 0.8 + 0.12, 0.08);
            place(litKey(), t, 1.8, 0.06, winW, winH * 0.8, 0.04);
          }
          // katovi
          for (let f = 1; f < floors; f++) {
            const y = gh + (f - 1) * fh + 1.55;
            const fl = gh + (f - 1) * fh; // pod kata
            if (balc && nx === 0 && i % 2 === 0) {
              // balkon: balkonska vrata do poda, ploča, puna ograda s rukohvatom i bočne stranice
              const bw = step - 0.4;
              place('frame', t, fl + 1.2, 0.03, 1.14, 2.4, 0.08);
              place(litKey(), t, fl + 1.18, 0.06, 1.0, 2.25, 0.04);
              place('balcSlab', t, fl - 0.08, 0.7, bw, 0.16, 1.4);
              place('balcRail', t, fl + 0.55, 1.37, bw, 0.95, 0.06);
              place('hand', t, fl + 1.05, 1.37, bw + 0.04, 0.05, 0.09);
              for (const sd of [-1, 1]) place('balcRail', t + sd * (bw / 2 - 0.03), fl + 0.55, 0.7, 0.06, 0.95, 1.34);
              continue;
            }
            place('frame', t, y, 0.03, winW + 0.14, winH + 0.14, 0.08);
            place(litKey(), t, y, 0.06, winW, winH, 0.04);
            place('mullion', t, y, 0.085, 0.06, winH, 0.04);
            place('sill', t, y - winH / 2 - 0.07, 0.1, winW + 0.25, 0.05, 0.22);
            if (kind === 'classic') place('lintel', t, y + winH / 2 + 0.12, 0.05, winW + 0.3, 0.14, 0.08);
          }
        }
      }
      // krov
      if (kind === 'classic' && r() < 0.75) {
        // krov na dvije vode: sljeme uz dužu stranu, zabati u boji fasade, tanke strehe, oluci, krovni prozori i dimnjaci
        const rg = new THREE.Group();
        rg.position.y = H;
        const along = bw >= bd;
        if (!along) rg.rotation.y = Math.PI / 2;
        grp.add(rg);
        const L = along ? bw : bd, S = along ? bd : bw, half = S / 2;
        const pitch = (30 + r() * 10) * Math.PI / 180, ov = 0.4, eo = 0.3, th = 0.16;
        const rise = half * Math.tan(pitch);
        const tile = mat(r() < 0.65 ? 0xa4553c : 0x4f5357, { tex: 'roof', roughness: 0.9 });
        const fascia = mat(0xf1efea, { roughness: 0.7 });
        const sl = (half + ov) / Math.cos(pitch);
        const gut = mat(0x8a8d90, { metalness: 0.6, roughness: 0.4 });
        const sky = new THREE.MeshStandardMaterial({ color: 0x3a4a58, roughness: 0.08, metalness: 0.5 });
        for (const side of [-1, 1]) {
          const sg = new THREE.Group();
          sg.position.set(0, rise, 0);
          sg.rotation.x = side * pitch;
          rg.add(sg);
          // ploha krova: lokalni z ide niz krov (u smjeru side)
          const geo = new THREE.BoxGeometry(L + 2 * eo, th, sl);
          scaleBoxUV(geo, L + 2 * eo, th, sl);
          const pl = new THREE.Mesh(geo, tile);
          pl.position.set(0, th / 2, side * sl / 2);
          pl.castShadow = true;
          pl.receiveShadow = true;
          sg.add(pl);
          // čeona daska strehe i oluk
          const fb = new THREE.Mesh(new THREE.BoxGeometry(L + 2 * eo, 0.22, 0.04), fascia);
          fb.position.set(0, 0.02, side * sl);
          sg.add(fb);
          const gu = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, L + 2 * eo, 10, 1, true), gut);
          gu.rotation.z = Math.PI / 2;
          gu.position.set(0, -0.02, side * (sl + 0.07));
          sg.add(gu);
          // krovni prozori
          const nSky = Math.floor(L / 4.5);
          for (let k = 0; k < nSky; k++) {
            if (r() < 0.35) continue;
            const x = -L / 2 + (k + 0.5) * (L / nSky);
            const f = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 1.15), mat(0x5a5e62, { metalness: 0.4, roughness: 0.5 }));
            f.position.set(x, th + 0.02, side * sl * 0.45);
            sg.add(f);
            const g = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.02, 1.0), sky);
            g.position.set(x, th + 0.055, side * sl * 0.45);
            sg.add(g);
          }
        }
        // sljeme
        const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, L + 2 * eo, 8), tile);
        ridge.rotation.z = Math.PI / 2;
        ridge.position.y = rise + th * 0.9;
        rg.add(ridge);
        // zabati (trokuti zida) i vijenac pod strehom
        const shp = new THREE.Shape([new THREE.Vector2(-half, 0), new THREE.Vector2(half, 0), new THREE.Vector2(0, rise)]);
        const gGeo = new THREE.ExtrudeGeometry(shp, { depth: 0.2, bevelEnabled: false });
        for (const sx of [-1, 1]) {
          const gm = new THREE.Mesh(gGeo, wallM);
          gm.rotation.y = Math.PI / 2;
          gm.position.set(sx * (L / 2) - 0.1, 0, 0);
          gm.castShadow = true;
          rg.add(gm);
          // okrugli prozorčić tavana na zabatu
          const ow = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.06, 18), sky);
          ow.rotation.z = Math.PI / 2;
          ow.position.set(sx * (L / 2 + 0.11), rise * 0.42, 0);
          rg.add(ow);
          const orr = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.05, 6, 20), fascia);
          orr.rotation.y = Math.PI / 2;
          orr.position.set(sx * (L / 2 + 0.13), rise * 0.42, 0);
          rg.add(orr);
        }
        box(bw + 0.24, 0.3, bd + 0.24, 0, H - 0.15, 0, mat(lighter(col, 0.3), { roughness: 0.8 }));
        // dimnjaci kroz krovnu plohu
        const chim = mat(0x9a5a44, { tex: 'brick' });
        for (let k = 0; k < 2; k++) {
          const cx = (r() - 0.5) * L * 0.6, cz = (r() < 0.5 ? -1 : 1) * half * (0.25 + r() * 0.3);
          const top = rise * (1 - Math.abs(cz) / half) + 1.1;
          const ch = new THREE.Mesh(new THREE.BoxGeometry(0.6, top, 0.6), chim);
          ch.position.set(cx, top / 2, cz);
          ch.castShadow = true;
          rg.add(ch);
          const cap = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.08, 0.75), mat(0x6e6e6c));
          cap.position.set(cx, top + 0.04, cz);
          rg.add(cap);
        }
      } else {
        // ravni krov: atika, strojarnica dizala, klima-jedinice, antena
        const par = mat(kind === 'modern' ? acc : lighter(col, 0.1), { roughness: 0.8 });
        for (const [w, d, x, z] of [[bw, 0.25, 0, bd / 2 - 0.125], [bw, 0.25, 0, -bd / 2 + 0.125], [0.25, bd, bw / 2 - 0.125, 0], [0.25, bd, -bw / 2 + 0.125, 0]]) box(w, 0.9, d, x, H + 0.45, z, par);
        box(bw - 0.5, 0.05, bd - 0.5, 0, H + 0.03, 0, mat(0x6a6a68, { roughness: 1 }), false);
        box(3.2, 2.6, 3.2, (r() - 0.5) * bw * 0.4, H + 1.3, (r() - 0.5) * bd * 0.3, mat(lighter(col, 0.05), { tex: 'plaster' }));
        for (let k = 0; k < 4; k++) box(0.9, 0.7, 0.6, (r() - 0.5) * (bw - 3), H + 0.35, (r() - 0.5) * (bd - 3), mat(0xd6d8da, { roughness: 0.5 }));
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 3, 6), mat(0x777777, { metalness: 0.6, roughness: 0.4 }));
        ant.position.set(bw * 0.3, H + 1.5, -bd * 0.3);
        grp.add(ant);
        if (kind === 'tower') for (const [x, y, z] of [[bw * 0.3, H + 3.05, -bd * 0.3], [bw / 2 - 0.2, H + 0.95, bd / 2 - 0.2], [-bw / 2 + 0.2, H + 0.95, -bd / 2 + 0.2]]) {
          const v = new THREE.Vector3(x, y, z).applyMatrix4(grp.matrix);
          beacons.push(v);
        }
        // modernim zgradama obojeni okviri uz rub
        if (kind !== 'classic') for (const sx of [-1, 1]) box(0.5, H - gh, 0.5, sx * (bw / 2 - 0.2), gh + (H - gh) / 2, bd / 2 - 0.2, mat(acc, { roughness: 0.6 }));
      }
      grp.updateWorldMatrix(true, true);
      const bodyBox = new THREE.Box3().setFromObject(grp);
      // pločnik oko zgrade
      const pvg = new THREE.BoxGeometry(bw + 6, 0.06, bd + 6);
      scaleBoxUV(pvg, bw + 6, 0.06, bd + 6);
      const pv = new THREE.Mesh(pvg, mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
      pv.position.y = 0.0;
      pv.receiveShadow = true;
      grp.add(pv);
      bReg.push({ obj: grp, collide: true, box: bodyBox, ranges: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, [snap[k] || 0, v.length]])) });
    }
    // instancirani dijelovi
    const glassLit = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.08, metalness: 0.45, emissive: 0xffcf8f, emissiveIntensity: 0 });
    this.nightMats.push({ m: glassLit, e: 0.85 });
    const glassLit2 = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.08, metalness: 0.45, emissive: 0xdfe8ff, emissiveIntensity: 0 });
    this.nightMats.push({ m: glassLit2, e: 0.6 });
    const glassLit3 = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.08, metalness: 0.45, emissive: 0xffb878, emissiveIntensity: 0 });
    this.nightMats.push({ m: glassLit3, e: 0.35 });
    const shop = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.06, metalness: 0.5, emissive: 0xfff0d8, emissiveIntensity: 0 });
    this.nightMats.push({ m: shop, e: 1.4 });
    const spill = new THREE.MeshBasicMaterial({ map: glowPoolTex(), color: 0xffe2b8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: true });
    spill.visible = false;
    this.nightMats.push({ m: spill, e: 0, op: 0.4 });
    if (beacons.length) {
      const bm = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff2010, emissiveIntensity: 0 });
      this.nightMats.push({ m: bm, e: 3 });
      const bg = new THREE.SphereGeometry(0.12, 10, 8);
      for (const v of beacons) { const o = new THREE.Mesh(bg, bm); o.position.copy(v); G.add(o); }
    }
    const M = {
      frame: mat(0xf2f0ec, { roughness: 0.5 }),
      mullion: mat(0xf2f0ec, { roughness: 0.5 }),
      sill: mat(0xd8d4cc, { roughness: 0.7 }),
      lintel: mat(0xefe9de, { roughness: 0.8 }),
      glassDark: new THREE.MeshStandardMaterial({ color: 0x3d5160, roughness: 0.06, metalness: 0.55 }),
      glassLit,
      glassLit2,
      glassLit3,
      shop,
      spill,
      door: mat(0x3a3f44, { roughness: 0.3, metalness: 0.4 }),
      canopy: mat(0x555a5e, { metalness: 0.4, roughness: 0.4 }),
      awning: mat(0xa83a32, { roughness: 0.9 }),
      balcSlab: mat(0xd0ccc4, { tex: 'concrete', roughness: 0.9 }),
      balcRail: mat(0xe9e6df, { tex: 'plaster', roughness: 0.85 }),
      hand: mat(0x4a4f54, { metalness: 0.5, roughness: 0.4 }),
    };
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    for (const [k, list] of Object.entries(parts)) {
      const im = new THREE.InstancedMesh(k === 'spill' ? flat : unit, M[k], list.length);
      list.forEach((m4, i) => im.setMatrixAt(i, m4));
      im.castShadow = !/^(glass|shop|spill)/.test(k);
      if (k === 'spill') { im.castShadow = im.receiveShadow = false; im.renderOrder = 2; im.userData.noAO = true; }
      im.receiveShadow = true;
      im.frustumCulled = false;
      im.userData.cityPart = k;
      for (const B of bReg) if (B.ranges[k] && B.ranges[k][1] > B.ranges[k][0]) (B.inst ||= []).push([im, B.ranges[k][0], B.ranges[k][1]]);
      if (k === 'awning') {
        const cc = new THREE.Color();
        const pal = [0xa83a32, 0x2f5a8a, 0x3f6b3a, 0xd9b25a, 0x5a5a5a];
        list.forEach((_, i) => im.setColorAt(i, cc.set(pal[i % pal.length])));
        im.material = mat(0xffffff, { roughness: 0.9 });
      }
      G.add(im);
    }
    if (this.occl) this.occl.push(...bReg);
  }

  /// Stambena zgrada oko stana: katovi ispod (s ulazom i izlozima u prizemlju), susjedni stanovi uz bokove i straga
  /// na istom katu, katovi iznad s ravnim krovom. Pročelja imaju prozore, klupčice i balkone (instancirano).
  /// Stan je na ±0, tlo je H0 niže. Katovi iznad skrivaju se u presjeku (kao krov).
  _aptBuilding(site, toW, ang, A, H0, ff) {
    const { ha0, ha1, hB, hF, fa0, fa1, fo0, rs } = A;
    const wallH = this.plan?.wallHeight || 2.6;
    const B = new THREE.Group();
    this.world.add(B);
    const up = new THREE.Group();
    this.world.add(up);
    this.aptUpper = up;
    const wallM = this._facade ? facadeMat(this._facade.hi, this._facade.hiColor) : mat(0xe6e0d4, { tex: 'plaster', roughness: 0.95 });
    const baseM = mat(0x8d8a84, { tex: 'stone', roughness: 0.9 });
    const slabM = mat(0xd9d5cc, { roughness: 0.85 });
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
    const blk = (A0, A1, O0, O1, y0, y1, m, parent = B) => {
      if (A1 - A0 < 0.05 || O1 - O0 < 0.05 || y1 - y0 < 0.02) return;
      const w = A1 - A0, d = O1 - O0, h = y1 - y0;
      const geo = new THREE.BoxGeometry(w, h, d);
      scaleBoxUV(geo, w, h, d);
      const o = new THREE.Mesh(geo, m);
      const c = toW((A0 + A1) / 2, (O0 + O1) / 2);
      o.position.set(c.x, (y0 + y1) / 2, c.z);
      o.quaternion.copy(q);
      o.castShadow = o.receiveShadow = true;
      parent.add(o);
    };
    const nAbove = Math.max(1, 2 + Math.floor(rs() * 3));
    const topY = wallH + 0.3 + nAbove * ff - 0.3;
    // masa zgrade
    blk(fa0, fa1, fo0, hF, -H0, -0.04, wallM);
    blk(fa0 - 0.05, fa1 + 0.05, fo0 - 0.05, hF + 0.05, -H0, -H0 + 0.6, baseM);
    blk(fa0, ha0, fo0, hF, -0.04, wallH + 0.3, wallM);
    blk(ha1, fa1, fo0, hF, -0.04, wallH + 0.3, wallM);
    blk(ha0, ha1, fo0, hB, -0.04, wallH + 0.3, wallM);
    blk(fa0, fa1, fo0, hF, wallH + 0.3, topY, wallM, up);
    // ravni krov s atikom, strojarnica dizala
    const par = mat(0xcfcac0, { roughness: 0.8 });
    blk(fa0, fa1, fo0, hF, topY, topY + 0.05, mat(0x6a6a68, { roughness: 1 }), up);
    blk(fa0 - 0.1, fa1 + 0.1, hF - 0.25, hF + 0.1, topY, topY + 0.9, par, up);
    blk(fa0 - 0.1, fa1 + 0.1, fo0 - 0.1, fo0 + 0.25, topY, topY + 0.9, par, up);
    blk(fa0 - 0.1, fa0 + 0.25, fo0, hF, topY, topY + 0.9, par, up);
    blk(fa1 - 0.25, fa1 + 0.1, fo0, hF, topY, topY + 0.9, par, up);
    const mid = (fa0 + fa1) / 2;
    blk(mid - 1.8, mid + 1.8, fo0 + 1.5, fo0 + 5, topY, topY + 2.6, wallM, up);
    // pojas međukatne ploče oko stana
    blk(fa0 - 0.06, fa1 + 0.06, fo0 - 0.06, hF + 0.06, -0.3, -0.04, slabM);
    // prozori, klupčice i balkoni
    const parts = {};
    const dummy = new THREE.Object3D();
    const put = (key, a, o, y, rot, sx, sy, sz, upper) => {
      const c = toW(a, o);
      dummy.position.set(c.x, y, c.z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      const k = key + (upper ? '_u' : '');
      (parts[k] || (parts[k] = [])).push(dummy.matrix.clone());
    };
    const lit = () => { const x = rs(); return x < 0.2 ? 'glassLit' : x < 0.28 ? 'glassLit2' : 'glassDark'; };
    // lice: [smjer normale u (a,o), raspon uzduž, položaj lica]
    const faces = [
      { n: [0, 1], from: fa0, to: fa1, at: hF, front: true },
      { n: [0, -1], from: fa0, to: fa1, at: fo0 },
      { n: [-1, 0], from: fo0, to: hF, at: fa0 },
      { n: [1, 0], from: fo0, to: hF, at: fa1 },
    ];
    const nFloorsBelow = Math.max(0, Math.round((H0 - 0.6) / ff));
    for (const F of faces) {
      const wv = toW(F.n[0], F.n[1]);
      const rot = Math.atan2(wv.x, wv.z);
      const step = 2.9;
      const len = F.to - F.from;
      const nCol = Math.max(1, Math.floor((len - 1.2) / step));
      const off = (len - (nCol - 1) * step) / 2;
      const pos = (t, out) => (F.n[0] === 0 ? [F.from + t, F.at + F.n[1] * out] : [F.at + F.n[0] * out, F.from + t]);
      for (let i = 0; i < nCol; i++) {
        const t = off + i * step;
        const [ta] = F.n[0] === 0 ? [F.from + t] : [null];
        // na katu stana nema prozora susjeda preko samog stana
        const overApt = F.n[0] === 0 && ta > ha0 - 0.6 && ta < ha1 + 0.6;
        const levels = [];
        for (let k = 0; k < nFloorsBelow; k++) levels.push({ y: -H0 + 0.6 + k * ff, upper: false, ground: k === 0 });
        if (!(overApt && (F.front || hB - fo0 < 0.3))) levels.push({ y: 0, upper: false, same: true });
        for (let k = 0; k < nAbove; k++) levels.push({ y: wallH + 0.3 + k * ff, upper: true });
        for (const L of levels) {
          if (L.ground && F.front) {
            // prizemlje prema ulici: ulaz u sredini, ostalo izlozi
            const [a, o] = pos(t, 0.05);
            if (Math.abs(F.from + t - mid) < step * 0.6) {
              put('door', a, o, L.y + 1.2, rot, 1.8, 2.4, 0.08);
              const [ca, co] = pos(t, 0.8);
              put('canopy', ca, co, L.y + 2.6, rot, 2.6, 0.1, 1.5);
            } else {
              put('shop', a, o, L.y + 1.4, rot, step - 0.5, 2.3, 0.05);
              put('frame', ...pos(t, 0.02), L.y + 1.4, rot, step - 0.36, 2.44, 0.06);
            }
            continue;
          }
          const y = L.y + 1.45;
          if (F.front && !L.ground && i % 2 === 1 && !(L.same && overApt)) {
            // balkon s balkonskim vratima, punom ogradom, rukohvatom i bočnim stranicama
            const bw = step - 0.3;
            put('frame', ...pos(t, 0.02), L.y + 1.2, rot, 1.14, 2.4, 0.07, L.upper);
            put(lit(), ...pos(t, 0.05), L.y + 1.18, rot, 1.0, 2.25, 0.04, L.upper);
            put('balc', ...pos(t, 0.7), L.y - 0.1, rot, bw, 0.16, 1.4, L.upper);
            put('rail', ...pos(t, 1.37), L.y + 0.5, rot, bw, 0.95, 0.06, L.upper);
            put('hand', ...pos(t, 1.37), L.y + 1.0, rot, bw + 0.04, 0.05, 0.09, L.upper);
            for (const sd of [-1, 1]) put('rail', ...pos(t + sd * (bw / 2 - 0.03), 0.7), L.y + 0.5, rot, 0.06, 0.95, 1.34, L.upper);
            continue;
          }
          put('frame', ...pos(t, 0.02), y, rot, 1.44, 1.59, 0.07, L.upper);
          put(lit(), ...pos(t, 0.05), y, rot, 1.3, 1.45, 0.04, L.upper);
          put('sill', ...pos(t, 0.1), y - 0.8, rot, 1.55, 0.05, 0.22, L.upper);
        }
      }
    }
    const glassLit = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.08, metalness: 0.45, emissive: 0xffcf8f, emissiveIntensity: 0 });
    const glassLit2 = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.08, metalness: 0.45, emissive: 0xdfe8ff, emissiveIntensity: 0 });
    const shop = new THREE.MeshStandardMaterial({ color: 0x55697a, roughness: 0.06, metalness: 0.5, emissive: 0xfff0d8, emissiveIntensity: 0 });
    this.nightMats.push({ m: glassLit, e: 0.85 }, { m: glassLit2, e: 0.6 }, { m: shop, e: 1.4 });
    const M = {
      frame: mat(0xf2f0ec, { roughness: 0.5 }),
      sill: mat(0xd8d4cc, { roughness: 0.7 }),
      glassDark: new THREE.MeshStandardMaterial({ color: 0x3d5160, roughness: 0.06, metalness: 0.55 }),
      glassLit,
      glassLit2,
      shop,
      door: mat(0x3a3f44, { roughness: 0.3, metalness: 0.4 }),
      canopy: mat(0x555a5e, { metalness: 0.4, roughness: 0.4 }),
      balc: mat(0xd0ccc4, { tex: 'concrete', roughness: 0.9 }),
      rail: mat(0xe9e6df, { tex: 'plaster', roughness: 0.85 }),
      hand: mat(0x4a4f54, { metalness: 0.5, roughness: 0.4 }),
    };
    const unit = new THREE.BoxGeometry(1, 1, 1);
    for (const [k, list] of Object.entries(parts)) {
      const upper = k.endsWith('_u');
      const im = new THREE.InstancedMesh(unit, M[upper ? k.slice(0, -2) : k], list.length);
      list.forEach((m4, i) => im.setMatrixAt(i, m4));
      im.castShadow = !/^(glass|shop)/.test(k);
      im.receiveShadow = true;
      im.frustumCulled = false;
      (upper ? up : B).add(im);
    }
  }

  /// Zaklanjanje u pogledu izvana: sve što stoji između kamere i kuće (susjedne zgrade, drveće, visoki objekti
  /// u dvorištu) privremeno nestane, a kamera ne može ući u susjednu zgradu – zaustavi se ispred nje.
  _occlusion() {
    const list = this.occl || [];
    const orbit = this.mode === 'orbit';
    const cam = this.camera.position, tgt = this.orbit.target;
    // visoki objekti u dvorištu (biljke, pergole, suncobrani…) – kutije se računaju svaki put (mogu se pomicati)
    const hb = this._bounds(true);
    const items = [];
    if (orbit) for (const g of this.itemGroups.values()) {
      if (!g.visible && !g.userData._occHidden) continue;
      const p = g.position;
      if (p.x > hb.min.x - 0.3 && p.x < hb.max.x + 0.3 && p.z > hb.min.z - 0.3 && p.z < hb.max.z + 0.3) continue;
      if (!g.parent) continue;
      const b = (g.userData._occBox ||= new THREE.Box3());
      if (!g.userData._occStatic || this._occFrame % 30 === 0) {
        const vis = g.visible;
        g.visible = true;
        b.setFromObject(g);
        g.visible = vis;
      }
      if (b.max.y - b.min.y < 1.3) continue;
      items.push({ kind: 'item', obj: g, box: b });
    }
    this._occFrame = (this._occFrame || 0) + 1;
    const all = list.concat(items);
    this._fadeWalls(orbit);
    if (!orbit) {
      for (const E of all) this._occSet(E, false);
      return;
    }
    // sudar kamere sa zgradama
    const tmp = new THREE.Vector3(), ray = this._occRay || (this._occRay = new THREE.Ray());
    for (const E of list) {
      if (!E.collide) continue;
      const b = E.big || (E.big = E.box.clone().expandByScalar(0.4));
      if (!b.containsPoint(cam) || b.containsPoint(tgt)) continue;
      const dir = tmp.copy(cam).sub(tgt);
      const len = dir.length();
      ray.set(tgt, dir.normalize());
      const hit = ray.intersectBox(b, new THREE.Vector3());
      if (hit) {
        const d = Math.max(0.5, hit.distanceTo(tgt) - 0.3);
        cam.copy(tgt).addScaledVector(ray.direction, Math.min(d, len));
      }
    }
    // zrake od kamere prema kući (središte i uglovi na dvije visine)
    const top = Math.max(hb.max.y, 2.6) + 0.5;
    const pts = [tgt.clone()];
    for (const x of [hb.min.x, hb.max.x]) for (const z of [hb.min.z, hb.max.z]) for (const y of [0.4, top]) pts.push(new THREE.Vector3(x, y, z));
    const segs = pts.map((P) => {
      const d = P.clone().sub(cam);
      const L = d.length();
      return { r: new THREE.Ray(cam.clone(), d.normalize()), L };
    });
    const hit = new THREE.Vector3();
    for (const E of all) {
      const b = E.box;
      let hide = false;
      if (!b.containsPoint(tgt)) {
        if (b.containsPoint(cam)) hide = true;
        else for (const S of segs) {
          if (S.r.intersectBox(b, hit) && hit.distanceTo(cam) < S.L - 0.4) { hide = true; break; }
        }
      }
      this._occSet(E, hide);
    }
  }

  /// Zid kojem se kamera približi (izvana) postane proziran, da se vidi kroz njega.
  _fadeWalls(orbit) {
    const cam = this.camera.position, tgt = this.orbit.target;
    const fadeCache = this._fadeCache || (this._fadeCache = new Map());
    const fadeOf = (m) => {
      if (!fadeCache.has(m)) {
        const f = m.clone();
        f.transparent = true;
        f.opacity = 0.16;
        f.depthWrite = false;
        fadeCache.set(m, f);
      }
      return fadeCache.get(m);
    };
    const box = this._fadeBox || (this._fadeBox = new THREE.Box3());
    const ray = new THREE.Ray(cam.clone(), tgt.clone().sub(cam).normalize());
    const dT = cam.distanceTo(tgt);
    const hit = new THREE.Vector3();
    for (const g of this.wallGroups.values()) {
      let fade = false;
      if (orbit && g.visible) {
        box.setFromObject(g);
        const d = box.distanceToPoint(cam);
        fade = d < 2.2 && !!ray.intersectBox(box, hit) && hit.distanceTo(cam) < dT;
      }
      if (!!g.userData._faded === fade) continue;
      g.userData._faded = fade;
      g.traverse((o) => {
        if (!o.isMesh) return;
        if (fade) {
          if (o.userData._origMat) return;
          o.userData._origMat = o.material;
          o.material = Array.isArray(o.material) ? o.material.map(fadeOf) : fadeOf(o.material);
          o.userData._origCast = o.castShadow;
        } else if (o.userData._origMat) {
          o.material = o.userData._origMat;
          delete o.userData._origMat;
        }
      });
    }
  }

  _occSet(E, hide) {
    if (!!E.hidden === hide) return;
    E.hidden = hide;
    if (E.kind === 'item') {
      E.obj.visible = !hide;
      E.obj.userData._occHidden = hide;
      return;
    }
    if (E.obj) E.obj.visible = !hide;
    for (const [im, i0, i1, orig] of E.inst || []) {
      const a = im.instanceMatrix.array;
      if (hide) a.fill(0, i0 * 16, i1 * 16);
      else a.set(orig, i0 * 16);
      im.instanceMatrix.needsUpdate = true;
    }
  }

  /// Kutije zaklanjanja za zgrade i drveće okoline (u svjetskim koordinatama, nakon izgradnje okoline).
  _collectOccluders(G) {
    G.updateMatrixWorld(true);
    for (const E of this.occl || []) {
      if (E.obj && !E.box) E.box = new THREE.Box3().setFromObject(E.obj);
      if (E.local) E.box = E.local.clone().translate(G.position);
      for (const I of E.inst || []) if (!I[3]) I[3] = I[0].instanceMatrix.array.slice(I[1] * 16, I[2] * 16);
    }
    // sunce na parceli se preračuna nakon izmjene projekta
    if (this._gsDoy) {
      clearTimeout(this._gsRe);
      this._gsRe = setTimeout(() => this.groundSun(this._gsDoy), 400);
    }
  }

  /// Osunčanost s zaklanjanjem: za svaki prozor (svjetske koordinate, vanjska normala) i korak od 10 min
  /// provjerava ulazi li sunce – unutar ±80° od smjera prozora i bez prepreke (strehe krova, susjedne zgrade,
  /// drveće, visoki objekti). Vraća { sobaId: [sati, [[od, do], …]] }.
  sunStudy(json) {
    const o = typeof json === 'string' ? JSON.parse(json) : json;
    const L = this.sunLoc || {};
    const lat = L.lat != null ? L.lat : 45.81, lon = L.lon != null ? L.lon : 15.98;
    const north = THREE.MathUtils.degToRad(L.north || 0);
    const boxes = [];
    for (const E of this.occl || []) if (E.box) boxes.push(E.box);
    for (const g of this.itemGroups.values()) {
      if (!g.parent) continue;
      const b = new THREE.Box3().setFromObject(g);
      if (b.max.y - b.min.y > 1.6 && !b.isEmpty()) boxes.push(b);
    }
    const roofs = this.roofs.filter((r) => r.parent);
    const rc = new THREE.Raycaster();
    const out = {};
    const steps = [];
    for (let m = 0; m < 24 * 60; m += 10) {
      const h = m / 60;
      const P = solarPosition(lat, lon, o.doy, h);
      if (P.elevation <= 4) continue;
      const el = THREE.MathUtils.degToRad(P.elevation), th = north + THREE.MathUtils.degToRad(P.azimuth);
      steps.push([h, new THREE.Vector3(Math.cos(el) * Math.sin(th), Math.sin(el), -Math.cos(el) * Math.cos(th))]);
    }
    const tmp = new THREE.Vector3(), hit = new THREE.Vector3(), ray = new THREE.Ray();
    const byRoom = new Map();
    for (const w of o.windows || []) {
      if (!byRoom.has(w.room)) byRoom.set(w.room, []);
      byRoom.get(w.room).push(w);
    }
    for (const [room, wins] of byRoom) {
      let count = 0, start = null, last = 0;
      const ranges = [];
      for (const [h, d] of steps) {
        let lit = false;
        for (const w of wins) {
          const hl = Math.hypot(d.x, d.z) || 1;
          if ((d.x * w.nx + d.z * w.nz) / hl < 0.17) continue;
          // dvije točke na prozoru (dolje i gore): dovoljno je da sunce dopre do jedne
          for (const y of [w.y0 + 0.25, w.y1 - 0.15]) {
            tmp.set(w.x + w.nx * 0.35, y, w.z + w.nz * 0.35);
            ray.set(tmp, d);
            let blocked = boxes.some((b) => !b.containsPoint(tmp) && ray.intersectBox(b, hit) && hit.distanceTo(tmp) < 400);
            if (!blocked && roofs.length) {
              rc.set(tmp, d);
              rc.far = 60;
              blocked = rc.intersectObjects(roofs, true).length > 0;
            }
            if (!blocked) { lit = true; break; }
          }
          if (lit) break;
        }
        if (lit) {
          count++;
          if (start == null) start = h;
          last = h;
        } else if (start != null) {
          ranges.push([start, last + 1 / 6]);
          start = null;
        }
      }
      if (start != null) ranges.push([start, last + 1 / 6]);
      out[room] = [count / 6, ranges];
    }
    return JSON.stringify(out);
  }

  /// Sunce na parceli: tlo se oboji prema satima izravnog sunca za zadani dan (0 = isključi).
  /// Računa se postupno (red po red), uz sjene kuće (zidovi, krov), susjednih zgrada, drveća i visokih objekata.
  groundSun(doy) {
    if (this._gsTimer) { cancelAnimationFrame(this._gsTimer); this._gsTimer = null; }
    if (this._gsMesh) { this._gsMesh.parent?.remove(this._gsMesh); this._gsMesh.geometry.dispose(); this._gsMesh.material.map?.dispose(); this._gsMesh.material.dispose(); this._gsMesh = null; }
    this._gsDoy = doy || 0;
    if (!doy) return;
    const site = (this.plan && this.plan.site) || {};
    if (site.env === 'apartment') return;
    const hb = this._bounds(true);
    let x0, z0, x1, z1;
    if (site.rect) [x0, z0, x1, z1] = site.rect;
    else { x0 = hb.min.x - 8; z0 = hb.min.z - 8; x1 = hb.max.x + 8; z1 = hb.max.z + 8; }
    const cell = 0.6;
    const nx = Math.max(2, Math.round((x1 - x0) / cell)), nz = Math.max(2, Math.round((z1 - z0) / cell));
    const L = this.sunLoc || {};
    const lat = L.lat != null ? L.lat : 45.81, lon = L.lon != null ? L.lon : 15.98;
    const north = THREE.MathUtils.degToRad(L.north || 0);
    const dirs = [];
    let dayLen = 0;
    for (let m = 0; m < 24 * 60; m += 20) {
      const P = solarPosition(lat, lon, doy, m / 60);
      if (P.elevation <= 0) continue;
      dayLen += 1 / 3;
      if (P.elevation <= 3) continue;
      const el = THREE.MathUtils.degToRad(P.elevation), th = north + THREE.MathUtils.degToRad(P.azimuth);
      dirs.push(new THREE.Vector3(Math.cos(el) * Math.sin(th), Math.sin(el), -Math.cos(el) * Math.cos(th)));
    }
    // prepreke: zidovi kuće (svaki zid svoja kutija), susjedi, drveće, visoki objekti; krov preko zrake
    const boxes = [];
    for (const g of this.wallGroups.values()) if (g.parent) boxes.push(new THREE.Box3().setFromObject(g));
    for (const E of this.occl || []) if (E.box) boxes.push(E.box);
    for (const g of this.itemGroups.values()) {
      if (!g.parent) continue;
      const b = new THREE.Box3().setFromObject(g);
      if (!b.isEmpty() && b.max.y - b.min.y > 0.9 && b.max.y > 0.9) boxes.push(b);
    }
    const near = new THREE.Box3(new THREE.Vector3(x0 - 45, -5, z0 - 45), new THREE.Vector3(x1 + 45, 60, z1 + 45));
    for (let i = boxes.length - 1; i >= 0; i--) if (!boxes[i].intersectsBox(near)) boxes.splice(i, 1);
    const roofs = this.roofs.filter((r) => r.parent);
    const roofBox = new THREE.Box3();
    for (const r of roofs) roofBox.union(new THREE.Box3().setFromObject(r));
    const rc = new THREE.Raycaster();
    rc.far = 80;
    const cv = document.createElement('canvas');
    cv.width = nx; cv.height = nz;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(nx, nz);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.72, depthWrite: false, fog: false }));
    m.position.set((x0 + x1) / 2, 0.04, (z0 + z1) / 2);
    m.renderOrder = 3;
    m.userData.noAO = true;
    this.world.add(m);
    this._gsMesh = m;
    const stops = [[0, [70, 98, 150]], [0.25, [110, 160, 190]], [0.5, [200, 210, 140]], [0.75, [242, 196, 80]], [1, [246, 150, 40]]];
    const color = (f) => {
      for (let i = 1; i < stops.length; i++) if (f <= stops[i][0]) {
        const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (f - a) / (b - a);
        return ca.map((v, k) => v + (cb[k] - v) * t);
      }
      return stops[stops.length - 1][1];
    };
    const tmp = new THREE.Vector3(), hit = new THREE.Vector3(), ray = new THREE.Ray();
    const maxH = dirs.length / 3 || 1;
    let row = 0;
    const step = () => {
      const t0 = performance.now();
      while (row < nz && performance.now() - t0 < 24) {
        const z = z0 + (row + 0.5) * (z1 - z0) / nz;
        for (let i = 0; i < nx; i++) {
          const x = x0 + (i + 0.5) * (x1 - x0) / nx;
          tmp.set(x, 0.15, z);
          let k = (row * nx + i) * 4;
          if (x > hb.min.x && x < hb.max.x && z > hb.min.z && z < hb.max.z && boxes.some((b) => b.containsPoint(tmp))) {
            img.data[k + 3] = 0;
            continue;
          }
          let lit = 0;
          for (const d of dirs) {
            ray.set(tmp, d);
            let bl = false;
            for (const b of boxes) if (ray.intersectBox(b, hit) && !b.containsPoint(tmp)) { bl = true; break; }
            if (!bl && roofs.length && ray.intersectsBox(roofBox)) { rc.set(tmp, d); bl = rc.intersectObjects(roofs, true).length > 0; }
            if (!bl) lit++;
          }
          const c = color(lit / (dirs.length || 1));
          img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
        }
        row++;
      }
      ctx.putImageData(img, 0, 0);
      tex.needsUpdate = true;
      this._gsTimer = row < nz ? requestAnimationFrame(step) : null;
      if (row >= nz) this.emit('groundSun', { maxHours: maxH, dayLength: dayLen });
    };
    step();
  }

  _buildSite(site, seedKey, groundItems) {
    for (const E of this.occl || []) this._occSet(E, false);
    this.occl = [];
    this.siteGroup = null;
    this.aptUpper = null;
    this._aptH0 = 0;
    this.padGroup = null;
    if (!site || !site.slope) this._terrain(site || {}, null);
    this.nightMats = [];
    if (!site || !site.rect) {
      this.ground.material = mat(0xa9bb92, { tex: 'grass', roughness: 1 });
      return;
    }
    const G = new THREE.Group();
    this.world.add(G);
    this.siteGroup = G;
    const [x0, y0, x1, y1] = site.rect;
    const N = { S: [0, 1], N: [0, -1], E: [1, 0], W: [-1, 0] }[site.street] || [0, 1];
    const T = [-N[1], N[0]]; // smjer uz ulicu
    const toW = (a, o) => ({ x: T[0] * a + N[0] * o, z: T[1] * a + N[1] * o });
    const toA = (x, z) => ({ a: T[0] * x + T[1] * z, o: N[0] * x + N[1] * z });
    const corners = [toA(x0, y0), toA(x1, y0), toA(x1, y1), toA(x0, y1)];
    let a0 = Math.min(...corners.map((c) => c.a)), a1 = Math.max(...corners.map((c) => c.a));
    let oB = Math.min(...corners.map((c) => c.o)), e = Math.max(...corners.map((c) => c.o));
    const hb = site.house;
    const hc = [toA(hb[0], hb[1]), toA(hb[2], hb[1]), toA(hb[2], hb[3]), toA(hb[0], hb[3])];
    // stan u zgradi: okolina je uvijek grad, a „parcela” je tlocrt stambene zgrade oko stana
    const apt = site.env === 'apartment';
    let aptInfo = null;
    if (apt) {
      const ha0 = Math.min(...hc.map((c) => c.a)), ha1 = Math.max(...hc.map((c) => c.a));
      const hB = Math.min(...hc.map((c) => c.o)), hF = Math.max(...hc.map((c) => c.o));
      const rs = rnd(Array.from(String(seedKey || 'p')).reduce((h, ch) => (h * 37 + ch.charCodeAt(0)) >>> 0, 11));
      const fa0 = ha0 - 9 - rs() * 5, fa1 = ha1 + 9 + rs() * 5, fo0 = Math.min(hB, hF - 12.5);
      aptInfo = { ha0, ha1, hB, hF, fa0, fa1, fo0, rs };
      a0 = fa0 - 3; a1 = fa1 + 3; oB = fo0 - 5; e = hF + 4;
    }
    const hFront = Math.max(...hc.map((c) => c.o));
    const hMid = (Math.min(...hc.map((c) => c.a)) + Math.max(...hc.map((c) => c.a))) / 2;
    const door = site.door ? toA(site.door[0], site.door[1]) : null;
    const gateA = clamp(door ? door.a : hMid, a0 + 2.5, a1 - 2.5);
    const r = rnd(Array.from(String(seedKey || 'p')).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7));
    const ang = Math.atan2(T[1], T[0]);

    // pravokutnik u (a, o) na visini y
    const slab = (A0, A1, O0, O1, y, h, m, cast = false) => {
      const w = A1 - A0, d = O1 - O0;
      if (w <= 0 || d <= 0) return null;
      const geo = new THREE.BoxGeometry(w, h, d);
      scaleBoxUV(geo, w, h, d);
      // UV gornje plohe u metrima svijeta (teksture se ne rastežu)
      const msh = new THREE.Mesh(geo, m);
      const c = toW((A0 + A1) / 2, (O0 + O1) / 2);
      msh.position.set(c.x, y + h / 2, c.z);
      msh.rotation.y = -ang;
      msh.receiveShadow = true;
      msh.castShadow = cast;
      G.add(msh);
      return msh;
    };
    const env = apt ? 'city' : site.env || 'suburb';
    const meadow = env === 'city' ? 0x9aa58a : 0xb4b090;
    this.ground.material = env === 'city' ? mat(0xb3afa6, { tex: 'paving', roughness: 0.95 }) : detailGround(mat(env === 'none' ? 0xa9bb92 : meadow, { tex: 'grass', roughness: 1 }), 1);
    if (env === 'city') {
      // zeleni pojas oko parcele i parkiralište uz bočnu stranu
      slab(a0 - 4, a1 + 4, oB - 4, e, -0.014, 0.008, detailGround(mat(0x7f9a58, { tex: 'lawn', roughness: 1 }), 0.55), false);
      const asph = mat(0x5d6063, { tex: 'asphalt', roughness: 0.95 });
      slab(a1 + 5, a1 + 15, oB, e, -0.01, 0.015, asph, false);
      for (let o = oB + 0.5; o < e - 2.5; o += 2.6) slab(a1 + 5.2, a1 + 10, o, o + 0.1, 0.006, 0.002, mat(0xf0f0ee, { roughness: 0.6 }), false);
    }

    if (apt) {
      const ff = (this.plan?.wallHeight || 2.6) + 0.3;
      const H0 = site.floor > 0 ? 0.6 + site.floor * ff : 0.6;
      G.position.y = -H0;
      this._aptH0 = H0;
      this._aptBuilding(site, toW, ang, aptInfo, H0, ff);
      // pločnik ispred ulaza u zgradu
      slab(a0, a1, aptInfo.hF, e, -0.01, 0.12, mat(0xc9c5bc, { tex: 'paving', roughness: 0.9 }));
    }
    // travnjak parcele
    if (!apt) slab(a0, a1, oB, e, -0.012, 0.01, detailGround(mat(0x84a35c, { tex: 'lawn', roughness: 1 }), 0.55));
    // pločnik, rubnjak, cesta, pločnik preko
    const L = 400;
    const walk = mat(0xc9c5bc, { tex: 'paving', roughness: 0.9 });
    const road = mat(0x55585b, { tex: 'asphalt', roughness: 0.95 });
    if (env === 'countryside') {
      // seoska cesta: asfalt bez rubnjaka, uz rub bijela crta, bankine od tucanika i travnati jarak
      const shoulder = mat(0xa39a88, { tex: 'concrete', roughness: 1 });
      slab(-L, L, e + 1.2, e + 2.15, -0.012, 0.018, shoulder, false);
      slab(-L, L, e + 2.15, e + 9.15, -0.01, 0.025, road);
      const line = mat(0xf2f2f0, { roughness: 0.6 });
      slab(-L, L, e + 2.35, e + 2.47, 0.016, 0.002, line, false);
      slab(-L, L, e + 8.83, e + 8.95, 0.016, 0.002, line, false);
      for (let a = -L; a < L; a += 9) slab(a, a + 3, e + 5.6, e + 5.72, 0.016, 0.002, line, false);
      slab(-L, L, e + 9.15, e + 10.1, -0.012, 0.018, shoulder, false);
    } else {
      slab(-L, L, e, e + 2, -0.01, 0.12, walk);
      slab(-L, L, e + 2, e + 2.15, -0.01, 0.14, mat(0xb9b6ae, { roughness: 0.9 }));
      slab(-L, L, e + 2.15, e + 9.15, -0.01, 0.02, road);
      for (let a = -L; a < L; a += 6) slab(a, a + 3, e + 5.6, e + 5.72, 0.012, 0.002, mat(0xf2f2f0, { roughness: 0.6 }));
      slab(-L, L, e + 9.15, e + 9.3, -0.01, 0.14, mat(0xb9b6ae, { roughness: 0.9 }));
      slab(-L, L, e + 9.3, e + 11.3, -0.01, 0.12, walk);
    }
    // prilaz od ulice do kuće (do ulaznih vrata, ako ih ima)
    if (site.driveway && !apt) {
      const dA = door ? door.a : gateA;
      const end = door ? door.o + 0.15 : hFront;
      if (end < e) {
        slab(gateA - 1.6, gateA + 1.6, Math.max(end, e - 6), e, -0.01, 0.025, mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
        if (door && Math.abs(dA - gateA) > 1.6) {
          // staza od prilaza do vrata
          const lo = Math.min(dA, gateA), hi = Math.max(dA, gateA);
          slab(lo - 0.6, hi + 0.6, end, end + 1.2, -0.01, 0.028, mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
        }
        if (end < e - 6) slab(dA - 0.6, dA + 0.6, end, e - 6 + 0.01, -0.01, 0.028, mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
        // upušteni rubnjak na ulazu
        if (env === 'countryside') slab(gateA - 1.6, gateA + 1.6, e, e + 2.15, -0.01, 0.03, mat(0xa39a88, { tex: 'concrete', roughness: 1 }));
        else slab(gateA - 1.6, gateA + 1.6, e, e + 2.15, -0.01, 0.125, mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
      }
    }

    // površine popločenog prilaza i staze (na njima nema trave)
    const paved = [];
    if (site.driveway && !apt) {
      const dA = door ? door.a : gateA;
      const end = door ? door.o + 0.15 : hFront;
      if (end < e) {
        paved.push([gateA - 1.6, gateA + 1.6, Math.max(end, e - 6), e]);
        if (door && Math.abs(dA - gateA) > 1.6) paved.push([Math.min(dA, gateA) - 0.6, Math.max(dA, gateA) + 0.6, end, end + 1.2]);
        if (end < e - 6) paved.push([dA - 0.6, dA + 0.6, end, e - 6]);
      }
    }
    if (!apt) {
      paved.push(...this._houseGarden(G, toW, toA, hc, door, slab, paved, groundItems, site, r));
      this._lawnDetail(G, toW, toA, a0, a1, oB, e, hb, paved, groundItems, Math.floor(r() * 1000), site.fence && site.fence !== 'none');
    }

    // ograda po rubu parcele (s ulazom na strani ulice)
    if (site.fence && site.fence !== 'none' && !apt) {
      const fh = clamp(site.fenceH || 1.2, 0.4, 2.2);
      const edges = [
        [[a0, e], [gateA - 2.2, e]],
        [[gateA + 2.2, e], [a1, e]],
        [[a1, e], [a1, oB]],
        [[a1, oB], [a0, oB]],
        [[a0, oB], [a0, e]],
      ];
      for (const [[pa, po], [qa, qo]] of edges) this._fence(G, toW(pa, po), toW(qa, qo), site.fence, fh);
      // stupovi ulaza
      for (const ga of [gateA - 2.2, gateA + 2.2]) {
        const c = toW(ga, e);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, fh + 0.2, 0.3), mat(0xd8d2c8, { tex: 'plaster', roughness: 0.95 }));
        post.position.set(c.x, (fh + 0.2) / 2, c.z);
        post.castShadow = true;
        G.add(post);
      }
    }

    // ulična rasvjeta
    const poleMat = mat(0x3a3d40, { metalness: 0.5, roughness: 0.5 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xf6f2e8, emissive: 0xffd9a0, emissiveIntensity: 0 });
    this.nightMats.push({ m: headMat, e: 2.2 });
    // krug svjetla ispod svjetiljke (noću)
    const poolMat = new THREE.MeshBasicMaterial({ map: glowPoolTex(), color: 0xffd29a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    poolMat.visible = false;
    this.nightMats.push({ m: poolMat, e: 0, op: 0.55 });
    const poolGeo = new THREE.PlaneGeometry(13, 13).rotateX(-Math.PI / 2);
    const lampStep = env === 'countryside' ? 48 : 24;
    for (let a = Math.floor(a0 / lampStep) * lampStep - 72; a < a1 + 72; a += lampStep) {
      const c = toW(a, e + 1.6);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 5, 8), poleMat);
      pole.position.set(c.x, 2.5, c.z);
      G.add(pole);
      const arm = toW(a, e + 2.4);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.22), headMat);
      head.position.set(arm.x, 4.95, arm.z);
      head.rotation.y = -ang;
      G.add(head);
      const pool = new THREE.Mesh(poolGeo, poolMat);
      pool.position.set(arm.x, 0.03, arm.z);
      pool.renderOrder = 2;
      pool.userData.noAO = true;
      G.add(pool);
    }

    if (env === 'none') return;
    // drveće (instancirano)
    const trees = [];
    const free = (a, o) => !(a > a0 - 1 && a < a1 + 1 && o > oB - 1 && o < e + 12);
    const lotW = 22;
    // susjedstvo: kuće lijevo i desno uz ulicu i preko ceste
    const houses = [];
    const fieldRects = [];
    if (env === 'suburb' || env === 'countryside') {
      const gap = env === 'suburb' ? 0 : 14;
      const depth = Math.max(18, e - oB);
      for (const dir of [-1, 1]) {
        let a = dir < 0 ? a0 - gap : a1 + gap;
        for (let k = 0; k < (env === 'suburb' ? 4 : 2); k++) {
          const w = lotW + r() * 6;
          const la0 = dir < 0 ? a - w : a, la1 = dir < 0 ? a : a + w;
          houses.push({ a0: la0, a1: la1, o0: e - (env === 'countryside' ? Math.max(depth, 52) : depth), o1: e, front: e, road: env === 'countryside' ? e + 2.15 : e });
          a = dir < 0 ? la0 - (env === 'suburb' ? 0 : 20 + r() * 30) : la1 + (env === 'suburb' ? 0 : 20 + r() * 30);
        }
      }
      if (env === 'suburb') {
        for (let a = a0 - 70 + r() * 6; a < a1 + 70; a += lotW + r() * 6) houses.push({ a0: a, a1: a + lotW, o0: e + 11.3, o1: e + 11.3 + depth, front: e + 11.3, across: true });
      } else {
        for (let i = 0; i < 3; i++) {
          const a = a0 - 75 + i * ((a1 - a0 + 150) / 3) + r() * 12;
          houses.push({ a0: a, a1: a + 24, o0: e + 11, o1: e + 70, front: e + 13, road: e + 9.15, across: true, farm: true });
        }
      }
      if (site.neighbors !== false) for (const h of houses) this._neighbor(G, h, toW, ang, r, env, trees, free);
      if (env === 'countryside') {
        // polja (na odmaku od parcele, ceste, imanja i drugih polja)
        const clearRect = (A0, A1, O0, O1, m) => {
          if (A0 < a1 + m && A1 > a0 - m && O0 < e + 12 + m && O1 > oB - m) return false;
          if (O0 < e + 12 + 3 && O1 > e - 3) return false;
          if (houses.some((h) => A0 < h.a1 + m && A1 > h.a0 - m && O0 < Math.max(h.o0, h.o1) + m && O1 > Math.min(h.o0, h.o1) - m)) return false;
          return !fieldRects.some(([fa, fb, fo2, fp]) => A0 < fb + 4 && A1 > fa - 4 && O0 < fp + 4 && O1 > fo2 - 4);
        };
        const cols = [0xc9b66a, 0x9db86b, 0xb58e5a, 0x8fae5c];
        for (let i = 0, made = 0; i < 24 && made < 8; i++) {
          const fa = a0 - 150 + r() * 300, fo = r() < 0.5 ? oB - 40 - r() * 120 : e + 40 + r() * 120;
          const fw = 40 + r() * 60, fd = 30 + r() * 50;
          if (!clearRect(fa, fa + fw, fo, fo + fd, 10)) continue;
          const f = slab(fa, fa + fw, fo, fo + fd, -0.011, 0.005, mat(cols[i % cols.length], { tex: 'field', roughness: 1 }));
          made++;
          fieldRects.push([fa, fa + fw, fo, fo + fd]);
          if (f) f.rotation.y += (r() - 0.5) * 0.3;
        }
        // vinogradi: redovi trsova na špaliru (stupovi i žica), između redova trava
        const vine = mat(0x5a7d36, { tex: 'carpet', roughness: 1 });
        const stake = mat(0x8a7a62, { roughness: 0.9 });
        const rows = [], posts = [];
        for (let v = 0, made = 0; v < 12 && made < 3; v++) {
          const va = a0 - 120 + r() * (a1 - a0 + 240), vo = r() < 0.5 ? oB - 30 - r() * 60 : e + 95 + r() * 40;
          const vw = 30 + r() * 25, vd = 22 + r() * 18;
          if (!clearRect(va, va + vw, vo, vo + vd, 8)) continue;
          fieldRects.push([va, va + vw, vo, vo + vd]);
          made++;
          for (let o = vo + 1; o < vo + vd; o += 2.2) {
            rows.push([va + vw / 2, o, vw]);
            for (let a = va; a <= va + vw; a += 5) posts.push([a, o]);
          }
        }
        if (rows.length) {
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
          const m4 = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
          const hedge = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), vine, rows.length);
          rows.forEach(([a, o, len], i) => {
            const c = toW(a, o);
            m4.compose(new THREE.Vector3(c.x, 1.05, c.z), q, new THREE.Vector3(len, 0.75, 0.5));
            hedge.setMatrixAt(i, m4);
          });
          hedge.castShadow = hedge.receiveShadow = true;
          G.add(hedge);
          const ps = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.05, 1.7, 6), stake, posts.length);
          posts.forEach(([a, o], i) => {
            const c = toW(a, o);
            m4.compose(new THREE.Vector3(c.x, 0.85, c.z), q, one);
            ps.setMatrixAt(i, m4);
          });
          ps.castShadow = true;
          G.add(ps);
          const trunk = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat(0x5a4030, { roughness: 1 }), rows.length);
          rows.forEach(([a, o, len], i) => {
            const c = toW(a, o);
            m4.compose(new THREE.Vector3(c.x, 0.35, c.z), q, new THREE.Vector3(len, 0.7, 0.08));
            trunk.setMatrixAt(i, m4);
          });
          G.add(trunk);
        }
        // kapelica uz cestu (bijela, s malim zvonikom i križem)
        {
          const ca = a1 + 38, co = e - 9;
          if (free(ca, co) && !houses.some((h) => ca > h.a0 - 4 && ca < h.a1 + 4 && co > Math.min(h.o0, h.o1) && co < Math.max(h.o0, h.o1))) {
            const c = toW(ca, co);
            const cg = new THREE.Group();
            cg.position.set(c.x, 0, c.z);
            cg.rotation.y = -ang;
            G.add(cg);
            const white = mat(0xf2efe8, { tex: 'plaster', roughness: 0.95 });
            const cb = (w, h2, d, x, y, z, m) => { const g = new THREE.BoxGeometry(w, h2, d); scaleBoxUV(g, w, h2, d); const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; cg.add(o); return o; };
            cb(4, 3.4, 5.5, 0, 1.7, 0, white);
            cb(4.1, 0.35, 5.6, 0, 0.17, 0, mat(0xb8ab94, { tex: 'stone' }));
            cb(1.6, 6.8, 1.6, 0, 3.4, 2.4, white);
            cb(1.1, 1.9, 0.06, 0, 0.95, 3.22, mat(0x5a3a24, { tex: 'slats' }));
            for (const sx of [-1, 1]) cb(0.06, 1.0, 0.6, sx * 2.02, 2.1, -0.6, mat(0x3a4a58, { roughness: 0.1, metalness: 0.4 }));
            cb(0.7, 0.9, 0.06, 0, 5.4, 3.22, mat(0x2a2a2a));
            const roofM = mat(0x8c4a35, { tex: 'roof', roughness: 0.95 });
            const pr = new THREE.Mesh(new THREE.ConeGeometry(Math.SQRT1_2 * 1.9, 2.2, 4), roofM);
            pr.rotation.y = Math.PI / 4;
            pr.position.set(0, 7.9, 2.4);
            pr.castShadow = true;
            cg.add(pr);
            const pitch = 0.75, half = 2, sl = (half + 0.35) / Math.cos(pitch), rise = half * Math.tan(pitch);
            for (const sd of [-1, 1]) {
              const sg = new THREE.Group();
              sg.position.set(0, 3.4 + rise, 0);
              sg.rotation.z = -sd * pitch;
              cg.add(sg);
              const rp = new THREE.Mesh(new THREE.BoxGeometry(sl, 0.12, 6), roofM);
              rp.position.set(sd * sl / 2, 0.06, -0.2);
              rp.castShadow = true;
              sg.add(rp);
            }
            const shp = new THREE.Shape([new THREE.Vector2(-half, 0), new THREE.Vector2(half, 0), new THREE.Vector2(0, rise)]);
            const gb = new THREE.Mesh(new THREE.ExtrudeGeometry(shp, { depth: 0.1, bevelEnabled: false }), white);
            gb.position.set(0, 3.4, -2.75);
            cg.add(gb);
            const gf = gb.clone();
            gf.position.z = 2.65;
            cg.add(gf);
            const iron = mat(0x2a2a2a, { metalness: 0.6, roughness: 0.4 });
            cb(0.06, 0.9, 0.06, 0, 9.4, 2.4, iron);
            cb(0.45, 0.06, 0.06, 0, 9.55, 2.4, iron);
            // šljunak ispred ulaza
            cb(5, 0.03, 4, 0, 0.01, 5.2, mat(0xa39a88, { tex: 'concrete', roughness: 1 }));
          }
        }
      }
    }
    if (env === 'city' && site.neighbors !== false) {
      // stambene zgrade uokolo: preko ulice niz zgrada, sa strana parcele i iza nje (s razmakom za dvorišta)
      const blocks = [];
      for (let a = a0 - 96; a < a1 + 96; a += 32) blocks.push([a, e + 15, 24 + r() * 4, 13 + r() * 4]);
      for (const dir of [-1, 1]) for (let k = 0; k < 2; k++) blocks.push([dir < 0 ? a0 - 14 - 30 * (k + 1) + 6 : a1 + 14 + 30 * k, oB + 2, 22, Math.min(18, e - oB - 6)]);
      for (let a = a0 - 70; a < a1 + 70; a += 34) blocks.push([a, oB - 34, 26, 15]);
      this._cityBuildings(G, toW, ang, blocks, r, toW((a0 + a1) / 2, (oB + e) / 2));
      const cross = [a0 - 14, a1 + 22];
      const nearCross = (a) => cross.some((x) => Math.abs(a - x) < 7);
      // pješački prijelazi (zebra)
      const zebra = mat(0xf4f4f2, { roughness: 0.6 });
      const tlPole = mat(0x2f3235, { metalness: 0.5, roughness: 0.5 });
      for (const ca of cross) {
        for (let o = e + 2.5; o < e + 8.9; o += 0.9) slab(ca - 2, ca + 2, o, o + 0.5, 0.013, 0.003, zebra, false);
        slab(ca - 2.4, ca + 2.4, e + 2.15, e + 2.2, 0.014, 0.003, zebra, false);
      }
      // putokaz i klupe uz drvored
      const bench = mat(0x6b4a32, { tex: 'grain' });
      for (let a = a0 - 40; a < a1 + 40; a += 26) {
        if (nearCross(a)) continue;
        const c = toW(a + 6, e + 10.6);
        const bg = new THREE.Group();
        bg.position.set(c.x, 0.12, c.z);
        bg.rotation.y = -ang + Math.PI;
        const seat = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.45), bench);
        seat.position.y = 0.45;
        const back = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.4, 0.05), bench);
        back.position.set(0, 0.72, -0.22);
        for (const sx of [-0.7, 0.7]) { const lg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.45, 0.45), tlPole); lg.position.set(sx, 0.22, 0); bg.add(lg); }
        bg.add(seat, back);
        bg.traverse((o) => { o.castShadow = true; });
        G.add(bg);
      }
    }
    // stabla po okolici i drvored uz ulicu
    const n = env === 'city' ? 40 : env === 'countryside' ? 260 : 120;
    for (let i = 0; i < n; i++) {
      const a = a0 - 160 + r() * (a1 - a0 + 320), o = oB - 160 + r() * (e - oB + 320);
      if (!free(a, o) || (o > e - 1 && o < e + 12)) continue;
      if (houses.some((h) => env === 'countryside' ? a > h.a0 - 7 && a < h.a1 + 7 && o > Math.min(h.o0, h.o1) - 2 && o < Math.max(h.o0, h.o1) + 2 : a > h.a0 + 2 && a < h.a1 - 2 && o > h.front - 16 && o < h.front + 16 && o > Math.min(h.o0, h.o1) && o < Math.max(h.o0, h.o1))) continue;
      trees.push([a, o, 0.8 + r() * 0.9, r()]);
    }
    for (let a = a0 - 70; a < a1 + 70; a += 12) {
      if (Math.abs(a - gateA) < 4) continue;
      if (env === 'countryside' && (r() < 0.6 || houses.some((h) => h.across && a > h.a0 - 1 && a < h.a1 + 1))) continue;
      trees.push([a + r() * 2, e + (env === 'countryside' ? 11 : 10.3), 0.75 + r() * 0.2, r(), true]);
    }
    this._trees(G, trees.map(([a, o, s, k, st]) => ({ ...toW(a, o), s, k, st })));
    // krajolik: brda s poljima i šumom, livada s travom (ne na parceli, cesti, susjednim parcelama i poljima)
    const cx = (x0 + x1) / 2, cz = (y0 + y1) / 2;
    const keepOut = (x, z) => {
      const { a, o } = toA(x, z);
      if (a > a0 - 1.5 && a < a1 + 1.5 && o > oB - 1.5 && o < e + 0.5) return true;
      if (o > e - 0.5 && o < e + 12) return true;
      const hm = env === 'countryside' ? 6 : 0.5;
      if (houses.some((h) => a > h.a0 - hm && a < h.a1 + hm && o > Math.min(h.o0, h.o1) - 0.5 && o < Math.max(h.o0, h.o1) + 0.5)) return true;
      if (fieldRects.some(([fa, fb, fo, fp]) => a > fa - 3 && a < fb + 3 && o > fo - 3 && o < fp + 3)) return true;
      return false;
    };
    this._landscape(G, cx, cz, Math.floor(r() * 1000), env, keepOut);
    this._terrain(site, G);
    this._collectOccluders(G);
    this._applyNight();
  }

  /// Krajolik oko parcele: brda s poljima i šumom (do ~900 m), livada s travom oko kuće.
  _landscape(G, cx, cz, seed, env, keepOut) {
    const inner = 190, outer = 900;
    const amp = env === 'city' ? 35 : env === 'countryside' ? 85 : 65;
    const hAt = (x, z) => {
      const rad = Math.hypot(x - cx, z - cz);
      const t = clamp((rad - inner) / 170, 0, 1);
      const s = t * t * (3 - 2 * t);
      return -0.06 + s * (6 + fbm(x * 0.0042, z * 0.0042, seed, 5) * amp + Math.max(0, rad - 600) * 0.05);
    };
    const forestAt = (x, z) => fbm(x * 0.0075, z * 0.0075, seed + 5, 4);
    // teren
    const geo = new THREE.RingGeometry(inner, outer, 220, 56);
    geo.rotateX(-Math.PI / 2);
    geo.translate(cx, 0, cz);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const fieldCols = [[0.78, 0.7, 0.42], [0.5, 0.41, 0.3], [0.45, 0.58, 0.3], [0.7, 0.66, 0.44], [0.58, 0.62, 0.36]];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const y = hAt(x, z);
      pos.setY(i, y);
      const f = forestAt(x, z);
      let c;
      if (f > 0.56) c = [0.2, 0.29, 0.17];
      else {
        const ci = Math.floor((x + 5000) / 85), cj = Math.floor((z + 5000) / 60);
        const h = hash2(ci, cj, seed + 9);
        c = h < (env === 'city' ? 0.15 : 0.45) && y < amp * 0.55 ? fieldCols[Math.floor(hash2(ci, cj, seed + 3) * fieldCols.length)] : [0.47, 0.56, 0.33];
        // rub šume malo tamniji
        const e = clamp((f - 0.48) / 0.08, 0, 1);
        c = c.map((v, k) => v * (1 - e * 0.25) + [0.3, 0.4, 0.24][k] * e * 0.25);
      }
      const n = 0.9 + fbm(x * 0.03, z * 0.03, seed + 2, 2) * 0.2;
      // boje su zadane u sRGB, međuspremnik vrhova je linearan
      col[i * 3] = (c[0] * n) ** 2.2;
      col[i * 3 + 1] = (c[1] * n) ** 2.2;
      col[i * 3 + 2] = (c[2] * n) ** 2.2;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const land = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
    land.receiveShadow = true;
    G.add(land);

    // šuma na brdima
    const r = rnd(seed * 13 + 1);
    const pts = [];
    for (let i = 0; i < 9000 && pts.length < 2600; i++) {
      const a = r() * Math.PI * 2, rad = inner + 90 + r() * (outer - inner - 170);
      const x = cx + Math.cos(a) * rad, z = cz + Math.sin(a) * rad;
      const f = forestAt(x, z);
      if (f > 0.56 || (f > 0.45 && r() < 0.06)) pts.push([x, hAt(x, z), z, f]);
    }
    if (pts.length) {
      const im = new THREE.InstancedMesh(farTree(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }), pts.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
      pts.forEach(([x, y, z, f], i) => {
        const h = 9 + r() * 9;
        q.setFromEuler(new THREE.Euler(0, r() * 6, 0));
        m4.compose(p.set(x, y - 0.5, z), q, s.set(h * (0.8 + r() * 0.4), h, h * (0.8 + r() * 0.4)));
        im.setMatrixAt(i, m4);
        c.setHSL(0.25 + r() * 0.08, 0.3 + r() * 0.2, 0.035 + r() * 0.035 + (f < 0.56 ? 0.015 : 0));
        im.setColorAt(i, c);
      });
      im.frustumCulled = false;
      G.add(im);
    }

    // livada oko kuće: prstići trave i poljsko cvijeće
    if (env === 'city') return;
    const tufts = [];
    const flowers = [];
    const maxT = this.hq ? 60000 : 14000;
    for (let i = 0; i < maxT * 2.5 && tufts.length < maxT; i++) {
      const a = r() * Math.PI * 2, rad = Math.sqrt(r()) * 95;
      const x = cx + Math.cos(a) * rad, z = cz + Math.sin(a) * rad;
      if (keepOut(x, z)) continue;
      // u nakupinama (livada nije posvuda jednako visoka)
      if (fbm(x * 0.06, z * 0.06, seed + 7, 2) < 0.3 + rad * 0.002) continue;
      tufts.push([x, z]);
      if (r() < 0.08) flowers.push([x + (r() - 0.5) * 0.3, z + (r() - 0.5) * 0.3]);
    }
    if (tufts.length) {
      const gm = new THREE.MeshStandardMaterial({ color: 0x8c9a62, vertexColors: true, side: THREE.DoubleSide, roughness: 0.95 });
      const im = new THREE.InstancedMesh(grassTuftGeo(), gm, tufts.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
      tufts.forEach(([x, z], i) => {
        const k = 0.32 + r() * 0.45;
        q.setFromEuler(new THREE.Euler(0, r() * 6.28, 0));
        m4.compose(p.set(x, -0.02, z), q, s.set(k * 1.4, k * (0.8 + r() * 0.6), k * 1.4));
        im.setMatrixAt(i, m4);
        const dry = fbm(x * 0.05, z * 0.05, seed + 11, 2);
        c.setRGB(0.7 + dry * 0.35, 0.75 + dry * 0.1, 0.55 - dry * 0.12);
        im.setColorAt(i, c);
      });
      im.receiveShadow = true;
      im.userData.noAO = true;
      im.frustumCulled = false;
      G.add(im);
    }
    if (flowers.length) {
      const fm = new THREE.MeshStandardMaterial({ roughness: 0.8 });
      const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.035, 0), fm, flowers.length);
      const m4 = new THREE.Matrix4(), c = new THREE.Color();
      const palette = [0xf6f4ee, 0xf2d24b, 0xb48ad6, 0xe8506a];
      flowers.forEach(([x, z], i) => {
        m4.makeTranslation(x, 0.3 + r() * 0.25, z);
        im.setMatrixAt(i, m4);
        im.setColorAt(i, c.set(palette[Math.floor(r() * palette.length)]));
      });
      im.frustumCulled = false;
      G.add(im);
    }
  }

  /// Oblaci: plakati na nebu (danju bijeli, u sumrak topliji, noću gotovo nevidljivi).
  _clouds() {
    if (this.cloudGroup) return;
    const grp = new THREE.Group();
    const texs = cloudTextures();
    const r = rnd(4242);
    this.cloudMats = [];
    for (let i = 0; i < 30; i++) {
      const m = new THREE.SpriteMaterial({ map: texs[i % texs.length], transparent: true, depthWrite: false, fog: false, opacity: 0.85 });
      const sp = new THREE.Sprite(m);
      const a = r() * Math.PI * 2, rad = 220 + r() * 520;
      sp.position.set(Math.cos(a) * rad, 120 + r() * 140 + rad * 0.08, Math.sin(a) * rad);
      const w = 160 + r() * 220;
      sp.scale.set(w, w * (0.38 + r() * 0.15), 1);
      sp.renderOrder = -1;
      grp.add(sp);
      this.cloudMats.push(m);
    }
    this.scene.add(grp);
    this.cloudGroup = grp;
  }

  // nagib terena: smicanje cijele okoline i tla, ravna zaravan oko kuće s potpornim zidovima
  _terrain(site, G) {
    const k = site.slope || 0;
    const ground = this.ground;
    ground.matrixAutoUpdate = false;
    if (!k || !site.pad) {
      ground.matrix.makeTranslation(0, -0.01 - (this._aptH0 || 0), 0);
      ground.matrixWorldNeedsUpdate = true;
      ground.material = ground.material.userData?.padSrc || ground.material;
      return;
    }
    const [px0, pz0, px1, pz1] = site.pad;
    const [dx, dz] = site.down || [0, 1];
    const cx = (px0 + px1) / 2, cz = (pz0 + pz1) / 2;
    const gx = -k * dx, gz = -k * dz; // y raste uzbrdo
    const S = (x, z) => gx * (x - cx) + gz * (z - cz);
    const M = new THREE.Matrix4().set(1, 0, 0, 0, gx, 1, gz, -(gx * cx + gz * cz), 0, 0, 1, 0, 0, 0, 0, 1);
    G.matrixAutoUpdate = false;
    G.matrix.copy(M);
    G.matrixWorldNeedsUpdate = true;
    ground.matrix.copy(M).multiply(new THREE.Matrix4().makeTranslation(0, -0.01, 0));
    padU.uPad.value.set(px0, pz0, px1, pz1);
    const cache = new Map();
    const cut = (m) => {
      if (!m || m.userData?.padCut) return m;
      if (!cache.has(m)) {
        const c = padCut(m);
        c.userData = { ...m.userData, padCut: true, padSrc: m };
        cache.set(m, c);
      }
      return cache.get(m);
    };
    G.traverse((o) => {
      if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(cut) : cut(o.material);
    });
    ground.material = cut(ground.material.userData?.padSrc || ground.material);
    // zaravan (travnjak na ±0) i potporni zidovi / pokos na rubu
    const P = new THREE.Group();
    G.parent.add(P);
    this.padGroup = P;
    const lawn = new THREE.Mesh(new THREE.BoxGeometry(px1 - px0, 0.01, pz1 - pz0), mat(0x8db567, { tex: 'lawn', roughness: 1 }));
    scaleBoxUV(lawn.geometry, px1 - px0, 0.01, pz1 - pz0);
    lawn.position.set(cx, -0.007, cz);
    lawn.receiveShadow = true;
    P.add(lawn);
    const wallM = mat(0xb9b4aa, { tex: 'concrete', roughness: 0.95, double: true });
    const capM = mat(0xa29d93, { roughness: 0.9 });
    const edge = (x0, z0, x1, z1) => {
      const s0 = S(x0, z0), s1 = S(x1, z1);
      // dio zida po rubu: od ±0 do terena (iznad – potporni zid, ispod – zid zaravni)
      const seg = (ax, az, bx, bz, sa, sb) => {
        if (Math.abs(sa) < 0.03 && Math.abs(sb) < 0.03) return;
        const geo = new THREE.BufferGeometry();
        const v = [ax, 0, az, bx, 0, bz, bx, sb, bz, ax, sa, az];
        geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
        const L = Math.hypot(bx - ax, bz - az);
        geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, L, 0, L, sb, 0, sa], 2));
        geo.setIndex([0, 1, 2, 0, 2, 3]);
        geo.computeVertexNormals();
        const m = new THREE.Mesh(geo, wallM);
        m.castShadow = true;
        m.receiveShadow = true;
        P.add(m);
        // kapa zida na višem rubu
        const top = Math.max(sa, sb, 0) + 0.04;
        const cap = new THREE.Mesh(new THREE.BoxGeometry(L, 0.06, 0.22), capM);
        cap.position.set((ax + bx) / 2, Math.max(0, Math.min(sa, sb) > 0 ? (sa + sb) / 2 : 0) + 0.03, (az + bz) / 2);
        cap.rotation.y = -Math.atan2(bz - az, bx - ax);
        if (Math.min(sa, sb) >= 0 || Math.max(sa, sb) <= 0) {
          cap.position.y = (Math.max(sa, 0) + Math.max(sb, 0)) / 2 + 0.03;
          // nagnuti vrh zida prati teren
          cap.rotation.z = Math.atan2(Math.max(sb, 0) - Math.max(sa, 0), L);
          P.add(cap);
        }
        void top;
      };
      if (s0 * s1 < 0) {
        const t = s0 / (s0 - s1);
        const mx = x0 + (x1 - x0) * t, mz = z0 + (z1 - z0) * t;
        seg(x0, z0, mx, mz, s0, 0);
        seg(mx, mz, x1, z1, 0, s1);
      } else seg(x0, z0, x1, z1, s0, s1);
    };
    edge(px0, pz0, px1, pz0);
    edge(px1, pz0, px1, pz1);
    edge(px1, pz1, px0, pz1);
    edge(px0, pz1, px0, pz0);
    // staza od vrata do ruba zaravni (prilaz izvan zaravni je na nagibu)
    if (site.door) {
      const [sx, sz] = { S: [0, 1], N: [0, -1], E: [1, 0], W: [-1, 0] }[site.street] || [0, 1];
      const [qx, qz] = site.door;
      const len = sx ? (sx > 0 ? px1 - qx : qx - px0) : (sz > 0 ? pz1 - qz : qz - pz0);
      if (len > 0.1) {
        const w = sx ? len : 1.2, d = sz ? len : 1.2;
        const path = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), mat(0xbdb8ae, { tex: 'paving', roughness: 0.9 }));
        scaleBoxUV(path.geometry, w, 0.02, d);
        path.position.set(qx + (sx * len) / 2, 0.002, qz + (sz * len) / 2);
        path.receiveShadow = true;
        P.add(path);
      }
    }
  }

  _fence(G, p, q, type, fh) {
    const dx = q.x - p.x, dz = q.z - p.z, len = Math.hypot(dx, dz);
    if (len < 0.2) return;
    const ang = Math.atan2(dz, dx);
    const grp = new THREE.Group();
    grp.position.set(p.x, 0, p.z);
    grp.rotation.y = -ang;
    G.add(grp);
    const box = (w, h, d, x, y, z, m, cast = true) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      scaleBoxUV(geo, w, h, d, x - w / 2, y - h / 2);
      const b = new THREE.Mesh(geo, m);
      b.position.set(x, y, z);
      b.castShadow = cast;
      b.receiveShadow = true;
      grp.add(b);
      return b;
    };
    if (type === 'hedge') {
      box(len, fh, 0.7, len / 2, fh / 2, 0, mat(0x4d7436, { tex: 'carpet', roughness: 1 }));
      return;
    }
    if (type === 'wall') {
      box(len, fh, 0.2, len / 2, fh / 2, 0, mat(0xe6e0d6, { tex: 'plaster', roughness: 0.95 }));
      box(len + 0.04, 0.05, 0.26, len / 2, fh + 0.025, 0, mat(0xb9b3a8, { tex: 'stone', roughness: 0.8 }));
      return;
    }
    const n = Math.max(1, Math.round(len / 2.2));
    const step = len / n;
    const postMat = type === 'wood' || type === 'picket' ? mat(0x7a5a3e, { roughness: 0.8 }) : mat(type === 'panel' ? 0x2f5a3a : 0x2e3236, { metalness: 0.4, roughness: 0.5 });
    for (let i = 0; i <= n; i++) box(0.08, fh + 0.05, 0.08, i * step, (fh + 0.05) / 2, 0, postMat);
    if (type === 'picket') {
      // seoska ograda: dvije prečke i letvice s razmakom
      const pm = mat(0x8a6a48, { roughness: 0.9 });
      box(len, 0.08, 0.04, len / 2, fh * 0.25, 0.06, pm);
      box(len, 0.08, 0.04, len / 2, fh * 0.75, 0.06, pm);
      const nb = Math.floor(len / 0.16);
      const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, fh - 0.05, 0.02), pm, nb);
      const m4 = new THREE.Matrix4();
      for (let i = 0; i < nb; i++) {
        m4.makeTranslation((i + 0.5) * (len / nb), (fh - 0.05) / 2, 0.09);
        inst.setMatrixAt(i, m4);
      }
      inst.castShadow = true;
      grp.add(inst);
    } else if (type === 'wood') {
      box(len, fh - 0.08, 0.025, len / 2, (fh - 0.08) / 2 + 0.05, 0.05, mat(0xa77d55, { tex: 'woodPanel', roughness: 0.85 }));
    } else if (type === 'panel') {
      const m = mat(0x2f5a3a, { roughness: 0.6, opacity: 0.45 });
      m.depthWrite = false;
      box(len, fh - 0.05, 0.01, len / 2, fh / 2, 0, m, false);
    } else {
      box(len, 0.04, 0.04, len / 2, fh - 0.05, 0, postMat);
      box(len, 0.04, 0.04, len / 2, 0.12, 0, postMat);
      const bars = Math.floor(len / 0.12);
      const geo = new THREE.BoxGeometry(0.02, fh - 0.15, 0.02);
      const inst = new THREE.InstancedMesh(geo, postMat, bars);
      const m4 = new THREE.Matrix4();
      for (let i = 0; i < bars; i++) {
        m4.makeTranslation((i + 0.5) * (len / bars), (fh - 0.15) / 2 + 0.07, 0);
        inst.setMatrixAt(i, m4);
      }
      inst.castShadow = true;
      grp.add(inst);
    }
  }

  /// Seosko imanje uz kuću: makadamsko dvorište i prilaz, drvena štala/sjenik na kamenom podnožju, drvarnica s
  /// složenim drvima, povrtnjak u gredicama, voćnjak, plast sijena i ograda od letvica prema cesti.
  _farmstead(G, grp, h, w, d, am, oc, streetZ, toW, r, trees, free) {
    const lotW = h.a1 - h.a0;
    // strana prema cesti odredi se iz stvarnog položaja ceste u lokalnim koordinatama kuće
    grp.updateMatrix();
    const rw = toW(am, h.road);
    const rl = new THREE.Vector3(rw.x, 0, rw.z).applyMatrix4(grp.matrix.clone().invert());
    streetZ = Math.sign(rl.z) || 1;
    const back = -streetZ;
    const box = (bw, bh, bd, x, y, z, m, cast = true, parent = grp) => {
      const geo = new THREE.BoxGeometry(bw, bh, bd);
      scaleBoxUV(geo, bw, bh, bd);
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      o.castShadow = cast;
      o.receiveShadow = true;
      parent.add(o);
      return o;
    };
    const gravel = mat(0xa99d86, { tex: 'concrete', roughness: 1 });
    const soil = mat(0x6e5640, { tex: 'concrete', roughness: 1 });
    // dvorište iza kuće i prilaz do ceste uz bok kuće
    const yardD = 11;
    box(w + 9, 0.03, yardD, 2, 0.005, back * (d / 2 + yardD / 2), gravel, false);
    const zr = rl.z; // rub ceste u lokalnim koordinatama
    const zSign = Math.sign(zr) * Math.sign(h.road - oc) || 1; // lokalni z u odnosu na smjer o
    const xw = toW(am + 1, oc);
    const xSign = Math.sign(new THREE.Vector3(xw.x, 0, xw.z).applyMatrix4(grp.matrix.clone().invert()).x) || 1;
    const zh = streetZ * (d / 2);
    const dx = w / 2 + 2.2;
    box(3, 0.03, Math.abs(zr - zh) + d, dx, 0.006, (zr + zh) / 2 + back * d / 2, gravel, false);
    // štala / sjenik
    const bW = Math.min(12, lotW - 4), bD = 7.5, bH = 3.8;
    const bz = back * (d / 2 + yardD + bD / 2);
    const barn = new THREE.Group();
    barn.position.set(0, 0, bz);
    grp.add(barn);
    const plank = mat([0x6b4a33, 0x7a5a3e, 0x5a4030][Math.floor(r() * 3)], { tex: 'slats', roughness: 0.9 });
    box(bW, 1.1, bD, 0, 0.55, 0, mat(0xb8ab94, { tex: 'stone', roughness: 0.95 }), true, barn);
    box(bW - 0.04, bH - 1.1, bD - 0.04, 0, 1.1 + (bH - 1.1) / 2, 0, plank, true, barn);
    // velika vrata prema dvorištu (prečke u obliku Z)
    const doorM = mat(0x4e3826, { tex: 'slats', roughness: 0.9 });
    const fz = streetZ * (bD / 2 + 0.03);
    box(3.4, 3.1, 0.08, -bW * 0.18, 1.6, fz, doorM, false, barn);
    for (const y of [0.6, 2.6]) box(3.4, 0.14, 0.06, -bW * 0.18, y, fz + streetZ * 0.05, doorM, false, barn);
    const brace = box(3.6, 0.14, 0.06, -bW * 0.18, 1.6, fz + streetZ * 0.06, doorM, false, barn);
    brace.rotation.z = 0.55;
    box(1.0, 1.9, 0.08, bW * 0.25, 1.05, fz, doorM, false, barn);
    // krov na dvije vode, sljeme uzduž
    const pitch = 0.6, half = bD / 2, ov = 0.5, rise = half * Math.tan(pitch), sl = (half + ov) / Math.cos(pitch);
    const roofM = mat(r() < 0.6 ? 0x8c4a35 : 0x7b7e80, { tex: 'roof', roughness: 0.95 });
    for (const s of [-1, 1]) {
      const sg = new THREE.Group();
      sg.position.set(0, bH + rise, 0);
      sg.rotation.x = s * pitch;
      barn.add(sg);
      box(bW + 0.8, 0.12, sl, 0, 0.06, s * sl / 2, roofM, true, sg);
    }
    const shp = new THREE.Shape([new THREE.Vector2(-half, 0), new THREE.Vector2(half, 0), new THREE.Vector2(0, rise)]);
    const gGeo = new THREE.ExtrudeGeometry(shp, { depth: 0.1, bevelEnabled: false });
    for (const sx of [-1, 1]) {
      const gm = new THREE.Mesh(gGeo, plank);
      gm.rotation.y = Math.PI / 2;
      gm.position.set(sx * (bW / 2) - 0.05, bH, 0);
      gm.castShadow = true;
      barn.add(gm);
      // otvor sjenika na zabatu
      box(0.06, 0.9, 1.1, sx * (bW / 2 + 0.03), bH + rise * 0.35, 0, mat(0x2a2018, { roughness: 1 }), false, barn);
    }
    // drvarnica s jednostrešnim krovom i složenim cjepanicama
    const wsX = -(w / 2 + 2.6), wsZ = back * (d / 2 + 3.5);
    const ws = new THREE.Group();
    ws.position.set(wsX, 0, wsZ);
    grp.add(ws);
    const post = mat(0x5a4030, { roughness: 0.9 });
    for (const [px, pz, ph] of [[-0.9, -2, 2.1], [0.9, -2, 2.5], [-0.9, 2, 2.1], [0.9, 2, 2.5]]) box(0.12, ph, 0.12, px, ph / 2, pz, post, true, ws);
    const lean = box(2.4, 0.06, 4.6, 0, 2.35, 0, mat(0x7b7e80, { roughness: 0.6, metalness: 0.3 }), true, ws);
    lean.rotation.z = -0.2;
    const logGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.45, 7).rotateZ(Math.PI / 2);
    const logs = new THREE.InstancedMesh(logGeo, mat(0x9a7652, { tex: 'wood', roughness: 0.9 }), 240);
    const m4 = new THREE.Matrix4();
    let li = 0;
    for (let row = 0; row < 8 && li < 240; row++) for (let k = 0; k < 20 && li < 240; k++) for (let c = 0; c < 2 && li < 240; c++) {
      m4.makeTranslation(-0.25 + c * 0.48, 0.1 + row * 0.17, -1.8 + k * 0.18 + (row % 2) * 0.08);
      logs.setMatrixAt(li++, m4);
    }
    logs.count = li;
    logs.castShadow = logs.receiveShadow = true;
    ws.add(logs);
    // povrtnjak u gredicama uz bok kuće
    const vgX = -(w / 2 + 1 + 3.5), vgZ = streetZ * (d / 2 - 3.5);
    if (lotW - w > 9) {
      box(6.5, 0.05, 6, vgX, 0.02, vgZ, soil, false);
      const leaf = mat(0x5f8a3c, { tex: 'carpet', roughness: 1 });
      for (let k = 0; k < 7; k++) box(5.8, 0.22, 0.35, vgX, 0.13, vgZ - 2.6 + k * 0.85, leaf, true);
    }
    // voćnjak iza štale i sa strane
    const oz0 = bz + back * (bD / 2 + 4);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const lx = -lotW / 2 + 3 + i * ((lotW - 6) / 2) + (r() - 0.5) * 0.8;
      const lz = oz0 + back * (j * 5.5 + (r() - 0.5) * 0.8);
      const ta = am + lx * xSign, to = oc + lz * zSign;
      if (free(ta, to)) trees.push([ta, to, 0.55 + r() * 0.2, r()]);
    }
    // plast sijena (stog oko motke) uz voćnjak
    if (r() < 0.8) {
      const hx = lotW / 2 - 2, hz = oz0 + back * 13;
      const hay = new THREE.Mesh(new THREE.ConeGeometry(1.6, 3.2, 14, 3), mat(0xc2a35e, { tex: 'carpet', roughness: 1 }));
      hay.position.set(hx, 1.6, hz);
      hay.castShadow = true;
      grp.add(hay);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 4.4, 6), post);
      pole.position.set(hx, 2.2, hz);
      grp.add(pole);
    }
    // ograda od letvica prema cesti (s otvorom za prilaz)
    const fo = h.across ? h.front + 0.4 : h.front - 0.4;
    const gapA0 = am + xSign * dx - 1.8, gapA1 = am + xSign * dx + 1.8;
    if (gapA0 - h.a0 > 1) this._fence(G, toW(h.a0 + 0.5, fo), toW(gapA0, fo), 'picket', 1.1);
    if (h.a1 - gapA1 > 1) this._fence(G, toW(gapA1, fo), toW(h.a1 - 0.5, fo), 'picket', 1.1);
  }

  /// Uređeno dvorište kuće u susjedstvu: travnjak, popločeni prilaz i staza do vrata, garaža ili nadstrešnica za auto,
  /// ponekad krilo kuće (L-tlocrt), terasa iza kuće s pergolom i garniturom, bazen, grmlje uz pročelje i spremište.
  _suburbYard(G, grp, h, w, d, H, am, oc, streetZ, toW, r, roofC, walls, doorX, setback, trees, free) {
    const lotW = h.a1 - h.a0;
    const lotD = Math.min(Math.abs(h.o1 - h.o0), 30);
    const back = -streetZ;
    grp.updateMatrix();
    const inv = grp.matrix.clone().invert();
    const loc = (a, o) => { const p = toW(a, o); return new THREE.Vector3(p.x, 0, p.z).applyMatrix4(inv); };
    const xSign = Math.sign(loc(am + 1, oc).x) || 1;
    const box = (bw, bh, bd, x, y, z, m, cast = true, parent = grp) => {
      const geo = new THREE.BoxGeometry(bw, bh, bd);
      scaleBoxUV(geo, bw, bh, bd);
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      o.castShadow = cast;
      o.receiveShadow = true;
      parent.add(o);
      return o;
    };
    // travnjak parcele
    const zF = streetZ * (setback + d / 2), zB = back * (lotD - setback - d / 2);
    const lotCx = xSign * ((h.a0 + h.a1) / 2 - am);
    box(lotW - 0.6, 0.02, lotD - 0.4, lotCx, -0.004, (zF + zB) / 2, detailGround(mat(0x7fa64e, { tex: 'lawn', roughness: 1 }), 0.5), false);
    const paveM = mat([0xbdb8ae, 0xa9a49a, 0xc4b8a4][Math.floor(r() * 3)], { tex: 'paving', roughness: 0.9 });
    // staza od ulice do ulaznih vrata
    box(1.3, 0.03, Math.abs(zF - streetZ * d / 2) - 0.9, doorX, 0.012, (zF + streetZ * (d / 2 + 0.9)) / 2, paveM, false);
    // strana s više mjesta za garažu / prilaz
    const roomP = xSign > 0 ? h.a1 - am - w / 2 : am - h.a0 - w / 2;
    const roomN = xSign > 0 ? am - h.a0 - w / 2 : h.a1 - am - w / 2;
    const gs = roomP >= roomN ? 1 : -1;
    const room = Math.max(roomP, roomN);
    const gx = gs * (w / 2 + 1.8);
    const gD = 6.2, gW = 3.4;
    const gz = streetZ * (d / 2 - gD / 2 - 0.3);
    if (room > 2.6) {
      // prilaz do garaže
      box(3.2, 0.03, Math.abs(zF - (gz + streetZ * gD / 2)) + 0.2, gx, 0.014, (zF + gz + streetZ * gD / 2) / 2, paveM, false);
      const t = r();
      if (t < 0.55 && room > 3.7) {
        // garaža s ravnim krovom i sekcijskim vratima
        const gM = mat(walls, { tex: 'plaster', roughness: 0.95 });
        box(gW, 2.7, gD, gx, 1.35, gz, gM);
        box(gW + 0.3, 0.22, gD + 0.3, gx, 2.8, gz, mat(darker(walls, 0.25), { roughness: 0.8 }));
        const dz = gz + streetZ * (gD / 2 + 0.02);
        box(2.6, 2.15, 0.05, gx, 1.08, dz, mat([0xf2f2f0, 0x3f4347, 0x8a8d90][Math.floor(r() * 3)], { roughness: 0.5, metalness: 0.2 }), false);
        for (let k = 1; k < 5; k++) box(2.6, 0.02, 0.06, gx, k * 0.43, dz + streetZ * 0.01, mat(0x9a9a98, { roughness: 0.6 }), false);
      } else if (t < 0.85) {
        // nadstrešnica za auto: stupovi i ravni krov
        const post = mat(0x4a4f54, { metalness: 0.5, roughness: 0.5 });
        for (const px of [-1, 1]) for (const pz of [-1, 1]) box(0.12, 2.4, 0.12, gx + px * (gW / 2 - 0.15), 1.2, gz + pz * (gD / 2 - 0.2), post);
        box(gW + 0.4, 0.14, gD + 0.4, gx, 2.47, gz, mat(r() < 0.5 ? 0x6b4a33 : 0x4a4f54, { tex: 'slats', roughness: 0.7 }));
      }
    }
    // krilo kuće (L-tlocrt) iza, na strani suprotnoj od garaže
    if (r() < 0.45) {
      const kW = Math.min(w * 0.45, 5), kD = 4 + r() * 2, kH = 2.9;
      const kx = -gs * (w / 2 - kW / 2), kz = back * (d / 2 + kD / 2 - 0.05);
      box(kW, kH, kD, kx, kH / 2, kz, mat(walls, { tex: 'plaster', roughness: 0.95 }));
      const kp = 0.6, kRise = (kW / 2 + 0.4) * kp;
      const shp = new THREE.Shape([new THREE.Vector2(-kW / 2 - 0.4, 0), new THREE.Vector2(kW / 2 + 0.4, 0), new THREE.Vector2(0, kRise)]);
      const kr = new THREE.Mesh(new THREE.ExtrudeGeometry(shp, { depth: kD + 0.4, bevelEnabled: false }), mat(roofC, { tex: 'roof', roughness: 0.85 }));
      kr.position.set(kx, kH - 0.4 * kp, kz - (kD + 0.4) / 2);
      kr.castShadow = true;
      grp.add(kr);
      const win = new THREE.MeshStandardMaterial({ color: 0x33404b, roughness: 0.15, metalness: 0.2 });
      box(1.2, 1.4, 0.06, kx, 1.55, kz + back * (kD / 2 + 0.02), win, false);
      for (const sx of [-1, 1]) box(0.06, 1.4, 1.0, kx + sx * (kW / 2 + 0.02), 1.55, kz, win, false);
    }
    // terasa iza kuće s pergolom i vrtnom garniturom
    const tW = Math.min(w * 0.6, 6), tD = 3.6;
    const tx = gs * (w / 2 - tW / 2 - 0.3), tz = back * (d / 2 + tD / 2);
    if (r() < 0.75) {
      const deck = r() < 0.5;
      box(tW, 0.14, tD, tx, 0.07, tz, deck ? mat(0x8a6646, { tex: 'slats', roughness: 0.8 }) : paveM);
      if (r() < 0.6) {
        const pm = mat(r() < 0.5 ? 0x6b4a33 : 0x3f4347, { roughness: 0.7 });
        for (const px of [-1, 1]) box(0.14, 2.5, 0.14, tx + px * (tW / 2 - 0.15), 1.25, tz + back * (tD / 2 - 0.15), pm);
        for (const px of [-1, 1]) box(0.1, 0.18, tD + 0.3, tx + px * (tW / 2 - 0.15), 2.55, tz, pm);
        for (let k = 0; k <= Math.floor(tW / 0.5); k++) box(0.05, 0.12, tD + 0.4, tx - tW / 2 + 0.1 + k * 0.5, 2.68, tz, pm, false);
      }
      // stol i stolice
      const fm = mat([0xf2f2f0, 0x3f4347, 0x8a6646][Math.floor(r() * 3)], { roughness: 0.6 });
      box(1.4, 0.05, 0.85, tx, 0.88, tz, fm);
      for (const px of [-0.55, 0.55]) for (const pz of [-0.32, 0.32]) box(0.05, 0.74, 0.05, tx + px, 0.51, tz + pz, fm, false);
      for (const pz of [-0.75, 0.75]) for (const px of [-0.35, 0.35]) {
        box(0.45, 0.04, 0.45, tx + px, 0.6, tz + pz, fm);
        box(0.45, 0.45, 0.04, tx + px, 0.84, tz + pz * 1.28, fm);
      }
    }
    // bazen u stražnjem dvorištu
    const yardBack = lotD - setback - d - tD;
    if (yardBack > 10 && r() < 0.3) {
      const pz = back * (d / 2 + tD + 1.5 + 2), px = lotCx * 0.3;
      box(7.4, 0.12, 4.0, px, 0.06, pz, mat(0xeeeae2, { tex: 'stone', roughness: 0.8 }), false);
      box(6.6, 0.04, 3.2, px, 0.11, pz, new THREE.MeshStandardMaterial({ color: 0x3aa6c8, roughness: 0.04, metalness: 0.1, emissive: 0x0a4a66, emissiveIntensity: 0.25 }), false);
    } else if (yardBack > 8 && r() < 0.5) {
      // vrtno spremište u kutu
      const sx = lotCx + (lotW / 2 - 2) * (r() < 0.5 ? -1 : 1), sz = zB - back * 2;
      box(2.2, 2.1, 1.8, sx, 1.05, sz, mat([0x7a5a3e, 0x5e7a55, 0x8a8d90][Math.floor(r() * 3)], { tex: 'slats', roughness: 0.8 }));
      box(2.5, 0.08, 2.1, sx, 2.15, sz, mat(0x3f4347, { roughness: 0.7 }));
    }
    // grmlje i cvjetna gredica uz pročelje
    const soil = mat(0x5e4a38, { tex: 'concrete', roughness: 1 });
    const bedZ = streetZ * (d / 2 + 0.6);
    for (const side of [-1, 1]) {
      const x0 = side < 0 ? -w / 2 + 0.2 : doorX + 1.0, x1 = side < 0 ? doorX - 1.0 : w / 2 - 0.2;
      if (x1 - x0 < 1.2) continue;
      if (gs * side > 0 && room > 2.6) continue;
      box(x1 - x0, 0.06, 0.9, (x0 + x1) / 2, 0.03, bedZ, soil, false);
      const L = [];
      for (let x = x0 + 0.4; x < x1 - 0.2; x += 0.75 + r() * 0.3) {
        const sz = 0.28 + r() * 0.16;
        L.push({ x, z: bedZ, w: sz * 2.6, h: sz * 2.3, rot: r() * 6, seed: L.length, color: new THREE.Color().setHSL(0.25 + r() * 0.08, 0.4, 0.3 + r() * 0.08).getHex() });
      }
      plantInstances(grp, 'bush', L);
    }
    return { drive: room > 2.6 ? am + xSign * gx : null, path: am + xSign * doorX };
  }

  // jednostavna susjedna kuća na svojoj parceli
  _neighbor(G, h, toW, ang, r, env, trees, free) {
    const lotW = h.a1 - h.a0;
    const w = Math.min(lotW - 6, 9 + r() * 4), d = 8 + r() * 3.5;
    const floors = h.farm ? 1 : r() < 0.45 ? 2 : 1;
    const H = floors * 2.9;
    const am = (h.a0 + h.a1) / 2 + (r() - 0.5) * (lotW - w - 6);
    const setback = 5 + r() * 3;
    const oc = h.across ? h.front + setback + d / 2 : h.front - setback - d / 2;
    const c = toW(am, oc);
    const grp = new THREE.Group();
    grp.position.set(c.x, 0, c.z);
    grp.rotation.y = -ang;
    G.add(grp);
    const walls = [0xf1ebe0, 0xe8dcc7, 0xdfe3e0, 0xf3e6d8, 0xd9cdbd, 0xece7df][Math.floor(r() * 6)];
    const roofC = [0xa5533a, 0x8c3b2a, 0x5e4033, 0x3f4347][Math.floor(r() * 4)];
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, H, d), mat(walls, { tex: 'plaster', roughness: 0.95 }));
    scaleBoxUV(body.geometry, w, H, d);
    body.position.y = H / 2;
    body.castShadow = body.receiveShadow = true;
    grp.add(body);
    // cokl
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.45, d + 0.06), mat(darker(walls, 0.35), { tex: 'plaster', roughness: 1 }));
    plinth.position.y = 0.225;
    plinth.receiveShadow = true;
    grp.add(plinth);
    // prozori (noću svijetle) s okvirom, klupčicom i ponekad škurama
    const win = new THREE.MeshStandardMaterial({ color: 0x33404b, roughness: 0.15, metalness: 0.2, emissive: 0xffcf8f, emissiveIntensity: 0 });
    this.nightMats.push({ m: win, e: 0.9 * (0.4 + r() * 0.6) });
    const frameM = mat([0xf4f4f2, 0xf4f4f2, 0x3f4347, 0x7a5236][Math.floor(r() * 4)], { roughness: 0.5 });
    const shutters = r() < 0.45 ? mat([0x5e7a55, 0x6b4a33, 0x8a9a9c, 0x3f4347][Math.floor(r() * 4)], { tex: 'slats', roughness: 0.8 }) : null;
    const sillM = mat(0xd8d4cc, { roughness: 0.7 });
    // lice kuće prema ulici: odredi se iz stvarnog položaja ulice u lokalnim koordinatama kuće
    grp.updateMatrix();
    const fw = toW(am, h.front);
    const streetZ = Math.sign(new THREE.Vector3(fw.x, 0, fw.z).applyMatrix4(grp.matrix.clone().invert()).z) || 1;
    const nWin = Math.max(2, Math.floor(w / 2.6));
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; grp.add(o); return o; };
    const gFrame = new THREE.BoxGeometry(1.22, 1.42, 0.07), gGlass = new THREE.BoxGeometry(1.06, 1.26, 0.04), gMul = new THREE.BoxGeometry(0.05, 1.26, 0.05);
    const gSill = new THREE.BoxGeometry(1.36, 0.05, 0.2), gSh = new THREE.BoxGeometry(0.6, 1.42, 0.04);
    const doorI = Math.floor(nWin / 2);
    const xAt = (i) => -w / 2 + 1.3 + i * ((w - 2.6) / Math.max(1, nWin - 1));
    for (let f = 0; f < floors; f++) {
      for (let i = 0; i < nWin; i++) {
        const x = xAt(i);
        for (const sz of [-1, 1]) {
          if (f === 0 && sz === streetZ && i === doorI) continue; // ulazna vrata
          const z = sz * (d / 2);
          const y = f * 2.9 + 1.55;
          add(gFrame, frameM, x, y, z + sz * 0.01);
          add(gGlass, win, x, y, z + sz * 0.03);
          add(gMul, frameM, x, y, z + sz * 0.05);
          add(gSill, sillM, x, y - 0.73, z + sz * 0.08);
          if (shutters) for (const sx of [-1, 1]) add(gSh, shutters, x + sx * 0.92, y, z + sz * 0.04);
        }
      }
    }
    // ulazna vrata s nadstrešnicom i stubom
    {
      const x = xAt(doorI);
      const z = streetZ * (d / 2);
      add(new THREE.BoxGeometry(1.2, 2.3, 0.08), frameM, x, 1.25, z + streetZ * 0.01);
      add(new THREE.BoxGeometry(1.0, 2.15, 0.06), mat([0x6b4a33, 0x3f4347, 0x2f4a5e, 0x8c3b2a][Math.floor(r() * 4)], { tex: 'slats', roughness: 0.6 }), x, 1.175, z + streetZ * 0.04);
      add(new THREE.BoxGeometry(1.8, 0.12, 0.9), mat(0xc9c1b2, { tex: 'stone' }), x, 0.06, z + streetZ * 0.45);
      add(new THREE.BoxGeometry(1.8, 0.08, 1.0), mat(roofC, { roughness: 0.7 }), x, 2.65, z + streetZ * 0.5);
    }
    // dvostrešni krov
    const pitch = 0.6, ov = 0.5;
    const rise = (d / 2 + ov) * pitch;
    const shape = new THREE.Shape([new THREE.Vector2(-d / 2 - ov, 0), new THREE.Vector2(d / 2 + ov, 0), new THREE.Vector2(0, rise)]);
    const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: w + 2 * ov, bevelEnabled: false }), mat(roofC, { tex: 'roof', roughness: 0.85 }));
    roof.rotation.y = Math.PI / 2;
    roof.position.set(-w / 2 - ov, H - ov * pitch, 0);
    roof.castShadow = true;
    grp.add(roof);
    // oluci, zabatne daske i dimnjak
    const gut = mat(0x8a8d8f, { metalness: 0.5, roughness: 0.4 });
    for (const sz of [-1, 1]) {
      const g2 = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, w + 2 * ov, 10), gut);
      g2.rotation.z = Math.PI / 2;
      g2.position.set(0, H - ov * pitch - 0.02, sz * (d / 2 + ov - 0.04));
      g2.castShadow = true;
      grp.add(g2);
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, H - ov * pitch, 8), gut);
      pipe.position.set(sz * (w / 2 - 0.15), (H - ov * pitch) / 2, sz * (d / 2 + 0.08));
      grp.add(pipe);
    }
    const bargeL = Math.hypot(d / 2 + ov, rise);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const bd = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.22, bargeL), mat(darker(roofC, 0.3), { roughness: 0.8 }));
      bd.position.set(sx * (w / 2 + ov), H - ov * pitch + rise / 2 - 0.04, (sz * (d / 2 + ov)) / 2);
      bd.rotation.x = sz * Math.atan2(rise, d / 2 + ov);
      grp.add(bd);
    }
    const chH = rise + 0.9;
    const ch = new THREE.Mesh(new THREE.BoxGeometry(0.55, chH, 0.55), mat(r() < 0.5 ? walls : 0x9a5a44, { tex: r() < 0.5 ? 'plaster' : 'brick', roughness: 0.95 }));
    ch.position.set(w * (r() - 0.5) * 0.6, H - ov * pitch + chH / 2, -d * 0.12);
    ch.castShadow = true;
    grp.add(ch);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.07, 0.7), mat(0x5a5a5a));
    cap.position.set(ch.position.x, ch.position.y + chH / 2 + 0.035, ch.position.z);
    grp.add(cap);
    // vrt: drvo ili dva

    for (let k = 0; k < (env === 'countryside' ? 0 : 2); k++) {
      const ta = env === 'suburb' ? (k ? h.a1 - 2 - r() * 2 : h.a0 + 2 + r() * 2) : h.a0 + 2 + r() * (lotW - 4);
      const dep = Math.min(Math.abs(h.o1 - h.o0), 30);
      const to = env === 'suburb' ? (h.across ? h.front + dep - 2.5 : h.front - dep + 2.5) : h.across ? h.front + setback + d + 3 + r() * 6 : h.front - setback - d - 3 - r() * 6;
      if (free(ta, to)) trees.push([ta, to, 0.8 + r() * 0.6, r()]);
    }
    // kutija samo kuće (bez dvorišta, ograde i vrta) – za zaklanjanje, sudar kamere i sunce
    grp.updateWorldMatrix(true, true);
    this.occl.push({ obj: grp, collide: true, box: new THREE.Box3().setFromObject(grp) });
    const yard = env === 'suburb' ? this._suburbYard(G, grp, h, w, d, H, am, oc, streetZ, toW, r, roofC, walls, xAt(doorI), setback, trees, free) : null;
    if (env === 'countryside') this._farmstead(G, grp, h, w, d, am, oc, streetZ, toW, r, trees, free);
    // živica uz ulicu
    if (env === 'suburb' && r() < 0.8) {
      // ograda ili živica uz ulicu s otvorima za prilaz i stazu
      const fo = h.front + (h.across ? 0.5 : -0.5);
      const gaps = [[yard.path - 0.8, yard.path + 0.8]];
      if (yard.drive != null) gaps.push([yard.drive - 1.9, yard.drive + 1.9]);
      gaps.sort((x, y) => x[0] - y[0]);
      const type = ['hedge', 'wood', 'metal', 'hedge'][Math.floor(r() * 4)];
      let a = h.a0 + 0.5;
      for (const [g0, g1] of [...gaps, [h.a1 - 0.5, h.a1 + 1]]) {
        if (g0 - a > 0.8) this._fence(G, toW(a, fo), toW(Math.min(g0, h.a1 - 0.5), fo), type, type === 'hedge' ? 1.1 : 1.0);
        a = Math.max(a, g1);
      }
    }
  }

  _trees(G, list) {
    if (!list.length) return;
    // 3 oblika listopadnog drveća + crnogorica; svaki oblik = instancirane mreže (drvo, jezgra, lišće)
    const kinds = [['tree', 0], ['tree', 1], ['tree', 2], ['conifer', 0]];
    const groups = kinds.map(() => []);
    for (const t of list) {
      const conifer = !t.st && t.k > 0.75;
      groups[conifer ? 3 : Math.floor((t.k * 997) % 3)].push(t);
    }
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
    const col = new THREE.Color();
    kinds.forEach(([kind, seed], gi) => {
      const L = groups[gi];
      if (!L.length) return;
      const p = plantParts(kind, seed);
      const lm = leafMat(0xffffff);
      const meshes = [];
      if (p.wood) meshes.push(['w', new THREE.InstancedMesh(p.wood, mat(0x5b4634, { roughness: 1 }), L.length)]);
      if (p.core) meshes.push(['c', new THREE.InstancedMesh(p.core, vcMat(0xffffff), L.length)]);
      if (p.leaves) {
        const lf = new THREE.InstancedMesh(p.leaves, lm.m, L.length);
        lf.customDepthMaterial = lm.dm;
        lf.userData.noAO = true;
        meshes.push(['l', lf]);
      }
      L.forEach((t, i) => {
        const s = t.s * 4 * 1.2;
        const w = kind === 'conifer' ? s * 0.8 : s * (0.85 + (t.k % 0.1));
        q.setFromEuler(new THREE.Euler(0, t.k * 40, 0));
        m4.compose(pos.set(t.x, 0, t.z), q, sc.set(w, s, w));
        if (kind === 'conifer') col.setHSL(0.3 + ((t.k * 7) % 1) * 0.04, 0.42, 0.11 + ((t.k * 5) % 1) * 0.05);
        else col.setHSL(0.22 + ((t.k * 7) % 1) * 0.08, 0.42 + ((t.k * 3) % 1) * 0.2, 0.3 + ((t.k * 5) % 1) * 0.08);
        for (const [k, m] of meshes) {
          m.setMatrixAt(i, m4);
          if (k !== 'w') m.setColorAt(i, col);
        }
        if (this.occl) this.occl.push({ local: new THREE.Box3(new THREE.Vector3(t.x - w * 0.45, 0, t.z - w * 0.45), new THREE.Vector3(t.x + w * 0.45, s * 1.05, t.z + w * 0.45)), inst: meshes.map(([, m]) => [m, i, i + 1]) });
      });
      for (const [, m] of meshes) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        G.add(m);
      }
    });
  }

  // ------------------------------------------------------------------ krov
  // Krov prati obris zgrade: pravokutni (i zakrenuti) obrisi rastave se na najveće pravokutnike
  // koji se preklapaju; svaki dobije svoje krovne plohe, a njihova presjecišta daju uvale (L, T, U kuće).
  _buildRoofs(p, maxH, style = {}) {
    const type = style.type || 'gable';
    const t = Math.tan(THREE.MathUtils.degToRad(clamp(style.pitch || 30, 5, 60)));
    const ov = clamp(style.overhang ?? 0.5, 0, 1.5);
    const color = style.color ? rgb(style.color) : 0xa5533a;
    this._roofColor = color;
    const WT = style.wt || 0.15; // pola debljine vanjskog zida (obris je po osi zida)
    const roofMat = roofCut(mat(color, { tex: 'roof', roughness: 0.85 }).clone(), 0, 1);
    const innerMat = roofCut(mat(0xf7f5f0, { roughness: 0.95, side: 'back' }).clone(), -0.2, 1);
    const fasciaMat = mat(darker(color, 0.35), { roughness: 0.8 });
    const wallMat = style.gable ? facadeMat(style.gable.kind, style.gable.color, true) : mat(0xece7df, { tex: 'plaster', roughness: 0.95, double: true });

    for (const o of p.outlines || []) {
      if (o.length < 3) continue;
      const poly = o.map(([x, y]) => ({ x, y }));
      // glavni smjer: najdulji brid
      let ang = 0, best = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l > best) { best = l; ang = Math.atan2(b.y - a.y, b.x - a.x); }
      }
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const toL = (q) => ({ x: q.x * ca + q.y * sa, y: -q.x * sa + q.y * ca });
      const toW = (u, v) => ({ x: u * ca - v * sa, z: u * sa + v * ca });
      const lp = poly.map(toL);
      const rectilinear = lp.every((a, i) => {
        const b = lp[(i + 1) % lp.length];
        const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
        return Math.min(dx, dy) < 0.03 * Math.max(dx, dy, 1e-6) + 0.005;
      });
      const inside = (u, v) => inPolygon(u, v, lp);

      // pravokutnici (u lokalnim koordinatama, po osi zida)
      let rects = [];
      if (rectilinear) rects = this._rectCover(lp);
      if (!rects.length) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const q of lp) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
        rects = [{ x0, x1, y0, y1 }];
      }
      // stranice na obrisu dobivaju prepust; unutarnje (ispod susjednog krila) ne
      const exterior = (r, side) => {
        const n = 8;
        for (let k = 0; k <= n; k++) {
          const f = 0.02 + (0.96 * k) / n;
          let u, v;
          if (side === 'x0') { u = r.x0 - 0.2; v = r.y0 + (r.y1 - r.y0) * f; }
          else if (side === 'x1') { u = r.x1 + 0.2; v = r.y0 + (r.y1 - r.y0) * f; }
          else if (side === 'y0') { v = r.y0 - 0.2; u = r.x0 + (r.x1 - r.x0) * f; }
          else { v = r.y1 + 0.2; u = r.x0 + (r.x1 - r.x0) * f; }
          if (inside(u, v)) return false;
        }
        return true;
      };
      // ravnine krova: H = a·u + b·v + c (visina iznad vrha zida)
      let all = [];
      let ux0 = Infinity, ux1 = -Infinity, vy0 = Infinity, vy1 = -Infinity;
      for (const r of rects) { ux0 = Math.min(ux0, r.x0); ux1 = Math.max(ux1, r.x1); vy0 = Math.min(vy0, r.y0); vy1 = Math.max(vy1, r.y1); }
      const shedAlongV = (vy1 - vy0 <= ux1 - ux0) !== !!style.turn;
      rects.forEach((r0, idx) => {
        const r = { x0: r0.x0 - WT, x1: r0.x1 + WT, y0: r0.y0 - WT, y1: r0.y1 + WT };
        const e = { x0: exterior(r0, 'x0') ? ov : 0, x1: exterior(r0, 'x1') ? ov : 0, y0: exterior(r0, 'y0') ? ov : 0, y1: exterior(r0, 'y1') ? ov : 0 };
        const ext = { x0: r.x0 - e.x0, x1: r.x1 + e.x1, y0: r.y0 - e.y0, y1: r.y1 + e.y1 };
        const longU = (r.x1 - r.x0 >= r.y1 - r.y0) !== !!style.turn;
        const planes = [];
        const lower = idx * 0.004; // krila na istoj visini ne smiju biti koplanarna (treperenje)
        if (type === 'shed') {
          if (shedAlongV) planes.push({ a: 0, b: -t, c: (vy1 + WT) * t - lower });
          else planes.push({ a: -t, b: 0, c: (ux1 + WT) * t - lower });
        } else {
          if (longU || type === 'hip') {
            planes.push({ a: 0, b: t, c: -r.y0 * t - lower }); // prednja
            planes.push({ a: 0, b: -t, c: r.y1 * t - lower }); // stražnja
          }
          if (!longU || type === 'hip') {
            planes.push({ a: t, b: 0, c: -r.x0 * t - lower });
            planes.push({ a: -t, b: 0, c: r.x1 * t - lower });
          }
        }
        all.push({ r, ext, planes });
      });
      if (type === 'shed') {
        // jedna ravnina preko cijele zgrade => jedan poligon (bez preklapanja)
        const pl = all[0].planes[0];
        all = [{ r: null, ext: { x0: ux0 - WT - ov, x1: ux1 + WT + ov, y0: vy0 - WT - ov, y1: vy1 + WT + ov }, planes: [pl], poly: this._offsetPoly(lp, WT + ov) }];
      }

      this.roofClip.push({ ca, sa, base: maxH, all, type });
      const g = new THREE.Group();
      g.position.y = maxH;
      const pos = [], uvs = [];
      const H = (pl, u, v) => pl.a * u + pl.b * v + pl.c;
      const addPoly = (pts, pl) => {
        // pts: lokalni [u, v] konveksnog ili jednostavnog poligona
        if (pts.length < 3) return;
        const tri = THREE.ShapeUtils.triangulateShape(pts.map(([u, v]) => new THREE.Vector2(u, v)), []);
        const nrm = Math.hypot(pl.a, pl.b) || 1;
        const du = -pl.a / nrm, dv = -pl.b / nrm; // smjer pada (za teksturu)
        for (const [i0, i1, i2] of tri) {
          // trokut mora gledati prema gore (vanjska ploha krova); inače zamijeni redoslijed
          const P = (k) => { const [u, v] = pts[k]; const w = toW(u, v); return new THREE.Vector3(w.x, H(pl, u, v), w.z); };
          const p0 = P(i0), p1 = P(i1), p2 = P(i2);
          const up = p1.clone().sub(p0).cross(p2.clone().sub(p0)).y >= 0;
          for (const k of up ? [i0, i1, i2] : [i0, i2, i1]) {
            const [u, v] = pts[k];
            const w = toW(u, v);
            pos.push(w.x, H(pl, u, v), w.z);
            const s = Math.hypot(1, Math.hypot(pl.a, pl.b));
            uvs.push((u * dv - v * du), (u * du + v * dv) * s);
          }
        }
      };
      const fascia = [];
      // je li rub ove plohe ispod krova drugog krila (unutar L/T spoja)
      const underOther = (u, v, pl) => {
        const h = H(pl, u, v);
        for (const R of all) {
          if (R.poly || u < R.ext.x0 - 1e-6 || u > R.ext.x1 + 1e-6 || v < R.ext.y0 - 1e-6 || v > R.ext.y1 + 1e-6) continue;
          let m = Infinity;
          for (const q of R.planes) m = Math.min(m, H(q, u, v));
          if (m > h + 0.01) return true;
        }
        return false;
      };
      for (const R of all) {
        for (let i = 0; i < R.planes.length; i++) {
          let pts = R.poly ? R.poly.map((q) => [q.x, q.y]) : [[R.ext.x0, R.ext.y0], [R.ext.x1, R.ext.y0], [R.ext.x1, R.ext.y1], [R.ext.x0, R.ext.y1]];
          const pi = R.planes[i];
          for (let j = 0; j < R.planes.length; j++) {
            if (j === i) continue;
            const pj = R.planes[j];
            // zadrži dio gdje je pi niža (pi − pj ≤ 0)
            pts = clipPoly(pts, (u, v) => H(pi, u, v) - H(pj, u, v) - 1e-9);
          }
          addPoly(pts, pi);
          // čeone daske uz rub krova (strehe i zabati)
          for (let k = 0; k < pts.length; k++) {
            const a = pts[k], b = pts[(k + 1) % pts.length];
            const onEdge = (q) => R.poly ? true : Math.abs(q[0] - R.ext.x0) < 1e-6 || Math.abs(q[0] - R.ext.x1) < 1e-6 || Math.abs(q[1] - R.ext.y0) < 1e-6 || Math.abs(q[1] - R.ext.y1) < 1e-6;
            const sameSide = R.poly ? true : (Math.abs(a[0] - b[0]) < 1e-6 && (Math.abs(a[0] - R.ext.x0) < 1e-6 || Math.abs(a[0] - R.ext.x1) < 1e-6)) || (Math.abs(a[1] - b[1]) < 1e-6 && (Math.abs(a[1] - R.ext.y0) < 1e-6 || Math.abs(a[1] - R.ext.y1) < 1e-6));
            if (onEdge(a) && onEdge(b) && sameSide) {
              // daska samo na dijelovima koji nisu ispod drugog krila
              const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
              const n = Math.max(1, Math.ceil(len / 0.1));
              let start = null;
              for (let q = 0; q <= n; q++) {
                const f0 = q / n, f1 = Math.min(1, (q + 1) / n);
                const fm = (f0 + f1) / 2;
                const ok = q < n && !underOther(a[0] + (b[0] - a[0]) * fm, a[1] + (b[1] - a[1]) * fm, pi);
                if (ok && start == null) start = f0;
                if (!ok && start != null) {
                  const P = (f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
                  fascia.push([P(start), P(f0), pi]);
                  start = null;
                }
              }
            }
          }
        }
      }
      if (type !== 'flat' && pos.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        geo.computeVertexNormals();
        const m = new THREE.Mesh(geo, roofMat);
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
        // donja strana: kosi strop (gips) 20 cm ispod pokrova
        const inner = new THREE.Mesh(geo, innerMat);
        inner.position.y = -0.2;
        inner.receiveShadow = true;
        g.add(inner);
        // čeone daske
        for (const [a, b, pl] of fascia) {
          const wa = toW(a[0], a[1]), wb = toW(b[0], b[1]);
          const ha = H(pl, a[0], a[1]), hb = H(pl, b[0], b[1]);
          const fg = new THREE.BufferGeometry();
          const d = 0.16;
          fg.setAttribute('position', new THREE.Float32BufferAttribute([
            wa.x, ha + 0.01, wa.z, wb.x, hb + 0.01, wb.z, wb.x, hb - d, wb.z,
            wa.x, ha + 0.01, wa.z, wb.x, hb - d, wb.z, wa.x, ha - d, wa.z,
          ], 3));
          fg.computeVertexNormals();
          const fm = new THREE.Mesh(fg, fasciaMat);
          fm.castShadow = true;
          g.add(fm);
        }
        // oluci uz strehe (vodoravni rubovi) i odvodne cijevi do tla na krajevima
        const gutMat = mat(style.gutter ? rgb(style.gutter) : 0x7d8184, { roughness: 0.45, metalness: 0.45 });
        const up = new THREE.Vector3(0, 1, 0);
        const tube = (A, B, r) => {
          const d = B.clone().sub(A);
          const L = d.length();
          if (L < 0.02) return;
          const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, 10), gutMat);
          m.position.copy(A).add(B).multiplyScalar(0.5);
          m.quaternion.setFromUnitVectors(up, d.normalize());
          m.castShadow = true;
          g.add(m);
        };
        let pipes = 0;
        for (const [a, b, pl] of fascia) {
          const ha = H(pl, a[0], a[1]), hb = H(pl, b[0], b[1]);
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (Math.abs(ha - hb) > 0.02 || len < 0.6) continue; // zabatni (kosi) rub nema oluk
          const gn = Math.hypot(pl.a, pl.b) || 1;
          const ou = -pl.a / gn, ov2 = -pl.b / gn; // smjer pada = prema van
          const off = (q, k) => { const w = toW(q[0] + ou * k, q[1] + ov2 * k); return w; };
          const y = ha - 0.2;
          const wa = off(a, 0.07), wb = off(b, 0.07);
          const A = new THREE.Vector3(wa.x, y, wa.z), B = new THREE.Vector3(wb.x, y, wb.z);
          tube(A, B, 0.065);
          // čep na krajevima
          for (const P of [A, B]) {
            const cap = new THREE.Mesh(new THREE.SphereGeometry(0.066, 10, 8), gutMat);
            cap.position.copy(P);
            g.add(cap);
          }
          if (len < 2 || pipes > 8) continue;
          // odvodna cijev na kraju streha (uz zid): spoj koso od oluka do zida, pa ravno do tla
          for (const [q, dir] of [[a, 1], [b, -1]]) {
            if (pipes > 8) break;
            const tx = (b[0] - a[0]) / len, ty = (b[1] - a[1]) / len;
            // cijev ide uz ugao zida: od kraja strehe se odmakne za prepust (do ugla) i još malo prema zidu
            const k = Math.min(ov + 0.15, len / 2 - 0.2);
            const qq = [q[0] + tx * dir * k, q[1] + ty * dir * k];
            const top = off(qq, 0.07), wall = off(qq, -ov + 0.07);
            // izljev ispod oluka, koljeno od 45° prema zidu, pa okomito do tla uz zid (s obujmicama)
            const T0 = new THREE.Vector3(top.x, y - 0.04, top.z);
            const T1 = new THREE.Vector3(top.x, y - 0.18, top.z);
            const hd = Math.hypot(wall.x - top.x, wall.z - top.z);
            const W0 = new THREE.Vector3(wall.x, y - 0.18 - hd, wall.z);
            const Gd = new THREE.Vector3(wall.x, -maxH + 0.05, wall.z);
            tube(T0, T1, 0.045);
            tube(T1, W0, 0.045);
            tube(W0, Gd, 0.045);
            for (const P of [T1, W0]) {
              const el = new THREE.Mesh(new THREE.SphereGeometry(0.047, 10, 8), gutMat);
              el.position.copy(P);
              g.add(el);
            }
            for (let yy = W0.y - 0.6; yy > Gd.y + 0.6; yy -= 1.4) {
              const cl = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 10), gutMat);
              cl.position.set(wall.x, yy, wall.z);
              g.add(cl);
            }
            const shoe = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.15, 10), gutMat);
            shoe.position.set(wall.x, -maxH + 0.12, wall.z);
            g.add(shoe);
            pipes++;
          }
        }
      }

      // visina krova u točki (najviša ploha iznad nje)
      const roofH = (u, v) => {
        let best = -Infinity;
        for (const R of all) {
          if (!R.poly && (u < R.ext.x0 - 1e-6 || u > R.ext.x1 + 1e-6 || v < R.ext.y0 - 1e-6 || v > R.ext.y1 + 1e-6)) continue;
          let h = Infinity;
          for (const pl of R.planes) h = Math.min(h, H(pl, u, v));
          best = Math.max(best, h);
        }
        return best;
      };

      if (type === 'flat') {
        // ravni krov: ploča s atikom
        const outer = this._offsetPoly(lp, WT + Math.min(ov, 0.25));
        const shape = new THREE.Shape(outer.map((q) => new THREE.Vector2(q.x, q.y)));
        const slab = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: false });
        slab.rotateX(Math.PI / 2);
        const sm = new THREE.Mesh(slab, mat(0xd8d2c8, { tex: 'plaster', roughness: 0.95 }));
        sm.position.y = 0.22;
        sm.rotation.y = -ang;
        sm.castShadow = true;
        sm.receiveShadow = true;
        const holder = new THREE.Group();
        holder.add(sm);
        g.add(holder);
        const top = this._offsetPoly(lp, WT + Math.min(ov, 0.25) - 0.02);
        const roofTop = new THREE.Shape(top.map((q) => new THREE.Vector2(q.x, q.y)));
        const inner = this._offsetPoly(lp, WT + Math.min(ov, 0.25) - 0.2);
        roofTop.holes.push(new THREE.Path(inner.map((q) => new THREE.Vector2(q.x, q.y)).reverse()));
        const parapet = new THREE.ExtrudeGeometry(roofTop, { depth: 0.45, bevelEnabled: false });
        parapet.rotateX(Math.PI / 2);
        const pm = new THREE.Mesh(parapet, mat(0xece7df, { tex: 'plaster', roughness: 0.95 }));
        pm.position.y = 0.22 + 0.45;
        pm.rotation.y = -ang;
        pm.castShadow = true;
        g.add(pm);
        // pokrov (šljunak/membrana)
        const cover = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(inner.map((q) => new THREE.Vector2(q.x, q.y)))).rotateX(Math.PI / 2), mat(color, { roughness: 1 }));
        cover.position.y = 0.226;
        cover.rotation.y = -ang;
        cover.receiveShadow = true;
        g.add(cover);
      } else if (!style.attic) {
        // zabati: zid od vrha zida do krova uz svaki brid obrisa (vanjsko lice zida)
        const face = this._offsetPoly(lp, WT);
        for (let i = 0; i < face.length; i++) {
          const a = face[i], b = face[(i + 1) % face.length];
          const L = Math.hypot(b.x - a.x, b.y - a.y);
          if (L < 0.05) continue;
          const n = Math.max(2, Math.ceil(L / 0.05));
          const top = [];
          for (let k = 0; k <= n; k++) {
            const f = k / n;
            const u = a.x + (b.x - a.x) * f, v = a.y + (b.y - a.y) * f;
            top.push([f * L, Math.max(0, roofH(u, v) - 0.005)]);
          }
          if (Math.max(...top.map((q) => q[1])) < 0.02) continue;
          const sh = new THREE.Shape();
          sh.moveTo(0, 0);
          for (const [x, y] of top) sh.lineTo(x, y);
          sh.lineTo(L, 0);
          sh.closePath();
          const gm = new THREE.Mesh(new THREE.ShapeGeometry(sh), wallMat);
          const wa = toW(a.x, a.y), wb = toW(b.x, b.y);
          gm.position.set(wa.x, 0, wa.z);
          gm.rotation.y = -Math.atan2(wb.z - wa.z, wb.x - wa.x);
          gm.castShadow = true;
          gm.receiveShadow = true;
          g.add(gm);
        }
      }
      this.world.add(g);
      this.roofs.push(g);
    }
  }

  // krovne plohe u uniforme shadera za rezanje
  _roofUniforms() {
    let n = 0;
    for (const R of this.roofClip || []) {
      if (R.type === 'flat') continue;
      for (const q of R.all) {
        if (n >= ROOF_MAX) break;
        roofU.uRA.value[n].set(q.ext.x0, q.ext.x1, q.ext.y0, q.ext.y1);
        roofU.uRB.value[n].set(R.ca, R.sa, R.base, Math.min(4, q.planes.length));
        for (let k = 0; k < 4; k++) {
          const pl = q.planes[k];
          if (pl) roofU.uRP.value[n * 4 + k].set(pl.a, pl.b, pl.c, 0);
        }
        n++;
      }
    }
    roofU.uRN.value = n;
  }

  // visina pokrova (svjetska y) iznad točke; -Infinity ako tu nema kosog krova
  _roofTop(x, z) {
    let best = -Infinity;
    for (const R of this.roofClip || []) {
      if (R.type === 'flat') continue;
      const u = R.ca * x + R.sa * z, v = -R.sa * x + R.ca * z;
      for (const q of R.all) {
        if (u < q.ext.x0 - 1e-3 || u > q.ext.x1 + 1e-3 || v < q.ext.y0 - 1e-3 || v > q.ext.y1 + 1e-3) continue;
        let h = Infinity;
        for (const pl of q.planes) h = Math.min(h, pl.a * u + pl.b * v + pl.c);
        best = Math.max(best, R.base + h);
      }
    }
    return best;
  }

  // ploha krova koja vlada točkom: { y, A, B } za y = A·x + B·z + C (svjetske koordinate)
  _roofPlaneAt(x, z) {
    let best = null;
    for (const R of this.roofClip || []) {
      if (R.type === 'flat') continue;
      const u = R.ca * x + R.sa * z, v = -R.sa * x + R.ca * z;
      for (const q of R.all) {
        if (u < q.ext.x0 - 1e-3 || u > q.ext.x1 + 1e-3 || v < q.ext.y0 - 1e-3 || v > q.ext.y1 + 1e-3) continue;
        let h = Infinity, pl = null;
        for (const c of q.planes) { const hc = c.a * u + c.b * v + c.c; if (hc < h) { h = hc; pl = c; } }
        if (pl && (!best || R.base + h > best.y)) best = { y: R.base + h, A: pl.a * R.ca - pl.b * R.sa, B: pl.a * R.sa + pl.b * R.ca };
      }
    }
    return best;
  }

  // najviša točka krova iznad zida (uzorci duž zida)
  _roofTopOver(A, B) {
    let m = -Infinity;
    for (let k = 0; k <= 20; k++) {
      const f = k / 20;
      m = Math.max(m, this._roofTop(A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f));
    }
    return Number.isFinite(m) ? m : 0;
  }

  // je li točka pogotka u odrezanom (nevidljivom) dijelu zida potkrovlja
  _cutAway(h) {
    const off = h.object.material?.userData?.roofOff ?? (Array.isArray(h.object.material) ? h.object.material[0]?.userData?.roofOff : undefined);
    if (off == null) return false;
    const r = this._roofTop(h.point.x, h.point.z);
    return r > -1e4 && h.point.y > r + off;
  }

  // ravnine krova iznad točke (x, z) kao ravnine rezanja: zadrži ono ispod kosog stropa
  _roofClipAt(x, z) {
    for (const R of this.roofClip || []) {
      const u = R.ca * x + R.sa * z, v = -R.sa * x + R.ca * z;
      let rect = null;
      for (const q of R.all) {
        if (q.poly || (u >= q.ext.x0 - 1e-3 && u <= q.ext.x1 + 1e-3 && v >= q.ext.y0 - 1e-3 && v <= q.ext.y1 + 1e-3)) { rect = q; break; }
      }
      if (!rect || R.type === 'flat') continue;
      return rect.planes.map((pl) => {
        const A = pl.a * R.ca - pl.b * R.sa, B = pl.a * R.sa + pl.b * R.ca, C = R.base + pl.c - 0.2;
        return new THREE.Plane(new THREE.Vector3(A, -1, B), C).normalize();
      });
    }
    return null;
  }

  // pomak pravokutnog poligona prema van za d (lokalne koordinate)
  _offsetPoly(pts, d) {
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a.x * b.y - b.x * a.y; }
    const s = area > 0 ? 1 : -1; // CCW => vanjska normala desno od smjera
    const n = pts.length, out = [];
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
      const e1 = norm2(p1.x - p0.x, p1.y - p0.y), e2 = norm2(p2.x - p1.x, p2.y - p1.y);
      const n1 = { x: e1.y * s, y: -e1.x * s }, n2 = { x: e2.y * s, y: -e2.x * s };
      const bx = n1.x + n2.x, by = n1.y + n2.y;
      const bl = Math.hypot(bx, by) || 1;
      const cos = (n1.x * bx + n1.y * by) / bl;
      const k = d / Math.max(0.2, cos);
      out.push({ x: p1.x + (bx / bl) * k, y: p1.y + (by / bl) * k });
    }
    return out;
  }

  // najveći pravokutnici (koji se smiju preklapati) što zajedno pokrivaju pravokutni poligon
  _rectCover(lp) {
    const snap = (v) => Math.round(v * 100) / 100;
    const xs = [...new Set(lp.map((q) => snap(q.x)))].sort((a, b) => a - b);
    const ys = [...new Set(lp.map((q) => snap(q.y)))].sort((a, b) => a - b);
    const nx = xs.length - 1, ny = ys.length - 1;
    if (nx < 1 || ny < 1 || nx * ny > 900) return [];
    const cell = [];
    for (let i = 0; i < nx; i++) {
      cell.push([]);
      for (let j = 0; j < ny; j++) cell[i].push(inPolygon((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2, lp));
    }
    // svi maksimalni pravokutnici
    const cand = [];
    for (let j0 = 0; j0 < ny; j0++) {
      for (let j1 = j0; j1 < ny; j1++) {
        let i = 0;
        while (i < nx) {
          const ok = (ii) => { for (let j = j0; j <= j1; j++) if (!cell[ii][j]) return false; return true; };
          if (!ok(i)) { i++; continue; }
          let k = i;
          while (k + 1 < nx && ok(k + 1)) k++;
          cand.push({ i0: i, i1: k, j0, j1 });
          i = k + 1;
        }
      }
    }
    const contains = (a, b) => a.i0 <= b.i0 && a.i1 >= b.i1 && a.j0 <= b.j0 && a.j1 >= b.j1;
    const maximal = cand.filter((c) => !cand.some((d) => d !== c && contains(d, c) && !(contains(c, d))));
    const area = (c) => (xs[c.i1 + 1] - xs[c.i0]) * (ys[c.j1 + 1] - ys[c.j0]);
    // pohlepno pokrivanje: najveći doprinos nepokrivenih ćelija
    const covered = cell.map((col) => col.map(() => false));
    const out = [];
    for (let guard = 0; guard < 40; guard++) {
      let bestC = null, bestGain = 0;
      for (const c of maximal) {
        let gain = 0;
        for (let i = c.i0; i <= c.i1; i++) for (let j = c.j0; j <= c.j1; j++) if (!covered[i][j]) gain += (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
        if (gain > bestGain + 1e-9 || (Math.abs(gain - bestGain) < 1e-9 && bestC && area(c) > area(bestC))) { bestGain = gain; bestC = c; }
      }
      if (!bestC || bestGain < 1e-6) break;
      for (let i = bestC.i0; i <= bestC.i1; i++) for (let j = bestC.j0; j <= bestC.j1; j++) covered[i][j] = true;
      out.push({ x0: xs[bestC.i0], x1: xs[bestC.i1 + 1], y0: ys[bestC.j0], y1: ys[bestC.j1 + 1] });
    }
    return out;
  }

  _updateSelectionHelper() {
    if (this.selHelper) {
      this.selHelper.parent?.remove(this.selHelper);
      this.selHelper.geometry.dispose();
      this.selHelper = null;
    }
    if (this.mode === 'walk') return;
    const { kind, id } = this.selection;
    let parent = null, geo = null, y = 0, x = 0;
    if (kind === 'item' && this.itemGroups.has(id)) {
      parent = this.itemGroups.get(id);
      const it = parent.userData.data;
      // visina okvira prema stvarnom modelu (zidna ogledala, zavjese, viseće lampe nisu na podu)
      let y0 = 0, y1 = Math.max(it.h, 0.02);
      const bb = new THREE.Box3().setFromObject(parent);
      if (!bb.isEmpty()) {
        const gy = parent.getWorldPosition(new THREE.Vector3()).y;
        y0 = bb.min.y - gy;
        y1 = bb.max.y - gy;
      }
      geo = new THREE.BoxGeometry(it.w + 0.04, Math.max(y1 - y0, 0.02) + 0.04, it.d + 0.04);
      y = (y0 + y1) / 2;
    } else if (kind === 'wall' && this.wallGroups.has(id)) {
      parent = this.wallGroups.get(id);
      const u = parent.userData;
      geo = new THREE.BoxGeometry(u.L + u.ea + u.eb + 0.03, u.H + 0.03, u.T + 0.03);
      x = (u.L + u.eb - u.ea) / 2;
      y = u.H / 2;
    }
    if (!parent) return;
    const h = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.95 }));
    h.renderOrder = 999;
    h.position.set(x, y, 0);
    geo.dispose();
    parent.add(h);
    this.selHelper = h;
  }

  // ------------------------------------------------------------------ odabir i povlačenje
  _ndc(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  _pick(e) {
    this.raycaster.setFromCamera(this._ndc(e), this.camera);
    const hits = this.raycaster.intersectObjects(this.world.children, true);
    for (const h of hits) {
      if (!h.object.visible || this._cutAway(h)) continue;
      let o = h.object;
      while (o && !o.userData?.kind) o = o.parent;
      if (o && o.userData.kind) return { kind: o.userData.kind, id: o.userData.id, obj: o, point: h.point };
    }
    return null;
  }

  _groundAt(e) {
    this.raycaster.setFromCamera(this._ndc(e), this.camera);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.fy), p) ? p : null;
  }

  /// W A S D / strelice u pogledu izvana: pomak po terenu u smjeru gledanja (Shift = brže).
  _orbitKeys(dt) {
    if (!this.keys.size) return;
    const k = this.keys;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const sd = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    if (!f && !sd) return;
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const dist = this.camera.position.distanceTo(this.orbit.target);
    const speed = clamp(dist * 0.9, 3, 60) * (this._shift ? 2.5 : 1);
    const mv = fwd.multiplyScalar(f).add(right.multiplyScalar(sd)).normalize().multiplyScalar(speed * dt);
    this.camera.position.add(mv);
    this.orbit.target.add(mv);
  }

  /// Pogled izvana ostaje u okolini (±200 m) i iznad tla.
  _clampOrbit() {
    const t = this.orbit.target;
    const cx = clamp(t.x, -200, 200), cz = clamp(t.z, -200, 200), cy = clamp(t.y, -6, 40);
    if (cx !== t.x || cz !== t.z || cy !== t.y) {
      const d = new THREE.Vector3(cx - t.x, cy - t.y, cz - t.z);
      t.add(d);
      this.camera.position.add(d);
    }
    const minY = (this.fy || 0) + 0.25;
    if (this.camera.position.y < minY) this.camera.position.y = minY;
  }

  _bindPointer() {
    const el = this.renderer.domElement;
    el.addEventListener('wheel', (e) => {
      if (this.mode === 'orbit' && this.orbit.enabled && e.deltaY < 0) {
        // kad je kamera već uz točku, kotačić je nosi dalje naprijed (prema mišu) umjesto da zapne
        const dist = this.camera.position.distanceTo(this.orbit.target);
        if (dist < this.orbit.minDistance * 1.6) {
          const r = el.getBoundingClientRect();
          const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
          this.raycaster.setFromCamera(ndc, this.camera);
          const dir = this.raycaster.ray.direction.clone();
          const step = 0.9 * Math.min(3, Math.abs(e.deltaY) / 100);
          this.camera.position.addScaledVector(dir, step);
          this.orbit.target.addScaledVector(dir, step);
          this._clampOrbit();
        }
        return;
      }
      if (this.mode !== 'third') return;
      e.preventDefault();
      this.tp.dist = clamp(this.tp.dist * Math.exp(e.deltaY / 600), 1.4, 12);
    }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      this.kbd = true;
      if (this.mode === 'third') {
        if (e.pointerType === 'touch') { this._touchStart(e); return; }
        this.tpDrag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, id: e.pointerId };
        try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        return;
      }
      if (this.mode === 'walk') {
        if (e.pointerType === 'touch') { this._touchStart(e); return; }
        if (!this.fpv.isLocked) this.fpv.lock();
        else if (e.button === 0 && !this._measureAt(new THREE.Vector2(0, 0))) this._interact();
        return;
      }
      if (e.button !== 0) return;
      this.down = { x: e.clientX, y: e.clientY };
      const hit = this._pick(e);
      this.down.hit = hit;
      if (hit && hit.kind === 'item' && this.selection.kind === 'item' && this.selection.id === hit.id) {
        const g0 = this._groundAt(e);
        if (g0) {
          this.orbit.enabled = false;
          this.dragItem = { g: hit.obj, start: hit.obj.position.clone(), g0, id: hit.id, pid: e.pointerId };
          el.setPointerCapture(e.pointerId);
        }
      }
    }, { capture: true });
    el.addEventListener('pointermove', (e) => {
      if (this.mode === 'third') {
        if (e.pointerType === 'touch') { this._touchMove(e); return; }
        const d = this.tpDrag;
        if (!d) return;
        this.tp.yaw -= (e.clientX - d.x) * 0.006;
        this.tp.pitch = clamp(this.tp.pitch + (e.clientY - d.y) * 0.005, 0.05, 1.35);
        d.x = e.clientX;
        d.y = e.clientY;
        return;
      }
      if (this.mode === 'walk') { if (e.pointerType === 'touch') this._touchMove(e); return; }
      const d = this.dragItem;
      if (!d) return;
      const p = this._groundAt(e);
      if (!p) return;
      const nx = Math.round((d.start.x + p.x - d.g0.x) * 100) / 100;
      const nz = Math.round((d.start.z + p.z - d.g0.z) * 100) / 100;
      d.g.position.x = nx;
      d.g.position.z = nz;
      d.moved = true;
    });
    const up = (e) => {
      if (this.mode === 'third') {
        if (e.pointerType === 'touch') { this._touchEnd(e); return; }
        const td = this.tpDrag;
        this.tpDrag = null;
        if (td && this.meas?.on && Math.hypot(e.clientX - td.sx, e.clientY - td.sy) < 5) this._measureAt(this._ndc(e));
        return;
      }
      if (this.mode === 'walk') { if (e.pointerType === 'touch') this._touchEnd(e); return; }
      const d = this.dragItem;
      if (d) {
        this.dragItem = null;
        this.orbit.enabled = true;
        try { el.releasePointerCapture(d.pid); } catch (_) { /* ignore */ }
        if (d.moved) {
          this.down = null;
          this.emit('move', { id: d.id, x: d.g.position.x, y: d.g.position.z });
          return;
        }
      }
      const dn = this.down;
      this.down = null;
      if (!dn) return;
      if (Math.hypot(e.clientX - dn.x, e.clientY - dn.y) > 5) return;
      if (this._measureAt(this._ndc(e))) return;
      const hit = dn.hit;
      if (hit && (hit.kind === 'item' || hit.kind === 'wall' || hit.kind === 'room')) this.emit('select', { kind: hit.kind, id: hit.id });
      else this.emit('select', { kind: '', id: '' });
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => {
      if (this.mode !== 'orbit') return;
      this.raycaster.setFromCamera(this._ndc(e), this.camera);
      const I = this._interHit(this.raycaster, 80);
      if (I) this._toggle(I);
    });
  }

  _touchStart(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < r.width / 2 && !this.touch.move) {
      this.touch.move = { id: e.pointerId, x, y };
      Object.assign(this.stick.style, { left: x + 'px', top: y + 'px', display: 'block' });
      Object.assign(this.knob.style, { left: x + 'px', top: y + 'px', display: 'block' });
    } else if (!this.touch.look) {
      this.touch.look = { id: e.pointerId, x, y, sx: x, sy: y, t0: performance.now(), cx: e.clientX, cy: e.clientY };
    }
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    this._updateHint();
  }

  _touchMove(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const t = this.touch;
    if (t.move && t.move.id === e.pointerId) {
      let dx = x - t.move.x, dy = y - t.move.y;
      const len = Math.hypot(dx, dy);
      if (len > 44) { dx = (dx / len) * 44; dy = (dy / len) * 44; }
      t.vx = dx / 44;
      t.vz = dy / 44;
      Object.assign(this.knob.style, { left: t.move.x + dx + 'px', top: t.move.y + dy + 'px' });
    } else if (t.look && t.look.id === e.pointerId) {
      const dx = x - t.look.x, dy = y - t.look.y;
      t.look.x = x;
      t.look.y = y;
      if (this.mode === 'third') {
        this.tp.yaw -= dx * 0.007;
        this.tp.pitch = clamp(this.tp.pitch + dy * 0.006, 0.05, 1.35);
        return;
      }
      const eu = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(this.camera.quaternion);
      eu.y -= dx * 0.005;
      eu.x = clamp(eu.x - dy * 0.005, -1.3, 1.3);
      this.camera.quaternion.setFromEuler(eu);
    }
  }

  _touchEnd(e) {
    const t = this.touch;
    if (t.move && t.move.id === e.pointerId) {
      t.move = null;
      t.vx = t.vz = 0;
      this.stick.style.display = this.knob.style.display = 'none';
    }
    if (t.look && t.look.id === e.pointerId) {
      const L = t.look;
      t.look = null;
      if (performance.now() - L.t0 < 300 && Math.hypot(L.x - L.sx, L.y - L.sy) < 8) {
        if (this._measureAt(this._ndc({ clientX: L.cx, clientY: L.cy }))) { /* mjerenje */ }
        else if (this.mode === 'third') this._interact();
        else {
          this.raycaster.setFromCamera(this._ndc({ clientX: L.cx, clientY: L.cy }), this.camera);
          const I = this._interHit(this.raycaster, 2.8);
          if (I) this._toggle(I);
        }
      }
    }
    this._updateHint();
  }

  // ------------------------------------------------------------------ otvaranje i paljenje
  // roots: objekti čiji se pogodak računa kao ovaj element; parts: {o, prop, delta} ili {mat, emi, light, li}
  _register(id, roots, info, parts) {
    const st = this.openState.has(id) ? this.openState.get(id) : info.def || 0;
    const I = { id, noun: info.noun, light: !!info.light, links: info.links, t: st, target: st, parts: [] };
    for (const p of parts) {
      if (p.o) {
        const key = p.prop === 'ry' ? ['rotation', 'y'] : p.prop === 'rx' ? ['rotation', 'x'] : p.prop === 'pz' ? ['position', 'z'] : p.prop === 'sy' ? ['scale', 'y'] : p.prop === 'py' ? ['position', 'y'] : ['position', 'x'];
        I.parts.push({ ...p, key, base: p.o[key[0]][key[1]] });
      } else I.parts.push(p);
    }
    for (const r of roots) r.userData.inter = I;
    this._applyInter(I);
    if (!this._passive) this.inters.push(I);
    return I;
  }

  // škure (dva krila na fasadi) ili roleta (u vanjskoj špaleti); otvaraju se kao prozor
  _shade(o, g, s, e, sill, topY, T, sideN0) {
    const W = e - s, h = topY - sill;
    const col = o.shadeColor != null ? o.shadeColor : o.shade === 'roleta' ? 0xffd8d8d2 : 0xff4f6b4a;
    const m = mat(col, { roughness: 0.6 });
    const ext = -sideN0;
    if (o.shade === 'roleta') {
      // vodilice
      for (const x of [s + 0.012, e - 0.012]) {
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.024, h, 0.04), mat(0xb9b9b4, { roughness: 0.5, metalness: 0.3 }));
        v.position.set(x, sill + h / 2, ext * (T / 2 - 0.03));
        g.add(v);
      }
      const pv = new THREE.Group();
      pv.position.set((s + e) / 2, topY, ext * (T / 2 - 0.03));
      const geo = new THREE.BoxGeometry(W - 0.03, h, 0.012);
      geo.translate(0, -h / 2, 0);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (W / 0.16), uv.getY(i) * (h / 0.16));
      const c = new THREE.Mesh(geo, mat(col, { tex: 'slats', roughness: 0.6 }));
      c.castShadow = true;
      pv.add(c);
      pv.scale.y = 1;
      g.add(pv);
      this._register(o.id + ':shade', [pv], { noun: 'roletu', def: 1 }, [{ o: pv, prop: 'sy', delta: -0.97 }]);
      return;
    }
    // škure: dva krila s lamelama, šarke na rubovima otvora, na vanjskom licu zida
    const z = ext * (T / 2 + 0.022);
    const leaves = [], parts = [];
    for (const dir of [1, -1]) {
      const pv = new THREE.Group();
      pv.position.set(dir > 0 ? s : e, sill, z);
      const lw = W / 2;
      const x0 = dir > 0 ? 0 : -lw;
      const add = (w, hh, x, y, d = 0.03) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d), m);
        b.position.set(x, y, 0);
        b.castShadow = true;
        pv.add(b);
      };
      add(0.05, h, x0 + 0.025, h / 2);
      add(0.05, h, x0 + lw - 0.025, h / 2);
      add(lw - 0.1, 0.06, x0 + lw / 2, 0.03);
      add(lw - 0.1, 0.06, x0 + lw / 2, h - 0.03);
      const n = Math.max(4, Math.round((h - 0.12) / 0.06));
      for (let i = 0; i < n; i++) {
        const sl = new THREE.Mesh(new THREE.BoxGeometry(lw - 0.1, 0.05, 0.008), m);
        sl.position.set(x0 + lw / 2, 0.06 + (i + 0.5) * ((h - 0.12) / n), 0);
        sl.rotation.x = 0.6;
        pv.add(sl);
      }
      g.add(pv);
      leaves.push(pv);
      parts.push({ o: pv, prop: 'ry', delta: (dir > 0 ? 1 : -1) * ext * -Math.PI * 0.96 });
    }
    // zatvorene škure: krila u ravnini otvora; otvorene (zadano): uz fasadu
    this._register(o.id + ':shade', leaves, { noun: 'škure', def: 1 }, parts);
  }

  _applyInter(I) {
    const e = I.t < 0.5 ? 2 * I.t * I.t : 1 - Math.pow(-2 * I.t + 2, 2) / 2; // glatko
    for (const p of I.parts) {
      if (p.o) p.o[p.key[0]][p.key[1]] = p.base + p.delta * e;
      if (p.mat) p.mat.emissiveIntensity = p.emi * I.t;
      if (p.light) p.light.intensity = (p.li || 0) * I.t;
    }
  }

  _toggle(I) {
    if (I.links) {
      // prekidač: pali/gasi sva spojena svjetla zajedno
      const L = this.inters.filter((J) => I.links.includes(J.id));
      const on = L.some((J) => J.target > 0.5);
      for (const J of L) {
        J.target = on ? 0 : 1;
        this.openState.set(J.id, J.target);
      }
      I.target = on ? 0 : 1;
      this.openState.set(I.id, I.target);
      return;
    }
    I.target = I.target > 0.5 ? 0 : 1;
    this.openState.set(I.id, I.target);
  }

  _label(I) {
    const on = I.links ? this.inters.some((J) => I.links.includes(J.id) && J.target > 0.5) : I.target > 0.5;
    if (I.light) return (on ? 'Ugasi ' : 'Upali ') + I.noun;
    return (on ? 'Zatvori ' : 'Otvori ') + I.noun;
  }

  // prvi element u smjeru zrake (zidovi i namještaj zaklanjaju)
  _interHit(ray, max) {
    ray.far = max;
    const hits = ray.intersectObjects(this.world.children, true);
    ray.far = Infinity;
    for (const h of hits) {
      let o = h.object;
      if (this._cutAway(h)) continue;
      if (!o.visible && !o.userData.inter) continue;
      let vis = true;
      for (let q = o; q; q = q.parent) if (q !== o && !q.visible) { vis = false; break; }
      if (!vis) continue;
      while (o && !o.userData.inter) o = o.parent;
      if (o) return o.userData.inter;
      if (!h.object.material?.transparent) return null; // zid ili neprozirni objekt ispred
    }
    return null;
  }

  // što je ispred promatrača (prvo lice: sredina ekrana; treće lice: najbliže ispred lika)
  _target() {
    if (this.mode === 'walk') {
      this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
      return this._interHit(this.raycaster, 2.8);
    }
    if (this.mode === 'third') {
      const tp = this.tp;
      const hx = Math.sin(tp.heading), hz = Math.cos(tp.heading);
      const o = new THREE.Vector3(tp.x - hx * 0.2, this.fy + (tp.off || 0) + 1.1, tp.z - hz * 0.2);
      let best = null;
      for (const da of [0, -0.35, 0.35, -0.7, 0.7]) {
        const a = tp.heading + da;
        this.raycaster.set(o, new THREE.Vector3(Math.sin(a), -0.15, Math.cos(a)).normalize());
        best = this._interHit(this.raycaster, 2.2);
        if (best) break;
      }
      return best;
    }
    return null;
  }

  _interact() {
    if (this.seated) return this._standUp();
    const I = this._target();
    if (I) return this._toggle(I);
    const g = this._seatTarget();
    if (g) this._sit(g);
  }

  _animateInters(dt) {
    for (const I of this.inters) {
      if (I.t === I.target) continue;
      const step = dt * 2.6;
      I.t = I.target > I.t ? Math.min(I.target, I.t + step) : Math.max(I.target, I.t - step);
      this._applyInter(I);
    }
    // natpis „E – Otvori vrata”
    if (this.mode !== 'orbit') {
      const now = performance.now();
      if (now - this.aimAt > 120) {
        this.aimAt = now;
        const active = this.mode === 'third' || this.fpv.isLocked || this.touch.look || this.touch.move;
        const I = active ? this._target() : null;
        let label = I ? this._label(I) : '';
        if (this.seated) label = 'Ustani';
        else if (!I && active) {
          const g = this._seatTarget();
          if (g) label = this._seatInfo(g.userData.data).lie ? 'Lezi' : 'Sjedni';
        }
        if (label !== this.aim) {
          this.aim = label;
          this._updateHint();
        }
      }
    } else if (this.aim) {
      this.aim = null;
      this._updateHint();
    }
  }

  // ------------------------------------------------------------------ šetnja
  _spawn() {
    const p = this.plan || {};
    const rooms = (p.rooms || []).slice().sort((a, b) => (b.area || 0) - (a.area || 0));
    let x, z;
    if (rooms.length) {
      x = rooms[0].cx;
      z = rooms[0].cy;
    } else {
      const b = this._bounds();
      x = (b.min.x + b.max.x) / 2;
      z = (b.min.z + b.max.z) / 2;
    }
    if (this.mode === 'third') {
      const v = this._bestView(x, z);
      this._placeAvatar(v.x, v.z, Math.atan2(v.dx, v.dz));
    } else {
      this._placeViewer(x, z);
    }
    this._emitPose(true);
  }

  // visina stuba ispod točke (x, z) u odnosu na pod aktivne etaže; dir: +1 = vrh stubišta, −1 = dno stubišta odozgo
  _stairs(x, z) {
    const p = this.plan || {};
    const local = (it) => {
      const r = it.rotation || 0, dx = x - it.x, dz = z - it.y;
      return { lx: dx * Math.cos(r) + dz * Math.sin(r), lz: -dx * Math.sin(r) + dz * Math.cos(r) };
    };
    for (const it of p.items || []) {
      if (!STAIRS.has(it.shape)) continue;
      const { lx, lz } = local(it);
      const k = stairProgress(it, lx, lz, false); // 0 dno, 1 vrh
      if (k === null) continue;
      return { off: k * it.h, dir: p.hasAbove && k > 0.9 ? 1 : 0 };
    }
    for (const it of p.stairsBelow || []) {
      const { lx, lz } = local(it);
      const k = stairProgress(it, lx, lz, true);
      if (k === null) continue;
      const drop = (1 - k) * (it.h + 0.25);
      return { off: -drop, dir: p.hasBelow && k < 0.1 ? -1 : 0 };
    }
    return { off: 0, dir: 0 };
  }

  _stairStep(x, z) {
    const s = this._stairs(x, z);
    if (s.dir && !this._levelPending) {
      this._levelPending = true;
      setTimeout(() => (this._levelPending = false), 1500);
      this.emit('level', { dir: s.dir });
    }
    // glatko penjanje/spuštanje
    this._stairOff = this._stairOff == null ? s.off : this._stairOff + (s.off - this._stairOff) * 0.35;
    return this._stairOff;
  }

  _blocked(x, z) {
    for (const c of this.colliders) {
      if (c.inter && c.inter.t > 0.35) continue; // otvorena vrata
      if (c.obb) {
        const dx = x - c.cx, dz = z - c.cz;
        const lx = dx * c.ux.x + dz * c.ux.z, lz = dx * c.uz.x + dz * c.uz.z;
        const qx = lx - clamp(lx, -c.hw, c.hw), qz = lz - clamp(lz, -c.hd, c.hd);
        if (qx * qx + qz * qz < RADIUS * RADIUS * 0.8) return true;
        continue;
      }
      const abx = c.bx - c.ax, abz = c.bz - c.az;
      const l2 = abx * abx + abz * abz;
      let t = l2 ? ((x - c.ax) * abx + (z - c.az) * abz) / l2 : 0;
      t = clamp(t, 0, 1);
      const px = c.ax + abx * t - x, pz = c.az + abz * t - z;
      if (px * px + pz * pz < (c.r + RADIUS) ** 2) return true;
    }
    return false;
  }

  _walk(dt) {
    const k = this.keys;
    if (this.seated) {
      // bilo koja tipka za kretanje ili skok – ustani
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'Space'].some((c) => k.has(c)) || Math.hypot(this.touch.vx, this.touch.vz) > 0.3) this._standUp();
      return false;
    }
    let f = 0, s = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    const free = !this.fpv.isLocked; // miš slobodan: strelice lijevo/desno okreću pogled
    if (k.has('KeyD') || (!free && k.has('ArrowRight'))) s += 1;
    if (k.has('KeyA') || (!free && k.has('ArrowLeft'))) s -= 1;
    if (free && (k.has('ArrowLeft') || k.has('ArrowRight'))) {
      const turn = (k.has('ArrowLeft') ? 1 : 0) - (k.has('ArrowRight') ? 1 : 0);
      const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(this.camera.quaternion);
      e.y += turn * dt * 1.8;
      this.camera.quaternion.setFromEuler(e);
    }
    f -= this.touch.vz;
    s += this.touch.vx;
    const len = Math.max(1, Math.hypot(f, s));
    f /= len;
    s /= len;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    dir.normalize();
    const rx = -dir.z, rz = dir.x;
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const p = this.camera.position;
    const sp = this._physics(p, dir.x * f + rx * s, dir.z * f + rz * s, run, dt);
    const B = this.body;
    // lagano ljuljanje glave pri hodu (jače pri trčanju), dip pri doskoku, niže pri čučnju
    const amt = Math.min(1, sp / WALK);
    const bob = B.air ? 0 : Math.sin(B.phase * 2) * (sp > WALK * 1.2 ? 0.045 : 0.025) * amt;
    p.y = EYE * (1 - 0.38 * B.crouch) + this.fy + B.gy + B.y - B.land + bob;
    return sp > 0.01 || B.air;
  }

  // ------------------------------------------------------------------ sjedenje i ležanje (E)
  _seatInfo(it) {
    switch (it.shape) {
      case 'chair': return { y: 0.46, lie: false };
      case 'stool': return { y: it.h > 0.8 ? it.h - 0.03 : Math.min(it.h, 0.48), lie: false };
      case 'sofa':
      case 'sofa_corner': return { y: 0.44, lie: false, wide: true };
      case 'bench':
      case 'pouf': return { y: Math.min(it.h, 0.5), lie: false, wide: it.shape === 'bench' };
      case 'swing': return { y: 0.5, lie: false };
      case 'lounger': return { y: 0.38, lie: true, recline: 0.55 };
      case 'bed': return { y: Math.max(0.35, Math.min(it.h, 0.6)), lie: true };
    }
    return null;
  }

  /// Sjedalo ispred lika: u prvom licu ono u što se gleda (do 2,2 m), u trećem najbliže ispred lika (do 1,4 m).
  _seatTarget() {
    if (this.mode === 'walk') {
      this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
      this.raycaster.far = 2.2;
      const hits = this.raycaster.intersectObjects(this.world.children, true);
      this.raycaster.far = Infinity;
      for (const h of hits) {
        if (this._cutAway(h)) continue;
        let o = h.object;
        while (o && o.userData?.kind !== 'item') o = o.parent;
        if (o && this._seatInfo(o.userData.data)) return o;
        if (!h.object.material?.transparent) return null;
      }
      return null;
    }
    if (this.mode === 'third') {
      const tp = this.tp;
      let best = null, bd = 1.4;
      const wp = new THREE.Vector3();
      for (const g of this.itemGroups.values()) {
        const it = g.userData.data;
        if (!it || !this._seatInfo(it)) continue;
        g.getWorldPosition(wp);
        if (Math.abs(wp.y - this.fy) > 0.8) continue;
        const dx = wp.x - tp.x, dz = wp.z - tp.z;
        const d = Math.max(0, Math.hypot(dx, dz) - Math.min(it.w, it.d) / 2);
        const front = dx * Math.sin(tp.heading) + dz * Math.cos(tp.heading);
        if (d < bd && front > -0.2) { bd = d; best = g; }
      }
      return best;
    }
    return null;
  }

  _sit(g) {
    const it = g.userData.data, info = this._seatInfo(it);
    const wp = g.getWorldPosition(new THREE.Vector3());
    const ry = g.rotation.y;
    const fx = Math.sin(ry), fz = Math.cos(ry); // naprijed (lice sjedala)
    const rx = Math.cos(ry), rz = -Math.sin(ry); // desno
    const from = this.mode === 'walk' ? this.camera.position : new THREE.Vector3(this.tp.x, 0, this.tp.z);
    // na širokom sjedalu (kauč, klupa) sjedni na mjesto najbliže liku
    let lx = 0;
    if (info.wide) lx = clamp((from.x - wp.x) * rx + (from.z - wp.z) * rz, -it.w / 2 + 0.35, it.w / 2 - 0.35);
    const lz = info.lie ? (it.shape === 'bed' ? -it.d / 2 + 0.55 : -it.d / 2 + 0.6) : it.shape === 'stool' || it.shape === 'pouf' ? 0 : 0.06;
    const sx = wp.x + rx * lx + fx * lz, sz = wp.z + rz * lx + fz * lz;
    this.seated = { g, info, sx, sz, ry, base: wp.y, from: from.clone(), prevQuat: this.camera.quaternion.clone() };
    this.body = null;
    if (this.mode === 'walk') {
      if (info.lie) {
        this.camera.position.set(sx, wp.y + info.y + 0.22, sz);
        // ležeći: pogled prema stropu, malo prema nogama
        this.camera.quaternion.setFromEuler(new THREE.Euler(info.recline ? 0.35 : 1.1, Math.atan2(-fx, -fz), 0, 'YXZ'));
      } else {
        this.camera.position.set(sx, wp.y + info.y + 0.74, sz);
        this.camera.quaternion.setFromEuler(new THREE.Euler(-0.08, Math.atan2(-fx, -fz), 0, 'YXZ'));
      }
    } else {
      this.tp.x = sx;
      this.tp.z = sz;
      this.tp.heading = Math.atan2(fx, fz);
    }
    this._emitPose(true);
  }

  _standUp() {
    const S = this.seated;
    if (!S) return;
    this.seated = null;
    const it = S.g.userData.data;
    const fx = Math.sin(S.ry), fz = Math.cos(S.ry), rx = Math.cos(S.ry), rz = -Math.sin(S.ry);
    // ustani ispred sjedala (ili sa strane kreveta)
    const cands = S.info.lie && it.shape === 'bed'
      ? [[rx, rz, it.w / 2 + 0.4], [-rx, -rz, it.w / 2 + 0.4], [fx, fz, it.d / 2 + 0.4]]
      : [[fx, fz, it.d / 2 + 0.4], [rx, rz, it.w / 2 + 0.4], [-rx, -rz, it.w / 2 + 0.4], [-fx, -fz, it.d / 2 + 0.4]];
    const wp = S.g.getWorldPosition(new THREE.Vector3());
    let px = S.from.x, pz = S.from.z;
    for (const [dx, dz, d] of cands) {
      const x = (S.info.wide ? S.sx : wp.x) + dx * d, z = (S.info.wide ? S.sz : wp.z) + dz * d;
      if (!this._blocked(x, z)) { px = x; pz = z; break; }
    }
    if (this.mode === 'walk') {
      this.camera.position.set(px, EYE + this.fy, pz);
      const e = new THREE.Euler(0, Math.atan2(-fx, -fz), 0, 'YXZ');
      this.camera.quaternion.setFromEuler(e);
    } else {
      this.tp.x = px;
      this.tp.z = pz;
      const a = this.avatar;
      a.root.rotation.set(0, this.tp.heading, 0);
    }
    this.body = null;
    this._emitPose(true);
  }

  /// Poza lika u trećem licu dok sjedi ili leži.
  _seatedPose() {
    const S = this.seated, a = this.avatar;
    if (!S || !a) return;
    if (S.info.lie) {
      // na leđima, glava prema uzglavlju
      a.root.rotation.set(0, 0, 0);
      a.root.rotation.order = 'YXZ';
      a.root.rotation.y = this.tp.heading;
      a.root.rotation.x = -(Math.PI / 2 - (S.info.recline || 0));
      a.root.position.set(S.sx, S.base + S.info.y + 0.12, S.sz);
      for (const l of a.legs) l.rotation.x = 0;
      for (const r of a.arms) r.rotation.x = 0.15;
      a.torso.rotation.x = 0;
    } else {
      a.root.rotation.set(0, this.tp.heading, 0);
      a.root.position.set(S.sx, S.base + S.info.y - 0.9, S.sz);
      for (const l of a.legs) l.rotation.x = -1.45;
      a.arms[0].rotation.x = -0.35;
      a.arms[1].rotation.x = -0.35;
      a.torso.rotation.x = -0.05;
    }
    a.root.scale.y = 1;
    this.tp.off = S.base - this.fy + (S.info.lie ? 0.4 : S.info.y - 0.2);
  }

  _physics(P, wx, wz, run, dt) {
    const B = this.body || (this.body = { vx: 0, vz: 0, y: 0, vy: 0, air: false, gy: null, crouch: 0, land: 0, phase: 0 });
    const k = this.keys;
    const wantCrouch = k.has('KeyC');
    B.crouch += ((wantCrouch ? 1 : 0) - B.crouch) * Math.min(1, dt * 10);
    const mag = Math.min(1, Math.hypot(wx, wz));
    const maxV = (run && B.crouch < 0.5 ? RUN : WALK) * (1 - 0.45 * B.crouch);
    const tx = mag > 0.05 ? (wx / Math.max(1e-6, Math.hypot(wx, wz))) * maxV * mag : 0;
    const tz = mag > 0.05 ? (wz / Math.max(1e-6, Math.hypot(wx, wz))) * maxV * mag : 0;
    // na tlu: brzo ubrzanje, još brže kočenje; u zraku gotovo bez upravljanja
    const speeding = tx * tx + tz * tz > B.vx * B.vx + B.vz * B.vz;
    const a = B.air ? 1.5 : speeding ? 9 : 13;
    const f = 1 - Math.exp(-dt * a);
    B.vx += (tx - B.vx) * f;
    B.vz += (tz - B.vz) * f;
    if (Math.abs(B.vx) < 0.002) B.vx = 0;
    if (Math.abs(B.vz) < 0.002) B.vz = 0;
    // pomak u koracima (bez propadanja kroz tanke zidove pri trčanju)
    const dist = Math.hypot(B.vx, B.vz) * dt;
    const n = Math.max(1, Math.ceil(dist / 0.06));
    for (let i = 0; i < n; i++) {
      const mx = (B.vx * dt) / n, mz = (B.vz * dt) / n;
      const stuck = this._blocked(P.x, P.z);
      if (stuck || !this._blocked(P.x + mx, P.z)) P.x += mx;
      else B.vx *= 0.2; // udarac u zid: brzina okomito na zid nestaje, uz zid se klizi dalje
      if (stuck || !this._blocked(P.x, P.z + mz)) P.z += mz;
      else B.vz *= 0.2;
    }
    // skok
    if (k.has('Space') && !B.air && B.crouch < 0.5 && !B.jumpHeld) {
      B.vy = 3.3;
      B.air = true;
    }
    B.jumpHeld = k.has('Space');
    if (B.air) {
      B.vy -= 9.81 * 1.25 * dt;
      B.y += B.vy * dt;
      if (B.y <= 0) {
        B.land = Math.min(0.14, -B.vy * 0.035);
        B.y = 0;
        B.vy = 0;
        B.air = false;
      }
    }
    B.land *= Math.exp(-dt * 9);
    // stube: visina tla prati se glatko (bez trzaja po stepenicama)
    const ground = this._stairStep(P.x, P.z);
    if (B.gy == null || Math.abs(ground - B.gy) > 0.9) B.gy = ground;
    else B.gy += (ground - B.gy) * Math.min(1, dt * 16);
    const sp = Math.hypot(B.vx, B.vz);
    if (!B.air && sp > 0.15) B.phase += dt * (5.5 + sp * 2.3);
    return sp;
  }

  _emitPose(force) {
    const now = performance.now();
    if (!force && now - this.lastPose < 90) return;
    this.lastPose = now;
    if (this.mode === 'third') {
      const h = this.tp.heading;
      this.emit('pose', { x: this.tp.x, y: this.tp.z, yaw: Math.atan2(Math.sin(h), -Math.cos(h)) });
      return;
    }
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.emit('pose', { x: this.camera.position.x, y: this.camera.position.z, yaw: Math.atan2(dir.x, -dir.z) });
    this.indoor.position.set(this.camera.position.x, this.camera.position.y + 0.55, this.camera.position.z);
  }

  _makeAvatar() {
    const root = new THREE.Group();
    const skin = mat(0xe2b993, { roughness: 0.7 });
    const shirt = mat(ACCENT, { roughness: 0.85 });
    const pants = mat(0x2f3437, { roughness: 0.9 });
    const shoe = mat(0x1d1d1d, { roughness: 0.6 });
    const hair = mat(0x3b2a1e, { roughness: 1 });
    const add = (parent, geo, m, x, y, z) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const legs = [], arms = [];
    for (const sx of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(sx * 0.1, 0.9, 0);
      root.add(hip);
      add(hip, new THREE.CapsuleGeometry(0.068, 0.7, 4, 10), pants, 0, -0.43, 0);
      add(hip, new THREE.BoxGeometry(0.11, 0.07, 0.24), shoe, 0, -0.865, 0.04);
      legs.push(hip);
      const sh = new THREE.Group();
      sh.position.set(sx * 0.245, 1.43, 0);
      root.add(sh);
      add(sh, new THREE.CapsuleGeometry(0.05, 0.46, 4, 10), shirt, 0, -0.27, 0);
      add(sh, new THREE.SphereGeometry(0.052, 12, 10), skin, 0, -0.56, 0);
      arms.push(sh);
    }
    const torso = add(root, new THREE.CapsuleGeometry(0.19, 0.38, 6, 16), shirt, 0, 1.2, 0);
    torso.scale.set(1.08, 1, 0.68);
    add(root, new THREE.CylinderGeometry(0.05, 0.06, 0.08, 12), skin, 0, 1.5, 0);
    const head = add(root, new THREE.SphereGeometry(0.115, 20, 16), skin, 0, 1.62, 0);
    head.scale.set(0.92, 1.05, 1);
    const cap = add(root, new THREE.SphereGeometry(0.122, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, 0, 1.64, -0.012);
    cap.scale.set(0.95, 1.05, 1.05);
    add(root, new THREE.SphereGeometry(0.018, 8, 6), mat(0x1d1d1d), -0.04, 1.64, 0.105);
    add(root, new THREE.SphereGeometry(0.018, 8, 6), mat(0x1d1d1d), 0.04, 1.64, 0.105);
    return { root, legs, arms, torso };
  }

  _thirdUpdate(dt) {
    const k = this.keys, tp = this.tp;
    if (this.seated) {
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'Space'].some((c) => k.has(c)) || Math.hypot(this.touch.vx, this.touch.vz) > 0.3) this._standUp();
      else {
        this._seatedPose();
        this._thirdCamera(dt, false);
        return;
      }
    }
    let f = 0, s = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    const free = !this.fpv.isLocked; // miš slobodan: strelice lijevo/desno okreću pogled
    if (k.has('KeyD') || (!free && k.has('ArrowRight'))) s += 1;
    if (k.has('KeyA') || (!free && k.has('ArrowLeft'))) s -= 1;
    if (free && (k.has('ArrowLeft') || k.has('ArrowRight'))) {
      const turn = (k.has('ArrowLeft') ? 1 : 0) - (k.has('ArrowRight') ? 1 : 0);
      const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(this.camera.quaternion);
      e.y += turn * dt * 1.8;
      this.camera.quaternion.setFromEuler(e);
    }
    f -= this.touch.vz;
    s += this.touch.vx;
    const fx = -Math.sin(tp.yaw), fz = -Math.cos(tp.yaw);
    const rx = Math.cos(tp.yaw), rz = -Math.sin(tp.yaw);
    const mx = fx * f + rx * s, mz = fz * f + rz * s;
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const P = { x: tp.x, z: tp.z };
    tp.speed = this._physics(P, mx, mz, run, dt);
    const B = this.body;
    if (P.x !== tp.x || P.z !== tp.z) {
      tp.x = P.x;
      tp.z = P.z;
      this._emitPose(false);
    }
    // lik se okreće u smjeru kretanja
    if (tp.speed > 0.08) {
      const want = Math.atan2(B.vx, B.vz);
      let diff = want - tp.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      tp.heading += diff * Math.min(1, dt * 12);
    }
    // animacija: hod/trk, skok (noge skupljene), čučanj
    const a = this.avatar;
    const amt = Math.min(1, tp.speed / WALK);
    const sw = B.air ? 0 : Math.sin(B.phase) * (0.62 + Math.max(0, tp.speed - WALK) * 0.12) * amt;
    const tuck = B.air ? 0.55 : B.crouch * 0.9;
    a.legs[0].rotation.x = sw - tuck;
    a.legs[1].rotation.x = -sw - tuck * (B.air ? 0.4 : 1);
    a.arms[0].rotation.x = -sw * 0.8 - (B.air ? 0.9 : 0);
    a.arms[1].rotation.x = sw * 0.8 - (B.air ? 0.9 : 0);
    a.torso.rotation.x = 0.06 * Math.min(1, tp.speed / RUN) + B.crouch * 0.25;
    tp.off = B.gy + B.y;
    a.root.scale.y = 1 - 0.28 * B.crouch;
    a.root.position.set(tp.x, this.fy + tp.off - B.land * 0.6 + (B.air ? 0 : Math.abs(Math.cos(B.phase)) * 0.035 * amt), tp.z);
    a.root.rotation.y = tp.heading;
    this._thirdCamera(dt, false);
  }

  _thirdCamera(dt, snap) {
    const tp = this.tp;
    const target = new THREE.Vector3(tp.x, 1.45 + this.fy + (tp.off || 0), tp.z);
    const off = new THREE.Vector3(Math.sin(tp.yaw) * Math.cos(tp.pitch), Math.sin(tp.pitch), Math.cos(tp.yaw) * Math.cos(tp.pitch));
    let dist = tp.dist;
    if (this.wallMeshes.length) {
      this.raycaster.set(target, off);
      this.raycaster.far = dist;
      const hit = this.raycaster.intersectObjects(this.wallMeshes, false)[0];
      this.raycaster.far = Infinity;
      if (hit) dist = Math.max(0.5, hit.distance - 0.25);
    }
    const desired = target.clone().addScaledVector(off, dist);
    if (dist < tp.dist * 0.6) {
      // zid je preblizu: podigni kameru iznad zidova i gledaj odozgo
      const lift = Math.min(2.4, (tp.dist - dist) * 0.6);
      desired.y += lift;
    }
    if (snap) this.camera.position.copy(desired);
    else this.camera.position.lerp(desired, 1 - Math.exp(-dt * 14));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target);
  }

  _loop() {
    requestAnimationFrame(this._loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this._animateInters(dt);
    this._updateMeasureLabel();
    if (this.mode === 'third') {
      this._thirdUpdate(dt);
      this.indoor.intensity = 0;
      this.ambient.intensity = 0.25 * (1 - 0.7 * (this.night || 0));
    } else if (this.mode === 'walk') {
      const kb = this.kbd && this.keys.size > 0; // hodanje tipkama i bez zaključanog miša (nakon „Idi u”)
      const active = this.fpv.isLocked || this.touch.move || this.touch.look || kb;
      const moving = this._walk(dt);
      if (active || moving) this._emitPose(false);
      const nn = this.night || 0;
      this.indoor.intensity = 2.2 * (1 - 0.75 * nn);
      this.ambient.intensity = 0.55 * (1 - 0.7 * nn);
    } else {
      this._orbitKeys(dt);
      this.orbit.update();
      this._clampOrbit();
      this._occlusion();
      this.indoor.intensity = 0;
      this.ambient.intensity = 0;
    }
    // bliža ravnina kamere prati udaljenost (bolja preciznost dubine izdaleka => nema treperenja ploha)
    const near = this.mode === 'orbit' ? clamp(this.camera.position.distanceTo(this.orbit.target) * 0.012, 0.1, 2) : 0.08;
    if (Math.abs(near - this.camera.near) > near * 0.15) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    if (this.container && this.container.isConnected) {
      if (!this.composer && this.hq) this._setupPost();
      this._render(dt);
    }
  }
}

const engine = new Engine();
const prev = window.Planstratiq3D || {};
const api = {
  ready: true,
  wantsKeys: () => !!(engine && ((engine.mode === 'orbit' && engine.kbd && engine.keys.size > 0) || (engine.mode === 'third' && engine.kbd) || (engine.mode === 'walk' && engine.fpv && (engine.fpv.isLocked || engine.kbd)))),
  mount: (el) => engine.mount(el),
  setPlan: (json) => engine.setPlan(json),
  setMode: (mode) => engine.setMode(mode),
  setSelection: (kind, id) => engine.setSelection(kind, id),
  setOptions: (json) => engine.setOptions(json),
  frame: () => engine.frame(),
  walkTo: (x, y) => engine.walkTo(x, y),
  screenshot: () => engine.screenshot(),
  thumbnail: (json) => engine.thumbnail(json),
  groundPoint: (x, y) => engine.groundPoint(x, y),
  sunStudy: (json) => engine.sunStudy(json),
  groundSun: (doy) => engine.groundSun(doy),
};
Object.defineProperty(api, 'onEvent', {
  get: () => engine.onEvent,
  set: (f) => { engine.onEvent = f; },
});
if (prev.onEvent) engine.onEvent = prev.onEvent;
window.Planstratiq3D = api;
Object.defineProperty(api, "_engine", { value: engine, enumerable: false }); // za dijagnostiku
for (const [fn, args] of prev._q || []) if (api[fn]) api[fn](...args);
