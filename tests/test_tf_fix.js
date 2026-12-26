const store = {};
global.localStorage = { getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{store[k]=String(v)}, removeItem:k=>{delete store[k]} };
const els = {};
function mkEl(id){ return { id, textContent:'', innerHTML:'', className:'', value:'', checked:false, hidden:false, style:{}, dataset:{},
  classList:{ _s:new Set(), add(c){this._s.add(c)}, remove(c){this._s.delete(c)}, toggle(){}, contains(c){return this._s.has(c)} },
  appendChild(){}, remove(){}, addEventListener(){} }; }
global.document = { getElementById:id=>els[id]||(els[id]=mkEl(id)), createElement:()=>mkEl('dyn'), querySelectorAll:()=>[],
  body:{classList:{add(){},remove(){}}}, addEventListener(){} };
Object.assign(global, require(require('path').join(__dirname, '..', 'engine.js')));
const A = require(require('path').join(__dirname, '..', 'app.js'));
let failures = 0;
const ck = (n,c)=>{ console.log((c?'PASS':'FAIL')+' · '+n); if(!c) failures++; };
const H = 3600000, T0 = Math.floor(Date.now()/H)*H;

// Extremômetro sintético da foto (sobrecompra 94, gatilho OB)
const EX = { scoreOB:94, scoreOS:12, rsi:100, z:2.5, stretchUpPct:2.45, stretchDnPct:0.2, legPct:5.9,
  triggerOB:true, triggerOS:false,
  itemsOB:[{ok:true,label:'RSI extremo',pts:30,max:30},{ok:true,label:'Bollinger',pts:24,max:24}],
  itemsOS:[{ok:false,label:'RSI',pts:0,max:30}] };
const PAT = { dir:'UP', fresh:true, legPct:5.9, flushPct:1.4, atrMult:3.7, stage:'flush', score:80, age:0 };

function verdictSnapshot(){
  return { state:els.verdictState.textContent, sub:els.verdictSub.textContent,
    num:String(els.scoreNum.textContent), grade:els.scoreGrade.textContent,
    cls:[...els.verdictCard.classList._s].sort().join(','), reasons:els.scoreReasons.innerHTML };
}
const TFS_ALL = ['1m','5m','15m','30m','1h','4h','1d'];

// --- Cenário A: SEM ciclo — veredito = Extremômetro 1h em qualquer TF ---
A.state.colh = { cycles:[], guards:A.freshColhGuards() }; A.saveColheita();
A.state.colhInfo = { extreme:EX, flush:PAT, rsi:100, close:106000, bbLower:90000, bbUpper:105000, ema20:103500, ret24:5.9 };
const snapsA = TFS_ALL.map(tf => { A.state.tf = tf; A.renderVerdict(); return JSON.stringify(verdictSnapshot()); });
ck('sem ciclo: veredito idêntico em todos os TFs', snapsA.every(s=>s===snapsA[0]));
ck('sem ciclo: estado é o EXTREMO de sobrecompra (venda)', JSON.parse(snapsA[0]).state.includes('SOBRECOMPRA'));
ck('sem ciclo: score 94 exibido', JSON.parse(snapsA[0]).num==='94');

// --- Cenário B: COM ciclo SHORT armado — veredito = ciclo em qualquer TF ---
const cyc = { key:'COLH|SHORT|'+T0, symbol:'BTCUSDT', tf:'1h', dir:'SHORT', status:'ARMED',
  source:'EXTREMO', extremeScore:94, extremeSide:'OB', triggerRsi:100, base:106000, baseTime:T0,
  sl:106000*1.085, marginTotal:200, leverage:5, fullAvg:107000, fullAvgPct:1.0,
  pattern:{dir:'UP',kind:'CLIMAX_TOP',legPct:5.9,flushPct:1.4,atrMult:3.7},
  layers:[1,2,3,4].map(i=>({name:'C'+i, price:106000, qty:0.01*i, margin:20, filled:false, cancelled:false, fillPrice:null})),
  trailActive:false, trailExtreme:null, trailAt:null, createdAt:T0 };
A.state.colh = { cycles:[cyc], guards:A.freshColhGuards() }; A.saveColheita();
const snapsB = TFS_ALL.map(tf => { A.state.tf = tf; A.renderVerdict(); return JSON.stringify(verdictSnapshot()); });
ck('com ciclo: veredito idêntico em todos os TFs', snapsB.every(s=>s===snapsB[0]));
const vb = JSON.parse(snapsB[0]);
ck('com ciclo: estado FAÇA ISSO VENDA em qualquer TF', vb.state.includes('FAÇA ISSO') && vb.state.includes('VENDA'));
ck('com ciclo: classe is-short', vb.cls.includes('is-short'));
ck('com ciclo ≠ sem ciclo (recomendação é a do ciclo)', snapsB[0]!==snapsA[0]);

// --- Cenário C: ciclo confirmado preenchendo — também fixo ---
cyc.status='ACTIVE'; cyc.layers[0].filled=true; cyc.layers[0].fillPrice=cyc.layers[0].price;
A.saveColheita();
const snapsC = TFS_ALL.map(tf => { A.state.tf = tf; A.renderVerdict(); return JSON.stringify(verdictSnapshot()); });
ck('ciclo ativo: veredito idêntico em todos os TFs', snapsC.every(s=>s===snapsC[0]));
ck('ciclo ativo: REVERSÃO SHORT EM ANDAMENTO', JSON.parse(snapsC[0]).state.includes('EM ANDAMENTO'));

// --- Cenário D: calculadora sem ciclo ancorada no 1h ---
A.state.colh = { cycles:[], guards:A.freshColhGuards() }; A.saveColheita();
document.getElementById('balance').value='1000'; document.getElementById('riskPct').value='1';
const ref1h = { trend:'ALTA', meta:{ last_close:100000, atr:1000 } };
const viewed = { trend:'BAIXA', meta:{ last_close:90000, atr:400 } }; // TF em tela oposto!
A.state.bySymbol = { BTCUSDT:{ '1h':ref1h } };
function riskSnapshot(){ return [els.riskNote.textContent, els.rkRisk.textContent, els.rkSize.textContent, els.rkNotional.textContent, els.rkLev.textContent, els.rkMargin.textContent, els.rkLiq.textContent].join('|'); }
const snapsD = TFS_ALL.map(tf => { A.state.tf = tf; A.renderRisk(viewed); return riskSnapshot(); });
ck('calculadora: idêntica em todos os TFs (ancorada no 1h)', snapsD.every(s=>s===snapsD[0]));
const F=v=>'$'+Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const rc1h = riskCalculator(1000, 1, 100000, 98500, 'LONG');
const rcView = riskCalculator(1000, 1, 90000, 90600, 'SHORT');
ck('calculadora: tamanho/notional batem com simulação no 1h (100k LONG)',
  els.rkSize.textContent===rc1h.size.toLocaleString('en-US',{maximumFractionDigits:6}) &&
  els.rkLiq.textContent==='—' && els.rkNotional.textContent===F(rc1h.notional) && els.rkNotional.textContent!==F(rcView.notional));
ck('calculadora: nota declara âncora 1h', els.riskNote.textContent.includes('1h'));
console.log(failures ? '\nFALHAS: '+failures : '\nTF FIXO: TODOS PASSARAM');
process.exit(failures?1:0);
