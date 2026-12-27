// Regressão P1: ciclo descartado NÃO pode ressuscitar após reload na mesma hora
// (a época do fechamento tratado agora é persistida nas guardas).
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
function closedFrom(cs) { const rr = rsi(cs.map(c => c.close), 14); return { meta: { rsi: rr[rr.length - 1], last_close: cs[cs.length - 1].close, bbLower: null, bbUpper: null, ema20: null }, candles: cs }; }
function legClimax(shiftH) {
  const cs = []; let p = 60000; const baseT = T0 + (shiftH || 0) * H;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps=(n,rate,v)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1+rate); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p,v); } };
  const pull=(n,rate)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1-rate); push(o,Math.max(o,p)*1.001,Math.min(o,p)*0.999,p,14); } };
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45);
  { const o = p * 1.014; push(o, o * 1.001, o * 0.984, o * 0.985, 30); } // confirmação (rejeição forte)
  cs.forEach((c, i) => { c.time = baseT - (cs.length - 1 - i) * H; });
  return cs;
}
function reset() { A.state.colh = { cycles: [], guards: A.freshColhGuards() }; A.saveColheita(); A.state.auditEpochs = {}; A.state.colhInfo = null; A.state.cycleMargin = 200; }

// 1) arma no fechamento
reset();
let cs = legClimax(0);
const closed = closedFrom(cs);
A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs.slice(0, -1)) } }, { 'BTCUSDT|1h': T0 - H }, cs.at(-2).close); // estágio 1: clímax
ck('clímax sozinho NÃO arma (só candidato)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
A.colheitaCycle({}, { BTCUSDT: { '1h': closed } }, { 'BTCUSDT|1h': T0 }, cs.at(-1).close); // estágio 2: confirmação
ck('arma no fechamento de confirmação', !!A.activeColheitaCycle());
ck('epoch tratada persistida nas guardas', A.loadColheita().guards.lastHandledEpoch === T0);

// 2) operador descarta
A.discardColheita();
ck('descartado: nenhum ciclo ativo', !A.activeColheitaCycle());

// 3) reload na mesma hora (estado em memória zerado, MESMO localStorage)
A.state.auditEpochs = {}; A.state.colhInfo = null; A.state.colh = null; // simula página nova relendo o storage
A.colheitaCycle({}, { BTCUSDT: { '1h': closed } }, { 'BTCUSDT|1h': T0 }, cs.at(-1).close);
ck('reload mesma hora NÃO ressuscita o descartado', !A.activeColheitaCycle());

// 4) próximo fechamento (nova época) com extremo volta a armar
const cs2 = legClimax(2); // clímax em T0+H, confirmação em T0+2H
const closed2 = closedFrom(cs2);
A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs2.slice(0, -1)) } }, { 'BTCUSDT|1h': T0 + H }, cs2.at(-2).close);
A.colheitaCycle({}, { BTCUSDT: { '1h': closed2 } }, { 'BTCUSDT|1h': T0 + 2 * H }, cs2.at(-1).close);
ck('fechamento seguinte (nova época) arma normalmente', !!A.activeColheitaCycle());
console.log(failures ? '\nFALHAS: ' + failures : '\nREARM: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
