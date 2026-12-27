// Operações indicadas no gráfico (caixas estilo foto): simulateChartCycles deve
// armar no fechamento de confirmação (dois estágios), fechar o ciclo e devolver
// os campos que o overlay usa (base/baseTime/sl/alvo/saída/PnL).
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

// Aquecimento lateral + pernada de alta c/ retestes -> clímax -> rejeição -> queda
function fixture() {
  const cs = []; let p = 60000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps = (n, rate, v) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 + rate); push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, v); } };
  const pull = (n, rate) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 - rate); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 14); } };
  // 35 de aquecimento lateral (simulate começa no índice 80)
  for (let i = 0; i < 35; i++) { const o = p; p *= (1 + (i % 2 ? -0.0012 : 0.0012)); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 12); }
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45); // clímax (estagia a candidata)
  let o2 = cs.at(-1).close;
  push(o2, o2 * 1.001, o2 * 0.982, o2 * 0.983, 30); // rejeição forte = confirmação (base)
  const rejIdx = cs.length - 1;
  p = cs.at(-1).close;
  for (let i = 0; i < 90; i++) { const o = p; p *= 0.9965; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 14); } // queda p/ fechar o ciclo
  cs.forEach((c, i) => { c.time = T0 - (cs.length - 1 - i) * H; });
  return { cs, rejTime: cs[rejIdx].time };
}

const { cs, rejTime } = fixture();
const ops = A.simulateChartCycles(cs, { margin: 200, banca: 1000 });
ck('simula sem erro e devolve vetor', Array.isArray(ops));
const shorts = ops.filter(o => o.dir === 'SHORT');
ck('arma a VENDA na confirmação (baseTime = candle de rejeição)', shorts.length >= 1 && shorts[0].baseTime === rejTime);
const op = shorts[0] || {};
ck('SHORT: disjuntor acima da base', op.sl != null && op.base != null && op.sl > op.base);
ck('alvo na zona oposta abaixo da base (ou fallback calculável)', op.srTargetMid == null || op.srTargetMid < op.base);
ck('ciclo fecha depois da entrada', op.exitTime != null && op.baseTime != null && op.exitTime > op.baseTime);
ck('desfecho válido (não ABERTO/SEM-FILL)', ['COLHEITA', 'TRAILING', 'DISJUNTOR', 'TEMPO'].includes(op.outcome));
ck('houve fill e PnL numérico', op.fills >= 1 && Number.isFinite(op.pnl));
ck('margem registrada p/ o % do overlay', op.margin === 200);

// Série lateral sem extremos: nenhuma operação
const flat = [];
let pf = 60000;
for (let i = 0; i < 200; i++) { const o = pf; pf *= (1 + (i % 2 ? -0.0008 : 0.0008)); flat.push({ time: T0 - (199 - i) * H, open: o, high: Math.max(o, pf) * 1.0008, low: Math.min(o, pf) * 0.9992, close: pf, volume: 10 }); }
ck('sem extremo não inventa operação', A.simulateChartCycles(flat, { margin: 200, banca: 1000 }).length === 0);

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OK');
process.exit(failures ? 1 : 0);
