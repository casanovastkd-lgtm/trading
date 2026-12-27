// COLHEITADEIRA mecânica + gatilho EXTREMÔMETRO (séries reais pernada+clímax).
const store = {};
global.localStorage = { getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{store[k]=String(v)}, removeItem:k=>{delete store[k]} };
function dummyEl(){ return { textContent:'', innerHTML:'', className:'', value:'', checked:false, hidden:false, style:{}, dataset:{},
  classList:{add(){},remove(){},toggle(){}}, appendChild(){}, remove(){}, addEventListener(){} }; }
global.document = { getElementById:()=>dummyEl(), createElement:()=>dummyEl(), querySelectorAll:()=>[],
  body:{classList:{add(){},remove(){}}}, addEventListener(){} };
Object.assign(global, require(require('path').join(__dirname, '..', 'engine.js')));
const A = require(require('path').join(__dirname, '..', 'app.js'));
let failures = 0;
const check = (n,c)=>{ console.log((c?'PASS':'FAIL')+' · '+n); if(!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now()/H)*H;
function reset(){ A.state.colh={cycles:[],guards:A.freshColhGuards()}; A.saveColheita(); A.state.auditEpochs={}; A.state.colhInfo=null; A.state.cycleMargin=200; }
// Pernada impulsiva + candle de clímax: SHORT = topo de euforia; LONG = fundo de pânico.
function legSeries(dir, end=T0, steep=0.0016){
  const cs=[]; let p=60000; const sgn = dir==='SHORT' ? 1 : -1;
  const push=(o,h,l,c,v)=>cs.push({time:0,open:o,high:h,low:l,close:c,volume:v});
  const steps=(n,rate,v)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1+sgn*rate); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p,v); } };
  const pull=(n,rate)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1-sgn*rate); push(o,Math.max(o,p)*1.001,Math.min(o,p)*0.999,p,14); } };
  if (steep > 0.003) { // cenário cascata: perna íngreme monotônica (ret24 estoura os 12%)
    for(let i=0;i<40;i++){ const o=p; p*=(1+sgn*steep); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p,12); }
  } else {
    steps(32, steep, 12); steps(4, steep*2.2, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  }
  for(let i=0;i<2;i++){ const o=p; p=o*(1+sgn*0.0005); push(o,o*1.001,o*0.999,p,18); }
  if(dir==='SHORT'){ push(p,p*1.016,p*0.999,p*1.014,45); const o=p*1.014; push(o,o*1.001,o*0.984,o*0.985,30); }
  else { push(p,p*1.001,p*0.984,p*0.986,45); const o=p*0.986; push(o,o*0.999,o*1.016,o*1.015,30); } // confirmação: rejeição forte
  cs.forEach((c,i)=>{ c.time = end - (cs.length-1-i)*H; });
  return cs;
}
function closedFrom(cs){ const rr = rsi(cs.map(c=>c.close),14); return { meta:{rsi:rr[rr.length-1],last_close:cs[cs.length-1].close,bbLower:null,bbUpper:null,ema20:null}, candles:cs }; }
function flatSeries(end){
  const cs=[]; let p=64000;
  for(let i=0;i<60;i++){ const o=p; p*= (i%2? 1.0035 : 0.9965); cs.push({time:0,open:o,high:Math.max(o,p)*1.001,low:Math.min(o,p)*0.999,close:p,volume:10}); }
  cs.forEach((c,i)=>{ c.time = end - (cs.length-1-i)*H; });
  return cs;
}
const K=(time,o,h,l,c)=>({time,open:o,high:h,low:l,close:c,volume:1});
const EP = s => ({ 'BTCUSDT|1h': s });
function runCycle(cs){ // dois estágios: clímax (penúltimo) -> confirmação (último)
  A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs.slice(0,-1))}}, EP(cs[cs.length-2].time), cs[cs.length-2].close);
  A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, EP(cs[cs.length-1].time), cs[cs.length-1].close);
}


// 1) Sobrecompra da foto -> VENDA armada pelo Extremômetro
reset();
let cs = legSeries('SHORT');
runCycle(cs);
let cyc = A.activeColheitaCycle();
check('sobrecompra extrema arma SHORT', !!cyc && cyc.dir==='SHORT' && cyc.status==='ARMED');
check('origem EXTREMO score>=70 lado OB', cyc && cyc.source==='EXTREMO' && cyc.extremeSide==='OB' && cyc.extremeScore>=70);
check('contexto TOPO&FLUSH casado no ciclo', cyc && cyc.pattern && cyc.pattern.dir==='UP');
check('disjuntor +8,5% p/ SHORT', cyc && Math.abs(cyc.sl-cyc.base*1.085)<1e-6);
check('FAÇA ISSO cita EXTREMO DE SOBRECOMPRA', cyc && A.ordersText(cyc).includes('SOBRECOMPRA'));

// 2) Descartar + mesmo fechamento não rearma
A.discardColheita();
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, EP(T0), cs[cs.length-1].close);
check('mesmo fechamento não rearma', A.loadColheita().cycles.length===1);

