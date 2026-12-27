// Motor S/R v2: pivôs confirmados (sem repaint), clustering adaptativo,
// força por REAÇÕES (não por toques), volume profile, polaridade, liquidez
// e anti-repetição de sinais na mesma zona/ponto do gráfico.
const path = require('path');
const E = require(path.join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now() / H) * H;

function builder(start) {
  const cs = []; let p = start || 100000;
  const bar = (close, vol, wickHi, wickLo) => {
    const o = p; p = close;
    cs.push({ time: 0, open: o, high: Math.max(o, p) * (1 + (wickHi || 0.001)), low: Math.min(o, p) * (1 - (wickLo || 0.001)), close: p, volume: vol == null ? 10 : vol });
  };
  const go = (to, n, vol) => { const from = p; for (let i = 1; i <= n; i++) bar(from + (to - from) * i / n, vol); };
  const spike = (hiPx, closePx, vol) => { const o = p; p = closePx; cs.push({ time: 0, open: o, high: hiPx, low: Math.min(o, p) * 0.999, close: p, volume: vol || 20 }); };
  const finish = () => { cs.forEach((c, i) => { c.time = T0 + (i - cs.length) * H; }); return cs; };
  return { cs, bar, go, spike, finish, get p() { return p; } };
}
function attacks(fallTo, volHigher) {
  const b = builder(100000);
  for (let k = 0; k < 3; k++) {
    b.go(104600, 9, 10);
    b.spike(105400, 104900, volHigher ? 40 : 10);
    b.go(fallTo, 9, volHigher ? 30 : 10);
  }
  b.go(103500, 6, 10);
  return b.finish();
}

// --- Causalidade: pivô só existe L barras depois; prefixo é estável ---
{
  const cs = attacks(102000, true);
  const full = E.srPivots(cs, 5, E.atrSMA(cs, 14));
  const pre = E.srPivots(cs.slice(0, 120), 5, E.atrSMA(cs.slice(0, 120), 14));
  ck('pivôs: availIdx = idx+L (confirmação antes de existir)', full.every(x => x.availIdx === x.idx + 5));
  const fullSet = new Set(full.map(x => x.idx + '|' + x.price));
  ck('pivôs: prefixo não repinta (mesmo idx/preço no todo)', pre.length > 0 && pre.every(x => fullSet.has(x.idx + '|' + x.price)));
  ck('pivôs: relevância exige proeminência', pre.every(x => x.prom > 0));
}

// --- Clustering: topos próximos viram UMA zona com largura ∝ ATR ---
{
  const b = builder(100000);
  b.go(104800, 10); b.spike(105000, 104200); b.go(102500, 10);
  b.go(104900, 10); b.spike(105180, 104300); b.go(102500, 10);
  b.go(103800, 8);
  const zones = E.srBuildZones(b.finish());
  const z = zones.find(x => Math.abs(x.mid - 105090) < 1200);
  ck('cluster: dois topos próximos = uma zona só', !!z && z.pivots.length >= 2 && z.top >= 105100 && z.bottom <= 105050);
}

// --- Força por REAÇÕES com deslocamento (não por contagem de toques) ---
{
  const strong = E.srBuildZones(attacks(102000, true));
  const weak = E.srBuildZones(attacks(104500, false));
  const zs = strong.find(x => Math.abs(x.mid - 105400) < 1500);
  const zw = weak.find(x => Math.abs(x.mid - 105400) < 1500);
  ck('força: zona com reações+deslocamento>=2', !!zs && zs.reactions >= 2);
  ck('força: reação forte > toque sem deslocamento', !!zs && !!zw && zs.strength > zw.strength);
  ck('força: zona de reação é FORTE/PLENA', !!zs && (zs.grade === 'FORTE' || zs.grade === 'PLENA'));
}

// --- Volume Profile: POC na faixa de maior volume; VAH/VAL coerentes ---
{
  const b = builder(100000);
  for (let i = 0; i < 60; i++) b.bar(100000 + (i % 2 ? 250 : -250), 120); // volume concentrado ~100k
  b.go(112000, 60, 4); // travessia com volume baixo
  const prof = E.srVolumeProfile(b.finish(), { bars: 200 });
  ck('volume profile: POC na região de aceitação', !!prof && prof.poc > 99000 && prof.poc < 101000);
  ck('volume profile: VAL <= POC <= VAH', !!prof && prof.val <= prof.poc && prof.poc <= prof.vah);
  ck('volume profile: HVN existe na aceitação', !!prof && prof.hvns.length >= 1);
}

