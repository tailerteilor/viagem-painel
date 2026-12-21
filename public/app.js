'use strict';
/* Painel de viagem — Goioerê → Porto Alegre
   Dados: rota OSRM/OpenStreetMap, previsão Open-Meteo, radar RainViewer, curadoria de trechos (data.js). */

const D = window.TRIP_DATA;
const TZ = 'America/Sao_Paulo';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const nf = (n, d = 0) => n == null || isNaN(n) ? '—' : n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = n => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, f) => a + (b - a) * f;

/* ---------------- datas (sempre no fuso de Brasília, sem horário de verão) ---------------- */
const ymdUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDays = (s, n) => new Date(ymdUTC(s) + n * 864e5).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((ymdUTC(b) - ymdUTC(a)) / 864e5);
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WDF = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const wday = s => new Date(ymdUTC(s)).getUTCDay();
const ddmm = s => s.slice(8, 10) + '/' + s.slice(5, 7);
const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
function nowSP() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: (+p.hour) * 60 + (+p.minute) };
}
/** minutos desde 00:00 da data de saída → "HH:MM" (+ dia, se virar) */
function hm(M, withDay = true) {
  M = Math.round(M);
  const d = Math.floor(M / 1440), m = M - d * 1440;
  const s = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  if (!withDay || d === 0) return s;
  const ds = addDays(DATE(), d);
  return `${s} <span class="muted small">${WD[wday(ds)]} ${ddmm(ds)}</span>`;
}
const hmPlain = M => { M = Math.round(M); const d = Math.floor(M / 1440), m = M - d * 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}${d ? ` (+${d}d)` : ''}`; };
const dur = min => { min = Math.round(min); const h = Math.floor(min / 60), m = min % 60; return h ? `${h}h${m ? pad(m) : ''}` : `${m} min`; };

/* ---------------- estado ---------------- */
const TODAY = nowSP().date;
const DEFAULT_DATE = ymdUTC(D.wx.start) >= ymdUTC(TODAY) ? D.wx.start : TODAY;
const DEF = { date: DEFAULT_DATE, time: '10:00', pace: 1, model: 'best_match', stops: [], vias: [], mapColor: 'rain', heat: 'pp', hours: true, follow: true };
let S = loadState();
let ROUTE = null;      // rota ativa
let DEFAULT_ROUTE = null;
let WX = null;         // previsão ativa
let PLAN = null;       // tempos calculados
let map, layers = {};

function loadState() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('viagem.state') || '{}'); } catch (e) { }
  try {
    const m = location.hash.match(/s=([^&]+)/);
    if (m) s = { ...s, ...JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1]))))) };
  } catch (e) { }
  s = { ...DEF, ...s };
  if (ymdUTC(s.date) < ymdUTC(TODAY)) s.date = DEFAULT_DATE;
  s.pace = +s.pace || 1;
  s.stops = Array.isArray(s.stops) ? s.stops : [];
  s.vias = Array.isArray(s.vias) ? s.vias : [];
  return s;
}
function saveState() {
  try { localStorage.setItem('viagem.state', JSON.stringify(S)); } catch (e) { }
}
function shareURL() {
  const o = { date: S.date, time: S.time, pace: S.pace, model: S.model, stops: S.stops, vias: S.vias };
  const b = btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  return location.origin + location.pathname + '#s=' + encodeURIComponent(b);
}

/* ---------------- rota: interpolação ---------------- */
function bsearch(arr, v, key) { // último índice com arr[i][key] <= v
  let lo = 0, hi = arr.length - 1;
  if (v <= arr[0][key]) return 0;
  if (v >= arr[hi][key]) return hi;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid][key] <= v) lo = mid; else hi = mid; }
  return lo;
}
function interp(km, R = ROUTE) {
  const p = R.pts, i = bsearch(p, km, 2), a = p[i], b = p[Math.min(i + 1, p.length - 1)];
  const f = b[2] > a[2] ? clamp((km - a[2]) / (b[2] - a[2]), 0, 1) : 0;
  return { lat: lerp(a[0], b[0], f), lon: lerp(a[1], b[1], f), sec: lerp(a[3], b[3], f) };
}
const secAtKm = km => interp(km).sec;
function kmAtSec(sec) {
  const p = ROUTE.pts, i = bsearch(p, sec, 3), a = p[i], b = p[Math.min(i + 1, p.length - 1)];
  const f = b[3] > a[3] ? clamp((sec - a[3]) / (b[3] - a[3]), 0, 1) : 0;
  return lerp(a[2], b[2], f);
}
const llAtKm = km => { const q = interp(km); return [q.lat, q.lon]; };
function placeIdx(km) {
  const P = ROUTE.places; let best = 0, bd = Infinity;
  for (let i = 0; i < P.length; i++) { const d = Math.abs(P[i].km - km); if (d < bd) { bd = d; best = i; } }
  return best;
}
const placeAt = km => ROUTE.places[placeIdx(km)];
const cityName = p => p ? (p.city ? `${p.city}${p.uf ? '/' + p.uf : ''}` : `km ${Math.round(p.km)}`) : '—';
const segAt = km => ROUTE.segments.find(s => km >= s.a && km < s.b) || ROUTE.segments[ROUTE.segments.length - 1];
function nearestPt(lat, lon, R = ROUTE) {
  const c = Math.cos(lat * Math.PI / 180); let bi = 0, bd = Infinity;
  const p = R.pts;
  for (let i = 0; i < p.length; i++) { const dx = (p[i][1] - lon) * c, dy = p[i][0] - lat, d = dx * dx + dy * dy; if (d < bd) { bd = d; bi = i; } }
  // refina projetando no segmento vizinho
  let best = { km: p[bi][2], dist: Math.sqrt(bd) * 111.2 };
  for (const j of [bi - 1, bi]) {
    if (j < 0 || j + 1 >= p.length) continue;
    const a = p[j], b = p[j + 1];
    const ax = a[1] * c, ay = a[0], bx = b[1] * c, by = b[0], px = lon * c, py = lat;
    const L = (bx - ax) ** 2 + (by - ay) ** 2; if (!L) continue;
    const t = clamp(((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L, 0, 1);
    const d = Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) * 111.2;
    if (d < best.dist) best = { km: lerp(a[2], b[2], t), dist: d };
  }
  return best;
}

/* ---------------- plano de tempos ---------------- */
function buildPlan(dep = DEP(), start = START()) {
  const pace = S.pace; start = clamp(start, 0, ROUTE.distKm);
  const stops = S.stops.filter(s => s.km > start + 0.05 && s.km < ROUTE.distKm - 0.05).sort((a, b) => a.km - b.km);
  const ev = []; let t = dep, k = start;
  for (const s of stops) {
    const t1 = t + pace * (secAtKm(s.km) - secAtKm(k)) / 60;
    ev.push({ type: 'drive', k0: k, k1: s.km, t0: t, t1 });
    ev.push({ type: 'stop', stop: s, k0: s.km, k1: s.km, t0: t1, t1: t1 + s.min });
    t = t1 + s.min; k = s.km;
  }
  const tEnd = t + pace * (ROUTE.durS - secAtKm(k)) / 60;
  ev.push({ type: 'drive', k0: k, k1: ROUTE.distKm, t0: t, t1: tEnd });
  const stopMin = stops.reduce((a, s) => a + s.min, 0);
  return { dep, arr: tEnd, ev, stops, start, pace, stopMin, driveMin: tEnd - dep - stopMin };
}
function tAtKm(km, P = PLAN) {
  for (const e of P.ev) if (e.type === 'drive' && km >= e.k0 - 1e-6 && km <= e.k1 + 1e-6) return e.t0 + P.pace * (secAtKm(km) - secAtKm(e.k0)) / 60;
  return km < P.start ? null : P.arr;
}
function posAt(M, P = PLAN) {
  if (M <= P.dep) return { km: P.start, state: 'before' };
  for (const e of P.ev) {
    if (M <= e.t1) {
      if (e.type === 'stop') return { km: e.k0, state: 'stop', stop: e.stop };
      return { km: kmAtSec(secAtKm(e.k0) + (M - e.t0) * 60 / P.pace), state: 'drive' };
    }
  }
  return { km: ROUTE.distKm, state: 'arrived' };
}

/* ---------------- previsão ---------------- */
function wxAt(km, M, date = DATE()) {
  if (!WX) return null;
  const pi = placeIdx(km), w = WX.pts[pi];
  if (!w) return null;
  const base = dayDiff(WX.start, date) * 24, n = WX.times.length;
  const ib = base + Math.floor(M / 60) + 1;  // precipitação/código: soma/estado da hora anterior ao carimbo
  const ii = base + Math.round(M / 60);      // instantâneos
  if (ib < 0 || ib >= n || ii < 0 || ii >= n) return null;
  const g = (k, i) => (w[k] && w[k][i] != null) ? w[k][i] : null;
  return { mm: g('mm', ib), pp: g('pp', ib), code: g('code', ib), t: g('t', ii), at: g('at', ii), ws: g('ws', ii), g: g('g', ii), vis: g('vis', ii), cc: g('cc', ii), cape: g('cape', ii), rh: g('rh', ii), pi };
}
function sunAt(km, M) {
  const day = addDays(DATE(), Math.floor(M / 1440));
  const a = WX && WX.sun.find(x => x.d === day), b = WX && WX.sunEnd.find(x => x.d === day);
  const f = km / ROUTE.distKm;
  const rise = a && b ? lerp(toMin(a.rise), toMin(b.rise), f) : 340;
  const set = a && b ? lerp(toMin(a.set), toMin(b.set), f) : 1160;
  return { rise, set };
}
function isNight(km, M) { const s = sunAt(km, M), m = ((M % 1440) + 1440) % 1440; return m < s.rise || m > s.set; }

const WCODE = {
  0: ['Céu limpo', '☀️'], 1: ['Poucas nuvens', '🌤️'], 2: ['Parcialmente nublado', '⛅'], 3: ['Nublado', '☁️'],
  45: ['Neblina', '🌫️'], 48: ['Neblina com geada', '🌫️'], 51: ['Garoa fraca', '🌦️'], 53: ['Garoa', '🌦️'], 55: ['Garoa forte', '🌧️'],
  56: ['Garoa congelante', '🌧️'], 57: ['Garoa congelante', '🌧️'], 61: ['Chuva fraca', '🌧️'], 63: ['Chuva moderada', '🌧️'], 65: ['Chuva forte', '🌧️'],
  66: ['Chuva congelante', '🌧️'], 67: ['Chuva congelante', '🌧️'], 71: ['Neve', '🌨️'], 73: ['Neve', '🌨️'], 75: ['Neve', '🌨️'], 77: ['Neve', '🌨️'],
  80: ['Pancadas fracas', '🌦️'], 81: ['Pancadas de chuva', '🌧️'], 82: ['Pancadas fortes', '⛈️'], 85: ['Neve', '🌨️'], 86: ['Neve', '🌨️'],
  95: ['Trovoadas', '⛈️'], 96: ['Trovoadas com granizo', '⛈️'], 99: ['Trovoadas com granizo', '⛈️'],
};
function wDesc(w, night) {
  if (!w || w.code == null) return ['Sem previsão', '·'];
  let [d, e] = WCODE[w.code] || ['—', '·'];
  if (w.vis != null && w.vis < 1000 && w.code < 45) { d = 'Neblina'; e = '🌫️'; }
  if (night && w.code <= 1) e = '🌙';
  if (night && w.code === 2) e = '☁️';
  return [d, e];
}
const isThunder = w => w && w.code >= 95;
const isFog = w => w && ((w.vis != null && w.vis < 1000) || w.code === 45 || w.code === 48);

const WX_CACHE = new Map();
let WX_ERR = null;
async function fetchWx(route = ROUTE) {
  // consulta 1 ponto a cada ~20 km (a grade dos modelos é de 9–25 km); os pontos intermediários herdam o vizinho
  const all = route.places, pick = all.map((p, i) => i).filter(i => i % 2 === 0 || i === all.length - 1);
  const pl = pick.map(i => all[i]);
  const plan = PLAN || { arr: 1440 };
  const extra = clamp(Math.ceil((plan.arr + 120) / 1440) - 1, 1, 3);
  const end = addDays(DATE(), extra);
  const key = [S.model, DATE(), end, pl.map(p => p.lat.toFixed(2) + ',' + p.lon.toFixed(2)).join(';')].join('|');
  const hit = WX_CACHE.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.wx;
  const vars = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,visibility,cloud_cover,cape,relative_humidity_2m';
  let url = `https://api.open-meteo.com/v1/forecast?latitude=${pl.map(p => p.lat.toFixed(4)).join(',')}&longitude=${pl.map(p => p.lon.toFixed(4)).join(',')}&hourly=${vars}&daily=sunrise,sunset&timezone=America%2FSao_Paulo&start_date=${DATE()}&end_date=${end}`;
  if (S.model !== 'best_match') url += `&models=${S.model}`;
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.reason || ('HTTP ' + r.status));
  const arr = Array.isArray(j) ? j : [j];
  const map = { temperature_2m: 't', apparent_temperature: 'at', precipitation: 'mm', precipitation_probability: 'pp', weather_code: 'code', wind_speed_10m: 'ws', wind_gusts_10m: 'g', visibility: 'vis', cloud_cover: 'cc', cape: 'cape', relative_humidity_2m: 'rh' };
  const sun = o => o.daily.time.map((d, i) => ({ d, rise: o.daily.sunrise[i].slice(-5), set: o.daily.sunset[i].slice(-5) }));
  const got = arr.map(o => { const x = {}; for (const [k, v] of Object.entries(map)) x[v] = o.hourly[k] || []; return x; });
  const pts = all.map((p, i) => { let best = 0; pick.forEach((pi, j) => { if (Math.abs(all[pi].km - p.km) < Math.abs(all[pick[best]].km - p.km)) best = j; }); return got[best]; });
  const wx = {
    model: S.model, start: DATE(), times: arr[0].hourly.time, live: true, fetchedAt: nowSP(),
    sun: sun(arr[0]), sunEnd: sun(arr[arr.length - 1]), pts,
  };
  WX_CACHE.set(key, { at: Date.now(), wx });
  return wx;
}
function snapshotWx() {
  return { ...D.wx, live: false, sun: D.wx.sun, sunEnd: D.wx.sunEnd };
}

