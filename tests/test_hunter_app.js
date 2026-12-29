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
const fixture1h = accFixture();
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
  for (let i = 0; i < 60 && !(A.state.wyckHunter && A.state.wyckHunter.state); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const plan = A.state.wyckHunter;
  check('Hunter: plano calculado sobre o 1h fechado', !!plan && !!plan.state && plan.side === 'ACC');
  check('Hunter: status VALIDADA no painel', /VALIDADA/.test((els.get('wyHunterStatus') || {}).textContent || ''));
  // Rótulo da estrutura é o TF EM TELA (bug: vinha fixo "estrutura 1h" em qualquer TF)
  const tfSalvo = A.state.tf;
  A.state.tf = '4h'; A.renderHunter();
  const status4h = (els.get('wyHunterStatus') || {}).textContent || '';
  check('Hunter: rótulo de estrutura segue o TF em tela (4h)', status4h.includes('estrutura 4h') && !status4h.includes('estrutura 1h'));
  A.state.tf = tfSalvo; A.renderHunter();
  const life = els.get('wyLifeSteps') ? els.get('wyLifeSteps').innerHTML : '';
  check('Hunter: stepper com COM FORÇA + qualidade', life.includes('COM FORÇA') && /qualidade \d+\/100/.test(life));
  const mods = els.get('wyMods') ? els.get('wyMods').innerHTML : '';
  check('Hunter: modalidades A/B/C com TP1 e TP3', mods.includes('B · Confirmada') && mods.includes('TP1') && mods.includes('TP3') && mods.includes('C · Conservadora'));
  const aSeg = mods.slice(mods.indexOf('A · Antecipada'), mods.indexOf('B · Confirmada'));
  check('v36: A EXPIRADA não exibe níveis (sem operação fantasma)', aSeg.length > 0 && !aSeg.includes('Entrada'));
  check('Hunter: justificativa factual', /Spring/.test(els.get('wyJustify') ? els.get('wyJustify').innerHTML : ''));
  check('Hunter: invalidação textual', /Fechamento abaixo/.test((els.get('wyInvalidate') || {}).textContent || ''));
  check('gráfico: INVAL SPRING tracejada', priceLines.some(l => /^INVAL SPRING/.test(l.title || '')));
  check('v35: Hunter não duplica alvos no gráfico (máx 1 TP1 plotado)', priceLines.filter(l => /^TP1 \$/.test(l.title || '')).length <= 1);
  check('gráfico: sem entrada amarela com setup fechado', !priceLines.some(l => /^WYCKOFF /.test(l.title || '')));
  const scanBtn = els.get('wyScanBtn');
  check('radar: botão de scan ligado', !!(scanBtn && scanBtn._h && scanBtn._h.click));
  if (scanBtn && scanBtn._h && scanBtn._h.click) {
    scanBtn._h.click();
    for (let i = 0; i < 60 && !A.state.mtfScan; i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 200));
  }
  check('radar: scan MTF concluiu (15 TFs)', !!A.state.mtfScan && A.state.mtfScan.rows.length === 15);
  const radarBody = els.get('wyRadarBody') ? els.get('wyRadarBody').innerHTML : '';
  check('radar: 15 linhas renderizadas', (radarBody.match(/wy-radar-row/g) || []).length === 15);
  check('radar: predominante + score exibidos', /predominante/i.test((els.get('wyPredominant') || {}).textContent || '') && /\/100/.test((els.get('wyScoreLine') || {}).textContent || ''));
  check('radar: TF 1h com ACUMULAÇÃO', /ACUMULAÇÃO/.test(radarBody));
  await new Promise(r => setTimeout(r, 300));
  check('liquidez: degrada para — sem rede', (els.get('liqOi') || {}).textContent === '—' && /—|stream conectado/.test((els.get('liqForce') || {}).textContent || ''));
  const liqBtn = els.get('liqRefreshBtn');
  if (liqBtn && liqBtn._h && liqBtn._h.click) { liqBtn._h.click(); await new Promise(r => setTimeout(r, 200)); }
  check('liquidez: botão atualizar não quebra', (els.get('liqOi') || {}).textContent === '—');
  const whIn = els.get('wyWebhook'); whIn.value = 'https://example.invalid/hook';
  const whSave = els.get('wyWebhookSave'); whSave._h.click();
  check('webhook: URL persistido', store['wyck_webhook_v1'] === 'https://example.invalid/hook');
  const whTest = els.get('wyWebhookTest'); whTest._h.click();
  check('webhook: teste não quebra', true);
  const btnD = els.get('wyModeD');
  if (btnD && btnD._h && btnD._h.click) { btnD._h.click(); await new Promise(r => setTimeout(r, 150)); }
  const lastD2 = A.state.wyck && A.state.wyck.setups.length ? A.state.wyck.setups[A.state.wyck.setups.length - 1] : null;
  check('v25: modo D troca gatilho p/ LPS', !!lastD2 && lastD2.kind.includes('LPS'));
  console.log(failures === 0 ? '\nWYCKOFF HUNTER UI: TODOS PASSARAM' : '\nFALHAS: ' + failures);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERRO SIMULAÇÃO HUNTER:', e); process.exit(1); });
