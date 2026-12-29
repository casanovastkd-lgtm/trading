// SPRING OPS (v28): springs avulsos (pivo causal), subtipos, contexto
// REACC/REDIST, fusao range+avulso ordenada e scan com lastOp por TF.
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


// Fixture de spring AVULSO (shakeout de pivô fora de range), LONG e SHORT.
function looseLongFixture(shakeLow) {
  const b = mk();
  b.go(112000, 10, 12);
  b.go(100000, 48, 12);
  b.go(98500, 8, 12);
  b.bar(99000, 98200, 99000, 12);          // pivô: fundo de swing
  b.go(100500, 3, 12);                      // confirma o pivô (L=3)
  b.bar(100800, shakeLow, 99900, 30);       // varredura: fura e fecha de volta
  // (fecha do candle de varredura = 99900 fixo p/ o desenho acima)
  b.go(114000, 25, 18);                     // deslocamento comprador
  return b.fin();
}
function looseShortFixture(shakeHigh) {
  const b = mk();
  b.go(88000, 10, 12);
  b.go(100000, 48, 12);
  b.go(101500, 8, 12);
  b.bar(101800, 100200, 101000, 12);        // pivô: topo de swing (high 101800)
  b.go(99500, 3, 12);
  b.bar(shakeHigh, 100100, 100600, 30);     // UTAD avulso: fura e fecha de volta
  b.go(86000, 25, 18);
  return b.fin();
}
{
  const opsL = E.wyckLooseSprings(looseLongFixture(97800), {});
  const avL = opsL.find(x => x.dir === 'LONG');
  ck('avulso LONG: spring de pivô detectado', !!avL && avL.structure === 'AVULSO');
  ck('avulso LONG: identifica, lucra no deslocamento', !!avL && avL.status === 'LUCRO');
  ck('avulso LONG: TPs ordenados + stop alem da extrema', !!avL && avL.tp1 < avL.tp2 && avL.tp2 < avL.tp3 && avL.stop < avL.extreme);
  const opsW = E.wyckLooseSprings(looseLongFixture(98050), {});
  const avW = opsW.find(x => x.dir === 'LONG');
  ck('avulso: penetracao rasa vira subtipo WICK', !!avW && avW.subtype === 'WICK');
  const opsS = E.wyckLooseSprings(looseShortFixture(102200), {});
  const avS = opsS.find(x => x.dir === 'SHORT');
  ck('avulso SHORT: UTAD de pivô detectado', !!avS && avS.springKind === 'UTAD' && avS.stop > avS.extreme);
  ck('subtipos por profundidade', E.wyckSpringSubtype(0.2, 3) === 'WICK' && E.wyckSpringSubtype(0.5, 1) === 'CLÁSSICO' && E.wyckSpringSubtype(0.9, 1) === 'SHAKEOUT');
}
// Fusao range + avulso via wyckSpringOps
{
  const A = accFixture();
  const out = E.wyckSpringOps(A.cs, {});
  ck('ops: spring de range presente (modalidade B)', out.ops.some(x => x.kind === 'SPRING_TEST' && x.structure === 'RANGE'));
  ck('ops: ordenadas por tempo', out.ops.every((x, i) => i === 0 || out.ops[i - 1].time <= x.time));
  ck('ops: estado do range exposto p/ o grafico', !!out.state && !!out.state.side);
  ck('ops: primeiro range tem contexto BASE', out.springs.length >= 1 && out.springs[0].context === 'BASE');
  const trunc = A.cs.slice(0, A.testIdx + 3);
  const outT = E.wyckSpringOps(trunc, {});
  const act = outT.ops.filter(x => x.status === 'ATIVO');
  ck('ops: truncado no teste -> operacao ATIVA (tempo real)', act.length >= 1 && act[0].modality === 'B');
}
// Scan com ops por TF
{
  const A = accFixture();
  const scan = E.wyckMtfScan({ '1h': A.cs, '1d': A.cs }, { withOps: true });
  ck('scan withOps: lastOp por TF', scan.rows.length === 2 && scan.rows.every(r => r.lastOp && r.lastOp.springKind));
  const scan0 = E.wyckMtfScan({ '1h': A.cs }, {});
  ck('scan sem withOps: lastOp null (retrocompat)', scan0.rows[0].lastOp === null);
}
// REACC: segundo range de acumulacao acima do topo do primeiro
function reaccFixture() {
  const b = mk();
  b.go(115000, 10, 12); b.go(100800, 48, 12);
  b.bar(101000, 97000, 99500, 80);
  b.go(104500, 8, 20); b.go(103000, 7, 14);
  b.bar(98800, 97300, 98200, 15);
  for (let k = 0; k < 3; k++) { b.go(104200, 8, 11); b.go(97800, 8, 11 - k); }
  b.go(103500, 6, 10);
  b.bar(99000, 96800, 97600, 12);
  b.go(99500, 2, 11);
  b.bar(98200, 97050, 97800, 9);
  b.go(104800, 6, 22);
  b.bar(107200, 104600, 106000, 34);
  b.go(104400, 5, 30);
  b.bar(105100, 104200, 105050, 11);
  b.go(115000, 20, 20);                       // markup forte
  b.go(104000, 14, 20);                       // pullback p/ novo SC (acima do topo anterior ~104656)
  b.bar(107500, 103500, 106000, 90);          // SC2: spread largo, volume de panico, fecha bem acima
  b.go(110000, 8, 20);                        // AR2
  b.go(108500, 7, 14);
  b.bar(105600, 103800, 105000, 15);          // ST2
  for (let k = 0; k < 2; k++) { b.go(109800, 7, 11); b.go(104600, 7, 10); }
  b.go(109000, 5, 10);
  b.bar(106000, 103200, 104800, 12);          // Spring2
  b.go(105500, 2, 11);
  b.bar(105000, 103700, 104600, 9);           // Teste2
  b.go(118000, 16, 20);
  return b.fin();
}
{
  const R = reaccFixture();
  const m = E.wyckMachine(R, { entryMode: 'CD' });
  const reaccSprings = m.springs.filter(s => s.context === 'REACC');
  ck('REACC: segundo range classificado como re-acumulacao', reaccSprings.length >= 1);
  ck('REACC: spring do segundo range registrado e testado', reaccSprings.length >= 1 && reaccSprings[0].testedIdx != null);
  const ops = E.wyckSpringOps(R, {});
  ck('REACC: operacao rotulada REACC no feed', ops.ops.some(x => x.structure === 'REACC'));
}
// Disciplina de carteira (v32): UMA operação por vez por TF — sinais
// sobrepostos viram NAO_ASSUMIDA, posição morta expira por tempo.
function overlapFixture(extraFlat) {
  const b = mk();
  b.go(115000, 10, 12);
  b.go(96000, 48, 12);
  b.go(101400, 24, 12);
  b.bar(101600, 100600, 101200, 12);
  b.go(102800, 10, 12);
  b.go(101200, 10, 12);
  b.bar(101400, 100350, 100900, 14);
  b.go(101100, 6, 11);
  b.go(100700, 6, 11);
  b.bar(101200, 100450, 100900, 12);
  b.go(101900, 8, 12);
  b.go(101000, 8, 12);
  b.bar(101100, 100200, 100750, 14);
  b.go(101050, 6, 11);
  b.go(100650, 6, 11);
  b.bar(101100, 100300, 100850, 12);
  b.go(101700, 8, 12);
  b.go(100950, 8, 12);
  b.bar(101000, 100150, 100700, 14);
  b.go(101000, 12, 11);
  if (extraFlat) b.go(101000, extraFlat, 11);
  return b.fin();
}
{
  const out = E.wyckSpringOps(overlapFixture(0), {});
  const act = out.ops.filter(x => x.status === 'ATIVO');
  ck('v32: no máximo 1 operação ATIVA por TF mesmo com sinais sobrepostos', act.length <= 1);
  ck('v32: sinal sobreposto vira NAO_ASSUMIDA (jornal, fora do W/L)', out.ops.some(x => x.status === 'NAO_ASSUMIDA'));
  ck('v32: NAO_ASSUMIDA preserva o status que teria (rawStatus)', out.ops.filter(x => x.status === 'NAO_ASSUMIDA').every(x => typeof x.rawStatus === 'string' && x.rawStatus !== 'NAO_ASSUMIDA'));
  ck('v32: activeOp é a única ATIVA (ou null)', out.activeOp ? (out.activeOp.status === 'ATIVO' && act.length === 1 && act[0] === out.activeOp) : act.length === 0);
  ck('v32: dedup entre motores — mesma direção nunca confirma a <=3 barras', out.ops.every((x, i) => out.ops.every((y, j) => i === j || x.dir !== y.dir || Math.abs((x.confirmIdx != null ? x.confirmIdx : x.entryIdx) - (y.confirmIdx != null ? y.confirmIdx : y.entryIdx)) > 3)));
  ck('v32: direções conflitantes nunca ficam ATIVAS juntas', !(act.some(x => x.dir === 'LONG') && act.some(x => x.dir === 'SHORT')));
  const outX = E.wyckSpringOps(overlapFixture(90), {});
  ck('v32: op sem stop/TP3 expira por tempo (EXPIRADA com R na saída)', outX.ops.some(x => x.status === 'EXPIRADA' && typeof x.r === 'number'));
  ck('v32: após expirar, o livro segue com <=1 ATIVA', outX.ops.filter(x => x.status === 'ATIVO').length <= 1);
  const scanX = E.wyckMtfScan({ '1h': overlapFixture(0) }, { withOps: true });
  ck('v32: scan opsActive <= 1 por TF', scanX.rows[0].opsActive <= 1);
  ck('v32: scan lastOp nunca é NAO_ASSUMIDA', !scanX.rows[0].lastOp || scanX.rows[0].lastOp.status !== 'NAO_ASSUMIDA');
}
// Portão de risco (V6.2 maxStop): candle de teste fechando muito acima da
// extrema -> risco >3xATR -> operação recusada (NAO_ASSUMIDA com motivo).
function riskFixture() {
  const b = mk();
  b.go(115000, 10, 12);
  b.go(100800, 48, 12);
  b.bar(101000, 97000, 99500, 80);
  b.go(104500, 8, 20);
  b.go(103000, 7, 14);
  b.bar(98800, 97300, 98200, 15);
  for (let k = 0; k < 3; k++) { b.go(104200, 8, 11); b.go(97800, 8, 11 - k); }
  b.go(103500, 6, 10);
  b.bar(99000, 96800, 97600, 15);       // Spring tipo 2 (como accFixture)
  b.bar(104500, 97200, 104200, 9);      // Teste imediato fechando muito alto
  b.go(104800, 6, 22);
  b.bar(107200, 104600, 106000, 34);
  b.go(104400, 5, 30);
  b.bar(105100, 104200, 105050, 11);
  b.go(112500, 22, 20);
  return b.fin();
}
{
  const out = E.wyckSpringOps(riskFixture(), {});
  const rej = out.ops.find(x => x.riskAtr > 3);
  ck('v33: op com risco >3xATR recusada pelo portão (NAO_ASSUMIDA)', !!rej && rej.status === 'NAO_ASSUMIDA' && rej.riskBlocked === true);
  ck('v33: recusa de risco registrada com motivo e rawStatus', !!rej && typeof rej.blockReason === 'string' && rej.blockReason.indexOf('risco') === 0 && typeof rej.rawStatus === 'string');
  ck('v33: operação ativa (se houver) nunca é a de risco recusado', !out.activeOp || out.activeOp.riskAtr <= 3);
}
console.log(failures ? '\nFALHAS: ' + failures : '\nSPRING OPS (motor): TODOS PASSARAM');
process.exit(failures ? 1 : 0);
