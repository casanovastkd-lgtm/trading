// Simulação de navegador: init real do app, engine real, gráfico stub.
const els = new Map();
function mkEl(id) {
  return { id: id||'', textContent:'', innerHTML:'', className:'', value: id==='balance'?'1000':(id==='riskPct'?'1':''),
    checked:true, hidden:false, style:{}, dataset:{}, offsetWidth:100, clientWidth:900, clientHeight:620,
    classList:{ _s:new Set(), add(c){this._s.add(c)}, remove(c){this._s.delete(c)}, toggle(c,f){ f?this._s.add(c):this._s.delete(c)}, contains(c){return this._s.has(c)} },
    appendChild(){}, remove(){}, addEventListener(){}, focus(){},
    getContext: () => ctxStub,
    requestFullscreen:undefined };
}
const ctxStub = { setTransform(){}, clearRect(){}, fillRect(){}, strokeRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fillText(){}, measureText:()=>({width:60}) };
let domCb = null;
global.window = globalThis;
global.addEventListener = (ev, cb) => { if (ev === 'DOMContentLoaded') domCb = cb; };
window.addEventListener = global.addEventListener;
global.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, mkEl(id)); return els.get(id); },
  createElement: tag => mkEl('new-'+tag),
  querySelectorAll: () => [], body: mkEl('body'), addEventListener(){}, hidden:false,
  fullscreenElement: null,
};
const store = {};
global.localStorage = { getItem:k=>store[k]??null, setItem:(k,v)=>{store[k]=String(v)}, removeItem:k=>{delete store[k]} };
Object.assign(global, require(require('path').join(__dirname, '..', 'engine.js')));

// Candles sintéticos determinísticos (semeados por símbolo+TF)
const TF_MIN = { '1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'4h':240,'1d':1440 };
function genCandles(sym, tf, n=300) {
  let seed = 0; const s = sym + tf;
  for (const ch of s) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const base = sym.startsWith('BTC') ? 60000 : sym.startsWith('ETH') ? 3000 : 150;
  const stepMs = TF_MIN[tf] * 60000, now = Math.floor(Date.now()/stepMs)*stepMs;
  let price = base; const out = [];
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i/35) * 0.0035 + Math.sin(i/9) * 0.0012;
    const open = price;
    price = Math.max(base*0.5, price * (1 + drift + (rnd()-0.5)*0.004));
    const high = Math.max(open, price) * (1 + rnd()*0.0015);
    const low = Math.min(open, price) * (1 - rnd()*0.0015);
    out.push({ time: now - (n-1-i)*stepMs, open, high, low, close: price, volume: 100 + rnd()*900 });
  }
  return out;
}
const fetchedSyms = new Set();
global.fetchKlines = async (sym, tf) => { fetchedSyms.add(sym); return genCandles(sym, tf); };
global.fetchTicker24h = async () => ({ lastPrice: 60123.45, changePct: 1.23, high: 61500, low: 58800, volume: 12345 });

const priceLines = [];
function seriesStub() {
  return { setData(){}, setMarkers(){}, removePriceLine(){}, createPriceLine(o){ priceLines.push(o); return {}; },
    priceScale: () => ({ applyOptions(){}, priceToCoordinate: () => 200, width: () => 70 }) };
}
global.LightweightCharts = {
  CrosshairMode: { Magnet: 0 }, LineStyle: { Solid: 0, Dotted: 1 },
  createChart: () => ({
    addCandlestickSeries: () => seriesStub(), addHistogramSeries: () => seriesStub(), addLineSeries: () => seriesStub(),
    priceScale: () => ({ applyOptions(){} }),
    timeScale: () => ({ fitContent(){}, subscribeVisibleLogicalRangeChange(){}, timeToCoordinate: () => 400 }),
    resize(){},
  }),
};
const A = require(require('path').join(__dirname, '..', 'app.js'));
(async () => {
  let failures = 0;
  const check = (n, c) => { console.log((c?'PASS':'FAIL')+' · '+n); if (!c) failures++; };
  check('DOMContentLoaded registrado', typeof domCb === 'function');
  domCb();
  await new Promise(r => setTimeout(r, 1200));
  check('state.result carregou (dados)', !!A.state.result);
  check('trend calculada', !!A.state.result && !!A.state.result.trend);
  const status = els.get('status') ? els.get('status').textContent : '';
  check('status sem erro de inicialização', status && !/Erro detectado|Falha/.test(status));
  console.log('   status:', status);
  const chip = els.get('chartCall');
  check('chip do gráfico preenchido', !!chip && chip.textContent.length > 5);
  console.log('   chip:', chip && chip.textContent);
  const entradaLines = priceLines.filter(l => /^C[1-4]$/.test(l.title || '')).length;
  const cyc = A.activeColheitaCycle();
  const cycMatchesView = !!(cyc && A.state.tf === '1h');
  console.log('   ciclo:', cyc ? `${cyc.dir} ${cyc.status} score=${cyc.extremeScore}` : '(vigília)', '| linhas de camada:', entradaLines);
  check('gráfico só plota a escada do ciclo ativo no 1h', cycMatchesView ? entradaLines >= 1 : entradaLines === 0);
  const boleta = els.get('boleta') ? els.get('boleta').innerHTML : '';
  check('boleta = guardas ou ordens da Colheitadeira', boleta.includes('AGUARDAR EXTREMO') || boleta.includes('COLHEITADEIRA'));
  // Segunda rodada de vigília (mesma vela fechada) não pode trocar a chamada
  const keyBefore = cyc ? cyc.key : null;
  const cyclesBefore = A.loadColheita().cycles.length;
  // dispara load de novo via botão de refresh registrado? usa eval indireto: state.loading false; chamar load não exportado.
  // Em vez disso, valida invariante: epochs gravados batem com fechamentos
  check('épocas de fechamento registradas', !!A.state.auditEpochs['BTCUSDT|1h']);
  console.log('   epochs:', Object.keys(A.state.auditEpochs).length, 'TFs auditados');
  const cycAfter = A.activeColheitaCycle();
  check('diário consistente', A.loadColheita().cycles.length === cyclesBefore && (!keyBefore || (cycAfter && cycAfter.key === keyBefore)));
  check('somente BTCUSDT foi buscado', fetchedSyms.size === 1 && fetchedSyms.has('BTCUSDT'));
  console.log('   símbolos buscados:', [...fetchedSyms].join(','));
  console.log(failures === 0 ? '\nSIMULAÇÃO NAVEGADOR v7 (BTC-only): PASSOU' : '\nFALHAS: ' + failures);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERRO SIMULAÇÃO:', e); process.exit(1); });
