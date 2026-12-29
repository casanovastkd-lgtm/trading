// WYCKOFF: esquemas A–E, eventos causais, entradas C/D, invalidações e causalidade.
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
  b.bar(99000, 96800, 97600, 15);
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
const stA = E.wyckMachine(A.cs, { entryMode: 'CD' }).state;
const evA = stA ? stA.events.map(e => e.type) : [];
ck('ACC: SC→AR→ST na sequência', evA[0] === 'SC' && evA.includes('AR') && evA.includes('ST'));
ck('ACC: Spring e Teste detectados', evA.includes('SPRING') && evA.includes('TEST'));
ck('ACC: SOS e LPS detectados', evA.includes('SOS') && evA.includes('LPS'));
ck('ACC: TESTE cai na janela pós-Spring (<= fixture)', stA && stA.events.find(e => e.type === 'TEST').idx <= A.testIdx && stA.events.find(e => e.type === 'TEST').idx > A.springIdx);
ck('ACC: range tem topo/fundo e causa (altura)', stA && stA.top > 104000 && stA.bot < 98000 && stA.height > 5000);

const mD = E.wyckMachine(A.cs, { entryMode: 'D' });
ck('ACC modo D: 1 LONG no LPS com plano coerente', mD.setups.length === 1 && mD.setups[0].dir === 'LONG' && mD.setups[0].kind === 'LPS' && mD.setups[0].stop < mD.setups[0].entry && mD.setups[0].target > mD.setups[0].entry && mD.setups[0].rr >= 1.5);
ck('ACC modo D: trade lucra na fixture', mD.setups[0] && mD.setups[0].status === 'LUCRO');
const mC = E.wyckMachine(A.cs, { entryMode: 'C' });
ck('ACC modo C: entrada no Teste do Spring (antes do LPS)', mC.setups.length === 1 && mC.setups[0].kind === 'SPRING_TEST' && mC.setups[0].confirmIdx === stA.events.find(e => e.type === 'TEST').idx);
ck('ACC modo C: stop além da mínima do Spring', mC.setups[0] && mC.setups[0].stop < 96800);
const mCD = E.wyckMachine(A.cs, { entryMode: 'CD' });
ck('ACC modo CD: primeiro gatilho vence (1 setup/range)', mCD.setups.length === 1);

const D = distFixture();
const stD = E.wyckMachine(D.cs, { entryMode: 'CD' }).state;
const evD = stD ? stD.events.map(e => e.type) : [];
ck('DIST: BC→AR→ST na sequência', evD[0] === 'BC' && evD.includes('AR') && evD.includes('ST'));
ck('DIST: UTAD e teste detectados', evD.includes('UTAD') && evD.includes('UTEST'));
ck('DIST: SOW e LPSY detectados', evD.includes('SOW') && evD.includes('LPSY'));
const mDS = E.wyckMachine(D.cs, { entryMode: 'D' });
ck('DIST modo D: 1 SHORT no LPSY com plano coerente', mDS.setups.length === 1 && mDS.setups[0].dir === 'SHORT' && mDS.setups[0].kind === 'LPSY' && mDS.setups[0].stop > mDS.setups[0].entry && mDS.setups[0].target < mDS.setups[0].entry && mDS.setups[0].rr >= 1.5);
ck('DIST modo D: trade lucra na fixture', mDS.setups[0] && mDS.setups[0].status === 'LUCRO');
const mDC = E.wyckMachine(D.cs, { entryMode: 'C' });
ck('DIST modo C: entrada no teste do UTAD', mDC.setups.length === 1 && mDC.setups[0].kind === 'UTAD_TEST' && mDC.setups[0].confirmIdx === D.testIdx);

// Causalidade: prefixo não inventa eventos futuros
{
  const pre = E.wyckMachine(A.cs.slice(0, A.lpsIdx), { entryMode: 'CD' });
  const preEv = (pre.state ? pre.state.events : []);
  const fullEv = stA.events;
  ck('causal: eventos do prefixo ⊆ eventos completos (sem futuro)', preEv.every(e => fullEv.some(f => f.type === e.type && f.idx === e.idx)));
  ck('causal: nenhum setup com confirmação além do prefixo', pre.setups.every(s => s.confirmIdx < A.lpsIdx));
}

// Sem range: série lateral pura / tendência pura não inventa setup
{
  const flat = []; let p = 100000;
  for (let i = 0; i < 200; i++) { p *= (1 + (i % 2 ? -0.001 : 0.001)); flat.push({ time: T0 + i * H, open: p, high: p * 1.001, low: p * 0.999, close: p, volume: 10 }); }
  const mF = E.wyckMachine(flat, { entryMode: 'CD' });
  ck('sem clímax: zero ranges/setups (qualidade > quantidade)', mF.setups.length === 0);
}

// Backtest + comparador
{
  const bt = E.wyckBacktest(A.cs, { entryMode: 'D' });
  ck('backtest ACC: métricas coerentes', bt.trades === 1 && bt.metrics.n === 1 && Number.isFinite(bt.metrics.expectancyR));
  const cmp = E.wyckCompare(A.cs.concat(D.cs.map(c => ({ ...c, time: c.time + 400 * H }))), {});
  ck('comparador C/D/CD roda e retorna métricas', ['C', 'D', 'CD'].every(m => cmp[m] && cmp[m].metrics && cmp[m].byKind !== undefined));
  const nar = E.wyckNarrative(stA, A.cs[A.cs.length - 1].close);
  ck('narrativa do Composite Man gerada', /acumulação|Fase/i.test(nar) && nar.length > 80);
}

console.log(failures ? '\nFALHAS: ' + failures : '\nWYCKOFF: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
