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
// Pernada de ALTA + candle de clímax/euforia no topo (a foto)
function topoSeries(bodyPct){
  const cs=[]; let p=60000;
  const push=(o,h,l,c)=>cs.push({time:0,open:o,high:h,low:l,close:c,volume:10});
  const steps=(n,rate)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1+rate); push(o,Math.max(o,p)*1.0012,Math.min(o,p)*0.9988,p); } };
  const pull=(n,rate)=>{ for(let i=0;i<n;i++){ const o=p; p*=(1-rate); push(o,Math.max(o,p)*1.001,Math.min(o,p)*0.999,p); } };
  steps(32, 0.0016); steps(4, 0.00352); pull(6, 0.0025); steps(6, 0.0025); pull(6, 0.0022); steps(5, 0.0028);
  for(let i=0;i<2;i++){ const o=p; p=o*1.0005; push(o,o*1.001,o*0.999,p); }
  push(p, p*(1+bodyPct/100+0.002), p*0.999, p*(1+bodyPct/100));
  { const o = p*(1+bodyPct/100); push(o, o*1.001, o*0.984, o*0.985); } // confirmação: rejeição forte
  cs.forEach((c,i)=>{ c.time = T0 - (cs.length-1-i)*H; });
  return cs;
}
reset();
let cs = topoSeries(1.4);
const _meta = arr => ({ rsi: null, last_close: arr[arr.length-1].close, bbLower: null, bbUpper: null, ema20: null });
A.colheitaCycle({}, {BTCUSDT:{'1h':{meta:_meta(cs.slice(0,-1)),candles:cs.slice(0,-1)}}}, {'BTCUSDT|1h':T0-H}, cs[cs.length-2].close); // estágio 1: clímax
ck('clímax sozinho NÃO vende (só candidato)', !A.activeColheitaCycle() && !!A.state.colhInfo.topCand);
A.colheitaCycle({}, {BTCUSDT:{'1h':{meta:_meta(cs),candles:cs}}}, {'BTCUSDT|1h':T0}, cs[cs.length-1].close); // estágio 2: confirmação
let cyc = A.activeColheitaCycle();
ck('clímax no topo arma ciclo SHORT (venda)', !!cyc && cyc.dir==='SHORT' && cyc.status==='ARMED');
ck('origem EXTREMO c/ contexto TOPO&FLUSH registrado', cyc && cyc.source==='EXTREMO' && cyc.extremeScore>=70 && cyc.pattern && cyc.pattern.kind==='CLIMAX_TOP' && cyc.pattern.dir==='UP');
ck('FAÇA ISSO cita TOPO&FLUSH venda', cyc && A.ordersText(cyc).includes('TOPO&FLUSH'));
ck('base = fechamento da confirmação', cyc && cyc.base===cs[cs.length-1].close);
ck('extrema exata = máxima do clímax', cyc && cyc.topExtreme===cs[cs.length-2].high);
ck('confirmação Forte registrada', cyc && cyc.confirmStrength==='Forte');
console.log(failures ? '\nFALHAS: '+failures : '\nTOPO APP: TODOS PASSARAM');
process.exit(failures?1:0);
