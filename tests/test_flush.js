const E = require(require('path').join(__dirname, '..', 'engine.js'));
let failures = 0;
const ck = (n,c)=>{ console.log((c?'PASS':'FAIL')+' · '+n); if(!c) failures++; };
const H = 3600000;
function series(flushDir, after = 0) {
  const cs = []; let p = 100; const T0 = 1700000000000;
  const push = (o,h,l,c)=>cs.push({time:T0+cs.length*H,open:o,high:h,low:l,close:c,volume:10});
  const sgn = flushDir === 'DOWN' ? 1 : -1;
  for (let i=0;i<40;i++){ const o=p; p*=(1+sgn*0.0016); push(o, Math.max(o,p)*1.0012, Math.min(o,p)*0.9988, p); }
  for (let i=0;i<2;i++){ const o=p; p=o*(1+sgn*0.0005); push(o,o*1.001,o*0.999,p); }
  const flushIdx = cs.length;
  if (flushDir==='DOWN') push(p, p*1.002, p*0.965, p*0.968);
  else push(p, p*1.035, p*0.998, p*1.032);
  const fl = cs[flushIdx], mid = (fl.open+fl.close)/2;
  if (after >= 1) {
    if (flushDir==='DOWN') push(fl.close, mid*0.999, fl.low*1.002, (fl.low+mid)/2);
    else push(fl.close, fl.high*0.998, mid*1.001, (fl.high+mid)/2);
  }
  if (after >= 2) {
    if (flushDir==='DOWN') push(mid*0.9, mid*1.002, mid*0.995, mid*1.001);
    else push(mid*1.1, mid*1.005, mid*0.998, mid*0.999);
  }
  return cs;
}
for (const d of ['DOWN','UP']) {
  const cs = series(d, 2);
  const fl = E.detectFlushes(cs), pat = E.latestFlushPattern(cs);
  ck(d+' detecta exatamente 1 flush (sem eco na recuperação)', fl.length===1 && fl[0].dir===d);
  ck(d+' pattern recovered após recompra do meio', pat && pat.stage==='recovered' && pat.score>=60);
  const patF = E.latestFlushPattern(series(d,0));
  ck(d+' pattern fresh@flush (fade espelhado)', !!patF && patF.fresh && patF.dir===d);
  const patR = E.latestFlushPattern(series(d,1));
  ck(d+' segurando extrema -> recovering', patR && patR.stage==='recovering');
  const csBad = series(d,0); const f0 = csBad[42];
  if (d==='DOWN') csBad.push({time:f0.time+H,open:f0.low*1.001,high:f0.low*1.002,low:f0.low*0.99,close:f0.low*0.995,volume:1});
  else csBad.push({time:f0.time+H,open:f0.high*0.999,high:f0.high*1.01,low:f0.high*0.998,close:f0.high*1.005,volume:1});
  ck(d+' nova extrema -> failed', E.latestFlushPattern(csBad)?.stage==='failed');
}
const calm=[]; let p=100;
for (let i=0;i<120;i++){ const o=p; p*=1+Math.sin(i/6)*0.0012; calm.push({time:i*H,open:o,high:Math.max(o,p)*1.0008,low:Math.min(o,p)*0.9992,close:p,volume:1}); }
ck('série calma: zero falsos positivos', E.detectFlushes(calm).length===0 && E.latestFlushPattern(calm)===null);
console.log(failures ? '\nFALHAS: '+failures : '\nFLUSH ENGINE: TODOS PASSARAM');
process.exit(failures?1:0);
