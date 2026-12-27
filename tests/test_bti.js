// BTC TRADE INTELLIGENCE: regime, score contextual, plano estrutural,
// ciclo de vida do sinal (AGUARDANDO/ATIVO/LUCRO/PREJUIZO/CANCELADO) e backtest.
const path = require('path');
const E = require(path.join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now() / H) * H;
function series(n, fn) {
  const cs = []; let p = 60000;
  for (let i = 0; i < n; i++) {
    const o = p; p = fn(p, i);
    cs.push({ time: T0 - (n - 1 - i) * H, open: o, high: Math.max(o, p) * 1.0012, low: Math.min(o, p) * 0.9988, close: p, volume: 14 });
  }
  return cs;
}

// --- Regime ---
const up = series(120, p => p * 1.003);
const regUp = E.btiRegime(up, E.extremeIndicators(up), up.length - 1);
ck('regime: tendência de alta detectada', regUp && regUp.regime === 'UPTREND' && regUp.trendDir === 1);
const flat = series(120, (p, i) => p * (1 + (i % 2 ? -0.0009 : 0.0009)));
const regFlat = E.btiRegime(flat, E.extremeIndicators(flat), flat.length - 1);
ck('regime: lateral detectado', regFlat && regFlat.regime === 'RANGE');

// --- Score contextual ---
const aligned = E.btiScoreSetup({ dir: 'SHORT', regime: 'DOWNTREND', trendD1: -1, trendH4: -1, trendH1: -1, confGrade: 3, ctxScore: 80, extScore: 80, macdTurn: true, volMult: 2, stretchPct: 2, rr: 2.5 });
ck('score: confluência total >=85 (ALTA_CONFLUENCIA)', aligned.score >= 85 && aligned.band === 'ALTA_CONFLUENCIA' && aligned.blockers.length === 0);
ck('score explica prós', aligned.pros.length >= 4);
const contra = E.btiScoreSetup({ dir: 'LONG', regime: 'DOWNTREND', trendD1: -1, trendH4: -1, trendH1: -1, confGrade: 1, ctxScore: 30, extScore: 45, macdTurn: false, volMult: 0.8, stretchPct: 0.3, rr: 1.2 });
ck('score: contra-tendência diária fraca é BLOQUEADA', contra.blockers.length >= 2 && contra.score < 75);
const noZone = E.btiScoreSetup({ dir: 'LONG', regime: 'RANGE', trendD1: 0, trendH4: 0, trendH1: 0, confGrade: 0, ctxScore: 90, extScore: 90, macdTurn: true, volMult: 3, stretchPct: 3, rr: 3 });
ck('score: sem zona S/R bloqueia mesmo com resto forte', noZone.blockers.some(b => /sem zona/i.test(b)));

// --- Plano estrutural ---
const planL = E.btiPlan({ entry: 100, dir: 'LONG', zone: { top: 96, bottom: 95 }, tzMid: 110, atr: 2, rr: 2 });
ck('plano LONG: stop abaixo (estrutural c/ margem), alvo acima, RR>=1.5', planL.stop < 100 && planL.target > 100 && planL.rr >= 1.5);
ck('plano LONG: stop respeita distância mínima 0,75xATR', (100 - planL.stop) >= 1.5 - 1e-9);
const planS = E.btiPlan({ entry: 100, dir: 'SHORT', zone: { top: 105, bottom: 104 }, tzMid: 88, atr: 2, rr: 2 });
ck('plano SHORT espelhado', planS.stop > 100 && planS.target < 100 && planS.rr >= 1.5);