// --- Polaridade: resistência rompida + reteste segurando vira suporte ---
{
  const b = builder(100000);
  for (let k = 0; k < 2; k++) { b.go(104600, 9); b.spike(105400, 104800); b.go(102800, 9); }
  b.go(104600, 9); b.spike(105400, 105100); // fecha dentro/encima: início do rompimento
  b.go(107500, 10); // rompimento com deslocamento
  b.go(105500, 8);  // reteste por cima
  b.go(108500, 10); // segura e sobe
  const zones = E.srBuildZones(b.finish());
  const z = zones.find(x => Math.abs(x.mid - 105400) < 1500);
  ck('polaridade: resistência rompida+reteste = flipped', !!z && (z.flipped === true || z.roleNow === 'Suporte'));
}

// --- Liquidez: equal highs e sweep (wick além + close de volta) ---
{
  const b = builder(100000);
  b.go(104600, 10); b.spike(105000, 104100); b.go(102300, 10);
  b.go(104600, 10); b.spike(105000, 104200); b.go(102800, 10);
  const eq = E.srEqualExtremes(b.finish());
  ck('liquidez: equal highs detectados', eq.some(e => e.kind === 'EQUAL_HIGHS' && Math.abs(e.level - 105000) < 300));
  const zone = { top: 105000, bottom: 104800, width: 200 };
  const cs2 = [];
  let p2 = 104000;
  const push2 = (o, h, l, c) => cs2.push({ time: 0, open: o, high: h, low: l, close: c, volume: 10 });
  for (let i = 0; i < 8; i++) { const o = p2; p2 += 100; push2(o, p2, o - 60, p2); }
  push2(p2, 105700, 104700, 104900); // varre acima da banda e fecha de volta
  p2 = 104900;
  for (let i = 0; i < 8; i++) { const o = p2; p2 -= 250; push2(o, o, p2, p2); }
  const eps = E.srEpisodes(cs2, zone, E.atrSMA(cs2, 14));
  ck('liquidez: sweep+close de volta = episódio REACTION varrido', eps.some(e => e.kind === 'REACTION' && e.swept));
}

// --- Anti-repetição (fixture de ataques repetidos à mesma resistência) ---
function repeatFixture() {
  const cs = []; let p = 60000;
  const push = (o, h, l, c, v) => cs.push({ time: 0, open: o, high: h, low: l, close: c, volume: v });
  const steps = (n, rate, v) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 + rate); push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, v); } };
  const pull = (n, rate) => { for (let i = 0; i < n; i++) { const o = p; p *= (1 - rate); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 14); } };
  for (let i = 0; i < 35; i++) { const o = p; p *= (1 + (i % 2 ? -0.0012 : 0.0012)); push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 12); }
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for (let i = 0; i < 2; i++) { const o = p; p *= 1.0005; push(o, o * 1.001, o * 0.999, p, 18); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45);
  const o2 = cs.at(-1).close;
  push(o2, o2 * 1.001, o2 * 0.982, o2 * 0.983, 30);
  p = cs.at(-1).close;
  const topZone = cs.at(-2).high;
  steps(14, -0.0035, 20);
  while (p < topZone * 0.998) { const o = p; p *= 1.011; push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 26); }
  push(p, p * 1.016, p * 0.999, p * 1.014, 45);
  const o3 = cs.at(-1).close;
  push(o3, o3 * 1.001, o3 * 0.982, o3 * 0.983, 30);
  p = cs.at(-1).close;
  for (let i = 0; i < 30; i++) { const o = p; p *= 0.996; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 14); }
  cs.forEach((c, i) => { c.time = T0 - (cs.length - 1 - i) * H; });
  return cs;
}
{
  const cs = repeatFixture();
  const trendsFn = () => ({ d1: -1, h4: -1, h1: -1 });
  const rejD = [];
  const stD = E.btiFindSetups(cs, { trendsFn, srMode: 'D', rejectedOut: rejD });
  ck('anti-repetição D: 1 SHORT só (2º ataque bloqueado)', stD.filter(s => s.dir === 'SHORT').length === 1);
  ck('anti-repetição D: bloqueio registrado com motivo', rejD.some(r => /anti-repetição/.test(r.reason || '')));
  const stOff = E.btiFindSetups(cs, { trendsFn, srMode: 'B', zoneCooldownBars: 0 }); // B isola o cooldown (D tem gate extra de liquidez)
  ck('anti-repetição: desligar o cooldown reproduz a repetição', stOff.filter(s => s.dir === 'SHORT').length === 2);
  ck('integração: setup carrega força/origem/sweep da zona', stD.length >= 1 && stD[0].zoneStrength > 0 && stD[0].zoneOriginTf != null);
  const cmp = E.srCompareSystems(cs, { trendsFn });
  ck('comparador A/B/C/D: estrutura + métricas', ['A', 'B', 'C', 'D'].every(m => cmp[m] && cmp[m].metrics && cmp[m].secondHalf !== undefined));
  ck('comparador: D não repete o sinal no mesmo ponto', cmp.D.setups <= cmp.B.setups && cmp.D.setups >= 1);
}

console.log(failures ? '\nFALHAS: ' + failures : '\nS/R v2: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
