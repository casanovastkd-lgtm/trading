// Zonas S/R: detecção por clusters de swing, graus de confluência e gate no app
// (extremo SEM PLENA/FORTE não arma; COM confluência arma enriquecido).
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
function leg(retests) {
  const cs = []; let p = 60000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps = (n, rate, v) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 + rate); push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, v); } };
  const pull = (n, rate) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 - rate); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 14); } };
  if (retests) {
    steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  } else {
    steps(42, 0.0016, 12);
  }
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45);
  cs.forEach((c, i) => { c.time = T0 - (cs.length - 1 - i) * H; });
  return cs;
}

// --- Engine: zonas e graus ---
const csR = leg(true);
const zones = detectSRZones(csR);
ck('detecta zona(s) com >=2 toques', zones.length >= 1 && zones.every(z => z.touches >= 2));
const nearTop = zones.reduce((a, z) => Math.abs(z.mid - 64100) < Math.abs((a ? a.mid : 0) - 64100) ? z : a, null);
ck('zona principal perto do topo retestado (~64.1k)', !!nearTop && Math.abs(nearTop.mid - 64116) < 600);
const ind = extremeIndicators(csR);
const conf = srConfluence(zones, csR.at(-1).close, 'SHORT', ind.atr.at(-1), { lo: csR.at(-1).low, hi: csR.at(-1).high });
ck('clímax confluente PLENA/FORTE', conf.grade === 'PLENA' || conf.grade === 'FORTE');
ck('papel = Resistência p/ SHORT', conf.role === 'Resistência');
const far = srConfluence(zones, csR.at(-1).close * 1.2, 'SHORT', 400, { lo: csR.at(-1).close * 1.19, hi: csR.at(-1).close * 1.21 });
ck('longe da zona = NENHUMA', far.grade === 'NENHUMA');
const tgt = srTargetZone(zones, csR.at(-1).close, 'SHORT');
ck('alvo oposto existe abaixo (suporte)', !!tgt && tgt.mid < csR.at(-1).close);

// --- App: SEM retestes (sem pivôs/zona) o extremo NÃO arma ---
reset();
let cs = leg(false);
A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs) } }, { 'BTCUSDT|1h': T0 }, cs.at(-1).close);
ck('extremo sem zona não arma (gate S/R)', !A.activeColheitaCycle());
ck('bloqueio registrado cita confluência', !!(A.state.colhInfo && A.state.colhInfo.blocked && /confluência S\/R/.test(A.state.colhInfo.blocked)));

// --- App: COM retestes arma enriquecido ---
reset();
cs = leg(true);
{ const oC = cs.at(-1).close; cs.push({ time: T0 + H, open: oC, high: oC * 1.001, low: oC * 0.984, close: oC * 0.985, volume: 30 }); } // confirmação
A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs.slice(0, -1)) } }, { 'BTCUSDT|1h': T0 }, cs.at(-2).close); // estágio 1: clímax confluente
ck('clímax confluente NÃO arma sozinho (candidato)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
A.colheitaCycle({}, { BTCUSDT: { '1h': closedFrom(cs) } }, { 'BTCUSDT|1h': T0 + H }, cs.at(-1).close); // estágio 2: confirmação
const cyc = A.activeColheitaCycle();
ck('extremo confluente arma SHORT', !!cyc && cyc.dir === 'SHORT');
ck('ciclo carrega zona + grau', !!(cyc && cyc.srZone && (cyc.srZone.grade === 'PLENA' || cyc.srZone.grade === 'FORTE')));
ck('stop estrutural além da banda (SHORT acima do top)', !!(cyc && cyc.srStop != null && cyc.srStop > cyc.srZone.top));
ck('alvo pela zona oposta registrado', !!(cyc && cyc.srTarget && cyc.srTarget.mid < cyc.base));
ck('boleta copiável cita zona/stop/alvo', !!(cyc && /Zona de confluência/.test(A.ordersText(cyc)) && /Stop estrutural/.test(A.ordersText(cyc)) && /Alvo pela zona oposta/.test(A.ordersText(cyc))));
ck('extrema exata + confirmação Forte no ciclo', !!(cyc && cyc.topExtreme === cs.at(-2).high && cyc.confirmStrength === 'Forte'));
ck('contexto do movimento registrado', !!(cyc && cyc.contextScore != null && /contexto/.test(A.ordersText(cyc))));
console.log(failures ? '\nFALHAS: ' + failures : '\nS/R: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
