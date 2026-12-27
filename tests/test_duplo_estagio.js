// Dois estágios (correção dos gatilhos antecipados): o primeiro extremo só
// estagia a CANDIDATA a topo/fundo; o ciclo só arma no fechamento de
// confirmação (rejeição), ancorado na extrema real do movimento.
// Cobre: clímax sem confirmação, extrema que estica, fechamento sem rejeição,
// expiração por retração e o confirmTop do engine.
const path = require('path');
const store = {};
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v) }, removeItem: k => { delete store[k] } };
function dummyEl() { return { textContent: '', innerHTML: '', className: '', value: '', checked: false, hidden: false, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, remove() {}, addEventListener() {} }; }
global.document = { getElementById: () => dummyEl(), createElement: () => dummyEl(), querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } }, addEventListener() {} };
Object.assign(global, require(path.join(__dirname, '..', 'engine.js')));
const A = require(path.join(__dirname, '..', 'app.js'));
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now() / H) * H;
function reset() { A.state.colh = { cycles: [], guards: A.freshColhGuards() }; A.saveColheita(); A.state.auditEpochs = {}; A.state.colhInfo = null; A.state.cycleMargin = 200; }
function closedFrom(cs) { const rr = rsi(cs.map(c => c.close), 14); return { meta: { rsi: rr[rr.length - 1], last_close: cs[cs.length - 1].close, bbLower: null, bbUpper: null, ema20: null, atr: 400 }, candles: cs }; }
function call(cs, epoch) { A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs) } }, { 'BTCUSDT|1h': epoch }, cs[cs.length - 1].close); }
// Pernada de alta c/ retestes (zonas S/R) terminando no candle de clímax em T0 (sem confirmação)
function legTopo() {
  const cs = []; let p = 60000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps = (n, rate, v) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 + rate); push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, v); } };
  const pull = (n, rate) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 - rate); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 14); } };
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45); // clímax
  cs.forEach((c, i) => { c.time = T0 - (cs.length - 1 - i) * H; });
  return cs;
}

// --- Engine: confirmTop ---
const candE = { open: 100, high: 102, low: 99.5, close: 101.4 };
ck('engine: fecha abaixo do meio do clímax = Forte', confirmTop(candE, { open: 101.4, high: 101.5, low: 100.0, close: 100.6 }, 'SHORT').strength === 'Forte');
ck('engine: só corpo de rejeição = Fraca', confirmTop(candE, { open: 101.4, high: 101.6, low: 100.9, close: 101.1 }, 'SHORT').strength === 'Fraca');
ck('engine: não fecha além do clímax = sem confirmação', confirmTop(candE, { open: 101.4, high: 101.8, low: 101.2, close: 101.6 }, 'SHORT').confirmed === false);
ck('engine: fakeout (nova máxima + fechou de volta) = Forte', confirmTop(candE, { open: 101.4, high: 102.5, low: 101.0, close: 101.2 }, 'SHORT').strength === 'Forte');
ck('engine: espelho LONG fecha acima do meio = Forte', confirmTop({ open: 100, high: 100.5, low: 98, close: 98.6 }, { open: 98.6, high: 100.0, low: 98.5, close: 99.4 }, 'LONG').strength === 'Forte');

// --- 1) Clímax sozinho: candidata estagiada, NADA armado ---
reset();
let cs = legTopo();
call(cs, T0);
ck('clímax NÃO arma (candidata registrada)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
ck('candidata ancorada no candle do clímax', A.state.colhInfo.topCand && A.state.colhInfo.topCand.time === T0 && A.state.colhInfo.topCand.high === cs.at(-1).high);
ck('contexto do movimento calculado (0–100)', !!(A.state.colhInfo.topCand && A.state.colhInfo.topCand.contextScore >= 0 && A.state.colhInfo.topCand.contextScore <= 100));
const _ctx = topContextAt(cs, extremeIndicators(cs), cs.length - 1, 'SHORT', detectSRZones(cs));
ck('engine topContextAt devolve score+itens', _ctx.score >= 0 && _ctx.score <= 100 && Array.isArray(_ctx.items));

// --- 2) Topo estica: candidata atualiza p/ a nova extrema; confirmação arma nela ---
const o2 = cs.at(-1).close;
cs.push({ time: T0 + H, open: o2, high: o2 * 1.02, low: o2 * 0.988, close: o2 * 1.018, volume: 50 }); // nova máxima (wick varre a zona: reestagia confluente)
call(cs, T0 + H);
ck('esticou: ainda NÃO arma e candidata sobe p/ a nova extrema', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand && A.state.colhInfo.topCand.time === T0 + H && A.state.colhInfo.topCand.high === cs.at(-1).high);
const o3 = cs.at(-1).close;
cs.push({ time: T0 + 2 * H, open: o3, high: o3 * 1.001, low: o3 * 0.982, close: o3 * 0.983, volume: 30 }); // rejeição forte
call(cs, T0 + 2 * H);
let cyc = A.activeColheitaCycle();
ck('confirmação arma ancorado na extrema ESTICADA', !!cyc && cyc.topExtreme === cs.at(-2).high && cyc.topTime === T0 + H);
ck('base = fechamento da confirmação + Forte', !!cyc && cyc.base === cs.at(-1).close && cyc.confirmStrength === 'Forte');

// --- 3) Fechamento sem rejeição: candidata sobrevive; confirmação seguinte arma ---
reset();
cs = legTopo();
call(cs, T0);
const c1 = cs.at(-1), oB = c1.close;
cs.push({ time: T0 + H, open: oB, high: oB * 1.0015, low: oB * 0.998, close: oB * 1.001, volume: 20 }); // fechou ACIMA do clímax: sem confirmação
call(cs, T0 + H);
ck('sem rejeição NÃO arma e candidata segue viva', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand && A.state.colhInfo.topCand.time === T0);
const oC = cs.at(-1).close;
cs.push({ time: T0 + 2 * H, open: oC, high: oC * 1.001, low: c1.close * 0.983, close: c1.close * 0.985, volume: 30 });
call(cs, T0 + 2 * H);
cyc = A.activeColheitaCycle();
ck('rejeição tardia arma; fakeout da confirmação é a extrema real', !!cyc && cyc.topExtreme === Math.max(c1.high, cs.at(-1).high) && cyc.confirmStrength === 'Forte');

// --- 4) Retração >3,5% da extrema: candidata expira (flush já passou) ---
reset();
cs = legTopo();
call(cs, T0);
const c2 = cs.at(-1);
cs.push({ time: T0 + H, open: c2.close, high: c2.close * 1.001, low: c2.high * 0.954, close: c2.high * 0.955, volume: 40 });
call(cs, T0 + H);
ck('retraiu >3,5%: candidata expira, nada arma', !A.activeColheitaCycle() && !A.state.colhInfo.topCand);
ck('candidata limpa das guardas persistidas', !A.loadColheita().guards.topCand);

console.log(failures ? '\nFALHAS: ' + failures : '\nDOIS ESTÁGIOS: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
