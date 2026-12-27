const store = {};
global.localStorage = { getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{store[k]=String(v)}, removeItem:k=>{delete store[k]} };
function dummyEl(){ return { textContent:'', innerHTML:'', className:'', value:'', checked:false, hidden:false, style:{}, dataset:{},
  classList:{add(){},remove(){},toggle(){}}, appendChild(){}, remove(){}, addEventListener(){} }; }
global.document = { getElementById:()=>dummyEl(), createElement:()=>dummyEl(), querySelectorAll:()=>[],
  body:{classList:{add(){},remove(){}}}, addEventListener(){} };
Object.assign(global, require(require('path').join(__dirname, '..', 'engine.js')));
const A = require(require('path').join(__dirname, '..', 'app.js'));
let failures = 0;
const ck = (n,c)=>{ console.log((c?'PASS':'FAIL')+' · '+n); if(!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now()/H)*H;
function reset(){ A.state.colh={cycles:[],guards:A.freshColhGuards()}; A.saveColheita(); A.state.auditEpochs={}; A.state.colhInfo=null; A.state.cycleMargin=200; }
function closedFrom(cs){ const rr=rsi(cs.map(c=>c.close),14); return { meta:{rsi:rr[rr.length-1],last_close:cs[cs.length-1].close,bbLower:null,bbUpper:null,ema20:null}, candles:cs }; }
function legClimax(dir){ // dir SHORT=topo euforia, LONG=fundo pânico
  const cs=[]; let p=60000; const sgn=dir==='SHORT'?1:-1;
  const push=(o,h,l,c,v)=>cs.push({time:0,open:o,high:h,low:l,close:c,volume:v});
  const steps=(n,rate,v)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1+sgn*rate); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p,v); } };
  const pull=(n,rate)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1-sgn*rate); push(o,Math.max(o,p)*1.001,Math.min(o,p)*0.999,p,14); } };
  steps(32, 0.0016, 12); steps(4, 0.00352, 16); pull(6, 0.0025); steps(6, 0.0025, 16); pull(6, 0.0022); steps(5, 0.0028, 18);
  for(let i=0;i<2;i++){ const o=p; p=o*(1+sgn*0.0005); push(o,o*1.001,o*0.999,p,18); }
  if(dir==='SHORT'){ push(p,p*1.016,p*0.999,p*1.014,45); const o=p*1.014; push(o,o*1.001,o*0.984,o*0.985,30); }
  else { push(p,p*1.001,p*0.984,p*0.986,45); const o=p*0.986; push(o,o*0.999,o*1.016,o*1.015,30); } // confirmação
  cs.forEach((c,i)=>{ c.time=T0-(cs.length-1-i)*H; });
  return cs;
}
function flushInUp(){ // flush vermelho violento após pernada de alta, RSI cai p/ ~36 (sem extremo OS)
  const cs=[]; let p=60000;
  const push=(o,h,l,c,v)=>cs.push({time:0,open:o,high:h,low:l,close:c,volume:v});
  for(let i=0;i<40;i++){ const o=p; p*=(1+0.0011); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p,12); }
  push(p,p*1.001,p*0.972,p*0.975,40);
  cs.forEach((c,i)=>{ c.time=T0-(cs.length-1-i)*H; });
  return cs;
}
// 1) Foto: topo de euforia -> VENDA por sobrecompra
reset();
let cs = legClimax('SHORT');
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs.slice(0,-1))}}, {'BTCUSDT|1h':T0-H}, cs[cs.length-2].close);
ck('clímax NÃO arma sozinho (candidato — não vende cedo)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
ck('Extremômetro OB≥70 no clímax', A.state.colhInfo.extreme && A.state.colhInfo.extreme.scoreOB>=70);
ck('itens do extremômetro auditáveis (7)', A.state.colhInfo.extreme.itemsOB.length===7);
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, {'BTCUSDT|1h':T0}, cs[cs.length-1].close);
let cyc = A.activeColheitaCycle();
ck('foto arma SHORT por EXTREMO após confirmação', !!cyc && cyc.dir==='SHORT' && cyc.source==='EXTREMO' && cyc.extremeScore>=70);
ck('base = fechamento da confirmação; extrema exata do clímax', !!cyc && cyc.base===cs[cs.length-1].close && cyc.topExtreme===cs[cs.length-2].high);
// 2) Fundo de pânico -> COMPRA por sobrevenda
reset();
cs = legClimax('LONG');
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs.slice(0,-1))}}, {'BTCUSDT|1h':T0-H}, cs[cs.length-2].close);
ck('fundo NÃO compra no primeiro extremo (candidato)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, {'BTCUSDT|1h':T0}, cs[cs.length-1].close);
cyc = A.activeColheitaCycle();
ck('fundo arma LONG por EXTREMO após confirmação', !!cyc && cyc.dir==='LONG' && cyc.extremeSide==='OS' && cyc.extremeScore>=70);
ck('extrema exata do fundo = mínima do clímax', !!cyc && cyc.topExtreme===cs[cs.length-2].low);
// 3) Flush isolado (RSI ~36, sem extremo) NÃO arma mais sozinho
reset();
cs = flushInUp();
A.colheitaCycle({}, {BTCUSDT:{'1h':closedFrom(cs)}}, {'BTCUSDT|1h':T0}, cs[cs.length-1].close);
ck('flush sem extremo não arma (score manda)', !A.activeColheitaCycle());
ck('padrão flush segue visível como contexto', A.state.colhInfo.flush && A.state.colhInfo.flush.dir==='DOWN');
console.log(failures ? '\nFALHAS: '+failures : '\nEXTREMOS APP: TODOS PASSARAM');
process.exit(failures?1:0);