/* ---------------- cores (rampa sequencial azul; status reservado para qualidade/alertas) ---------------- */
const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};
const RAMP_L = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const RAMP_D = ['#123f7c', '#1757ac', '#2370cd', '#338ced', '#519ced', '#84b9f3', '#cce3fd'];
const ORANGE_L = ['#fde6d6', '#fbc9a8', '#f8a576', '#f47230', '#d85d1d', '#b04812', '#7e330c'];
const ORANGE_D = ['#6b2a0b', '#8f3a10', '#b84c17', '#e76624', '#f08a52', '#f5ad85', '#fad3bd'];
function hex2rgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
function rampAt(R, f) {
  f = clamp(f, 0, 1) * (R.length - 1); const i = Math.min(Math.floor(f), R.length - 2), t = f - i;
  const a = hex2rgb(R[i]), b = hex2rgb(R[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(lerp(v, b[k], t))).join(',')})`;
}
const blue = f => rampAt(isDark() ? RAMP_D : RAMP_L, f);
const orange = f => rampAt(isDark() ? ORANGE_D : ORANGE_L, f);
const noneColor = () => isDark() ? '#59606c' : '#b9c0ca';
const RAIN_BINS = [
  { max: 0.1, label: 'Sem chuva', f: null },
  { max: 0.5, label: 'Garoa', f: 0.12 },
  { max: 2, label: 'Fraca (0,5–2 mm/h)', f: 0.36 },
  { max: 5, label: 'Moderada (2–5)', f: 0.6 },
  { max: 10, label: 'Forte (5–10)', f: 0.82 },
  { max: Infinity, label: 'Muito forte (>10)', f: 1 },
];
function rainBin(mm) { if (mm == null) return null; return RAIN_BINS.find(b => mm < b.max); }
function rainColor(w) {
  if (!w || w.mm == null) return noneColor();
  let f = rainBin(w.mm).f;
  if (isThunder(w)) f = Math.max(f ?? 0, 0.82);
  return f == null ? noneColor() : blue(f);
}
const ppColor = pp => pp == null ? noneColor() : pp < 10 ? noneColor() : blue(0.08 + 0.92 * pp / 100);
const Q = {
  5: { cls: 'good', label: 'Ótimo', ic: '✓' }, 4: { cls: 'good', label: 'Bom', ic: '✓' }, 3: { cls: 'warning', label: 'Regular', ic: '◐' },
  2: { cls: 'serious', label: 'Ruim', ic: '▲' }, 1: { cls: 'critical', label: 'Péssimo', ic: '✖' }, null: { cls: 'none', label: 'Sem avaliação', ic: '?' },
};
const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d', none: '#8a909b' };
const qInfo = q => Q[q ?? 'null'] || Q.null;
const qColor = q => STATUS[qInfo(q).cls];
const qBadge = (q, extra = '') => { const i = qInfo(q); return `<span class="q ${i.cls}"><i>${i.ic}</i>${i.label}${extra}</span>`; };

/* ---------------- tooltip / toast ---------------- */
const TT = $('#tt');
function showTT(html, x, y) {
  TT.innerHTML = html; TT.hidden = false;
  const r = TT.getBoundingClientRect(), W = innerWidth, H = innerHeight;
  let lx = x + 14, ly = y + 14;
  if (lx + r.width > W - 8) lx = x - r.width - 14;
  if (ly + r.height > H - 8) ly = y - r.height - 14;
  TT.style.left = Math.max(8, lx) + 'px'; TT.style.top = Math.max(8, ly) + 'px';
}
const hideTT = () => { TT.hidden = true; };
/* toque e mouse: no toque, um tap mostra o tooltip (sem navegar) */
let LAST_PT = 'mouse';
addEventListener('pointerdown', e => { LAST_PT = e.pointerType; if (!(e.target.closest && e.target.closest('.chart svg'))) hideTT(); }, true);
addEventListener('scroll', () => { if (LAST_PT === 'touch') hideTT(); }, { passive: true });
function onHover(el, fn) { el.addEventListener('pointermove', fn); el.addEventListener('pointerdown', fn); }
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
function setStatus(html, color) { $('#wxStatus').innerHTML = (color ? `<span class="dot" style="background:${color}"></span>` : '') + html; }

/* ---------------- amostragem da viagem (a cada 5 min) ---------------- */
function sampleTrip(step = 5) {
  const out = [];
  for (let M = PLAN.dep; M <= PLAN.arr + 0.01; M += step) {
    const p = posAt(Math.min(M, PLAN.arr));
    const w = wxAt(p.km, M);
    out.push({ M, km: p.km, state: p.state, stop: p.stop, w, night: isNight(p.km, M) });
  }
  return out;
}

/* ================================================================== */
/*                               RENDER                                */
/* ================================================================== */
let SAMPLES = [];
function renderAll() {
  PLAN = buildPlan();
  SAMPLES = sampleTrip(5);
  renderHeader(); renderKPIs(); renderAlerts(); renderStops(); renderMapDynamic(); renderStrip(); renderTimeline();
  renderHourly(); renderHeatmap(); renderSegments(); renderElev(); renderTolls(); renderLinks(); updateLive();
  saveState();
}

function renderHeader() {
  const dep = DATE();
  $('#hSub').innerHTML = LIVE.on
    ? `<span class="live-dot"></span> Ao vivo · recalculado a partir do km ${Math.round(PLAN.start)} às ${hmPlain(PLAN.dep)} · faltam ${nf(ROUTE.distKm - PLAN.start)} km`
    : `${WDF[wday(dep)]}, ${ddmm(dep)} · saída ${S.time} · ${nf(ROUTE.distKm)} km${ROUTE.isDefault ? '' : ' · rota com desvio'}`;
  $('#btnCtl').innerHTML = `⚙️ ${WD[wday(S.date)]} ${ddmm(S.date)} · ${S.time} · ${{ 0.93: 'rápido', 1: 'padrão', 1.1: 'cauteloso', 1.2: 'lento' }[S.pace] || 'padrão'} <span class="muted">▾</span>`;
  $('#footInfo').innerHTML = `Rota: OSRM/OpenStreetMap · Previsão: Open-Meteo (${esc(WX ? modelName(WX.model) : '—')}) · Dados de estradas revisados em ${esc(D.generatedAt.slice(0, 10).split('-').reverse().join('/'))}. Confirme sempre as condições com a PRF e as concessionárias.`;
}
const modelName = m => ({ best_match: 'melhor combinação', ecmwf_ifs025: 'ECMWF', gfs_seamless: 'GFS', icon_seamless: 'ICON' }[m] || m);

function tripStats() {
  let rainMin = 0, thunder = 0, fogKm = new Set(), nightMin = 0, maxMM = 0, inThunder = false, wetMin = 0;
  let firstNight = null;
  for (const s of SAMPLES) {
    if (s.state === 'stop' || s.state === 'arrived') { inThunder = false; continue; }
    const w = s.w;
    if (w && w.mm != null && w.mm >= 0.3) rainMin += 5;
    if (w && ((w.mm ?? 0) >= 0.1 || (w.pp ?? 0) >= 70)) wetMin += 5;
    if (isThunder(w)) { if (!inThunder) thunder++; inThunder = true; } else inThunder = false;
    if (isFog(w)) fogKm.add(Math.round(s.km / 5));
    if (s.night) { nightMin += 5; if (firstNight == null) firstNight = s; }
    if (w && w.mm > maxMM) maxMM = w.mm;
  }
  return { rainMin, thunder, fogKm: fogKm.size * 5, nightMin, maxMM, firstNight, wetMin };
}

function renderKPIs() {
  const st = tripStats();
  const tolls = ROUTE.tolls.filter(t => t.km >= PLAN.start);
  const tollSum = tolls.reduce((a, t) => a + t.price, 0);
  const ff = tolls.filter(t => /free/i.test(t.kind)).length;
  const arrDay = Math.floor(PLAN.arr / 1440);
  const k = [
    { l: 'Distância', v: `${nf(ROUTE.distKm - PLAN.start)} <small>km</small>`, d: ROUTE.isDefault ? 'rota mais rápida padrão' : `${S.vias.length} desvio(s) na rota` },
    { l: 'Tempo ao volante', v: dur(PLAN.driveMin), d: `média ${nf((ROUTE.distKm - PLAN.start) / (PLAN.driveMin / 60))} km/h` },
    { l: LIVE.on ? 'Agora → chegada' : 'Saída → chegada', v: `${hmPlain(PLAN.dep)} → ${hmPlain(PLAN.arr).replace(' (+1d)', '')}${arrDay ? ' <small>+1 dia</small>' : ''}`, d: `${dur(PLAN.arr - PLAN.dep)} no total${PLAN.stopMin ? ` · ${dur(PLAN.stopMin)} parado` : ' · sem paradas'}` },
    { l: 'Chuva no caminho', v: WX ? dur(st.rainMin) : '—', d: WX ? `${st.thunder ? `⚡ ${st.thunder} faixa(s) com trovoada · ` : ''}pico ${nf(st.maxMM, 1)} mm/h` : 'previsão indisponível p/ a data' },
    { l: 'Dirigindo à noite', v: dur(st.nightMin), d: st.firstNight ? `escurece ≈ ${hmPlain(sunAt(st.firstNight.km, st.firstNight.M).set)} perto de ${esc(cityName(placeAt(st.firstNight.km)))}` : 'viagem toda de dia' },
    { l: 'Neblina prevista', v: WX ? `${nf(st.fogKm)} <small>km</small>` : '—', d: 'visibilidade < 1 km na hora em que você passa' },
    { l: 'Pedágios', v: brl(tollSum), d: `${tolls.length} cobranças${ff ? ` · ${ff} free flow (pague pela placa)` : ''}` },
  ];
  $('#kpis').innerHTML = k.map(x => `<div class="kpi"><div class="l">${x.l}</div><div class="v">${x.v}</div><div class="d">${x.d}</div></div>`).join('');
}

/* ---------------- alertas ---------------- */
function runs(pred) {
  const R = []; let cur = null;
  for (const s of SAMPLES) {
    const on = s.state !== 'arrived' && s.state !== 'before' && pred(s);
    if (on) {
      if (cur && s.M - cur.t1 <= 15) { cur.t1 = s.M; cur.k1 = s.km; cur.s.push(s); }
      else { cur = { t0: s.M, t1: s.M, k0: s.km, k1: s.km, s: [s] }; R.push(cur); }
    }
  }
  return R;
}
function runText(r) {
  const a = cityName(placeAt(r.k0)), b = cityName(placeAt(r.k1));
  return `${hmPlain(r.t0)}–${hmPlain(r.t1 + 5)} · km ${Math.round(r.k0)}–${Math.round(r.k1)} · ${esc(a)}${a !== b ? ' → ' + esc(b) : ''}`;
}
function renderAlerts() {
  const A = [];
  if (WX) {
    for (const r of runs(s => isThunder(s.w))) {
      const mm = Math.max(...r.s.map(s => s.w.mm || 0)), g = Math.max(...r.s.map(s => s.w.g || 0)), pp = Math.max(...r.s.map(s => s.w.pp || 0));
      A.push({ sev: 'critical', ic: '⛈️', t: r.t0, title: 'Trovoadas no caminho', txt: `${runText(r)}. Modelo indica ${nf(mm, 1)} mm/h na média da área, rajadas de ${nf(g)} km/h e probabilidade de ${nf(pp)}%. Temporal de verão é localizado e pode despejar muito mais num ponto: se cair forte, com raios ou granizo, espere num posto, nunca no acostamento.`, km: r.k0 });
    }
    for (const r of runs(s => s.w && s.w.mm >= 4 && !isThunder(s.w))) {
      const mm = Math.max(...r.s.map(s => s.w.mm || 0));
      A.push({ sev: 'serious', ic: '🌧️', t: r.t0, title: 'Chuva forte', txt: `${runText(r)}. Até ${nf(mm, 1)} mm/h: risco de aquaplanagem; reduza a velocidade e acenda os faróis.`, km: r.k0 });
    }
    for (const r of runs(s => s.w && s.w.mm >= 0.5 && s.w.mm < 4 && !isThunder(s.w))) {
      if (r.t1 - r.t0 < 10) continue;
      const mm = Math.max(...r.s.map(s => s.w.mm || 0));
      A.push({ sev: 'warning', ic: '🌦️', t: r.t0, title: 'Chuva', txt: `${runText(r)}. Até ${nf(mm, 1)} mm/h, com pista molhada.`, km: r.k0 });
    }
    for (const r of runs(s => isFog(s.w))) {
      const v = Math.min(...r.s.map(s => s.w.vis ?? 9999));
      A.push({ sev: v < 400 ? 'serious' : 'warning', ic: '🌫️', t: r.t0, title: v < 400 ? 'Neblina densa' : 'Neblina', txt: `${runText(r)}. Visibilidade de até ${v < 9999 ? nf(v) + ' m' : '< 1 km'}. Use farol baixo e de neblina, nunca o alerta com o carro em movimento, e aumente a distância.`, km: r.k0 });
    }
    for (const r of runs(s => s.w && s.w.g >= 55)) {
      const g = Math.max(...r.s.map(s => s.w.g || 0));
      A.push({ sev: 'warning', ic: '💨', t: r.t0, title: 'Rajadas de vento', txt: `${runText(r)}. Rajadas de até ${nf(g)} km/h: segure firme o volante perto de caminhões e em pontes.`, km: r.k0 });
    }
  }
  const nr = runs(s => s.night);
  if (nr.length) {
    const r = nr[0], segs = [...new Set(r.s.map(s => segAt(s.km).road))];
    A.push({ sev: 'info', ic: '🌙', t: r.t0, title: 'Trecho noturno', txt: `Escurece por volta das ${hmPlain(sunAt(r.k0, r.t0).set)}. Você dirige à noite por ${dur(nr.reduce((a, x) => a + x.t1 - x.t0 + 5, 0))}, do km ${Math.round(r.k0)} até o fim (${esc(segs.join(', '))}). ${r.s.some(s => segAt(s.km).id === 's14') ? 'A descida da serra (Pouso Novo → Marques de Souza) fica no escuro.' : ''}`, km: r.k0 });
  }
  if (PLAN.driveMin > 240 && !PLAN.stops.length) A.push({ sev: 'warning', ic: '☕', t: PLAN.dep + 1, title: 'Sem paradas programadas', txt: `São ${dur(PLAN.driveMin)} ao volante. Programe pausas de 15–20 min a cada 2 h: há sugestões no painel "Paradas e desvios".` });
  const ff = ROUTE.tolls.filter(t => /free/i.test(t.kind) && t.km >= PLAN.start);
  if (ff.length) A.push({ sev: 'info', ic: '🏷️', t: tAtKm(ff[0].km) ?? 0, title: 'Pedágio sem cabine (free flow)', txt: `${ff.map(t => `${t.name} (${t.road}, ≈ ${hmPlain(tAtKm(t.km))})`).join(' e ')}: sem cancela. Com tag, a cobrança é automática; sem tag, pague pela placa no app ou site da EPR Iguaçu para não levar multa.`, km: ff[0].km });
  const segOn = id => ROUTE.segments.find(s => s.id === id && s.b > PLAN.start);
  if (segOn('s10')) A.push({ sev: 'warning', ic: '🛣️', t: tAtKm(segOn('s10').a) ?? 0, title: 'Atalho por estradas municipais', txt: 'Entre Bom Jesus do Oeste e Maravilha (≈ km 384–401), o cálculo usa ~13 km de estradas rurais. Se estiver em terra e chovendo, siga pelas rodovias.', km: 384 });
  if (segOn('s15')) {
    const t = tAtKm(Math.max(795, PLAN.start)), m = ((t % 1440) + 1440) % 1440, dw = wday(addDays(DATE(), Math.floor(t / 1440)));
    const working = dw >= 1 && dw <= 6 && m >= 540 && m <= 990;
    A.push({ sev: working ? 'warning' : 'info', ic: '🚧', t, title: 'Obras na BR-386 (Lajeado/Estrela)', txt: `Reparo na cabeceira da ponte do Taquari e sinalização no retorno da Havan (km 349): bloqueios de faixa e pare-e-siga, em geral das 9h às 16h. Você passa ≈ ${hmPlain(t)}${working ? ', dentro do horário de obras' : ', provavelmente fora do horário das obras'}.`, km: 795 });
  }
  if (wday(DATE()) === 0 && PLAN.arr > 17 * 60) A.push({ sev: 'info', ic: '🚗', t: PLAN.arr - 60, title: 'Domingo à noite na chegada', txt: 'Retorno de fim de semana: trânsito mais intenso na BR-386 sentido capital (Montenegro → Canoas) e na BR-448.' });
  if (WX && !WX.live) A.push({ sev: 'info', ic: 'ℹ️', t: -1, title: 'Previsão salva', txt: `Mostrando a previsão salva em ${esc(D.wx.fetchedAt)}. Toque em "Atualizar previsão" para buscar a mais recente.` });
  if (!WX) A.push(WX_ERR
    ? { sev: 'warning', ic: '📡', t: -1, title: 'Previsão indisponível no momento', txt: 'O serviço de previsão não respondeu. Os tempos, as estradas e os pedágios continuam válidos. Tente "Atualizar previsão" em instantes.' }
    : { sev: 'warning', ic: '📅', t: -1, title: 'Sem previsão para esta data', txt: 'A previsão por hora cobre até 16 dias à frente. Os tempos e as estradas continuam válidos.' });

  const order = { critical: 0, serious: 1, warning: 2, info: 3, good: 4 };
  A.sort((a, b) => (a.t ?? 0) - (b.t ?? 0) || order[a.sev] - order[b.sev]);
  const LIMIT = innerWidth < 640 ? 3 : 6, extra = A.length - LIMIT;
  $('#alerts').innerHTML = A.length ? A.map((a, i) => `<div class="alert ${a.sev}${i >= LIMIT && !alertsOpen ? ' hidden' : ''}"><div class="ic" aria-hidden="true">${a.ic}</div><div><b>${a.title}</b><p>${a.txt}</p>${a.km != null ? `<span class="go" data-km="${a.km}">ver no mapa →</span>` : ''}</div></div>`).join('')
    : `<div class="alert good"><div class="ic">✓</div><div><b>Nenhum alerta</b><p>Sem chuva relevante prevista no seu horário.</p></div></div>`;
  if (extra > 0) $('#alerts').insertAdjacentHTML('beforeend', `<button class="btn more-alerts" id="btnMoreAlerts">${alertsOpen ? 'Mostrar menos' : `Mostrar mais ${extra} alerta${extra > 1 ? 's' : ''}`}</button>`);
  const mb = $('#btnMoreAlerts'); if (mb) mb.onclick = () => { alertsOpen = !alertsOpen; renderAlerts(); };
  $$('#alerts .go').forEach(e => e.onclick = () => focusKm(+e.dataset.km));
}
let alertsOpen = false;

/* ---------------- mapa ---------------- */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const TILE = {
  light: ESRI + 'Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  dark: ESRI + 'Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  lightRef: ESRI + 'Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
  darkRef: ESRI + 'Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
};
function initMap() {
  map = L.map('map', { zoomControl: true, preferCanvas: false, scrollWheelZoom: true });
  const esriAttr = 'Mapa © Esri, HERE, Garmin, © OpenStreetMap';
  layers.carto = L.tileLayer(isDark() ? TILE.dark : TILE.light, { maxZoom: 19, maxNativeZoom: 16, attribution: esriAttr });
  layers.cartoRef = L.tileLayer(isDark() ? TILE.darkRef : TILE.lightRef, { maxZoom: 19, maxNativeZoom: 16, pane: 'shadowPane' });
  layers.osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
  layers.sat = L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagens © Esri' });
  layers.carto.addTo(map); layers.cartoRef.addTo(map);
  L.control.layers({ 'Mapa': layers.carto, 'Ruas (OSM)': layers.osm, 'Satélite': layers.sat }, { 'Nomes das cidades': layers.cartoRef }, { position: 'topright' }).addTo(map);
  map.on('zoomend', renderHourMarks);
  L.control.scale({ imperial: false }).addTo(map);
  layers.base = L.layerGroup().addTo(map);
  layers.route = L.layerGroup().addTo(map);
  layers.marks = L.layerGroup().addTo(map);
  layers.hours = L.layerGroup().addTo(map);
  layers.hl = L.layerGroup().addTo(map);
  map.on('click', onMapClick);
}
let CHUNKS = [];
function renderMapBase(fit = true) {
  layers.base.clearLayers();
  const ll = ROUTE.pts.map(p => [p[0], p[1]]);
  L.polyline(ll, { color: isDark() ? '#d7dce4' : '#ffffff', weight: 10, opacity: isDark() ? .55 : .9, interactive: false }).addTo(layers.base);
  // pedaços de ~10 km (um por ponto de previsão)
  const P = ROUTE.places; CHUNKS = [];
  for (let i = 0; i < P.length; i++) {
    const a = i === 0 ? 0 : (P[i - 1].km + P[i].km) / 2, b = i === P.length - 1 ? ROUTE.distKm : (P[i].km + P[i + 1].km) / 2;
    const pts = [llAtKm(a)];
    for (const p of ROUTE.pts) if (p[2] > a && p[2] < b) pts.push([p[0], p[1]]);
    pts.push(llAtKm(b));
    CHUNKS.push({ i, a, b, mid: (a + b) / 2, ll: pts });
  }
  if (fit) map.fitBounds(L.latLngBounds(ll).pad(0.05));
}
function chunkStyle(c) {
  const M = tAtKm(c.mid);
  if (M == null) return { color: noneColor(), opacity: .35 };
  if (S.mapColor === 'quality') return { color: qColor(segAt(c.mid).q) };
  const w = wxAt(c.mid, M);
  if (S.mapColor === 'pp') return { color: ppColor(w && w.pp) };
  return { color: rainColor(w) };
}
function chunkTip(c) {
  const M = tAtKm(c.mid), w = M != null ? wxAt(c.mid, M) : null, seg = segAt(c.mid), night = M != null && isNight(c.mid, M);
  const [d, e] = wDesc(w, night);
  return `<b>${esc(cityName(placeAt(c.mid)))}</b> · km ${Math.round(c.mid)}<br>${esc(seg.road)} · ${qInfo(seg.q).label}<br>` +
    (M == null ? 'trecho já percorrido' : `Passa ≈ <b>${hmPlain(M)}</b> · ${e} ${d}${w ? `<br>Chuva ${nf(w.mm, 1)} mm/h · prob. ${nf(w.pp)}% · ${nf(w.t)}°C` : ''}`);
}
function renderMapDynamic() {
  if (!map) return;
  layers.route.clearLayers(); layers.marks.clearLayers(); layers.hours.clearLayers();
  for (const c of CHUNKS) {
    const st = chunkStyle(c);
    L.polyline(c.ll, { weight: 6, opacity: st.opacity ?? 1, color: st.color, lineCap: 'butt' })
      .bindTooltip(() => chunkTip(c), { sticky: true, direction: 'top', opacity: 1 })
      .on('click', ev => { L.DomEvent.stopPropagation(ev); onMapClick(ev); })
      .addTo(layers.route);
  }
  // origem e destino
  const o = ROUTE.pts[0], z = ROUTE.pts[ROUTE.pts.length - 1];
  L.marker([o[0], o[1]], { icon: L.divIcon({ className: '', html: '<div class="end-mk">A</div>', iconSize: [26, 26], iconAnchor: [13, 13] }), title: D.origin.name }).bindPopup(`<div class="pop"><h4>${esc(D.origin.name)}</h4><div class="row">Saída ${S.time} · ${WDF[wday(S.date)]} ${ddmm(S.date)}</div></div>`).addTo(layers.marks);
  L.marker([z[0], z[1]], { icon: L.divIcon({ className: '', html: '<div class="end-mk">B</div>', iconSize: [26, 26], iconAnchor: [13, 13] }), title: D.dest.name }).bindPopup(`<div class="pop"><h4>${esc(D.dest.name)}</h4><div class="row">Chegada ≈ ${hm(PLAN.arr)}</div></div>`).addTo(layers.marks);
  // pedágios
  for (const t of ROUTE.tolls) {
    const ff = /free/i.test(t.kind);
    L.marker(llAtKm(t.km), { icon: L.divIcon({ className: '', html: `<div class="toll-mk${ff ? ' ff' : ''}">R$</div>`, iconSize: [26, 16], iconAnchor: [13, 8] }), title: 'Pedágio ' + t.name })
      .bindPopup(`<div class="pop"><h4>Pedágio ${esc(t.name)}</h4><div class="row">${esc(t.road)} · ${esc(t.op)}<br>${esc(t.kind)} · <b>${brl(t.price)}</b> (${esc(t.ref)})<br>Você passa ≈ ${t.km >= PLAN.start ? hmPlain(tAtKm(t.km)) : '—'}${t.approx ? '<br><span class="muted small">posição aproximada</span>' : ''}</div></div>`)
      .addTo(layers.marks);
  }
  // paradas
  PLAN.stops.forEach((s, i) => {
    const ta = tAtKm(s.km);
    L.marker(llAtKm(s.km), { icon: L.divIcon({ className: '', html: `<div class="stop-mk">${i + 1}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) })
      .bindPopup(`<div class="pop"><h4>Parada ${i + 1}: ${esc(s.name)}</h4><div class="row">Chega ${hmPlain(ta)} · sai ${hmPlain(ta + s.min)} (${dur(s.min)})</div></div>`).addTo(layers.marks);
  });
  S.vias.forEach(v => L.circleMarker([v.lat, v.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#257de0', fillOpacity: 1 }).bindTooltip('Desvio: ' + v.name).addTo(layers.marks));
  renderHourMarks();
  renderLegend();
}
// posições hora a hora (de 2 em 2 h quando o mapa está afastado)
function renderHourMarks() {
  if (!layers.hours || !PLAN) return;
  layers.hours.clearLayers();
  if (!S.hours) return;
  const every = map.getZoom() < 7 ? 2 : 1;
  for (let H = Math.ceil(PLAN.dep / 60 + 0.01); H * 60 < PLAN.arr; H++) {
    if (H % every) continue;
    const M = H * 60, p = posAt(M), w = wxAt(p.km, M), [, e] = wDesc(w, isNight(p.km, M));
    L.marker(llAtKm(p.km), { icon: L.divIcon({ className: '', html: `<div class="hr-mk">${e} ${pad(H % 24)}h</div>`, iconSize: [62, 22], iconAnchor: [-6, 11] }), zIndexOffset: 500 })
      .bindPopup(popHtml(p.km, M)).addTo(layers.hours);
  }
}
function popHtml(km, M, acts = '') {
  const w = M != null ? wxAt(km, M) : null, seg = segAt(km), [d, e] = wDesc(w, M != null && isNight(km, M));
  return `<div class="pop"><h4>${esc(cityName(placeAt(km)))} · km ${Math.round(km)}</h4>
  <div class="row">${esc(seg.road)} — ${esc(seg.title)}<br>${qBadge(seg.q)}</div>
  <div class="row" style="margin-top:6px">${M != null ? `Você passa ≈ <b>${hmPlain(M)}</b><br>${e} ${d}${w ? ` · ${nf(w.t)}°C<br>Chuva ${nf(w.mm, 1)} mm/h · prob. ${nf(w.pp)}%<br>Rajadas ${nf(w.g)} km/h${w.vis != null ? ` · visib. ${w.vis >= 10000 ? '>10 km' : nf(w.vis) + ' m'}` : ''}` : ''}` : 'trecho já percorrido'}</div>${acts}</div>`;
}
function renderLegend() {
  let h = '';
  if (S.mapColor === 'quality') h = [5, 3, 2, 1].map(q => `<span class="sw"><i style="background:${qColor(q)}"></i>${qInfo(q).ic} ${q === 5 ? 'Bom/Ótimo' : qInfo(q).label}</span>`).join('');
  else if (S.mapColor === 'pp') h = `<span>Prob. de chuva na hora em que você passa:</span>` + [0, 25, 50, 75, 100].map(v => `<span class="sw"><i style="background:${ppColor(v)}"></i>${v}%</span>`).join('');
  else h = `<span>Chuva na hora em que você passa:</span>` + RAIN_BINS.map(b => `<span class="sw"><i style="background:${b.f == null ? noneColor() : blue(b.f)}"></i>${b.label}</span>`).join('');
  $('#mapLegend').innerHTML = h + `<span class="sw"><span class="toll-mk" style="font-size:9px">R$</span> pedágio</span>`;
}
function onMapClick(ev) {
  const { lat, lng } = ev.latlng;
  const np = nearestPt(lat, lng);
  if (np.dist > 4) {
    L.popup().setLatLng(ev.latlng).setContent(`<div class="pop"><h4>Fora da rota</h4><div class="row">A ${nf(np.dist)} km da rota.</div><div class="acts"><button class="btn sm" id="popVia">Desviar por este ponto</button></div></div>`).openOn(map);
    setTimeout(() => { const b = $('#popVia'); if (b) b.onclick = () => { map.closePopup(); addVia({ name: `Ponto ${lat.toFixed(3)}, ${lng.toFixed(3)}`, lat, lon: lng }); }; }, 0);
    return;
  }
  const km = np.km, M = km >= PLAN.start ? tAtKm(km) : null;
  L.popup().setLatLng(llAtKm(km)).setContent(popHtml(km, M, `<div class="acts"><button class="btn sm" id="popStop">+ Parada aqui (20 min)</button></div>`)).openOn(map);
  setTimeout(() => { const b = $('#popStop'); if (b) b.onclick = () => { map.closePopup(); addStop(km, cityName(placeAt(km)), 20); }; }, 0);
}
function focusKm(km, zoom = 11) {
  document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  const ll = llAtKm(km), M = km >= PLAN.start ? tAtKm(km) : null;
  setTimeout(() => { map.setView(ll, zoom); L.popup().setLatLng(ll).setContent(popHtml(km, M)).openOn(map); }, 250);
}
function highlightSeg(seg) {
  layers.hl.clearLayers();
  const pts = ROUTE.pts.filter(p => p[2] >= seg.a && p[2] <= seg.b).map(p => [p[0], p[1]]);
  if (pts.length < 2) return;
  const pl = L.polyline(pts, { color: isDark() ? '#ffffff' : '#191919', weight: 12, opacity: .35, interactive: false }).addTo(layers.hl);
  map.fitBounds(pl.getBounds().pad(0.2));
  setTimeout(() => layers.hl.clearLayers(), 6000);
}

/* radar */
let radarLayer = null;
async function toggleRadar(on) {
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; $('#radarTime').textContent = ''; }
  if (!on) return;
  try {
    const j = await (await fetch('https://api.rainviewer.com/public/weather-maps.json')).json();
    const f = j.radar.past[j.radar.past.length - 1];
    radarLayer = L.tileLayer(`${j.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, { opacity: .65, maxNativeZoom: 7, maxZoom: 19, zIndex: 400, attribution: 'Radar © RainViewer' }).addTo(map);
    const t = new Date(f.time * 1000).toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
    $('#radarTime').textContent = `(imagem das ${t})`;
  } catch (e) { toast('Radar indisponível no momento'); $('#chkRadar').checked = false; }
}

/* ---------------- paradas ---------------- */
let stopSeq = Date.now();
function addStop(km, name, min) {
  const ll = llAtKm(km);
  S.stops.push({ id: ++stopSeq, km: +km.toFixed(2), lat: ll[0], lon: ll[1], name, min: +min });
  renderAll(); toast(`Parada adicionada: ${name}`);
}
const SERVICE = ['Cascavel', 'Capitão Leônidas Marques', 'Realeza', 'Ampére', 'Francisco Beltrão', 'Marmeleiro', 'Campo Erê', 'Maravilha', 'Palmitos', 'Iraí', 'Frederico Westphalen', 'Seberi', 'Sarandi', 'Carazinho', 'Soledade', 'Lajeado', 'Estrela', 'Montenegro', 'Chapecó', 'Passo Fundo', 'Erechim'];
function cityList() {
  const seen = new Map();
  for (const p of ROUTE.places) if (p.city && !seen.has(p.city)) seen.set(p.city, p);
  return [...seen.values()];
}
function suggestions() {
  const out = [], cities = cityList().filter(p => SERVICE.includes(p.city) && p.km > PLAN.start + 30 && p.km < ROUTE.distKm - 40);
  if (!cities.length) return out;
  const near = M => cities.reduce((b, p) => Math.abs(tAtKm(p.km) - M) < Math.abs(tAtKm(b.km) - M) ? p : b, cities[0]);
  const used = new Set(PLAN.stops.map(s => s.name));
  // almoço perto de 12h30
  const lunch = PLAN.dep < 12 * 60 && PLAN.arr > 13 * 60 ? near(12 * 60 + 30) : null;
  if (lunch) out.push({ km: lunch.km, name: lunch.city + '/' + lunch.uf, min: 45, label: `🍽️ Almoço · ${lunch.city} ≈ ${hmPlain(tAtKm(lunch.km))}` });
  for (let M = PLAN.dep + 120; M < PLAN.arr - 60; M += 120) {
    const c = near(M);
    if (lunch && c.city === lunch.city) continue;
    if (out.some(o => o.name.startsWith(c.city))) continue;
    out.push({ km: c.km, name: c.city + '/' + c.uf, min: 20, label: `☕ Pausa · ${c.city} ≈ ${hmPlain(tAtKm(c.km))}` });
  }
  return out.filter(o => !used.has(o.name));
}
function renderStops() {
  const box = $('#stops');
  const vias = S.vias.map((v, i) => `<div class="stop"><div class="n via">↪</div><div><div class="t">Desvio por ${esc(v.name)}</div><div class="s">rota recalculada</div></div><button class="x" data-via="${i}" aria-label="Remover desvio">×</button></div>`).join('');
  const st = PLAN.stops.map((s, i) => {
    const ta = tAtKm(s.km);
    const opts = [10, 15, 20, 30, 45, 60, 90, 120, 480, 600].map(m => `<option value="${m}" ${m === s.min ? 'selected' : ''}>${dur(m)}</option>`).join('');
    return `<div class="stop"><div class="n">${i + 1}</div><div><div class="t">${esc(s.name)}</div><div class="s">km ${Math.round(s.km)} · chega ${hmPlain(ta)} · sai ${hmPlain(ta + s.min)} · <select data-min="${s.id}" aria-label="Duração">${opts}</select></div></div><button class="x" data-del="${s.id}" aria-label="Remover parada">×</button></div>`;
  }).join('');
  box.innerHTML = vias + st || `<div class="empty">Nenhuma parada. Adicione abaixo, use uma sugestão ou toque na rota no mapa.</div>`;
  $$('[data-del]', box).forEach(b => b.onclick = () => { S.stops = S.stops.filter(s => s.id !== +b.dataset.del); renderAll(); });
  $$('[data-min]', box).forEach(b => b.onchange = () => { const s = S.stops.find(x => x.id === +b.dataset.min); s.min = +b.value; renderAll(); });
  $$('[data-via]', box).forEach(b => b.onclick = () => { S.vias.splice(+b.dataset.via, 1); rebuildRoute(); });
  // select de cidades
  $('#selStopCity').innerHTML = cityList().filter(p => p.km > PLAN.start && p.km < ROUTE.distKm - 1).map(p => `<option value="${p.km}">${esc(p.city)}/${p.uf} · km ${Math.round(p.km)} · ${hmPlain(tAtKm(p.km))}</option>`).join('');
  const sg = suggestions();
  $('#stopSugs').innerHTML = sg.length ? `<span class="muted small" style="width:100%">Sugestões (pausa a cada ~2 h):</span>` + sg.map((s, i) => `<button class="sug" data-sug="${i}">${s.label}</button>`).join('') + (sg.length > 1 ? `<button class="sug" data-sug="all">+ todas</button>` : '') : '';
  $$('[data-sug]').forEach(b => b.onclick = () => {
    const list = b.dataset.sug === 'all' ? sg : [sg[+b.dataset.sug]];
    for (const s of list) { const ll = llAtKm(s.km); S.stops.push({ id: ++stopSeq, km: +s.km.toFixed(2), lat: ll[0], lon: ll[1], name: s.name, min: s.min }); }
    renderAll(); toast(list.length > 1 ? `${list.length} paradas adicionadas` : `Parada adicionada: ${list[0].name}`);
  });
}

/* ---------------- desvios: recalcular rota ---------------- */
async function addVia(v) {
  S.vias.push(v);
  // ordena desvios pela posição aproximada ao longo da rota padrão
  S.vias.forEach(x => x._k = nearestPt(x.lat, x.lon, DEFAULT_ROUTE).km);
  S.vias.sort((a, b) => a._k - b._k); S.vias.forEach(x => delete x._k);
  await rebuildRoute();
}
async function geocode(q) {
  const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=br&accept-language=pt-BR&q=${encodeURIComponent(q)}`;
  const j = await (await fetch(u)).json();
  if (!j.length) throw new Error('Lugar não encontrado');
  return { name: j[0].display_name.split(',').slice(0, 2).join(',').trim(), lat: +j[0].lat, lon: +j[0].lon };
}
async function rebuildRoute() {
  if (!S.vias.length) {
    ROUTE = DEFAULT_ROUTE; resnapStops(); afterRouteChange(); return;
  }
  setStatus('Recalculando rota com desvio…', '#fbb315');
  try {
    ROUTE = await routeFromOSRM(S.vias);
    resnapStops(); afterRouteChange();
  } catch (e) {
    S.vias.pop(); setStatus('Não foi possível recalcular a rota: ' + esc(e.message), '#dc3c3d');
  }
}
function resnapStops() {
  for (const s of S.stops) { const np = nearestPt(s.lat, s.lon); s.km = +np.km.toFixed(2); }
}
async function afterRouteChange() {
  renderMapBase(); PLAN = buildPlan();
  await loadWx(true);
}
async function routeFromOSRM(vias) {
  const pts = [D.origin, ...vias, D.dest].map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${pts}?overview=full&geometries=geojson&steps=true&annotations=distance,duration`);
  const j = await r.json();
  if (j.code !== 'Ok') throw new Error(j.message || j.code);
  const rt = j.routes[0], co = rt.geometry.coordinates;
  const dist = [], durA = [];
  rt.legs.forEach(l => { dist.push(...l.annotation.distance); durA.push(...l.annotation.duration); });
  let cd = 0, ct = 0; const all = [[co[0][1], co[0][0], 0, 0]];
  for (let i = 1; i < co.length; i++) { cd += dist[i - 1] || 0; ct += durA[i - 1] || 0; all.push([co[i][1], co[i][0], cd / 1000, ct]); }
  // afina: mantém um ponto a cada ~120 m
  const kept = [all[0]];
  for (let i = 1; i < all.length - 1; i++) if (all[i][2] - kept[kept.length - 1][2] > 0.12) kept.push(all[i]);
  kept.push(all[all.length - 1]);
  const R = { pts: kept.map(p => [+p[0].toFixed(5), +p[1].toFixed(5), +p[2].toFixed(3), Math.round(p[3])]), distKm: +(cd / 1000).toFixed(1), durS: Math.round(ct), isDefault: false };
  // passos (rodovias)
  const steps = []; let ck = 0;
  rt.legs.forEach(l => l.steps.forEach(s => { steps.push({ km: ck / 1000, ref: s.ref || '', name: s.name || '' }); ck += s.distance; }));
  R.steps = steps;
  // pontos a cada 10 km com nome da cidade (aproveita os da rota padrão quando próximos)
  R.places = [];
  for (let k = 0; k <= R.distKm; k += 10) R.places.push(placeFor(R, k));
  if (R.distKm - R.places[R.places.length - 1].km > 3) R.places.push(placeFor(R, R.distKm));
  // trechos: reaproveita a curadoria onde a rota coincide com a padrão
  R.segments = segmentsFor(R);
  R.tolls = D.tolls.map(t => { const ll = interp(t.km, DEFAULT_ROUTE); const np = nearestPt(ll.lat, ll.lon, R); return np.dist < 1.5 ? { ...t, km: np.km } : null; }).filter(Boolean);
  R.elev = await elevFor(R);
  reverseQueue(R);
  return R;
}
function placeFor(R, km) {
  const q = interp(km, R);
  let best = null, bd = 9;
  for (const p of D.places) { const d = Math.hypot((p.lat - q.lat) * 111, (p.lon - q.lon) * 111 * Math.cos(q.lat * Math.PI / 180)); if (d < bd) { bd = d; best = p; } }
  return { km: +km.toFixed(1), lat: +q.lat.toFixed(4), lon: +q.lon.toFixed(4), city: best ? best.city : null, uf: best ? best.uf : '' };
}
function segmentsFor(R) {
  const refAt = km => { let r = R.steps[0]; for (const s of R.steps) { if (s.km <= km) r = s; else break; } return r.ref || r.name || 'Estrada local'; };
  const marks = [];
  for (let k = 0; k <= R.distKm; k += 1) {
    const q = interp(k, R), np = nearestPt(q.lat, q.lon, DEFAULT_ROUTE);
    const cur = np.dist < 1.2 ? DEFAULT_ROUTE.segments.find(s => np.km >= s.a && np.km < s.b) : null;
    marks.push({ k, id: cur ? cur.id : 'x:' + refAt(k).split(';')[0].trim() });
  }
  const runsA = [];
  for (const m of marks) { const l = runsA[runsA.length - 1]; if (l && l.id === m.id) l.b = m.k + 1; else runsA.push({ id: m.id, a: m.k, b: m.k + 1 }); }
  // funde pedaços muito curtos no anterior
  const merged = [];
  for (const r of runsA) { const l = merged[merged.length - 1]; if (l && (r.b - r.a < 3)) l.b = r.b; else merged.push({ ...r }); }
  merged[merged.length - 1].b = R.distKm;
  let g = 0;
  return merged.map(r => {
    const cur = DEFAULT_ROUTE.segments.find(s => s.id === r.id);
    if (cur) return { ...cur, a: r.a, b: r.b, id: cur.id };
    const road = r.id.slice(2);
    const pa = nearestCity(R, r.a), pb = nearestCity(R, r.b);
    return { id: 'g' + (++g), a: r.a, b: r.b, road, title: `${pa} → ${pb}`, uf: '', q: null, conf: null, admin: '—', pista: '—', toll: null, desc: 'Trecho fora da rota padrão: sem avaliação curada. Confira as condições com a PRF e o órgão responsável antes de seguir.', watch: [] };
  });
}
function nearestCity(R, km) { const P = R.places; let b = P[0]; for (const p of P) if (Math.abs(p.km - km) < Math.abs(b.km - km)) b = p; return b.city || `km ${Math.round(km)}`; }
async function elevFor(R) {
  const ks = []; for (let k = 0; k <= R.distKm; k += 5) ks.push(k);
  const out = [];
  for (let i = 0; i < ks.length; i += 100) {
    const ch = ks.slice(i, i + 100).map(k => interp(k, R));
    try {
      const j = await (await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${ch.map(c => c.lat.toFixed(4)).join(',')}&longitude=${ch.map(c => c.lon.toFixed(4)).join(',')}`)).json();
      j.elevation.forEach((e, n) => out.push([ks[i + n], e]));
    } catch (e) { }
  }
  return out;
}
async function reverseQueue(R) {
  for (const p of R.places) {
    if (p.city) continue;
    await new Promise(r => setTimeout(r, 1100));
    if (ROUTE !== R) return;
    try {
      const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=pt-BR&lat=${p.lat}&lon=${p.lon}`)).json();
      const a = j.address || {};
      p.city = a.city || a.town || a.municipality || a.village || a.county || null;
      p.uf = (a['ISO3166-2-lvl4'] || '').slice(-2);
    } catch (e) { }
  }
  if (ROUTE === R) { R.segments.forEach(s => { if (!s.q && s.id.startsWith('g')) s.title = `${nearestCity(R, s.a)} → ${nearestCity(R, s.b)}`; }); renderAll(); }
}

/* ---------------- SVG helpers ---------------- */
const NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
function svgRoot(container, W, H) { container.innerHTML = ''; const s = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' }); container.appendChild(s); return s; }
const roundTop = (x, y, w, h, r) => { r = Math.min(r, w / 2, h); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };
function keyCities(xOf, minPx = 74, subChars = 0) {
  const first = cityList().filter(p => p.km >= PLAN.start);
  const pri = ['Goioerê', 'Cascavel', 'Francisco Beltrão', 'Maravilha', 'Iraí', 'Frederico Westphalen', 'Carazinho', 'Soledade', 'Lajeado', 'Porto Alegre', 'Capitão Leônidas Marques', 'Campo Erê', 'Sarandi', 'Montenegro', 'Chapecó', 'Passo Fundo', 'Erechim'];
  const cand = [...first].sort((a, b) => { const ia = pri.indexOf(a.city), ib = pri.indexOf(b.city); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
  const wOf = c => Math.max(c.city.length * 6.6, subChars * 5.9) + 10; // largura estimada do rótulo (11px, negrito)
  const sel = [];
  for (const c of cand) if (sel.every(s => Math.abs(xOf(s.km) - xOf(c.km)) >= Math.max(minPx, (wOf(s) + wOf(c)) / 2 + 6))) sel.push(c);
  return sel.sort((a, b) => a.km - b.km);
}
const anchorAt = (x, W, pad = 60) => x < pad ? 'start' : x > W - pad ? 'end' : 'middle';
const shortName = (s, n = 17) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/* ---------------- faixa da rota (km) ---------------- */
function renderStrip() {
  const box = $('#strip'), W = Math.max(box.clientWidth, 320), H = 150, L0 = 4, R0 = 4;
  const k0 = PLAN.start, k1 = ROUTE.distKm, x = k => L0 + (k - k0) / (k1 - k0) * (W - L0 - R0);
  const s = svgRoot(box, W, H);
  const yQ = 34, hQ = 30, yR = 74, hR = 18;
  // trechos (qualidade)
  for (const sg of ROUTE.segments) {
    if (sg.b <= k0) continue;
    const a = x(Math.max(sg.a, k0)), b = x(sg.b), w = Math.max(1, b - a - 2);
    svgEl('rect', { x: a + 1, y: yQ, width: w, height: hQ, rx: 4, fill: qColor(sg.q) }, s);
    if (w > 46) { const t = svgEl('text', { x: a + 1 + w / 2, y: yQ + 19, 'text-anchor': 'middle', style: `fill:#191919;font-weight:700;font-size:${w > 70 ? 11 : 10}px` }, s); t.textContent = sg.road.split(' ')[0]; }
  }
  // chuva no momento da passagem (pedaços de 10 km)
  for (const c of CHUNKS) {
    if (c.b <= k0) continue;
    const M = tAtKm(clamp(c.mid, k0, k1)), w = M != null ? wxAt(c.mid, M) : null;
    const a = x(Math.max(c.a, k0)), b = x(c.b);
    svgEl('rect', { x: a, y: yR, width: Math.max(1, b - a - 1), height: hR, fill: rainColor(w) }, s);
    if (isThunder(w) && b - a > 8) { const t = svgEl('text', { x: (a + b) / 2, y: yR + 13, 'text-anchor': 'middle', style: 'font-size:10px' }, s); t.textContent = '⚡'; }
  }
  const lab = (txt, y, cls = '') => { const t = svgEl('text', { x: L0, y, class: cls }, s); t.textContent = txt; };
  lab('Qualidade da estrada', yQ - 6); lab('Chuva quando você passa', yR - 4);
  // divisas
  let prevUF = null;
  for (const p of ROUTE.places) {
    if (p.km < k0) { prevUF = p.uf; continue; }
    if (prevUF && p.uf && p.uf !== prevUF) {
      const xx = x(p.km - 5);
      svgEl('line', { x1: xx, x2: xx, y1: yQ - 2, y2: yR + hR + 2, stroke: 'var(--text)', 'stroke-width': 1, opacity: .5 }, s);
      if (xx > 140) { const t = svgEl('text', { x: xx + 3, y: yQ - 6, class: 't-strong', style: 'font-size:10px' }, s); t.textContent = `${prevUF} | ${p.uf}`; }
    }
    prevUF = p.uf;
  }
  // pedágios
  for (const t of ROUTE.tolls) { if (t.km < k0) continue; const xx = x(t.km); svgEl('path', { d: `M${xx - 4},${yQ - 1}L${xx + 4},${yQ - 1}L${xx},${yQ + 5}Z`, fill: 'var(--text)' }, s); }
  // cidades e horários
  const yC = yR + hR + 16;
  for (const c of keyCities(x, 74, 19)) {
    const xx = x(c.km), anchor = xx < 40 ? 'start' : xx > W - 40 ? 'end' : 'middle';
    svgEl('line', { x1: xx, x2: xx, y1: yR + hR, y2: yR + hR + 4, class: 'axis' }, s);
    const t = svgEl('text', { x: xx, y: yC, 'text-anchor': anchor, class: 't-strong' }, s); t.textContent = c.city;
    const t2 = svgEl('text', { x: xx, y: yC + 14, 'text-anchor': anchor }, s); t2.textContent = `${hmPlain(tAtKm(c.km))} · km ${Math.round(c.km)}`;
  }
  // interação
  const ov = svgEl('rect', { x: 0, y: yQ - 4, width: W, height: yR + hR - yQ + 8, fill: 'transparent', style: 'cursor:pointer' }, s);
  const xh = svgEl('line', { y1: yQ - 4, y2: yR + hR + 4, class: 'xh', visibility: 'hidden' }, s);
  const kmOf = e => { const r = s.getBoundingClientRect(); return clamp(k0 + ((e.clientX - r.left) * W / r.width - L0) / (W - L0 - R0) * (k1 - k0), k0, k1); };
  onHover(ov, e => {
    const km = kmOf(e), r = s.getBoundingClientRect(), xx = x(km); xh.setAttribute('x1', xx); xh.setAttribute('x2', xx); xh.setAttribute('visibility', 'visible');
    const sg = segAt(km), M = tAtKm(km), w = wxAt(km, M), [d, em] = wDesc(w, isNight(km, M));
    showTT(`<b>${esc(cityName(placeAt(km)))}</b> · km ${Math.round(km)}<div>${esc(sg.road)} — ${esc(sg.title)}</div><div style="margin:4px 0">${qBadge(sg.q)}</div><div class="r"><span>Passa</span><span>${hmPlain(M)}</span></div><div class="r"><span>Tempo</span><span>${em} ${d}</span></div>${w ? `<div class="r"><span>Chuva</span><span>${nf(w.mm, 1)} mm/h · ${nf(w.pp)}%</span></div>` : ''}`, e.clientX, e.clientY);
  });
  ov.addEventListener('pointerleave', () => { hideTT(); xh.setAttribute('visibility', 'hidden'); });
  ov.addEventListener('click', e => { if (LAST_PT === 'touch') return; const km = kmOf(e), sg = segAt(km); const card = document.querySelector(`[data-seg="${sg.id}"]`); highlightSeg(sg); if (card) { $$('.seg.hl').forEach(c => c.classList.remove('hl')); card.classList.add('hl'); } focusKm(km, 10); });
}

/* ---------------- linha do tempo (3 painéis, eixo x compartilhado) ---------------- */
function renderTimeline() {
  const box = $('#timeline'), W = Math.max(box.clientWidth, 320);
  const L0 = 44, R0 = 10, top = 44, ph = [64, 64, 56], gap = 22, H = top + ph.reduce((a, b) => a + b) + gap * 3 + 34;
  const s = svgRoot(box, W, H);
  const t0 = PLAN.dep, t1 = PLAN.arr, x = M => L0 + (M - t0) / (t1 - t0) * (W - L0 - R0);
  const ys = []; let yy = top; for (const h of ph) { ys.push(yy); yy += h + gap; }
  const S5 = SAMPLES;
  // fundo: noite e paradas
  let nightStart = null;
  S5.forEach((p, i) => {
    if (p.night && nightStart == null) nightStart = p.M;
    if ((!p.night || i === S5.length - 1) && nightStart != null) { svgEl('rect', { x: x(nightStart), y: 16, width: Math.max(0, x(p.M) - x(nightStart)), height: yy - gap - 16, fill: 'var(--night)' }, s); const t = svgEl('text', { x: x(nightStart) + 4, y: 12, style: 'font-size:10.5px' }, s); t.textContent = '🌙 noite'; nightStart = null; }
  });
  PLAN.ev.filter(e => e.type === 'stop').forEach((e, i) => {
    svgEl('rect', { x: x(e.t0), y: 16, width: Math.max(2, x(e.t1) - x(e.t0)), height: yy - gap - 16, fill: 'var(--stopband)' }, s);
    const t = svgEl('text', { x: x(e.t0) + 2, y: 12, style: 'font-size:10.5px;font-weight:700' }, s); t.textContent = `P${PLAN.stops.indexOf(e.stop) + 1}`;
  });
  // eixo de horas
  const pxh = (W - L0 - R0) / ((t1 - t0) / 60), step = pxh < 18 ? 180 : pxh < 36 ? 120 : 60;
  for (let H0 = Math.ceil(t0 / step) * step; H0 <= t1; H0 += step) {
    const xx = x(H0);
    svgEl('line', { x1: xx, x2: xx, y1: top - 4, y2: yy - gap, class: 'grid' }, s);
    const t = svgEl('text', { x: xx, y: yy - gap + 14, 'text-anchor': 'middle' }, s); t.textContent = `${pad(Math.floor(H0 / 60) % 24)}h`;
  }
  // cidades no eixo
  const xKm = km => x(tAtKm(km));
  for (const c of keyCities(xKm, 80)) { const t = svgEl('text', { x: xKm(c.km), y: yy - gap + 28, 'text-anchor': anchorAt(xKm(c.km), W), class: 't-strong', style: 'font-size:10.5px' }, s); t.textContent = c.city; }
  const titles = ['Probabilidade de chuva (%)', 'Chuva (mm/h)', 'Temperatura (°C)'];
  ys.forEach((y0, i) => { const t = svgEl('text', { x: L0, y: y0 - 4, class: 't-strong', style: 'font-size:11.5px' }, s); t.textContent = titles[i]; svgEl('line', { x1: L0, x2: W - R0, y1: y0 + ph[i], y2: y0 + ph[i], class: 'axis' }, s); });
  if (!WX) { const t = svgEl('text', { x: W / 2, y: top + 60, 'text-anchor': 'middle' }, s); t.textContent = 'Sem previsão para a data escolhida'; return; }
  // painel 1: probabilidade (área)
  { const y0 = ys[0], h = ph[0], yv = v => y0 + h - v / 100 * h;
    [50, 100].forEach(v => { svgEl('line', { x1: L0, x2: W - R0, y1: yv(v), y2: yv(v), class: 'grid' }, s); const t = svgEl('text', { x: L0 - 6, y: yv(v) + 4, 'text-anchor': 'end' }, s); t.textContent = v; });
    let d = `M${x(S5[0].M)},${yv(0)}`; S5.forEach(p => d += `L${x(p.M)},${yv(p.w?.pp ?? 0)}`); d += `L${x(S5[S5.length - 1].M)},${yv(0)}Z`;
    svgEl('path', { d, fill: blue(.5), 'fill-opacity': .28 }, s);
    let d2 = ''; S5.forEach((p, i) => d2 += `${i ? 'L' : 'M'}${x(p.M)},${yv(p.w?.pp ?? 0)}`);
    svgEl('path', { d: d2, fill: 'none', stroke: blue(.62), 'stroke-width': 2, 'stroke-linejoin': 'round' }, s);
  }
  // painel 2: mm/h (barras a cada 10 min)
  { const y0 = ys[1], h = ph[1], mx = Math.max(2, Math.ceil(Math.max(...S5.map(p => p.w?.mm ?? 0)))), yv = v => y0 + h - v / mx * h;
    const g = mx > 8 ? 5 : mx > 3 ? 2 : 1; for (let v = g; v <= mx; v += g) { svgEl('line', { x1: L0, x2: W - R0, y1: yv(v), y2: yv(v), class: 'grid' }, s); const t = svgEl('text', { x: L0 - 6, y: yv(v) + 4, 'text-anchor': 'end' }, s); t.textContent = v; }
    const bw = Math.max(1.5, (x(t0 + 10) - x(t0)) - 1.5);
    let lastThunder = -1e9;
    for (let i = 0; i < S5.length; i += 2) {
      const p = S5[i], v = p.w?.mm ?? 0;
      if (v > 0.05) { const hh = Math.max(2, (v / mx) * h); svgEl('path', { d: roundTop(x(p.M), y0 + h - hh, bw, hh, 2), fill: rainColor(p.w) }, s); }
      if (isThunder(p.w) && p.M - lastThunder > 40) { const t = svgEl('text', { x: x(p.M), y: y0 + 10, 'text-anchor': 'middle', style: 'font-size:12px' }, s); t.textContent = '⚡'; lastThunder = p.M; }
    }
  }
  // painel 3: temperatura
  { const y0 = ys[2], h = ph[2], vals = S5.map(p => p.w?.t).filter(v => v != null);
    if (vals.length) {
      const lo = Math.floor(Math.min(...vals) - 1), hi = Math.ceil(Math.max(...vals) + 1), yv = v => y0 + h - (v - lo) / (hi - lo) * h;
      [lo, Math.round((lo + hi) / 2), hi].forEach(v => { svgEl('line', { x1: L0, x2: W - R0, y1: yv(v), y2: yv(v), class: 'grid' }, s); const t = svgEl('text', { x: L0 - 6, y: yv(v) + 4, 'text-anchor': 'end' }, s); t.textContent = v + '°'; });
      let d = ''; S5.forEach((p, i) => { if (p.w?.t != null) d += `${d ? 'L' : 'M'}${x(p.M)},${yv(p.w.t)}`; });
      svgEl('path', { d, fill: 'none', stroke: orange(.5), 'stroke-width': 2, 'stroke-linejoin': 'round' }, s);
      const imax = S5.reduce((b, p, i) => (p.w?.t ?? -99) > (S5[b].w?.t ?? -99) ? i : b, 0), imin = S5.reduce((b, p, i) => (p.w?.t ?? 99) < (S5[b].w?.t ?? 99) ? i : b, 0);
      [[imax, -6], [imin, 14]].forEach(([i, dy]) => { const p = S5[i]; svgEl('circle', { cx: x(p.M), cy: yv(p.w.t), r: 3.5, fill: orange(.5), stroke: 'var(--surface)', 'stroke-width': 2 }, s); const t = svgEl('text', { x: x(p.M), y: yv(p.w.t) + dy, 'text-anchor': 'middle', class: 't-strong' }, s); t.textContent = nf(p.w.t) + '°'; });
    }
  }
  // crosshair
  const xh = svgEl('line', { y1: top - 6, y2: yy - gap, class: 'xh', visibility: 'hidden' }, s);
  const ov = svgEl('rect', { x: L0, y: top - 6, width: W - L0 - R0, height: yy - gap - top + 6, fill: 'transparent' }, s);
  onHover(ov, e => {
    const r = s.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width, M = clamp(t0 + (px - L0) / (W - L0 - R0) * (t1 - t0), t0, t1);
    const p = SAMPLES[clamp(Math.round((M - t0) / 5), 0, SAMPLES.length - 1)];
    xh.setAttribute('x1', x(p.M)); xh.setAttribute('x2', x(p.M)); xh.setAttribute('visibility', 'visible');
    const [d, em] = wDesc(p.w, p.night);
    showTT(`<b>${hmPlain(p.M)}</b> · ${esc(cityName(placeAt(p.km)))}<div class="muted">km ${Math.round(p.km)} · ${esc(segAt(p.km).road)}${p.state === 'stop' ? ' · parado' : ''}</div><div class="r"><span>Tempo</span><span>${em} ${d}</span></div>${p.w ? `<div class="r"><span>Prob. chuva</span><span>${nf(p.w.pp)}%</span></div><div class="r"><span>Chuva</span><span>${nf(p.w.mm, 1)} mm/h</span></div><div class="r"><span>Temperatura</span><span>${nf(p.w.t)}°C</span></div><div class="r"><span>Rajadas</span><span>${nf(p.w.g)} km/h</span></div>` : ''}`, e.clientX, e.clientY);
  });
  ov.addEventListener('pointerleave', () => { hideTT(); xh.setAttribute('visibility', 'hidden'); });
  ov.addEventListener('click', e => { if (LAST_PT === 'touch') return; const r = s.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width, M = t0 + (px - L0) / (W - L0 - R0) * (t1 - t0); focusKm(posAt(M).km); });
}

/* ---------------- tabela hora a hora ---------------- */
function alertBadges(w, night, km) {
  const b = [];
  if (!w) return '';
  if (isThunder(w)) b.push(['critical', '⛈️ trovoada']);
  else if (w.mm >= 4) b.push(['serious', '🌧️ chuva forte']);
  else if (w.mm >= 0.5) b.push(['warning', '🌦️ chuva']);
  if (isFog(w)) b.push([w.vis != null && w.vis < 400 ? 'serious' : 'warning', '🌫️ neblina']);
  if (w.g >= 55) b.push(['warning', '💨 rajadas']);
  if (night) b.push(['info', '🌙 noite']);
  const sg = segAt(km); if (sg.q != null && sg.q <= 2) b.push(['serious', '▲ estrada ruim']);
  return b.map(([c, t]) => `<span class="badge ${c}">${t}</span>`).join('');
}
function renderHourly() {
  const rows = [];
  const add = (M, kind, label) => { const p = posAt(M); rows.push({ M, km: kind === 'arr' ? ROUTE.distKm : p.km, kind, label, st: p }); };
  add(PLAN.dep, 'dep', LIVE.on ? 'Agora' : 'Saída');
  for (let H = Math.floor(PLAN.dep / 60) + 1; H * 60 < PLAN.arr - 5; H++) add(H * 60, 'hour');
  PLAN.ev.filter(e => e.type === 'stop').forEach(e => rows.push({ M: e.t0, km: e.k0, kind: 'stop', label: `Parada ${PLAN.stops.indexOf(e.stop) + 1} · ${dur(e.stop.min)}`, st: { state: 'stop' } }));
  add(PLAN.arr, 'arr', 'Chegada');
  rows.sort((a, b) => a.M - b.M || (a.kind === 'stop' ? -1 : 1));
  const head = `<thead><tr><th>Hora</th><th>Onde você estará</th><th>Estrada</th><th>Tempo</th><th>Prob. chuva</th><th>Chuva</th><th>Temp. (sensação)</th><th>Vento / rajada</th><th>Visibilidade</th><th>Atenção</th></tr></thead>`;
  const body = rows.map(r => {
    const w = wxAt(r.km, r.M), night = isNight(r.km, r.M), [d, e] = wDesc(w, night), sg = segAt(Math.min(r.km, ROUTE.distKm - 0.01)), pl = placeAt(r.km);
    const cls = r.kind === 'stop' ? 'r stoprow' : (r.kind === 'dep' || r.kind === 'arr') ? 'r special' : 'r';
    const vis = w && w.vis != null ? (w.vis >= 10000 ? '> 10 km' : w.vis >= 1000 ? nf(w.vis / 1000, 1) + ' km' : nf(w.vis) + ' m') : '—';
    const isNow = LIVE.on && r.kind === 'dep';
    return `<tr class="${cls}${isNow ? ' nowrow' : ''}" data-km="${r.km}"><td class="hr c-hr">${hm(r.M)}${isNow ? '<div class="small live-tag">agora</div>' : r.label ? `<div class="muted small">${r.label}</div>` : ''}</td>
      <td class="pl c-pl"><b>${esc(cityName(pl))}</b><span>km ${Math.round(r.km)}${r.st.state === 'stop' ? ' · parado' : ''}</span></td>
      <td class="c-rd"><span class="road">${esc(sg.road)}</span> ${qBadge(sg.q)}</td>
      <td class="c-wx"><div class="wx"><span class="e" aria-hidden="true">${e}</span>${d}</div><div class="m-only muted small">${w ? `${nf(w.mm, 1)} mm/h · rajadas ${nf(w.g)} km/h · visib. ${vis}` : ''}</div></td>
      <td class="num c-pp">${w && w.pp != null ? `<span class="bar" style="width:${Math.max(2, w.pp * .5)}px;background:${ppColor(w.pp)}"></span>${w.pp}%` : '—'}</td>
      <td class="num c-mm">${w ? nf(w.mm, 1) + ' mm' : '—'}</td>
      <td class="num c-tp">${w ? `${nf(w.t)}° <span class="muted">(${nf(w.at)}°)</span>` : '—'}</td>
      <td class="num c-wd">${w ? `${nf(w.ws)} / ${nf(w.g)} km/h` : '—'}</td>
      <td class="num c-vis">${vis}</td>
      <td class="c-at">${alertBadges(w, night, r.km)}</td></tr>`;
  }).join('');
  const t = $('#hourly'); t.innerHTML = head + '<tbody>' + body + '</tbody>';
  $$('tr.r', t).forEach(tr => tr.onclick = () => focusKm(+tr.dataset.km));
}

/* ---------------- mapa de calor ---------------- */
function renderHeatmap() {
  const box = $('#heatmap');
  if (!WX) { box.innerHTML = '<div class="empty">Sem previsão para esta data.</div>'; return; }
  const P = ROUTE.places.map((p, i) => ({ ...p, i })).filter((p, i, a) => (i % 2 === 0 || i === a.length - 1) && p.km >= PLAN.start - 10);
  const base = dayDiff(WX.start, DATE()) * 24, n = WX.times.length;
  const h0 = clamp(base + Math.floor(PLAN.dep / 60) - 2, 1, n - 1), h1 = clamp(base + Math.ceil(PLAN.arr / 60) + 2, h0 + 1, n - 1);
  const cols = []; for (let i = h0; i <= h1; i++) cols.push(i);
  const narrow = innerWidth < 640, LW = narrow ? 128 : 190, CW = Math.max(narrow ? 22 : 24, Math.min(46, ((box.clientWidth || 900) - LW - 10) / cols.length)), RH = narrow ? 19 : 17, TOP = 34;
  const W = LW + cols.length * CW + 10, H = TOP + P.length * RH + 30;
  const s = svgRoot(box, W, H);
  const metric = S.heat;
  const allT = []; P.forEach(p => cols.forEach(c => { const v = WX.pts[p.i]?.t?.[c]; if (v != null) allT.push(v); }));
  const tLo = Math.min(...allT), tHi = Math.max(...allT);
  const val = (p, c) => { const w = WX.pts[p.i]; return w ? w[metric]?.[c] : null; };
  const color = v => v == null ? 'var(--surface-2)' : metric === 'pp' ? (v < 5 ? 'var(--surface-2)' : blue(v / 100)) : metric === 'mm' ? (v < 0.1 ? 'var(--surface-2)' : blue(clamp(0.12 + Math.log1p(v) / Math.log1p(12) * 0.88, 0, 1))) : orange((v - tLo) / Math.max(1, tHi - tLo));
  // cabeçalho
  // precipitação/probabilidade valem para a hora que TERMINA no carimbo → rotulamos pelo início do bloco
  const colLabel = c => { let d = WX.times[c].slice(0, 10), hh = +WX.times[c].slice(11, 13); if (metric !== 't') { hh -= 1; if (hh < 0) { hh = 23; d = addDays(d, -1); } } return { d, hh }; };
  cols.forEach((c, j) => {
    const { d, hh } = colLabel(c), xx = LW + j * CW;
    const t = svgEl('text', { x: xx + CW / 2, y: TOP - 8, 'text-anchor': 'middle', style: 'font-size:10.5px' }, s); t.textContent = `${pad(hh)}h`;
    if (hh === 0 || j === 0) { const t2 = svgEl('text', { x: xx + 2, y: TOP - 22, class: 't-strong', style: 'font-size:10.5px' }, s); t2.textContent = `${WD[wday(d)]} ${ddmm(d)}`; }
  });
  P.forEach((p, r) => {
    const y = TOP + r * RH;
    const t = svgEl('text', { x: LW - 8, y: y + 12, 'text-anchor': 'end', style: 'font-size:11px' }, s); t.textContent = narrow ? `${shortName(p.city || 'km', 13)} · ${Math.round(p.km)}` : `${shortName(cityName(p), 22)} · km ${Math.round(p.km)}`;
    cols.forEach((c, j) => svgEl('rect', { x: LW + j * CW + 1, y: y + 1, width: CW - 2, height: RH - 2, rx: 3, fill: color(val(p, c)), 'data-r': r, 'data-c': j }, s));
  });
  // caminho previsto (célula onde você estará)
  let path = '';
  P.forEach((p, r) => {
    const M = tAtKm(Math.max(p.km, PLAN.start)); if (M == null) return;
    const c = base + (metric === 't' ? Math.round(M / 60) : Math.floor(M / 60) + 1), j = c - h0;
    if (j < 0 || j >= cols.length) return;
    svgEl('rect', { x: LW + j * CW + 0.5, y: TOP + r * RH + 0.5, width: CW - 1, height: RH - 1, rx: 3, class: 'ring' }, s);
    path += `${path ? 'L' : 'M'}${LW + j * CW + CW / 2},${TOP + r * RH + RH / 2}`;
  });
  svgEl('path', { d: path, fill: 'none', stroke: 'var(--text)', 'stroke-width': 1, 'stroke-opacity': .5, 'pointer-events': 'none' }, s);
  // legenda
  const ly = TOP + P.length * RH + 16;
  const lt = svgEl('text', { x: LW, y: ly }, s); lt.textContent = metric === 'pp' ? 'Probabilidade:' : metric === 'mm' ? 'mm/h:' : '°C:';
  const steps = metric === 'pp' ? [10, 30, 50, 70, 90] : metric === 'mm' ? [0.2, 1, 3, 6, 12] : [tLo, (tLo * 3 + tHi) / 4, (tLo + tHi) / 2, (tLo + tHi * 3) / 4, tHi];
  steps.forEach((v, i) => { const xx = LW + 92 + i * 62; svgEl('rect', { x: xx, y: ly - 10, width: 16, height: 11, rx: 3, fill: color(v) }, s); const t = svgEl('text', { x: xx + 20, y: ly }, s); t.textContent = metric === 't' ? nf(v) + '°' : nf(v, metric === 'mm' && v < 1 ? 1 : 0) + (metric === 'pp' ? '%' : ''); });
  const lr = svgEl('rect', { x: LW + 92 + 5 * 62, y: ly - 10, width: 16, height: 11, rx: 3, class: 'ring' }, s); const lrt = svgEl('text', { x: LW + 92 + 5 * 62 + 20, y: ly }, s); lrt.textContent = 'você estará aqui';
  onHover(s, e => {
    const tg = e.target; if (tg.tagName !== 'rect' || tg.dataset.r == null) { hideTT(); return; }
    const p = P[+tg.dataset.r], c = cols[+tg.dataset.c], w = WX.pts[p.i], cl = colLabel(c);
    const [d, em] = wDesc({ code: w.code[c], vis: w.vis[c] }, false);
    showTT(`<b>${esc(cityName(p))}</b> · km ${Math.round(p.km)}<div class="muted">${metric === 't' ? `${pad(cl.hh)}:00` : `${pad(cl.hh)}:00–${pad((cl.hh + 1) % 24)}:00`} · ${WD[wday(cl.d)]} ${ddmm(cl.d)}</div><div class="r"><span>Tempo</span><span>${em} ${d}</span></div><div class="r"><span>Prob. chuva</span><span>${nf(w.pp[c])}%</span></div><div class="r"><span>Chuva</span><span>${nf(w.mm[c], 1)} mm</span></div><div class="r"><span>Temperatura</span><span>${nf(w.t[c])}°C</span></div><div class="r"><span>Você passa</span><span>${hmPlain(tAtKm(Math.max(p.km, PLAN.start)))}</span></div>`, e.clientX, e.clientY);
  });
  s.addEventListener('pointerleave', hideTT);
}

/* ---------------- trechos ---------------- */
function passSummary(a, b) {
  const ta = tAtKm(Math.max(a, PLAN.start)), tb = tAtKm(b);
  const ss = SAMPLES.filter(p => p.M >= ta && p.M <= tb && p.state === 'drive');
  const ws = ss.map(p => p.w).filter(Boolean);
  if (!ws.length) return { ta, tb, ws };
  return {
    ta, tb, ws,
    pp: Math.max(...ws.map(w => w.pp ?? 0)), mm: ws.reduce((s, w) => s + (w.mm ?? 0) * 5 / 60, 0), mmMax: Math.max(...ws.map(w => w.mm ?? 0)),
    thunder: ws.some(isThunder), fog: ws.some(isFog), vis: Math.min(...ws.map(w => w.vis ?? 1e5)),
    tmin: Math.min(...ws.map(w => w.t ?? 99)), tmax: Math.max(...ws.map(w => w.t ?? -99)), g: Math.max(...ws.map(w => w.g ?? 0)), night: ss.some(p => p.night),
  };
}
function renderSegments() {
  const box = $('#segments');
  box.innerHTML = ROUTE.segments.map(sg => {
    const done = sg.b <= PLAN.start;
    const ps = done ? null : passSummary(sg.a, sg.b);
    const len = sg.b - sg.a;
    const wxb = ps && ps.ws.length ? [
      ps.thunder ? `<span class="badge critical">⛈️ trovoada</span>` : '',
      ps.mmMax >= 4 ? `<span class="badge serious">🌧️ até ${nf(ps.mmMax, 1)} mm/h</span>` : ps.mm >= 0.2 ? `<span class="badge warning">🌦️ ${nf(ps.mm, 1)} mm no trecho</span>` : `<span class="badge good">✓ sem chuva relevante</span>`,
      `<span class="badge info">prob. máx. ${nf(ps.pp)}%</span>`,
      ps.fog ? `<span class="badge ${ps.vis < 400 ? 'serious' : 'warning'}">🌫️ visib. ${ps.vis < 1e5 ? nf(ps.vis) + ' m' : '< 1 km'}</span>` : '',
      ps.g >= 55 ? `<span class="badge warning">💨 ${nf(ps.g)} km/h</span>` : '',
      ps.night ? `<span class="badge info">🌙 à noite</span>` : '',
      `<span class="badge info">${nf(ps.tmin)}–${nf(ps.tmax)}°C</span>`,
    ].join('') : '';
    return `<article class="seg" data-seg="${sg.id}" style="--qc:${qColor(sg.q)}">
      <div class="seg-top"><div><span class="road">${esc(sg.road)}</span>${sg.uf ? ` <span class="meta">${sg.uf}</span>` : ''}<h3>${esc(sg.title)}</h3><div class="meta">km ${nf(sg.a)} → ${nf(sg.b)} · ${nf(len)} km</div></div>
      <div style="text-align:right">${qBadge(sg.q)}${sg.conf ? `<div class="conf">confiança ${sg.conf}</div>` : ''}</div></div>
      ${done ? `<div class="pass">Trecho já percorrido</div>` : `<div class="pass"><b>🕐 ${hmPlain(ps.ta)} → ${hmPlain(ps.tb)}</b><span class="muted">${dur(ps.tb - ps.ta)}</span>${wxb}</div>`}
      <p>${esc(sg.desc)}</p>
      <dl class="facts"><dt>Gestão</dt><dd>${esc(sg.admin)}</dd><dt>Pista</dt><dd>${esc(sg.pista)}</dd>${sg.toll ? `<dt>Pedágio</dt><dd>${esc(sg.toll)}</dd>` : ''}</dl>
      ${sg.watch && sg.watch.length ? `<ul>${sg.watch.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <div><button class="btn sm" data-segmap="${sg.id}">Ver no mapa</button></div>
    </article>`;
  }).join('');
  $$('[data-segmap]', box).forEach(b => b.onclick = () => { const sg = ROUTE.segments.find(s => s.id === b.dataset.segmap); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => highlightSeg(sg), 300); });
}

/* ---------------- altitude ---------------- */
function renderElev() {
  const box = $('#elev'), E = ROUTE.elev || [];
  if (E.length < 2) { box.innerHTML = '<div class="empty">Perfil indisponível.</div>'; return; }
  const W = Math.max(box.clientWidth, 300), H = 300, L0 = 50, R0 = 8, T = 22, B = 40;
  const s = svgRoot(box, W, H);
  const k1 = ROUTE.distKm, mx = Math.ceil(Math.max(...E.map(e => e[1])) / 250) * 250;
  const x = k => L0 + k / k1 * (W - L0 - R0), y = v => T + (1 - v / mx) * (H - T - B);
  for (let v = 0; v <= mx; v += 250) { svgEl('line', { x1: L0, x2: W - R0, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }, s); const t = svgEl('text', { x: L0 - 6, y: y(v) + 4, 'text-anchor': 'end' }, s); t.textContent = v + ' m'; }
  for (let k = 0; k <= k1; k += 100) { if (k1 - k < 40) continue; const t = svgEl('text', { x: x(k), y: H - B + 15, 'text-anchor': 'middle' }, s); t.textContent = k; }
  const tl = svgEl('text', { x: W - R0, y: H - B + 15, 'text-anchor': 'end' }, s); tl.textContent = `${nf(k1)} km`;
  let d = `M${x(E[0][0])},${y(0)}`; E.forEach(e => d += `L${x(e[0])},${y(e[1])}`); d += `L${x(E[E.length - 1][0])},${y(0)}Z`;
  svgEl('path', { d, fill: blue(.45), 'fill-opacity': .25 }, s);
  let d2 = ''; E.forEach((e, i) => d2 += `${i ? 'L' : 'M'}${x(e[0])},${y(e[1])}`);
  svgEl('path', { d: d2, fill: 'none', stroke: blue(.6), 'stroke-width': 2, 'stroke-linejoin': 'round' }, s);
  if (PLAN.start > 0) svgEl('rect', { x: L0, y: T, width: x(PLAN.start) - L0, height: H - T - B, fill: 'var(--surface)', 'fill-opacity': .6 }, s);
  // rótulos seletivos: ponto mais alto e mais baixo (exceto o fim)
  const hi = E.reduce((b, e) => e[1] > b[1] ? e : b), lo = E.filter(e => e[0] > 50 && e[0] < k1 - 60).reduce((b, e) => e[1] < b[1] ? e : b);
  [[hi, -8, 'mais alto'], [lo, -8, 'vale']].forEach(([e, dy, lab]) => {
    svgEl('circle', { cx: x(e[0]), cy: y(e[1]), r: 3.5, fill: blue(.6), stroke: 'var(--surface)', 'stroke-width': 2 }, s);
    const t = svgEl('text', { x: x(e[0]), y: y(e[1]) + dy, 'text-anchor': 'middle', class: 't-strong' }, s); t.textContent = `${nf(e[1])} m · ${cityName(placeAt(e[0]))}`;
  });
  // cidades
  for (const c of keyCities(x, 90)) { const t = svgEl('text', { x: x(c.km), y: H - B + 30, 'text-anchor': 'middle', style: 'font-size:10.5px' }, s); t.textContent = c.city; }
  const xh = svgEl('line', { y1: T, y2: H - B, class: 'xh', visibility: 'hidden' }, s);
  const ov = svgEl('rect', { x: L0, y: T, width: W - L0 - R0, height: H - T - B, fill: 'transparent' }, s);
  onHover(ov, ev => {
    const r = s.getBoundingClientRect(), km = clamp(((ev.clientX - r.left) * W / r.width - L0) / (W - L0 - R0) * k1, 0, k1);
    const e = E.reduce((b, q) => Math.abs(q[0] - km) < Math.abs(b[0] - km) ? q : b);
    xh.setAttribute('x1', x(e[0])); xh.setAttribute('x2', x(e[0])); xh.setAttribute('visibility', 'visible');
    const M = e[0] >= PLAN.start ? tAtKm(e[0]) : null;
    showTT(`<b>${nf(e[1])} m</b> · ${esc(cityName(placeAt(e[0])))}<div class="muted">km ${Math.round(e[0])} · ${esc(segAt(e[0]).road)}</div>${M != null ? `<div class="r"><span>Você passa</span><span>${hmPlain(M)}</span></div>` : ''}`, ev.clientX, ev.clientY);
  });
  ov.addEventListener('pointerleave', () => { hideTT(); xh.setAttribute('visibility', 'hidden'); });
}

/* ---------------- pedágios ---------------- */
function renderTolls() {
  const T = ROUTE.tolls.filter(t => t.km >= PLAN.start);
  const tot = T.reduce((a, t) => a + t.price, 0);
  $('#tolls').innerHTML = `<table class="simple"><thead><tr><th>Local</th><th>Rodovia</th><th>Tipo</th><th>Passa ≈</th><th class="right">Carro</th></tr></thead><tbody>` +
    T.map(t => `<tr><td><b>${esc(t.name)}</b><div class="muted small">${esc(t.op)} · km ${Math.round(t.km)}${t.approx ? ' (aprox.)' : ''}</div></td><td><span class="road">${esc(t.road)}</span></td><td>${/free/i.test(t.kind) ? '<span class="badge warning">free flow</span>' : '<span class="badge info">cabine</span>'}</td><td class="num">${hmPlain(tAtKm(t.km))}</td><td class="right num">${brl(t.price)}<div class="muted small">${esc(t.ref)}</div></td></tr>`).join('') +
    `</tbody><tfoot><tr><td colspan="4">Total estimado (só ida)</td><td class="right num">${brl(tot)}</td></tr></tfoot></table>
    <p class="muted small" style="margin:10px 0 0">Free flow (sem cancela): com tag, a cobrança é automática; sem tag, pague pela placa no app ou site da <b>EPR Iguaçu</b> nos dias seguintes. Os valores mudam com reajustes: o de Ampére é estimado e a posição das praças no mapa é aproximada. Motos não pagam nas praças da Via Campo (Corbélia).${ROUTE.isDefault ? '' : ' <b>Com desvio:</b> só aparecem as praças da rota padrão que continuam no caminho; pedágios dos trechos novos não estão listados.'}</p>`;
}

/* ---------------- links ---------------- */
function renderLinks() {
  const wps = [...S.vias.map(v => ({ lat: v.lat, lon: v.lon, km: nearestPt(v.lat, v.lon).km })), ...PLAN.stops.map(s => ({ lat: s.lat, lon: s.lon, km: s.km }))].filter(w => w.km > PLAN.start).sort((a, b) => a.km - b.km);
  const orig = LIVE.on && GEO.pos ? `${GEO.pos.lat.toFixed(5)},${GEO.pos.lon.toFixed(5)}` : 'Goioerê, PR';
  const g = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(orig)}&destination=${encodeURIComponent('Porto Alegre, RS')}&travelmode=driving${wps.length ? '&waypoints=' + wps.slice(0, 9).map(w => `${w.lat.toFixed(5)},${w.lon.toFixed(5)}`).join('%7C') : ''}`;
  const wz = `https://www.waze.com/ul?ll=${D.dest.lat},${D.dest.lon}&navigate=yes`;
  $('#extLinks').innerHTML = `<a href="${g}" target="_blank" rel="noopener">🗺️ Abrir no Google Maps</a><a href="${wz}" target="_blank" rel="noopener">🚙 Waze</a><a href="https://alertas2.inmet.gov.br" target="_blank" rel="noopener">⚠️ Alertas INMET</a>`;
}

/* ================================================================== */
/*        AO VIVO — hora e localização de quem abre o painel           */
/* ================================================================== */
// Quando a pessoa está na rota, todo o painel passa a contar "a partir de agora, daqui".
const LIVE = { on: false, date: null, min: 0, km: 0 };
const GEO = { status: 'idle', pos: null, watch: null, lastFull: 0, name: null, nameKey: '' };
const NOWWX = { at: 0, key: '', data: null };
let liveMarker = null, liveAcc = null;
const DATE = () => LIVE.on ? LIVE.date : S.date;
const DEP = () => LIVE.on ? LIVE.min : toMin(S.time);
const START = () => LIVE.on ? LIVE.km : 0;
const fmtClock = () => new Date().toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const relNow = base => { const n = nowSP(); return dayDiff(base, n.date) * 1440 + n.min + new Date().getSeconds() / 60; };
const inMin = m => m < 1 ? 'agora' : m < 60 ? `em ${Math.round(m)} min` : `em ${dur(m)}`;

function geoInfo() {
  if (!GEO.pos) return null;
  const np = nearestPt(GEO.pos.lat, GEO.pos.lon);
  const onRoute = np.dist <= 6;
  return { ...np, onRoute, atStart: onRoute && np.km < 2.5, arrived: onRoute && np.km > ROUTE.distKm - 2.5 };
}
function startGeo(userAsked = false) {
  if (!('geolocation' in navigator)) { GEO.status = 'unsupported'; updateLive(); return; }
  if (GEO.watch != null) navigator.geolocation.clearWatch(GEO.watch);
  if (GEO.status !== 'ok') GEO.status = 'asking';
  updateLive();
  GEO.watch = navigator.geolocation.watchPosition(p => {
    GEO.pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, at: Date.now() };
    GEO.status = 'ok'; onGeo();
  }, e => {
    GEO.status = e.code === 1 ? 'denied' : 'error';
    if (userAsked) toast(e.code === 1 ? 'Localização bloqueada: libere nas configurações do navegador' : 'Não consegui obter o GPS agora');
    updateLive();
  }, { enableHighAccuracy: true, maximumAge: 20000, timeout: 30000 });
}
function stopGeo() {
  if (GEO.watch != null) navigator.geolocation.clearWatch(GEO.watch);
  GEO.watch = null; GEO.pos = null; GEO.status = 'off';
  if (liveMarker) { map.removeLayer(liveMarker); map.removeLayer(liveAcc); liveMarker = liveAcc = null; }
  if (LIVE.on) { LIVE.on = false; loadWx(true); } else updateLive();
}
/** Ao mudar data/horário manualmente, o painel volta ao modo "planejamento". */
function pauseFollow() {
  if (!LIVE.on) return false;
  S.follow = false; LIVE.on = false; toast('Acompanhamento ao vivo pausado: mostrando o seu plano');
  return true;
}
function onGeo() {
  const g = geoInfo(); if (!g) return;
  const ll = [GEO.pos.lat, GEO.pos.lon];
  if (!liveMarker) {
    liveAcc = L.circle(ll, { radius: GEO.pos.acc, color: '#257de0', weight: 1, fillOpacity: .08, interactive: false }).addTo(map);
    liveMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="live-mk"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000, title: 'Você está aqui' }).addTo(map);
  } else { liveMarker.setLatLng(ll); liveAcc.setLatLng(ll).setRadius(GEO.pos.acc); }
  const follow = S.follow !== false && g.onRoute && !g.atStart && !g.arrived;
  if (follow) {
    const now = nowSP();
    const big = !LIVE.on || Math.abs(LIVE.km - g.km) > 1.5 || Date.now() - GEO.lastFull > 60e3;
    if (big) {
      const newDay = !LIVE.on || LIVE.date !== now.date;
      Object.assign(LIVE, { on: true, date: now.date, min: now.min, km: +g.km.toFixed(2) });
      GEO.lastFull = Date.now();
      if (newDay) loadWx(true); else renderAll();
    } else updateLive();
  } else if (LIVE.on) { LIVE.on = false; loadWx(true); }
  else updateLive();
  fetchNowWx();
  if (!g.onRoute) nameHere();
}
async function nameHere() {
  const key = GEO.pos.lat.toFixed(2) + ',' + GEO.pos.lon.toFixed(2);
  if (key === GEO.nameKey) return;
  GEO.nameKey = key;
  try {
    const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=pt-BR&lat=${GEO.pos.lat.toFixed(3)}&lon=${GEO.pos.lon.toFixed(3)}`)).json();
    const a = j.address || {};
    GEO.name = [a.city || a.town || a.municipality || a.village || a.county, (a['ISO3166-2-lvl4'] || '').slice(-2)].filter(Boolean).join('/');
    updateLive();
  } catch (e) { }
}
async function fetchNowWx(force = false) {
  const p = GEO.pos || { lat: D.origin.lat, lon: D.origin.lon };
  const key = p.lat.toFixed(2) + ',' + p.lon.toFixed(2);
  if (!force && NOWWX.data && key === NOWWX.key && Date.now() - NOWWX.at < 10 * 60e3) return;
  NOWWX.key = key; NOWWX.at = Date.now();
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(3)}&longitude=${p.lon.toFixed(3)}&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_gusts_10m,visibility,is_day&timezone=America%2FSao_Paulo`);
    const j = await r.json(); if (!r.ok || !j.current) throw new Error();
    NOWWX.data = j.current;
  } catch (e) { NOWWX.at = Date.now() - 9 * 60e3; } // tenta de novo em ~1 min
  updateLive();
}

