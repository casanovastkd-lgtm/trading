// WYCKOFF HUNTER PRO V5.1 (motor): divergências RSI causais (pivôs
// confirmados), canal adaptativo por regressão (limites de barras anteriores),
// springs de canal com dedup e riskAtr/riskBlocked em todas as ops.
const E = require(require('path').join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };

const H = 3600000, T0 = Math.floor(Date.now() / H) * H;
function mk() {
  const cs = []; let p = 100000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const go = (to, n, v) => { const from = p; for (let i = 1; i <= n; i++) { const o = p; p = from + (to - from) * i / n; push(o, Math.max(o, p) * 1.0015, Math.min(o, p) * 0.9985, p, v || 12); } };
  const bar = (h, l, c, v) => { const o = p; p = c; push(o, h, l, c, v); };
  const done = () => { cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; }); return cs; };
  return { cs, go, bar, done };
}
// Fixture de divergência: lead-in, queda forte (RSI baixo), repique, queda
// suave até mínima menor (RSI maior no pivô) -> REGULAR_ALTA em pivô 47.
function divFixture() {
  const b = mk();
  b.go(100100, 5, 12); b.go(99900, 5, 12); b.go(100200, 10, 12); b.go(99800, 10, 12);
  b.go(96000, 12, 20);
  b.go(98200, 6, 12);
  b.go(95750, 10, 10);
  b.go(101500, 12, 16);
  return b.done();
}
// Fixture de acumulação (idêntica a test_wyckoff.js via test_springops_app.js)
function accFixture() {
  const cs = []; let p = 100000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const go = (to, n, v) => { const from = p; for (let i = 1; i <= n; i++) { const o = p; p = from + (to - from) * i / n; push(o, Math.max(o, p) * 1.0015, Math.min(o, p) * 0.9985, p, v || 12); } };
  const bar = (h, l, c, v) => { const o = p; p = c; push(o, h, l, c, v); };
  go(115000, 10, 12); go(100800, 48, 12);
  bar(101000, 97000, 99500, 80);
  go(104500, 8, 20); go(103000, 7, 14);
  bar(98800, 97300, 98200, 15);
  for (let k = 0; k < 3; k++) { go(104200, 8, 11); go(97800, 8, 11 - k); }
  go(103500, 6, 10);
  bar(99000, 96800, 97600, 12);
  go(99500, 2, 11);
  bar(98200, 97050, 97800, 9);
  go(104800, 6, 22);
  bar(107200, 104600, 106000, 34);
  go(104400, 5, 30);
  bar(105100, 104200, 105050, 11);
  go(112500, 22, 20);
  cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; });
  return cs;
}
// Fixture de canal (V5.1 original): 100 barras laterais de amplitude 700
// (estrutura válida: largura >2×ATR), varredura na barra 100, teste na 101
// (volume baixo) e confirmação na 102 (fecha acima da máxima do teste).
function channelFixture() {
  const b = mk();
  for (let k = 0; k < 10; k++) { b.go(100700, 5, 12); b.go(99300, 5, 12); }
  const sweepIdx = b.cs.length;
  b.bar(100150, 99000, 99900, 15);
  b.bar(100250, 99500, 100100, 8);
  b.bar(100600, 100050, 100500, 14);
  b.go(103500, 10, 16);
  return { cs: b.done(), sweepIdx };
}

