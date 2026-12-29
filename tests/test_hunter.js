// WYCKOFF HUNTER (motor): ciclo de vida do Spring, modalidade A, plano
// Hunter (TP1/TP2/TP3 + sizing), scan MTF, calibração causal e liquidez.
const path = require('path');
const E = require(path.join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now() / H) * H;

function mk() {
  const cs = []; let p = 100000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const go = (to, n, v) => { const from = p; for (let i = 1; i <= n; i++) { const o = p; p = from + (to - from) * i / n; push(o, Math.max(o, p) * 1.0015, Math.min(o, p) * 0.9985, p, v || 12); } };
  const bar = (h, l, c, v) => { const o = p; p = c; push(o, h, l, c, v); };
  const fin = () => { cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; }); return cs; };
  return { cs, push, go, bar, fin, get p() { return p; } };
}

// Acumulação completa: queda → SC → AR → ST → base (B) → Spring → Teste → SOS → LPS → markup
function accFixture() {
  const b = mk();
  b.go(115000, 10, 12);          // topo prévio
  b.go(100800, 48, 12);          // pernada de baixa longa
  // SC: spread largo, volume de pânico, fecha bem acima da mínima
  b.bar(101000, 97000, 99500, 80);
  const scIdx = b.cs.length - 1;
  b.go(104500, 8, 20);           // AR (rally automático)
  b.go(103000, 7, 14);           // deriva dentro da janela AR
  // ST: volta ao fundo com volume bem menor
  b.bar(98800, 97300, 98200, 15);
  // Fase B: oscilações no range com volume secando nos testes
  for (let k = 0; k < 3; k++) { b.go(104200, 8, 11); b.go(97800, 8, 11 - k); }
  b.go(103500, 6, 10);
  // Spring tipo 2: fura o fundo pouco (<=1 ATR), fecha de volta no mesmo candle
  b.bar(99000, 96800, 97600, 12);
  const springIdx = b.cs.length - 1;
  b.go(99500, 2, 11);
  // Teste: retorna à zona com volume menor e mínima mais alta
  b.bar(98200, 97050, 97800, 9);
  const testIdx = b.cs.length - 1;
  // SOS: fecha acima do topo com volume e spread
  b.go(104800, 6, 22);
  b.bar(107200, 104600, 106000, 34);
  const sosIdx = b.cs.length - 1;
  // LPS: pullback que segura acima do creek, volume baixo
  b.go(104400, 5, 30);
  b.bar(105100, 104200, 105050, 11);
  const lpsIdx = b.cs.length - 1;
  b.go(112500, 22, 20);          // markup até o alvo medido
  return { cs: b.fin(), scIdx, springIdx, testIdx, sosIdx, lpsIdx };
}

// Distribuição completa: alta → BC → AR → ST → base (B) → UTAD → Teste → SOW → LPSY → markdown
function distFixture() {
  const b = mk();
  b.go(85000, 10, 12);
  b.go(99800, 48, 12);           // pernada de alta longa
  b.bar(103000, 99200, 100800, 80); // BC
  const bcIdx = b.cs.length - 1;
  b.go(96000, 8, 20);            // AR (reação automática)
  b.go(97500, 7, 14);
  b.bar(102600, 100500, 102200, 15); // ST no topo, volume menor
  for (let k = 0; k < 3; k++) { b.go(96600, 8, 11 - k); b.go(102400, 8, 11); }
  b.go(97500, 6, 10);
  // UTAD tipo 2: fura o topo pouco, fecha de volta no mesmo candle
  b.bar(103250, 101800, 102300, 15);
  const utadIdx = b.cs.length - 1;
  b.go(101200, 2, 18);
  // Teste do UTAD: rally fraco que falha na zona, volume menor
  b.bar(103100, 101900, 102350, 9);
  const testIdx = b.cs.length - 1;
  // SOW: fecha abaixo do gelo com volume e spread
  b.go(96500, 5, 20);
  b.bar(96800, 94800, 95500, 30);
  const sowIdx = b.cs.length - 1;
  // LPSY: rally fraco (spread estreito) que falha e vira
  b.go(98400, 6, 11);
  b.bar(98500, 97200, 96800, 10);
  b.bar(97000, 96000, 96400, 12);
  const lpsyIdx = b.cs.length - 1;
  b.go(88000, 22, 18);           // markdown
  return { cs: b.fin(), bcIdx, utadIdx, testIdx, sowIdx, lpsyIdx };
}