/** Situação de agora: antes da saída, na estrada, fora da rota, depois da chegada… */
function liveState() {
  const g = geoInfo();
  const P0 = buildPlan(toMin(S.time), 0);              // o plano do usuário
  const nowP = relNow(S.date);                           // agora, em minutos desde 00:00 da data planejada
  let st;
  if (g && g.arrived) st = 'arrived';
  else if (LIVE.on) st = 'onroute';
  else if (g && g.onRoute && !g.atStart) st = 'paused';
  else if (nowP < P0.dep) st = g && g.atStart ? 'pre-origin' : 'pre';
  else if (g && g.atStart) st = 'late-origin';
  else st = nowP <= P0.arr ? 'during' : 'after';
  return { g, P0, nowP, st };
}
function nextAlertFrom(M) {
  for (const s of SAMPLES) {
    if (s.M < M || !s.w || s.state === 'arrived') continue;
    const w = s.w;
    if (isThunder(w)) return { s, ic: '⛈️', t: 'Trovoadas', sev: 'critical' };
    if (w.mm >= 4) return { s, ic: '🌧️', t: 'Chuva forte', sev: 'serious' };
    if (isFog(w)) return { s, ic: '🌫️', t: 'Neblina', sev: 'warning' };
    if (w.mm >= 0.5) return { s, ic: '🌦️', t: 'Chuva', sev: 'warning' };
  }
  return null;
}
function liveTile(label, value, detail, cls = '') { return `<div class="kpi ${cls}"><div class="l">${label}</div><div class="v">${value}</div><div class="d">${detail}</div></div>`; }