// --- RSI causal ---
{
  const cs = divFixture();
  const full = E.wyckRsi(cs, 14);
  const pre = E.wyckRsi(cs.slice(0, 31), 14);
  ck('RSI causal: prefixo não muda valores passados', Math.abs(full[30] - pre[30]) < 1e-9);
  ck('RSI: null antes do período, valor depois', full[13] === null && full[14] != null && full[30] > 0 && full[30] < 100);
  const ind = E.wyckIndicators(cs);
  ck('wyckIndicators expõe rsi14 com o mesmo comprimento', ind.rsi && ind.rsi.length === cs.length && Math.abs(ind.rsi[30] - full[30]) < 1e-9);
}
// --- Divergências ---
{
  const cs = divFixture();
  const divs = E.wyckRsiDivergences(cs);
  const d = divs.find(x => x.kind === 'REGULAR_ALTA');
  ck('divergência regular de alta detectada (mínima menor + RSI maior)', !!d && d.dir === 'LONG' && d.pivotIdx === 57);
  ck('divergência só é conhecida em pivô+4 (causal)', !!d && d.knownAtIdx === 61);
  const before = E.wyckRsiDivergences(cs.slice(0, 61));
  const at = E.wyckRsiDivergences(cs.slice(0, 62));
  ck('causal: ausente antes da confirmação, presente nela', !before.some(x => x.pivotIdx === 57) && at.some(x => x.pivotIdx === 57));
  ck('divergências ordenadas por knownAtIdx', divs.every((x, i) => i === 0 || x.knownAtIdx >= divs[i - 1].knownAtIdx));
}
// --- Qualidade: bônus de divergência ---
{
  const base = { penAtr: 0.9, volRel: 2.0, type: 2, closeBackBars: 2, testedIdx: null, strengthIdx: null };
  const q0 = E.wyckSpringQuality(base);
  ck('qualidade base sem divergência', q0 === 42);
  ck('qualidade +10 com divergência regular', E.wyckSpringQuality(Object.assign({}, base, { rsiDiv: 'REGULAR_ALTA' })) === q0 + 10);
  ck('qualidade +5 com divergência oculta', E.wyckSpringQuality(Object.assign({}, base, { rsiDiv: 'OCULTA_BAIXA' })) === q0 + 5);
}
// --- Máquina anota rsiDiv nos springs ---
{
  const m = E.wyckMachine(accFixture());
  ck('springs da máquina carregam o campo rsiDiv (causal)', m.springs.length >= 1 && m.springs.every(r => 'rsiDiv' in r));
}
// --- Canal adaptativo ---
{
  const { cs, sweepIdx } = channelFixture();
  const ind = E.wyckIndicators(cs);
  const ch = E.wyckAdaptiveChannel(cs, sweepIdx, 48, ind.atr);
  ck('canal existe e ordena lower < upper', !!ch && ch.lower < ch.upper);
  ck('canal válido: largura 2-14×ATR e >=2 contatos/limite', ch.valid === true && ch.widthAtr >= 2 && ch.widthAtr <= 14 && ch.contactsLo >= 2 && ch.contactsHi >= 2);
  ck('canal: classe geométrica HORIZONTAL no lateral', ch.classe === 'HORIZONTAL');
  const pre = cs.slice(0, sweepIdx + 1);
  const chPre = E.wyckAdaptiveChannel(pre, sweepIdx, 48, E.wyckIndicators(pre).atr);
  ck('canal causal: prefixo idêntico (janela só de barras anteriores)', chPre && chPre.upper === ch.upper && chPre.lower === ch.lower);
  ck('canal: idx < 48 retorna null', E.wyckAdaptiveChannel(cs, 47, 48, ind.atr) === null);
  // estrutura inválida: amplitude 350 -> largura bruta < 2×ATR
  const bInv = mk();
  for (let k = 0; k < 10; k++) { bInv.go(100350, 5, 12); bInv.go(99650, 5, 12); }
  const csInv = bInv.done();
  const chInv = E.wyckAdaptiveChannel(csInv, 100, 48, E.wyckIndicators(csInv).atr);
  ck('canal inválido: largura < 2×ATR reprova a estrutura', chInv.valid === false && chInv.widthAtr < 2);
  // --- Springs de canal (fluxo V5.1: evento -> teste -> confirmação) ---
  const ops = E.wyckChannelSprings(cs);
  ck('canal: exatamente 1 spring no fluxo completo', ops.length === 1);
  const op = ops[0] || {};
  ck('canal: SPRING_CANAL com eventIdx/testIdx/confirmIdx em sequência', op.kind === 'SPRING_CANAL' && op.dir === 'LONG' && op.eventIdx === sweepIdx && op.testIdx === sweepIdx + 1 && op.confirmIdx === sweepIdx + 2);
  ck('canal: entrada fecha além da máxima do candle de teste', op.entry > cs[op.testIdx].high);
  ck('canal: extrema = mínima da varredura, limite acima dela', op.extreme === 99000 && op.canalLimite > op.extreme);
  ck('canal: stop além da extrema, TP1<TP2<TP3', op.stop < op.extreme && op.entry > op.stop && op.tp1 > op.entry && op.tp1 < op.tp2 && op.tp2 < op.tp3);
  ck('canal: RSI na entrada e qualidade anotados', typeof op.rsiAt === 'number' && typeof op.quality === 'number' && op.quality >= 0 && op.quality <= 100);
  ck('canal: riskAtr anotado e abaixo do teto de 3×ATR', typeof op.riskAtr === 'number' && op.riskAtr < 3 && op.riskBlocked === false);
  ck('canal V6.2: chaseAtr anotado (perseguição pós-gatilho)', typeof op.chaseAtr === 'number');
  ck('canal: sem ops no trecho lateral puro (ruído filtrado)', E.wyckChannelSprings(cs.slice(0, sweepIdx)).length === 0);
  // --- SpringOps: dedup do evento (canal x avulso/range) ---
  const all = E.wyckSpringOps(cs);
  const atEvent = all.ops.filter(o => o.confirmIdx === sweepIdx || o.eventIdx === sweepIdx);
  ck('SpringOps: evento aparece uma única vez (dedup canal x avulso)', atEvent.length === 1);
  ck('SpringOps: todas as ops com riskAtr/rsiAt/quality anotados', all.ops.every(o => typeof o.riskAtr === 'number' && typeof o.riskBlocked === 'boolean' && 'rsiAt' in o && 'quality' in o));
  ck('SpringOps: ops ordenadas no tempo', all.ops.every((o, i) => i === 0 || o.time >= all.ops[i - 1].time));
  ck('SpringOps v32: no máximo 1 ATIVA (disciplina de uma operação por vez)', all.ops.filter(o => o.status === 'ATIVO').length <= 1 && (all.activeOp ? all.activeOp.status === 'ATIVO' : all.ops.every(o => o.status !== 'ATIVO')));
}

