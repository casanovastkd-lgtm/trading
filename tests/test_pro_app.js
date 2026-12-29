// PRO V5.1 (UI): overlay do canal adaptativo desligado por padrão, desenhado
// quando ligado; ops do gráfico com riskAtr anotado. Simulação de navegador
// no molde de test_springops_app.js (fixture de acumulação truncada a 133).
const els = new Map();
function mkEl(id) {
  return { id: id || '', textContent: '', innerHTML: '', className: '', value: id === 'balance' ? '1000' : (id === 'riskPct' ? '1' : ''),
    checked: true, hidden: false, style: {}, dataset: {}, offsetWidth: 100, clientWidth: 900, clientHeight: 620, _h: {},
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, f) { f ? this._s.add(c) : this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    appendChild() {}, remove() {}, addEventListener(ev, cb) { this._h[ev] = cb; }, focus() {},
    getContext: () => ctxStub, requestFullscreen: undefined };
}
const ctxStub = { setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillText() {}, measureText: () => ({ width: 60 }) };
let domCb = null;
global.window = globalThis;
global.addEventListener = (ev, cb) => { if (ev === 'DOMContentLoaded') domCb = cb; };
window.addEventListener = global.addEventListener;
global.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, mkEl(id)); return els.get(id); },
  createElement: tag => mkEl('new-' + tag),
  querySelectorAll: () => [], body: mkEl('body'), addEventListener() {}, hidden: false, fullscreenElement: null,
};
const store = {};
global.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
Object.assign(global, require(require('path').join(__dirname, '..', 'engine.js')));

const H = 3600000, T0 = Math.floor(Date.now() / H) * H;
function accFixture() {
  const cs = []; let p = 100000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const go = (to, n, v) => { const from = p; for (let i = 1; i <= n; i++) { const o = p; p = from + (to - from) * i / n; push(o, Math.max(o, p) * 1.0015, Math.min(o, p) * 0.9985, p, v || 12); } };
  const bar = (h, l, c, v) => { const o = p; p = c; push(o, h, l, c, v); };
  go(115000, 10, 12); go(100800, 48, 12);
  bar(101000, 97000, 99500, 80);
  go(104500, 8, 20); go(103000, 7, 14);
  bar(98800, 97300, 98200, 15);
  for (let k = 0; k < 3; k++) { go(104200, 8, 11); go(97800, 8, 11 - k); }
  go(103500, 6, 10);
  bar(99000, 96800, 97600, 12);
  go(99500, 2, 11);
  bar(98200, 97050, 97800, 9);
  go(104800, 6, 22);
  bar(107200, 104600, 106000, 34);
  go(104400, 5, 30);
  bar(105100, 104200, 105050, 11);
  go(112500, 22, 20);
  cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; });
  return cs;
}
const fixture1h = accFixture().slice(0, 133);
function genCandles(tfMin, n) {
  let seed = 42; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let price = 100000; const out = []; const stepMs = tfMin * 60000, now = Math.floor(Date.now() / stepMs) * stepMs;
  for (let i = 0; i < n; i++) { const o = price; price *= (1 + Math.sin(i / 35) * 0.0035 + (rnd() - 0.5) * 0.004); out.push({ time: now - (n - 1 - i) * stepMs, open: o, high: Math.max(o, price) * 1.0015, low: Math.min(o, price) * 0.9985, close: price, volume: 100 + rnd() * 900 }); }
  return out;
}
global.fetchKlines = async (sym, tf) => tf === '1h' ? fixture1h : genCandles(tf === '15m' ? 15 : 60, 300);
global.fetchTicker24h = async () => ({ lastPrice: 112000, changePct: 1.23, high: 115000, low: 97000, volume: 12345 });

const priceLines = []; let lastMarkers = [];
function seriesStub() {
  return { setData() {}, setMarkers(m) { lastMarkers = m || []; }, removePriceLine() {}, createPriceLine(o) { priceLines.push(o); return {}; },
    priceScale: () => ({ applyOptions() {}, priceToCoordinate: () => 200, width: () => 70 }) };
}
global.LightweightCharts = {
  CrosshairMode: { Magnet: 0 }, LineStyle: { Solid: 0, Dashed: 2, Dotted: 1 },
  createChart: () => ({
    addCandlestickSeries: () => seriesStub(), addHistogramSeries: () => seriesStub(), addLineSeries: () => seriesStub(),
    priceScale: () => ({ applyOptions() {} }),
    timeScale: () => ({ fitContent() {}, subscribeVisibleLogicalRangeChange() {}, timeToCoordinate: () => 400 }),
    resize() {},
    subscribeClick() {}, unsubscribeClick() {},
  }),
};

global.fetch = async () => { throw new Error('offline sim'); };
const A = require(require('path').join(__dirname, '..', 'app.js'));
(async () => {
  let failures = 0;
  const check = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };
  check('DOMContentLoaded registrado', typeof domCb === 'function');
  domCb();
  for (let i = 0; i < 60 && !(A.state.chartSprings && A.state.chartSprings.ops.length); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 200));
  check('overlay canal desligado por padrão', A.state.overlays.channel === false);
  check('sem linhas de canal com overlay desligado', !priceLines.some(l => /^CANAL/.test(l.title || '')));
  check('ops do gráfico com riskAtr anotado', A.state.chartSprings.ops.every(o => typeof o.riskAtr === 'number'));
  const before = priceLines.length;
  A.state.overlays.channel = true;
  A.updateChart();
  const canal = priceLines.slice(before);
  check('canal ligado: CANAL SUP/INF desenhados', canal.some(l => /^CANAL SUP/.test(l.title || '')) && canal.some(l => /^CANAL INF/.test(l.title || '')));
  check('canal: linhas tracejadas azuis (referência, não entrada)', canal.filter(l => /^CANAL/.test(l.title || '')).every(l => l.color === 'rgba(77,179,255,0.75)'));
  console.log(failures === 0 ? '\nPRO V5.1 UI: TODOS PASSARAM' : '\nFALHAS: ' + failures);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERRO SIMULAÇÃO PRO:', e); process.exit(1); });
