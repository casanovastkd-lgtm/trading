// WYCKOFF UI: simulação de navegador — painel, gráfico (bordas/marcadores/linha
// amarela só com setup ATIVO) e botões de modo C/D/CD sobre a fixture de acumulação.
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

// Fixture de acumulação (idêntica a tests/test_wyckoff.js)
const H = 3600000, T0 = Math.floor(Date.now() / H) * H;
function accFixture() {
  const cs = []; let p = 100000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const go = (to, n, v) => { const from = p; for (let i = 1; i <= n; i++) { const o = p; p = from + (to - from) * i / n; push(o, Math.max(o, p) * 1.0015, Math.min(o, p) * 0.9985, p, v || 12); } };
  const bar = (h, l, c, v) => { const o = p; p = c; push(o, h, l, c, v); };
  go(115000, 10, 12); go(100800, 48, 12);
  bar(101000, 97000, 99500, 80);            // SC
  go(104500, 8, 20); go(103000, 7, 14);     // AR + deriva
  bar(98800, 97300, 98200, 15);             // ST
  for (let k = 0; k < 3; k++) { go(104200, 8, 11); go(97800, 8, 11 - k); }
  go(103500, 6, 10);
  bar(99000, 96800, 97600, 12);             // Spring
  go(99500, 2, 11);
  bar(98200, 97050, 97800, 9);              // Teste
  go(104800, 6, 22);
  bar(107200, 104600, 106000, 34);          // SOS
  go(104400, 5, 30);                        // pullback (volume alto: não dispara LPS cedo)
  bar(105100, 104200, 105050, 11);          // LPS
  go(112500, 22, 20);                       // markup
  cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; });
  return cs;
}
const fixture1h = accFixture().slice(0, 133); // truncado logo apos o teste: op ATIVA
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
  await new Promise(r => setTimeout(r, 300));
  const cs2 = A.state.chartSprings;
  check('chartSprings: ops do TF do grafico calculadas', !!cs2 && cs2.ops.length >= 1);
  const act = cs2 ? cs2.ops.filter(o => o.status === 'ATIVO') : [];
  check('chartSprings: operacao ATIVA modalidade B presente', act.length >= 1 && act[0].modality === 'B' && act[0].springKind === 'SPRING');
  check('grafico: linha SPRING OP (entrada amarela) desenhada', priceLines.some(l => /^SPRING OP SPRING/.test(l.title || '')));
  check('grafico: TP1/TP2/TP3 da operacao ativa', ['TP1 $', 'TP2 $', 'TP3 $'].every(p => priceLines.some(l => (l.title || '').indexOf(p) === 0)));
  const entrySets = priceLines.filter(l => /^(SPRING OP|A PRELIM) /.test(l.title || ''));
  check('v35: exatamente uma operação em foco plotada no gráfico', act.length >= 1 ? entrySets.length === 1 : entrySets.length === 0);
  check('v35: sem linhas de operação duplicadas (máquina/Hunter)', !priceLines.some(l => /^WYCKOFF |^A PRELIMINAR |^STOP-A /.test(l.title || '')));
  check('v35: chip anuncia a operação em foco', ((els.get('chartCall') || {}).textContent || '').includes('Operação em foco'));
  check('grafico: marcador SPRING no historico', lastMarkers.some(m => /SPRING/.test(m.text || '')));
  check('overlay springs ligado por padrao', A.state.overlays.springs === true);
  // Vigia da vela em formacao (unidade pura)
  const rsAcc = { side: 'ACC', top: 110, bot: 100 };
  const w1 = A.springWatchNow({ low: 99, high: 101, close: 100.5 }, rsAcc);
  check('vigia: varredura intra-candle com retorno -> EM FORMACAO', !!w1 && w1.kind === 'SPRING' && /EM FORMAÇÃO/.test(w1.text));
  check('vigia: sem penetracao -> null', A.springWatchNow({ low: 100.5, high: 101, close: 100.8 }, rsAcc) === null);
  check('vigia: penetra e fica fora -> null (aguarda fechamento)', A.springWatchNow({ low: 99, high: 101, close: 99.5 }, rsAcc) === null);
  const rsDist = { side: 'DIST', top: 110, bot: 100 };
  const w2 = A.springWatchNow({ low: 109, high: 111, close: 109.5 }, rsDist);
  check('vigia: UTAD intra-candle espelhado', !!w2 && w2.kind === 'UTAD');
  // Vigilância V6.2: níveis provisórios, teste e força na vela aberta
  const provT = { high: 110, low: 100 };
  check('vigia v33: varredura no fundo provisório -> EM FORMAÇÃO rotulada', !!A.provWatchNow({ low: 99, high: 101, close: 100.5 }, provT));
  check('vigia v33: dentro dos níveis provisórios -> null', !A.provWatchNow({ low: 100.5, high: 101, close: 100.8 }, provT));
  const testCtx = { side: 'ACC', top: 110, bot: 100, extreme: 98, volRelSpring: 1.4, volRelNow: 0.8, atr: 2 };
  check('vigia v33: teste segurando a borda com volume menor -> TESTE EM FORMAÇÃO', !!A.springTestWatchNow({ low: 99.5, high: 103, close: 102 }, testCtx));
  check('vigia v33: teste com volume maior que o do evento -> null', !A.springTestWatchNow({ low: 99.5, high: 103, close: 102 }, Object.assign({}, testCtx, { volRelNow: 1.9 })));
  const strCtx = { side: 'ACC', top: 110, bot: 100, atr: 2, volRelNow: 1.8 };
  check('vigia v33: rompimento do topo com volume/spread -> SOS EM FORMAÇÃO', !!A.strengthWatchNow({ low: 109, high: 113, close: 112 }, strCtx));
  check('vigia v33: rompimento sem volume -> null', !A.strengthWatchNow({ low: 109, high: 113, close: 112 }, Object.assign({}, strCtx, { volRelNow: 0.7 })));
  // Feed ao vivo apos o scan
  const scanBtn = els.get('wyScanBtn');
  if (scanBtn && scanBtn._h && scanBtn._h.click) {
    scanBtn._h.click();
    for (let i = 0; i < 60 && !A.state.mtfScan; i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 200));
  }
  check('scan: lastOp presente na linha 1h', !!(A.state.mtfScan && A.state.mtfScan.rows.find(r => r.tf === '1h' && r.lastOp)));
  const feed = els.get('wyOpsFeed') ? els.get('wyOpsFeed').innerHTML : '';
  check('feed: linha de operacao renderizada (1h SPRING ATIVO)', feed.includes('wy-op-row') && feed.includes('SPRING') && feed.includes('1h') && feed.includes('ATIVO'));
  check('feed: niveis entry->TP3 com RR', /TP3/.test(feed) && /R:R/.test(feed));
  check('feed v32: no máximo UMA operacao com ênfase ativa (st-ativo)', (feed.match(/st-ativo/g) || []).length <= 1);
  check('feed v32: linha de operação em foco presente', feed.includes('wy-op-focus'));
  const statsTxt = els.get('wyOpsStats') ? els.get('wyOpsStats').textContent : '';
  check('placar v32: contagem de ativas <= 1', !/([2-9]\d*) ativa/.test(statsTxt));
  const hasClosedOps = A.state.chartSprings && A.state.chartSprings.ops.some(o => o.status === 'LUCRO' || o.status === 'PREJUIZO');
  check('placar v33: performance (exp/PF/DDmáx) quando há ops fechadas', !hasClosedOps || (statsTxt.includes('PF') && statsTxt.includes('DDmáx')));
  console.log(failures === 0 ? '\nSPRING OPS UI: TODOS PASSARAM' : '\nFALHAS: ' + failures);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERRO SIMULAÇÃO SPRING OPS:', e); process.exit(1); });