// --- V6.2: tetos de divergência, ajustes de qualidade, chase, provisórios ---
{
  const cs = divFixture();
  ck('V6.2: teto maxBars filtra divergência de pivôs distantes', E.wyckRsiDivergences(cs, { maxBars: 5 }).filter(x => x.kind === 'REGULAR_ALTA').length === 0 && E.wyckRsiDivergences(cs).some(x => x.kind === 'REGULAR_ALTA'));
  ck('V6.2: margem minRsiDiff filtra divergência fraca', E.wyckRsiDivergences(cs, { minRsiDiff: 90 }).filter(x => x.kind === 'REGULAR_ALTA').length === 0);
  const base6 = { penAtr: 0.9, volRel: 2.0, type: 2, closeBackBars: 2, testedIdx: null, strengthIdx: null };
  ck('V6.2: qualidade penaliza divergência contrária ativa (-10)', E.wyckSpringQuality(Object.assign({}, base6, { rsiDivOpp: 'REGULAR_BAIXA' })) === 32);
  ck('V6.2: qualidade premia rejeição do candle (closeLoc 0,9 -> +10)', E.wyckSpringQuality(Object.assign({}, base6, { closeLoc: 0.9 })) === 52);
  ck('V6.2: closeLoc neutro (0,5) não altera a qualidade', E.wyckSpringQuality(Object.assign({}, base6, { closeLoc: 0.5 })) === 42);
  const prov = E.wyckProvisionalLevels(cs);
  ck('V6.2: níveis provisórios de pivôs confirmados (causal, largura >=1xATR)', !!prov && prov.high > prov.low && prov.widthAtr >= 1 && prov.highIdx <= cs.length - 5 && prov.lowIdx <= cs.length - 5 && prov.source === 'pivôs confirmados');
  const provPre = E.wyckProvisionalLevels(cs.slice(0, 40));
  ck('V6.2: provisórios causais no prefixo (pivô só confirmado)', !!provPre && provPre.highIdx <= 35 && provPre.lowIdx <= 35);
  ck('V6.2: provisórios null em série curta', E.wyckProvisionalLevels(cs.slice(0, 20)) === null);
}
console.log(failures === 0 ? '\nPRO V5.1 (motor): TODOS PASSARAM' : '\nFALHAS: ' + failures);
process.exit(failures ? 1 : 0);