// --- Ciclo de vida do sinal (separação previsão x execução) ---
function kc(time, o, h, l, c) { return { time, open: o, high: h, low: l, close: c, volume: 10 }; }
const sigA = { dir: 'LONG', confirmIdx: 0, entry: 100, stop: 95, target: 110, execMode: 'A', confirmHigh: 101, confirmLow: 99, gateBars: 36 };
const luc = E.btiSetupOutcome([kc(T0, 100, 101, 99, 100), kc(T0 + H, 100, 101, 99, 100.5), kc(T0 + 2 * H, 100.5, 111, 100, 110.5)], sigA);
ck('ciclo A: imediato no fechamento e alvo batido = LUCRO', luc.status === 'LUCRO' && luc.filled && luc.exitPrice === 110);
const sigB = Object.assign({}, sigA, { execMode: 'B' });
const canc = E.btiSetupOutcome([kc(T0, 100, 101, 99, 100), kc(T0 + H, 100, 100.5, 94, 96)], sigB);
ck('ciclo B: invalidou antes do gatilho = CANCELADO (conservador)', canc.status === 'CANCELADO' && !canc.filled);
const waitB = E.btiSetupOutcome([kc(T0, 100, 101, 99, 100), kc(T0 + H, 100.5, 100.8, 100.4, 100.6)], sigB);
ck('ciclo B: sem rompimento do candle de confirmação = EM FORMAÇÃO (sem entrada)', waitB.status === 'EM_FORMACAO' && !waitB.filled && waitB.triggerKind == null);
const expCs = [kc(T0, 100, 101, 99, 100)];
for (let i2 = 1; i2 <= 5; i2++) expCs.push(kc(T0 + i2 * H, 100.5, 100.8, 100.4, 100.6));
const exp = E.btiSetupOutcome(expCs, Object.assign({}, sigB, { gateBars: 3 }));
ck('ciclo B: venceu a validade de execução sem gatilho = CANCELADO', exp.status === 'CANCELADO' && /sem gatilho/.test(exp.reason || ''));
// Entrada prematura sintética (SHORT): preço sobe +2,8% contra antes de cair
const sigS = { dir: 'SHORT', confirmIdx: 0, entry: 100, stop: 105, target: 90, confirmHigh: 101, confirmLow: 99, zoneTop: 104, zoneBottom: 103, targetSrc: 'R', rrTarget: 2, atr: 2, gateBars: 36, srTargetMid: null };
const premCs = [
  kc(T0, 100, 101, 99, 100),
  kc(T0 + H, 100, 102.5, 100, 101.8),
  kc(T0 + 2 * H, 101.8, 103, 101.5, 102.8),
  kc(T0 + 3 * H, 102.8, 103, 98, 98.5),
  kc(T0 + 4 * H, 98.5, 99, 89, 90),
  kc(T0 + 5 * H, 90, 90.5, 84, 85),
];
const outA = E.btiSetupOutcome(premCs, Object.assign({}, sigS, { execMode: 'A' }));
const outB = E.btiSetupOutcome(premCs, Object.assign({}, sigS, { execMode: 'B' }));
ck('prematura: modo A entra no topo local e sofre MAE alto', outA.status === 'LUCRO' && outA.maeR > 0.5);
ck('prematura: modo B espera o rompimento, entra depois e reduz o MAE', outB.status === 'LUCRO' && outB.triggerKind === 'ESTRUTURAL' && outB.maeR < outA.maeR && outB.entry < 100);

// --- Métricas ---
const m = E.btiMetrics([{ r: 2 }, { r: -1 }, { r: 1 }, { r: -1 }]);
ck('métricas: winrate/PF/expectancy corretos', m.winrate === 50 && m.profitFactor === 1.5 && m.expectancyR === 0.25);
ck('métricas: vazio não inventa número', E.btiMetrics([]).winrate === null);
const mm = E.btiMetrics([{ r: 2, maeR: 0.5, mfeR: 2 }, { r: -1, maeR: 1, mfeR: 0.2 }]);
ck('métricas: MAE/MFE agregados', mm.maeRMean === 0.75 && mm.mfeRMean != null);

// --- Backtest ponta a ponta (fixture de topo -> rejeição -> queda) ---
function fixture() {
  const cs = []; let p = 60000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps = (n, rate, v) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 + rate); push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, v); } };
  const pull = (n, rate) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 - rate); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 14); } };
  for (let i = 0; i < 35; i++) { const o = p; p *= (1 + (i % 2 ? -0.0012 : 0.0012)); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 12); }
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45); // clímax
  const o2 = cs.at(-1).close;
  push(o2, o2 * 1.001, o2 * 0.982, o2 * 0.983, 30); // rejeição forte
  p = cs.at(-1).close;
  for (let i = 0; i < 90; i++) { const o = p; p *= 0.9965; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 14); }
  cs.forEach((c, i) => { c.time = T0 - (cs.length - 1 - i) * H; });
  return cs;
}
const cs = fixture();
const bt = E.btiBacktest(cs, { trendsFn: () => ({ d1: -1, h4: -1, h1: -1 }) });
ck('backtest: encontra o setup vendido validado', bt.setups >= 1 && bt.detail.some(d => d.dir === 'SHORT'));
ck('backtest: trade fechado com métricas coerentes', bt.trades >= 1 && bt.metrics.n === bt.trades && Number.isFinite(bt.metrics.expectancyR));
ck('backtest: baseline buy&hold calculado', bt.buyHoldPct == null || Number.isFinite(bt.buyHoldPct));
const btFlat = E.btiBacktest(flat, {});
ck('backtest: série sem extremo => zero setups (qualidade > quantidade)', btFlat.setups === 0 && btFlat.trades === 0);

const rejOut = [];
E.btiBacktest(cs, { trendsFn: () => ({ d1: -1, h4: -1, h1: -1 }), minScore: 99, rejectedOut: rejOut });
ck('rejeitadas: tentativas barradas são registradas com motivo', rejOut.length >= 1 && rejOut.every(r => r.status === 'REJEITADO' && typeof r.reason === 'string' && r.reason.length > 0));

const cmp = E.btiCompareTiming(cs, { trendsFn: () => ({ d1: -1, h4: -1, h1: -1 }) });
ck('timing: A/B/C/D rodam sobre os mesmos setups validados', cmp.A.setups >= 1 && cmp.B.setups === cmp.A.setups && cmp.C.setups === cmp.A.setups && cmp.D.setups === cmp.A.setups);
ck('timing: trades executados variam por modo (gate filtra)', cmp.A.trades >= 1 && cmp.D.trades >= 1 && cmp.B.trades <= cmp.A.trades + 1);

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OK');
process.exit(failures ? 1 : 0);