function updateLive() {
  const box = $('#livePanel'); if (!box || !PLAN) return;
  const { g, P0, nowP, st } = liveState();
  const nowM = relNow(DATE());                       // agora, relativo ao plano ativo
  let head = '', sub = '', bar = '', acts = [];
  const gpsLine = GEO.status === 'ok' && GEO.pos ? `GPS ±${nf(GEO.pos.acc)} m` : GEO.status === 'asking' ? 'aguardando o GPS…' : GEO.status === 'denied' ? 'localização bloqueada' : GEO.status === 'unsupported' ? 'sem GPS neste aparelho' : 'GPS desligado';
  const where = g ? (g.onRoute ? `${cityName(placeAt(g.km))} · km ${Math.round(g.km)}` : `${GEO.name || 'sua posição'} · a ${nf(g.dist)} km da rota`) : '';
  const planTxt = `${WD[wday(S.date)]} ${ddmm(S.date)} às ${S.time}`;
  switch (st) {
    case 'pre': case 'pre-origin': {
      const left = P0.dep - nowP;
      head = `Saída ${inMin(left)}`;
      sub = `Planejada para ${planTxt}, de ${esc(D.origin.name)}.` + (st === 'pre-origin' ? ' Você já está no ponto de partida.' : g ? ` Você está em ${esc(where)}.` : '');
      bar = `Saída ${inMin(left)} · chegada ≈ ${hmPlain(P0.arr)}`;
      if (left < 180) acts.push(`<button class="btn primary" data-act="go">🚗 Sair agora</button>`);
      break; }
    case 'late-origin':
      head = 'Hora de sair!';
      sub = `A saída estava planejada para ${S.time} (${dur(nowP - P0.dep)} atrás). Toque em "Sair agora" para recalcular tudo a partir deste momento.`;
      bar = 'Hora de sair · toque para recalcular';
      acts.push(`<button class="btn primary" data-act="go">🚗 Sair agora</button>`);
      break;
    case 'onroute': {
      const base = tAtKm(g.km, P0), nowBase = relNow(S.date), delta = base != null ? nowBase - base : 0;
      head = `Você está no km ${nf(g.km)} · ${esc(cityName(placeAt(g.km)))}`;
      sub = `${esc(segAt(g.km).road)} — ${esc(segAt(g.km).title)}. Faltam ${nf(ROUTE.distKm - g.km)} km; chegada estimada <b>${hmPlain(PLAN.arr)}</b>${Math.round((PLAN.arr - PLAN.dep) / 1440) ? '' : ''}.` +
        (Math.abs(delta) > 240 ? ` <span class="badge info">fora do horário planejado (${planTxt})</span>` : Math.abs(delta) >= 5 ? ` <span class="badge ${delta > 0 ? 'serious' : 'good'}">${delta > 0 ? `🟠 ${dur(delta)} atrás do plano` : `🟢 ${dur(-delta)} à frente do plano`}</span>` : ' <span class="badge good">no horário do plano</span>');
      bar = `km ${Math.round(g.km)} · ${cityName(placeAt(g.km))} · chegada ≈ ${hmPlain(PLAN.arr)}`;
      acts.push(`<button class="btn" data-act="pause">⏸ Voltar ao plano</button>`);
      break; }
    case 'paused':
      head = `Você está no km ${nf(g.km)} · ${esc(cityName(placeAt(g.km)))}`;
      sub = 'O acompanhamento ao vivo está pausado: o painel mostra o seu plano.';
      bar = `km ${Math.round(g.km)} · acompanhamento pausado`;
      acts.push(`<button class="btn primary" data-act="follow">▶ Acompanhar ao vivo</button>`);
      break;
    case 'arrived':
      head = `🏁 Você chegou a ${esc(D.dest.name)}`;
      sub = 'Boa viagem de volta quando for! Ajuste data e horário acima para planejar o retorno.';
      bar = 'Você chegou 🏁';
      break;
    case 'during': {
      const p = posAt(nowP, P0);
      head = `Pelo plano, você estaria perto de ${esc(cityName(placeAt(p.km)))}`;
      sub = `km ${nf(p.km)} de ${nf(ROUTE.distKm)}, com saída ${planTxt}.` + (g ? ` Seu GPS indica ${esc(where)}.` : ' Ative a localização para o painel seguir sua posição real.');
      bar = `Pelo plano: km ${Math.round(p.km)} · ${cityName(placeAt(p.km))}`;
      if (!g || !g.onRoute) acts.push(`<button class="btn primary" data-act="go">🚗 Vou sair agora</button>`);
      break; }
    case 'after':
      head = 'A viagem planejada já terminou';
      sub = `Pelo plano (${planTxt}) a chegada foi às ${hmPlain(P0.arr)}. Ajuste a data e o horário ou saia agora.`;
      bar = 'Plano encerrado · toque para ajustar';
      acts.push(`<button class="btn primary" data-act="go">🚗 Sair agora</button>`);
      break;
  }
  if (GEO.status !== 'ok' && GEO.status !== 'unsupported') acts.unshift(`<button class="btn" data-act="gps">📍 ${GEO.status === 'asking' ? 'Permitir localização' : 'Ativar localização'}</button>`);
  if (GEO.status === 'ok') acts.push(`<button class="btn ghost" data-act="center">🎯 Ver no mapa</button>`, `<button class="btn ghost" data-act="gpsoff">GPS off</button>`);

  // tempo agora, onde a pessoa está
  const nw = NOWWX.data;
  const nowTile = nw ? (() => { const [d, e] = wDesc({ code: nw.weather_code, vis: nw.visibility }, !nw.is_day); return liveTile(`Agora ${GEO.pos ? 'onde você está' : 'em ' + esc(D.origin.name.split(',')[0])}`, `${e} ${nf(nw.temperature_2m)}°`, `${d} · sensação ${nf(nw.apparent_temperature)}° · ${nf(nw.precipitation, 1)} mm · rajadas ${nf(nw.wind_gusts_10m)} km/h`); })()
    : liveTile('Agora', '…', 'buscando o tempo atual');
  // próximas horas ao longo do caminho
  const P = LIVE.on ? PLAN : P0, nowRef = LIVE.on ? nowM : nowP;
  const pre = st === 'pre' || st === 'pre-origin';
  const T0 = Math.max(nowRef, P.dep);
  const offs = pre ? [0, 60, 120] : [60, 120, 180];
  const tiles = (st === 'arrived' || st === 'after') ? [] : offs.map(o => {
    const M = T0 + o; if (M > P.arr + 1) return null;
    const p = posAt(M, P), w = wxAt(p.km, M, LIVE.on ? DATE() : S.date), [d, e] = wDesc(w, isNight(p.km, M));
    return liveTile(`${pre ? (o === 0 ? 'Na saída' : `Saída +${o / 60}h`) : '+' + Math.round((M - nowRef) / 60) + 'h'} · ${hmPlain(M)} · ${esc(shortName(cityName(placeAt(p.km)), 20))}`, `${e} ${w && w.pp != null ? w.pp + '%' : '—'}`, w ? `${d} · ${nf(w.mm, 1)} mm/h · ${nf(w.t)}°C` : 'sem previsão para este horário');
  }).filter(Boolean);
  // próximo alerta e pôr do sol
  let alertTile = '';
  if (st !== 'arrived' && st !== 'after' && WX) {
    const na = LIVE.on || pre ? nextAlertFrom(T0) : null;
    alertTile = na ? liveTile('Próximo alerta no caminho', `${na.ic} ${inMin(na.s.M - nowRef)}`, `${na.t} ≈ ${hmPlain(na.s.M)} perto de ${esc(cityName(placeAt(na.s.km)))} (km ${Math.round(na.s.km)})`, 'alert-' + na.sev)
      : (LIVE.on || pre) ? liveTile('Próximo alerta no caminho', '✓', 'Sem chuva forte, trovoada ou neblina prevista no resto do trajeto') : '';
  }
  const kmRef = g && g.onRoute ? g.km : 0, ss = sunAt(kmRef, nowRef), mday = ((nowRef % 1440) + 1440) % 1440;
  const sunTile = mday < ss.set && mday > ss.rise ? liveTile('Luz do dia', `🌇 ${inMin(ss.set - mday)}`, `pôr do sol ≈ ${hmPlain(ss.set)}`) : liveTile('Noite', '🌙', `amanhece ≈ ${hmPlain(ss.rise)}`);

  box.innerHTML = `<div class="live-head">
      <div class="live-l"><span class="live-pill"><span class="live-dot"></span>AGORA <span class="js-clock">${fmtClock()}</span></span><span class="muted small">${WDF[wday(nowSP().date)]}, ${ddmm(nowSP().date)} · horário de Brasília · ${gpsLine}</span></div>
      <h2 class="live-title">${head}</h2><p class="live-sub">${sub}</p>
      ${acts.length ? `<div class="live-acts">${acts.join('')}</div>` : ''}
    </div>
    <div class="live-grid">${nowTile}${tiles.join('')}${alertTile}${sunTile}</div>`;
  $$('[data-act]', box).forEach(b => b.onclick = () => liveAction(b.dataset.act));
  const lb = $('#liveBar');
  lb.innerHTML = `<span class="live-dot"></span><span class="lb-t"><b class="js-clock-s">${fmtClock().slice(0, 5)}</b> · ${esc(bar)}</span><span class="lb-go">▲</span>`;
}
function liveAction(a) {
  const now = nowSP();
  if (a === 'gps') startGeo(true);
  if (a === 'gpsoff') stopGeo();
  if (a === 'center' && GEO.pos) { document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => map.setView([GEO.pos.lat, GEO.pos.lon], 11), 250); }
  if (a === 'pause') { S.follow = false; LIVE.on = false; loadWx(true); }
  if (a === 'follow') { S.follow = true; GEO.lastFull = 0; onGeo(); }
  if (a === 'go') {
    S.date = now.date; S.time = `${pad(Math.floor(now.min / 60))}:${pad(now.min % 60)}`; S.follow = true;
    syncInputs(); toast('Viagem recalculada a partir de agora'); loadWx(true);
  }
}
/* relógio e atualização periódica */
let lastMinuteTick = 0, lastWxTick = Date.now();
function tick() {
  const c = fmtClock();
  $$('.js-clock').forEach(e => e.textContent = c);
  $$('.js-clock-s').forEach(e => e.textContent = c.slice(0, 5));
  const t = Date.now();
  if (t - lastMinuteTick >= 60e3) {
    lastMinuteTick = t;
    if (LIVE.on) {
      const now = nowSP();
      const newDay = now.date !== LIVE.date;
      Object.assign(LIVE, { date: now.date, min: now.min });
      if (newDay) loadWx(true); else renderAll();
    } else updateLive();
    fetchNowWx();
  }
  if (t - lastWxTick >= 15 * 60e3) { lastWxTick = t; loadWx(true); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastMinuteTick = 0; tick(); } });

