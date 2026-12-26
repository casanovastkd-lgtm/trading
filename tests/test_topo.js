const E = require(require('path').join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n,c)=>{ console.log((c?'PASS':'FAIL')+' · '+n); if(!c) failures++; };
const H = 3600000;
function climaxSeries(bodyPct, rangeExtra = 0.002) {
  const cs = []; let p = 100; const T0 = 1700000000000;
  const push = (o,h,l,c)=>cs.push({time:T0+cs.length*H,open:o,high:h,low:l,close:c,volume:10});
  for (let i=0;i<40;i++){ const o=p; p*=(1+0.0016); push(o, Math.max(o,p)*1.0012, Math.min(o,p)*0.9988, p); }
  for (let i=0;i<2;i++){ const o=p; p=o*1.0005; push(o,o*1.001,o*0.999,p); }
  // candle de CLÍMAX no topo (a seta vermelha da foto)
  push(p, p*(1+bodyPct/100+rangeExtra), p*0.999, p*(1+bodyPct/100));
  return cs;
}
// 1) Clímax padrão: corpo 1,4% fechando no topo após pernada de alta
let cs = climaxSeries(1.4);
let fl = E.detectFlushes(cs);
ck('TOPO: detecta UP CLIMAX_TOP após pernada de alta', fl.length===1 && fl[0].dir==='UP' && fl[0].kind==='CLIMAX_TOP');
let patT = E.latestFlushPattern(cs);
ck('TOPO: pattern fresh CLIMAX_TOP (fade SHORT)', !!patT && patT.fresh && patT.kind==='CLIMAX_TOP');
// 2) Clímax da foto: corpo moderado (1,0%) mas RSI extremo (>=75) — limiar relaxa
cs = climaxSeries(1.0);
fl = E.detectFlushes(cs);
ck('TOPO corpo moderado + RSI extremo também dispara', fl.length===1 && fl[0].kind==='CLIMAX_TOP');
// 3) Sem euforia/exaustão não pode disparar à toa: pernada de alta + candle verde comum COM RSI baixo não deve virar CLIMAX_TOP
// (RSI baixo é difícil após 40 candles de alta monotônica; usa pernada mista com topo no fim)
const cs2 = []; let p = 100;
for (let i=0;i<42;i++){ const o=p; p *= (1 + (i%3===0 ? -0.0012 : 0.0012)); cs2.push({time:i*H,open:o,high:Math.max(o,p)*1.001,low:Math.min(o,p)*0.999,close:p,volume:1}); }
cs2.push({time:42*H,open:p,high:p*1.005,low:p*0.999,close:p*1.004,volume:1});
const fl2 = E.detectFlushes(cs2).filter(x=>x.kind==='CLIMAX_TOP');
ck('candle verde comum sem clímax não vira venda', fl2.length===0);
console.log(failures ? '\nFALHAS: '+failures : '\nTOPO&FLUSH (foto): TODOS PASSARAM');
process.exit(failures?1:0);