// 3) Cascata bloqueia extremo mesmo com score alto
reset();
cs = legSeries('LONG', T0, 0.006);
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs.slice(0,-1))}}, EP(cs[cs.length-2].time), cs[cs.length-2].close); // estágio no clímax
check('cascata 24h bloqueia (guarda tem prioridade sobre o gate S/R)', !A.activeColheitaCycle() && A.state.colhInfo.blocked==='cascata 24h');
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, EP(cs[cs.length-1].time), cs[cs.length-1].close); // confirmação sob cascata
check('nem a confirmação arma sob cascata', !A.activeColheitaCycle());

// 4) Confirmar -> fills -> toque EMA20 = COLHEITA (SHORT)
reset();
cs = legSeries('SHORT');
runCycle(cs);
A.confirmColheita();
const B = A.activeColheitaCycle().base;
let fr = { meta:{last_close:B*1.005, ema20:B*1.03}, candles:[
  K(T0+H, B, B*1.001, B*0.999, B),
  K(T0+2*H, B, B*1.02, B*0.99, B*1.005),
]};
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, B*1.02);
let done = A.loadColheita().cycles[0];
check('C1+C2 SHORT preencheram', done.layers[0].filled && done.layers[1].filled && !done.layers[2].filled);
fr = { meta:{last_close:B*0.995, ema20:B*1.0}, candles: fr.candles };
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, B*0.995);
done = A.loadColheita().cycles[0];
check('toque EMA20 fecha COLHEITA', done.outcome==='COLHEITA' && done.pnlUsdt>0);
check('histerese SHORT bloqueada após encerrar', A.loadColheita().guards.rearmShort===false);

// 5) Novo extremo SHORT bloqueado até o RSI voltar a ≤60
cs = legSeries('SHORT', T0+2*H); // clímax em T0+H, confirmação em T0+2H (épocas > bloco anterior)
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs.slice(0,-1))}}, EP(cs[cs.length-2].time), cs[cs.length-2].close); // estágio: candidata
{ const oM = cs[cs.length-2].close; cs[cs.length-1] = { time: T0+2*H, open: oM, high: oM*1.001, low: oM*0.990, close: oM*0.992, volume: 30 }; } // confirmação branda: Forte mas RSI >60 (a forte derrubaria o RSI a ≤60 e rearmaria sozinha)
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, EP(T0+2*H), cs[cs.length-1].close);
check('extremo repetido bloqueado por histerese', !A.activeColheitaCycle() && A.state.colhInfo.blocked==='histerese SHORT');
const fl = flatSeries(T0+3*H);
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(fl)}}, EP(T0+3*H), fl[fl.length-1].close);
check('RSI voltou a ≤60 -> SHORT rearmada', A.loadColheita().guards.rearmShort===true);

// 6) Sobrevenda -> COMPRA; disjuntor + cooldown
reset();
cs = legSeries('LONG');
runCycle(cs);
A.confirmColheita();
const BL = A.activeColheitaCycle().base;
fr = { meta:{last_close:BL, ema20:BL*0.95}, candles:[ K(T0+H, BL, BL*1.001, BL*0.999, BL) ] };
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, BL*0.91);
done = A.loadColheita().cycles[0];
check('LONG disjuntor no -8,5% com PnL negativo', done.dir==='LONG' && done.outcome==='DISJUNTOR' && done.closePrice===done.sl && done.pnlUsdt<0);
check('cooldown 6h + histerese LONG', A.loadColheita().guards.cooldownUntil>Date.now() && A.loadColheita().guards.rearmLong===false);
const gs = A.guardStatus({rsi:50, ret24:1});
check('guardStatus reflete cooldown+histerese LONG', gs[0].ok===false && gs[3].ok===false);

// 7) Overshoot SHORT: trailing ativa, cancela pendentes, realiza no recuo
reset();
cs = legSeries('SHORT');
runCycle(cs);
A.confirmColheita();
const BT = A.activeColheitaCycle().base;
fr = { meta:{last_close:BT*0.987, ema20:BT*0.97}, candles:[ K(T0+H, BT, BT*1.001, BT*0.999, BT) ] };
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, BT*0.987);
cyc = A.activeColheitaCycle();
check('trailing SHORT ativa a -1,2% do médio', !!cyc && cyc.trailActive===true && cyc.layers[1].cancelled);
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, BT*0.980);
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, BT*0.995);
done = A.loadColheita().cycles[0];
check('bounce realiza em TRAILING', done.outcome==='TRAILING' && done.pnlUsdt>0);

// 8) Time stop 72h (LONG)
reset();
cs = legSeries('LONG');
runCycle(cs);
A.confirmColheita();
cyc = A.activeColheitaCycle(); cyc.baseTime = Date.now() - 80*H;
const B8 = cyc.base;
fr = { meta:{last_close:B8, ema20:B8*1.05}, candles:[ K(Date.now()-1000, B8, B8*1.001, B8*0.999, B8) ] };
A.colheitaCycle({BTCUSDT:{'1h':fr}}, {}, {}, B8);
check('72h sem resolver -> TEMPO', A.loadColheita().cycles[0].outcome==='TEMPO');

// 9) Razão-mestra
A.state.colh.cycles = [{outcome:'COLHEITA'},{outcome:'TRAILING'},{outcome:'DISJUNTOR'}];
const r = A.colheitaRatio();
check('razão 2:1', r.col===2 && r.dis===1 && r.ratio==='2.0');

console.log(failures ? '\nFALHAS: '+failures : '\nEXTREMOS+COLHEITADEIRA: TODOS PASSARAM');
process.exit(failures?1:0);