/* ---------------- checklist, contatos, fontes ---------------- */
function renderStatic() {
  const items = [
    'Calibrar os pneus (inclusive o estepe) e conferir as palhetas: há chuva forte e trovoadas previstas no caminho.',
    'Testar farol baixo, lanternas e farol de neblina: a serra do RS deve ter neblina densa à noite.',
    'Ativar a tag de pedágio ou anotar o lembrete de pagar o free flow de Lindoeste e Ampére (EPR Iguaçu) pela placa.',
    'Baixar a área da rota offline no Google Maps: o sinal pode falhar no sudoeste do PR, no oeste de SC e no norte do RS.',
    'Sair com o tanque cheio e abastecer de novo em cidades maiores (Cascavel, Francisco Beltrão, Frederico Westphalen, Carazinho).',
    'CNH e CRLV digitais, carregador veicular, água e lanche.',
    'Avisar alguém do horário previsto de chegada (use o botão Compartilhar).',
    'Planejar uma pausa a cada 2 h (há sugestões no painel de paradas).',
  ];
  let done = {}; try { done = JSON.parse(localStorage.getItem('viagem.check') || '{}'); } catch (e) { }
  $('#checklist').innerHTML = items.map((t, i) => `<li><input type="checkbox" id="ck${i}" ${done[i] ? 'checked' : ''}><label for="ck${i}">${t}</label></li>`).join('');
  $$('#checklist input').forEach((c, i) => c.onchange = () => { done[i] = c.checked; localStorage.setItem('viagem.check', JSON.stringify(done)); });
  $('#contacts').innerHTML = `<div class="contacts">
    <div class="contact"><b>191</b><span>PRF: acidentes e ocorrências nas BRs</span></div>
    <div class="contact"><b>192</b><span>SAMU</span></div><div class="contact"><b>193</b><span>Bombeiros</span></div>
    <div class="contact"><b>190</b><span>Polícia Militar (rodovias estaduais)</span></div><div class="contact"><b>199</b><span>Defesa Civil</span></div></div>
    <div class="links muted">
      <span>Nas rodovias concedidas (Via Campo, EPR Iguaçu e Motiva ViaSul) há atendimento 24 h com guincho e ambulância: o 0800 de cada uma aparece nas placas ao longo da estrada.</span>
      <a href="https://alertas2.inmet.gov.br" target="_blank" rel="noopener">Alertas meteorológicos oficiais (INMET)</a>
      <a href="https://www.rainviewer.com/map.html" target="_blank" rel="noopener">Radar de chuva (RainViewer)</a>
    </div>`;
  const src = [
    ['Rota, distâncias e tempos', 'OSRM sobre dados do OpenStreetMap: o mesmo caminho mais rápido que o Google Maps costuma sugerir (BR-369 → BR-163 → sudoeste do PR → oeste de SC → BR-386). Use o botão do Google Maps para comparar com o trânsito do momento.'],
    ['Previsão', 'Open-Meteo, hora a hora em 92 pontos (a cada 10 km), cruzada com a hora estimada em que você passa em cada ponto. Atualize antes de sair.'],
    ['Qualidade das estradas', 'Avaliação curada de 1 a 5 com nível de confiança, a partir da Pesquisa CNT de Rodovias, estudos da FIESC, DNIT, DER-PR, documentos da ALESC, concessionárias e imprensa regional. Não substitui uma inspeção oficial.'],
  ];
  const links = [
    ['Pesquisa CNT 2025: Paraná tem a melhor malha do Sul', 'https://www.bemparana.com.br/noticias/parana/parana-tem-a-melhor-malha-rodoviaria-da-regiao-sul-diz-pesquisa-cnt/'],
    ['Pesquisa CNT de Rodovias 2026', 'https://setcesp.org.br/noticias/pesquisa-cnt-de-rodovias-2026-aponta-melhora-na-qualidade-da-malha-brasileira/'],
    ['Via Campo inicia cobrança em Corbélia, Mamborê e Floresta (R$ 18,80)', 'https://oparana.com.br/politica/antt-libera-cobranca-e-pedagio-volta-ao-oeste-com-tarifas-entre-r-1880-e-r-150/'],
    ['EPR Iguaçu: reajuste de nov/2026 nas nove praças', 'https://diariodotransporte.com.br/2026/11/08/antt-autoriza-aumento-dos-pedagios-da-epr-iguacu-a-partir-deste-domingo-08-em-nove-pontos-do-parana-veja-valores-para-carros-onibus-e-caminhoes/'],
    ['Pedágio eletrônico da EPR Iguaçu (Lindoeste, Ampére)', 'https://gazetadoparana.com.br/artigo/pedagio-eletronico-epr-iguacu-inicio-cobranca'],
    ['Como pagar o free flow e evitar multa', 'https://www.band.com.br/band-parana/noticias/como-pagar-o-pedagio-free-flow-e-evitar-multa-202604131639'],
    ['Duplicação da BR-163 parada (Gazeta do Povo)', 'https://www.gazetadopovo.com.br/parana/br-163-duplicacao-parana/'],
    ['Lote 6: rodovias e praças (Gazeta do Povo)', 'https://www.gazetadopovo.com.br/parana/lote-6-pedagio-parana'],
    ['FIESC: trechos críticos de rodovias federais em SC (NSC Total)', 'https://www.nsctotal.com.br/?p=6648960'],
    ['SC-160 Campo Erê–Saltinho: pedido de tapa-buracos (ALESC)', 'https://portalelegis.alesc.sc.gov.br/documentos/RR2kp'],
    ['BR-386 Carazinho–Sarandi: projeto de duplicação (Jornal do Comércio)', 'https://www.jornaldocomercio.com/economia/2025/10/1222235-entrega-do-projeto-de-duplicacao-do-trecho-carazinho-sarandi-da-br-386-e-adiada-para-setembro-de-2026.html'],
    ['BR-386 Iraí–Carazinho: duplicação (Diário RS)', 'https://diariors.com.br/52938/sarandi-diretor-do-dnit-anuncia-retomada-da-duplicacao-da-br-386-na-regiao'],
    ['ViaSul: tarifa de R$ 6,90 desde ago/2026', 'https://rodovias.motiva.com.br/viasul/noticias/2026/agosto/viasul-informa-alteracao-de-tarifa-de-pedagio-a-partir-desta-seg/'],
    ['Obras na BR-386 entre Lajeado e Estrela (dez/2026)', 'https://folhapopular.info/index.php/2026/12/10/obras-provocam-congestionamento-na-br-386-entre-estrela-e-lajeado/'],
    ['BR-386: sinalização no retorno de Estrela (18/12)', 'https://folhapopular.info/index.php/2026/12/18/br-386-tera-manutencao-na-sinalizacao-em-retorno-de-estrela/'],
  ];
  $('#sources').innerHTML = src.map(([a, b]) => `<p style="margin:0 0 6px"><b>${a}.</b> ${b}</p>`).join('') +
    `<p style="margin:10px 0 0"><b>Referências consultadas</b></p><ul>${links.map(([t, u]) => `<li><a href="${u}" target="_blank" rel="noopener">${t}</a></li>`).join('')}</ul>`;
}