const A = accFixture();
const D = distFixture();

// --- Ciclo de vida do Spring (registros) ---
{
  const mA = E.wyckMachine(A.cs, { entryMode: 'A' });
  const sA = mA.setups.find(s => s.kind === 'SPRING_A');
  ck('modo A: SPRING_A emitido no fechamento de retorno', !!sA && sA.confirmIdx === mA.springs[0].confirmIdx);
  ck('spring: registro com features (penAtr/volRel/tipo)', mA.springs.length >= 1 && mA.springs[0].penAtr > 0 && mA.springs[0].volRel > 0 && [1,2,3].includes(mA.springs[0].type));
  const life = E.wyckSpringLife(mA.springs[0]);
  ck('spring ACC: vida CONFIRMADO · COM FORÇA (teste+SOS)', life === 'CONFIRMADO · COM FORÇA');
  const mD = E.wyckMachine(D.cs, { entryMode: 'CD' });
  ck('spring DIST: UTAD confirmado na distribuição', mD.springs.length >= 1 && E.wyckSpringLife(mD.springs[0]).indexOf('CONFIRMADO') === 0);
  const q = E.wyckSpringQuality(mA.springs[0]);
  ck('qualidade do spring em 0-100', q != null && q >= 0 && q <= 100);
}
// Spring invalidado por undercut (fixture sob medida)
{
  const b = mk();
  b.go(115000, 10, 12); b.go(100800, 48, 12);
  b.bar(101000, 97000, 99500, 80);
  b.go(104500, 8, 20); b.go(103000, 7, 14);
  b.bar(98800, 97300, 98200, 15);
  for (let k = 0; k < 3; k++) { b.go(104200, 8, 11); b.go(97800, 8, 11 - k); }
  b.go(103500, 6, 10);
  b.bar(99000, 96800, 97600, 12);      // spring tipo 1
  b.bar(97500, 95500, 96000, 12);      // undercut: fecha abaixo da extrema
  b.go(102000, 10, 12);
  const m = E.wyckMachine(b.fin(), { entryMode: 'CD' });
  ck('spring invalidado registra failedIdx + motivo', m.springs.length >= 1 && m.springs[0].failedIdx != null && /undercut/.test(m.springs[0].failReason || ''));
  ck('vida INVALIDADO', E.wyckSpringLife(m.springs[0]) === 'INVALIDADO');
}
// --- Plano Hunter ---
{
  const plan = E.wyckHunterPlan(A.cs, { balance: 10000, riskPct: 1, leverage: 5 });
  ck('plano ACC: status VALIDADA (B e C)', plan.status === 'OPORTUNIDADE VALIDADA' && plan.modalities.B.status === 'VALIDADA' && plan.modalities.C.status === 'VALIDADA');
  ck('plano ACC: modalidade A expirada após o teste', plan.modalities.A.status === 'EXPIRADA');
  const lv = plan.modalities.B.levels;
  ck('plano ACC: TP1<TP2<TP3 e RRs crescentes', lv && lv.tp1 < lv.tp2 && lv.tp2 < lv.tp3 && lv.rr1 < lv.rr2 && lv.rr2 <= lv.rr3);
  ck('plano ACC: justificativa com fatos observados', plan.justification.some(j => /Spring/.test(j)) && plan.justification.length >= 3);
  ck('plano ACC: invalidação textual presente', /Fechamento abaixo/.test(plan.invalidation));
  ck('sizing: risco US$100 em conta de 10k a 1%', plan.sizing && plan.sizing.riskUsd === 100 && plan.sizing.qty > 0);
  const planD = E.wyckHunterPlan(D.cs, {});
  ck('plano DIST: VALIDADA SHORT com TPs decrescentes', planD.status === 'OPORTUNIDADE VALIDADA' && planD.dir === 'SHORT' && planD.modalities.B.levels.tp1 > planD.modalities.B.levels.tp2);
  const flat = []; let p = 100000;
  for (let i = 0; i < 200; i++) { p *= (1 + (i % 2 ? -0.001 : 0.001)); flat.push({ time: T0 + i * H, open: p, high: p * 1.001, low: p * 0.999, close: p, volume: 10 }); }
  const planF = E.wyckHunterPlan(flat, {});
  ck('sem estrutura: SEM SETUP OPERACIONAL (não força operação)', planF.status === 'SEM SETUP OPERACIONAL');
}
// Sizing: alerta de stop distante
{
  const sz = E.wyckSizePosition(1000, 1, 100000, 96000, 5);
  ck('sizing alerta stop distante >2,5%', sz.stopDistPct === 4 && sz.warnings.some(w => /STOP DISTANTE/.test(w)));
}
// --- Scan MTF ---
{
  const trunc = A.cs.slice(0, A.testIdx + 3); // 1h/4h/1d em Fase C pós-teste
  const series = { '5m': A.cs, '15m': A.cs, '1h': trunc, '4h': trunc, '1d': trunc };
  const scan = E.wyckMtfScan(series, {});
  ck('scan: linhas por TF', scan.rows.length === 5 && scan.rows.every(r => r.tf));
  ck('scan: predominante ACUMULAÇÃO', scan.predominant === 'ACUMULAÇÃO');
  ck('scan: Spring inferior dentro de acumulação maior (alinhamento)', scan.alignedSpring === true && scan.higherAcc === true);
  ck('scan: bestSpring CONFIRMADO', !!scan.bestSpring && scan.bestSpring.life.indexOf('CONFIRMADO') === 0);
  const sumParts = Object.values(scan.score.parts).reduce((s2, v) => s2 + v, 0);
  ck('scan: score = soma das partes (teto 100), sem probabilidade', scan.score.total === Math.min(100, sumParts) && scan.score.total >= 0);
  ck('scan: conflito falso quando tudo alinha em ACC', scan.conflict === false);
}
// --- Calibração causal ---
{
  const cal = E.wyckSpringCalibration(A.cs, {});
  ck('calibração: n>=1 spring testado fechado juntado', cal.n >= 1 && cal.overallTrain && cal.overallTest);
  const key = E.wyckSpringBucketKey(E.wyckMachine(A.cs, { entryMode: 'C' }).springs[0]);
  ck('calibração: bucket nomeável por tipo/penetração/volume', /Tipo [123]/.test(key));
}
// --- Liquidez observável (funções puras) ---
{
  const cs = [];
  for (let i = 0; i < 20; i++) cs.push({ time: T0 + i * H, open: 100, high: 101, low: 99, close: 100, volume: 100, takerBuy: 65 });
  const cvd = E.wyckTakerCvd(cs, 20);
  ck('CVD taker: delta = 2*buy-vol por barra', cvd && cvd.delta === 600 && cvd.buyShare === 65);
  ck('CVD sem takerBuy: null honesto', E.wyckTakerCvd(cs.map(c => ({ ...c, takerBuy: undefined })), 20) === null);
  const oi = []; for (let i = 0; i < 200; i++) oi.push({ timestamp: T0 + i * H, sumOpenInterest: String(1000 + i * 2) });
  const oiC = E.wyckOiContext(oi);
  ck('OI: variação 24h/7d calculada', oiC && oiC.change24hPct > 0 && oiC.change7dPct > 0);
  const fu = E.wyckFundingContext([0.0001, 0.0002, 0.0003, 0.0012, 0.0015].map(r => ({ fundingRate: r })));
  ck('funding: streak e percentil do último', fu && fu.streak === 5 && fu.pctRank === 80 && fu.last === 0.15);
  const ls = E.wyckLsContext([{ longAccount: '0.62', shortAccount: '0.38', timestamp: T0 }]);
  ck('L/S: razão calculada', ls && ls.ratio === 1.63 && ls.longPct === 62);
}
// --- Comparador com modalidade A ---
{
  const cmp = E.wyckCompare(A.cs, {});
  ck('comparador inclui A/C/D/CD com métricas', ['A', 'C', 'D', 'CD'].every(m2 => cmp[m2] && cmp[m2].metrics));
  ck('modalidade A opera na fixture (antecipada isolada)', cmp.A.trades >= 1);
}
console.log(failures ? '\nFALHAS: ' + failures : '\nHUNTER (motor): TODOS PASSARAM');
process.exit(failures ? 1 : 0);