/* ---------------- carregar previsão ---------------- */
async function loadWx(rerender = true) {
  const maxD = addDays(TODAY, 15);
  if (ymdUTC(DATE()) > ymdUTC(maxD)) { WX = null; setStatus('Data além de 16 dias: sem previsão do tempo (tempos e estradas continuam válidos).', '#fbb315'); if (rerender) renderAll(); return; }
  setStatus('Buscando previsão atualizada…', '#fbb315');
  const ticket = ++loadTicket;
  try {
    WX = await fetchWx(); WX_ERR = null;
    const f = WX.fetchedAt;
    setStatus(`Previsão ${modelName(S.model)} atualizada às ${pad(Math.floor(f.min / 60))}:${pad(f.min % 60)} de ${ddmm(f.date)}`, '#0aac23');
  } catch (e) {
    if (ticket !== loadTicket) return;
    WX_ERR = e.message;
    const limited = /limit|429/i.test(e.message);
    if (ROUTE.isDefault && DATE() === D.wx.start && S.model === 'best_match') { WX = snapshotWx(); setStatus(`Previsão ao vivo indisponível agora; usando a previsão salva de ${esc(D.wx.fetchedAt)}.${limited ? ' Nova tentativa em 40 s…' : ''}`, '#f18a59'); }
    else { WX = null; setStatus(limited ? 'Muitas consultas à previsão neste minuto. Nova tentativa em 40 s…' : 'Não foi possível obter a previsão: ' + esc(e.message), '#dc3c3d'); }
    if (limited) setTimeout(() => { if (ticket === loadTicket) loadWx(true); }, 40000);
  }
  if (ticket !== loadTicket) return;
  if (rerender) renderAll();
}
let loadTicket = 0;

/* ---------------- inputs ---------------- */
function syncInputs() {
  $('#inDate').value = S.date; $('#inTime').value = S.time; $('#inPace').value = String(S.pace); $('#inModel').value = S.model;
  $('#inDate').min = TODAY; $('#inDate').max = addDays(TODAY, 15);
  $('#chkHours').checked = S.hours !== false;
  $$('[data-color]').forEach(b => b.classList.toggle('on', b.dataset.color === S.mapColor));
  $$('[data-heat]').forEach(b => b.classList.toggle('on', b.dataset.heat === S.heat));
}
function bind() {
  $('#inDate').onchange = e => { if (!e.target.value) return; S.date = e.target.value; pauseFollow(); loadWx(true); };
  $('#inTime').onchange = e => { if (!e.target.value) return; S.time = e.target.value; if (pauseFollow()) { loadWx(true); return; } const prev = PLAN && PLAN.arr; renderAll(); if (WX && WX.live && Math.ceil((PLAN.arr + 120) / 1440) > Math.ceil(((prev || 0) + 120) / 1440)) loadWx(true); };
  $('#inPace').onchange = e => { S.pace = +e.target.value; renderAll(); };
  $('#inModel').onchange = e => { S.model = e.target.value; loadWx(true); };
  $('#btnRefresh').onclick = () => loadWx(true);
  $$('[data-color]').forEach(b => b.onclick = () => { S.mapColor = b.dataset.color; syncInputs(); renderMapDynamic(); saveState(); });
  $$('[data-heat]').forEach(b => b.onclick = () => { S.heat = b.dataset.heat; syncInputs(); renderHeatmap(); saveState(); });
  $('#chkRadar').onchange = e => toggleRadar(e.target.checked);
  $('#chkHours').onchange = e => { S.hours = e.target.checked; renderMapDynamic(); saveState(); };
  $('#btnAddStop').onclick = () => { const sel = $('#selStopCity'); if (!sel.value) return; const km = +sel.value; addStop(km, cityName(placeAt(km)), +$('#selStopMin').value); };
  $('#btnAddVia').onclick = async () => {
    const q = $('#inVia').value.trim(); if (!q) return;
    $('#viaInfo').textContent = 'Procurando…';
    try { const v = await geocode(q); $('#inVia').value = ''; $('#viaInfo').textContent = `Desvio por ${v.name}: recalculando…`; await addVia(v); $('#viaInfo').textContent = 'O desvio recalcula a rota inteira, com previsão e trechos novos.'; }
    catch (e) { $('#viaInfo').textContent = 'Não encontrei: ' + e.message; }
  };
  $('#inVia').onkeydown = e => { if (e.key === 'Enter') $('#btnAddVia').click(); };
  $('#btnShare').onclick = async () => {
    const u = shareURL();
    try { if (navigator.share && matchMedia('(pointer:coarse)').matches) await navigator.share({ title: 'Minha viagem Goioerê → Porto Alegre', url: u }); else { await navigator.clipboard.writeText(u); toast('Link copiado, com data, horário e paradas'); } }
    catch (e) { prompt('Copie o link:', u); }
  };
  $('#btnCopyPrompt').onclick = async () => {
    const el = $('#promptText');
    try { await navigator.clipboard.writeText(el.textContent); toast('Prompt copiado'); }
    catch (e) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('Prompt selecionado: copie com Ctrl+C'); }
  };
  $('#btnTheme').onclick = () => {
    const next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next; localStorage.setItem('viagem.theme', next);
    layers.carto.setUrl(next === 'dark' ? TILE.dark : TILE.light);
    layers.cartoRef.setUrl(next === 'dark' ? TILE.darkRef : TILE.lightRef);
    renderMapBase(false); renderAll();
  };
  $('#btnLive').onclick = () => { window.scrollTo({ top: 0, behavior: 'smooth' }); if (GEO.status !== 'ok') startGeo(true); };
  $('#liveBar').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#btnCtl').onclick = () => $('.controls').classList.toggle('open');
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { renderStrip(); renderTimeline(); renderHeatmap(); renderElev(); }, 150); });
}

/* ---------------- boot ---------------- */
async function boot() {
  DEFAULT_ROUTE = { ...D.route, places: D.places, segments: D.segments, tolls: D.tolls, elev: D.elev, isDefault: true };
  ROUTE = DEFAULT_ROUTE;
  syncInputs(); bind(); renderStatic(); initMap(); renderMapBase();
  PLAN = buildPlan();
  // mostra já com a previsão salva (se a data bate) e atualiza em seguida
  if (S.date === D.wx.start && S.model === 'best_match' && !S.vias.length) { WX = snapshotWx(); setStatus(`Previsão salva de ${esc(D.wx.fetchedAt)}; buscando a mais recente…`, '#fbb315'); }
  renderAll();
  setInterval(tick, 1000);
  startGeo();      // pede a localização de quem abre o painel
  fetchNowWx();
  if (S.vias.length) { await rebuildRoute(); return; }
  await loadWx(true);
}
boot();
