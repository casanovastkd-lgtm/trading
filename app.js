/*
 * app.js — BTC Institutional Vision · Terminal SMC + AUDITOR autônomo
 *
 * Filosofia "auditor": o app trabalha sozinho (vigília contínua), só emite
 * uma CHAMADA quando um cenário atinge qualidade mínima (score ≥ 60).
 * Estabilidade INTELIGENTE (não é "congelar e ignorar"):
 *  - Decisões só no FECHAMENTO das velas de cada TF (a auditoria roda sobre
 *    velas fechadas: o tick intra-vela nunca muda a recomendação);
 *  - Identidade pela ZONA (OB/FVG), não pelo preço do tick: o mesmo setup
 *    é reconhecido através dos ciclos;
 *  - LIMIT exige confirmação em 2 fechamentos consecutivos da mesma zona;
 *  - A chamada só termina por desfecho (TP/SL/preenchimento), invalidação
 *    ESTRUTURAL (virada de tendência/mercado atravessa o stop) ou expiração
 *    programada da ordem limite — distância do preço, sozinha, não troca nada;
 *  - O gráfico plota SOMENTE a chamada cometida (nunca o plano instantâneo
 *    do TF em tela, que oscila a cada tick).
 */
const TFS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const TF_MIN = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
const LADDER = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const AUDIT_TFS = ['15m', '30m', '1h', '4h'];
const AUDIT_BASE = ['BTCUSDT']; // FOCO ABSOLUTO: somente BTC/USDT é analisado
const MIN_SCORE = 60;        // qualidade mínima para virar chamada
const SWING = 5;             // calibração interna do auditor (sensibilidade SMC) — NÃO é parâmetro do usuário
const VIGIL_SEC = 20;        // cadência fixa de vigília do auditor (segundos) — sempre ligado
const UPGRADE_MARGIN = 15;   // vantagem mínima para substituir chamada não preenchida
const CONFIRM_EPOCHS = 2;    // fechamentos consecutivos da MESMA zona para liberar ordem LIMIT
const LIMIT_TTL = { '15m': 32, '30m': 24, '1h': 16, '4h': 8, '1d': 4 }; // validade da ordem limite (velas do TF dela)
const STREAK_KEY = 'biv_audit_streak_v1';
const YELLOW = '#F0B90B', GREEN = '#0ecb81', RED = '#f6465d', PURPLE = '#b18cff';
const PREF_KEY = 'biv_prefs_v1', JR_KEY = 'biv_journal_v1';

const state = {
  symbol: 'BTCUSDT', tf: '15m', swing: SWING, limit: 300,
  overlays: { ob: true, fvg: true, liq: true, bos: true, ema: true, vwap: true },
  alertsOn: false, autoSec: VIGIL_SEC, loading: false,
  candles: [], result: null, results: {}, bySymbol: {}, multi: [], ticker: null, lastScore: null,
  decision: null, incumbent: null, auditBest: null, auditCands: [], auditNearest: null,
  auditStreak: null, auditEpochs: {}, auditConfirmed: false,
  lastNotifyAt: 0,
  chart: null, series: {}, priceLines: [], lwReady: false, fitNext: true,
  prevPrice: null, audioCtx: null,
};
// Acesso a elemento null-safe: se um ID não existir (ex.: versão de JS em
// cache combinada com HTML novo), retorna um dummy inofensivo em vez de
// lançar TypeError e matar a inicialização inteira.
const _dummyEl = {
  textContent: '', innerHTML: '', className: '', value: '', checked: false, hidden: false,
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {} },
  appendChild() {}, remove() {}, addEventListener() {},
};
const $ = id => document.getElementById(id) || _dummyEl;

/* ---------------- helpers ---------------- */
function fmtP(v) {
  if (v == null || isNaN(v)) return '—';
  const a = Math.abs(v);
  if (a >= 100) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a >= 1) return v.toFixed(3);
  return v.toFixed(5);
}
function fmtUsd(v, d = 2) {
  if (v == null || isNaN(v)) return '—';
  return '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function baseAsset(sym) { return (sym || '').replace('USDT', ''); }
function setStatus(msg, isError) {
  const el = $('status');
  el.textContent = msg || '';
  el.className = 'status' + (isError ? ' error' : '');
}
function setConn(ok) {
  $('connDot').className = 'dot ' + (ok ? 'ok' : 'err');
  $('connTxt').textContent = ok ? 'Binance · ao vivo' : 'Reconectando…';
}
function toast(title, msg, kind = 'info') {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<b>${title}</b><span>${msg}</span>`;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 350); }, 6500);
}
function beep() {
  if (!state.alertsOn) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    state.audioCtx = state.audioCtx || new AC();
    const ctx = state.audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    [[660, 0], [880, 0.16]].forEach(([freq, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.12, t + d);
      g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.14);
      o.connect(g).connect(ctx.destination);
      o.start(t + d); o.stop(t + d + 0.15);
    });
  } catch (e) { /* sem áudio */ }
}
function notifyBrowser(title, body) {
  try {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch (e) {}
}
function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'agora';
  const m = Math.floor(s / 60); if (m < 60) return m + 'min';
  const h = Math.floor(m / 60); if (h < 48) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

/* ---------------- preferências ---------------- */
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      symbol: state.symbol, tf: state.tf,
      overlays: state.overlays,
      balance: $('balance') ? $('balance').value : 1000,
      riskPct: $('riskPct') ? $('riskPct').value : 1,
    }));
  } catch (e) {}
}
function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) {}
  if (p.overlays) Object.assign(state.overlays, p.overlays);
  // FOCO BTC: o ativo é sempre BTC/USDT — símbolo salvo em versões antigas é ignorado.
  state.symbol = 'BTCUSDT';
  // Diário de versões multi-ativo: remove registros que não sejam BTCUSDT.
  try {
    const j = JSON.parse(localStorage.getItem(JR_KEY) || '[]');
    const btcOnly = j.filter(e => e.symbol === 'BTCUSDT');
    if (btcOnly.length !== j.length) localStorage.setItem(JR_KEY, JSON.stringify(btcOnly));
  } catch (e) {}
  if (p.tf && TFS.includes(p.tf)) state.tf = p.tf;
  // swing/vigília são internos do auditor (SWING/VIGIL_SEC): preferências antigas são ignoradas.
  state._prefs = p;
}

/* ---------------- gráfico (Lightweight Charts v4) ---------------- */
function loadLW(cb) {
  if (window.LightweightCharts) return cb();
  const urls = [
    'https://unpkg.com/lightweight-charts@4.2.3/dist/lightweight-charts.standalone.production.js',
    'https://cdnjs.cloudflare.com/ajax/libs/lightweight-charts/4.2.3/lightweight-charts.standalone.production.js',
  ];
  let i = 0;
  const next = () => {
    if (i >= urls.length) return cb(new Error('CDN indisponível'));
    const s = document.createElement('script');
    s.src = urls[i++];
    s.onload = () => window.LightweightCharts ? cb() : next();
    s.onerror = next;
    document.head.appendChild(s);
  };
  next();
}
function showChartMsg(msg) {
  const el = $('chartMsg');
  el.hidden = false; el.textContent = msg;
}
function initChart() {
  const LW = window.LightweightCharts;
  const el = $('chart');
  const magnet = (LW.CrosshairMode && typeof LW.CrosshairMode.Magnet === 'number') ? LW.CrosshairMode.Magnet : 0;
  const chart = LW.createChart(el, {
    width: el.clientWidth || 900, height: el.clientHeight || 620,
    layout: {
      background: { type: 'solid', color: '#0d1117' }, textColor: '#c9d1d9',
      fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif", fontSize: 12,
    },
    grid: { vertLines: { color: 'rgba(148,163,184,0.06)' }, horzLines: { color: 'rgba(148,163,184,0.06)' } },
    crosshair: {
      mode: magnet,
      vertLine: { width: 1, color: 'rgba(201,209,217,0.35)', style: 2, labelBackgroundColor: '#39424e' },
      horzLine: { width: 1, color: 'rgba(201,209,217,0.35)', style: 2, labelBackgroundColor: '#39424e' },
    },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 5, barSpacing: 9 },
  });
  const S = {};
  S.candle = chart.addCandlestickSeries({
    upColor: GREEN, downColor: RED, wickUpColor: GREEN, wickDownColor: RED, borderVisible: false,
  });
  S.vol = chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' } });
  S.ema = chart.addLineSeries({ color: YELLOW, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  S.vwap = chart.addLineSeries({ color: PURPLE, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  S.rsi = chart.addLineSeries({ priceScaleId: 'rsi', color: PURPLE, lineWidth: 1 });
  S.macdHist = chart.addHistogramSeries({ priceScaleId: 'macd' });
  S.macdLine = chart.addLineSeries({ priceScaleId: 'macd', color: '#4db3ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  S.macdSig = chart.addLineSeries({ priceScaleId: 'macd', color: YELLOW, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });

  S.candle.priceScale().applyOptions({ scaleMargins: { top: 0.04, bottom: 0.34 } });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.58, bottom: 0.34 } });
  chart.priceScale('rsi').applyOptions({
    scaleMargins: { top: 0.66, bottom: 0.11 },
    autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
  });
  chart.priceScale('macd').applyOptions({ scaleMargins: { top: 0.90, bottom: 0 } });

  const LS = LW.LineStyle;
  S.rsi.createPriceLine({ price: 70, color: 'rgba(246,70,93,0.7)', lineWidth: 1, lineStyle: LS.Dotted, axisLabelVisible: true, title: '' });
  S.rsi.createPriceLine({ price: 30, color: 'rgba(14,203,129,0.7)', lineWidth: 1, lineStyle: LS.Dotted, axisLabelVisible: true, title: '' });

  if ('ResizeObserver' in window) {
    new ResizeObserver(es => {
      const r = es[0].contentRect;
      if (r.width > 40 && r.height > 40) {
        try { chart.resize(Math.floor(r.width), Math.floor(r.height)); } catch (e) {}
        drawTradeOverlay();
      }
    }).observe(el);
  }
  try { chart.timeScale().subscribeVisibleLogicalRangeChange(() => drawTradeOverlay()); } catch (e) {}
  state.chart = chart; state.series = S; state.lwReady = true;
}
function updateChart(res) {
  if (!state.lwReady || !state.chart || !res) return;
  const S = state.series, c = res.candles;
  const t = k => Math.round(k.time / 1000);
  const toLine = arr => arr.map((v, i) => v == null ? null : { time: t(c[i]), value: v }).filter(Boolean);

  S.candle.setData(c.map(k => ({ time: t(k), open: k.open, high: k.high, low: k.low, close: k.close })));
  S.vol.setData(c.map(k => ({
    time: t(k), value: k.volume,
    color: k.close >= k.open ? 'rgba(14,203,129,0.45)' : 'rgba(246,70,93,0.45)',
  })));
  S.ema.setData(state.overlays.ema ? toLine(res.ema) : []);
  S.vwap.setData(state.overlays.vwap ? toLine(res.vwap) : []);
  S.rsi.setData(toLine(res.rsi));
  if (res.macd) {
    S.macdHist.setData(toLine(res.macd.hist).map(d => ({ ...d, color: d.value >= 0 ? 'rgba(14,203,129,0.55)' : 'rgba(246,70,93,0.55)' })));
    S.macdLine.setData(toLine(res.macd.line));
    S.macdSig.setData(toLine(res.macd.signal));
  }

  state.priceLines.forEach(l => { try { S.candle.removePriceLine(l); } catch (e) {} });
  state.priceLines = [];
  const LS = window.LightweightCharts.LineStyle;
  const addLine = (price, color, title, style, axis) => {
    if (price == null) return;
    const l = S.candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: axis !== false, title });
    state.priceLines.push(l);
  };
  // O gráfico plota SOMENTE a chamada cometida pelo auditor neste
  // símbolo/TF (níveis travados no fechamento que a gerou). NUNCA o plano
  // instantâneo do TF em tela: ele se move a cada tick (a entrada "AGORA"
  // é o preço atual) e fazia as linhas parecerem trocar sem parar.
  const inc = state.incumbent;
  const planLv = (inc && inc.symbol === state.symbol && inc.tf === state.tf)
    ? { entry: inc.entry, sl: inc.sl, tp1: inc.tp1, tp2: inc.tp2 }
    : null;
  if (planLv) {
    addLine(planLv.entry, YELLOW, 'Entrada', LS.Solid);
    addLine(planLv.sl, RED, 'SL', LS.Solid);
    addLine(planLv.tp1, PURPLE, 'TP1', LS.Solid);
    addLine(planLv.tp2, GREEN, 'Gain', LS.Solid);
  }
  const chip = $('chartCall');
  if (inc && inc.symbol === state.symbol && inc.tf === state.tf) {
    chip.textContent = `🛡️ Chamada ativa · ${inc.dir} · E $${fmtP(inc.entry)} · SL $${fmtP(inc.sl)} · Gain $${fmtP(inc.tp2)}`;
    chip.className = 'chart-call mono on';
  } else if (inc) {
    chip.textContent = `🛡️ Chamada ativa fora deste gráfico: ${baseAsset(inc.symbol)} ${inc.tf} ${inc.dir} — use "Ver no gráfico" no painel do auditor`;
    chip.className = 'chart-call mono';
  } else {
    chip.textContent = '🛡️ Auditor em vigília — sem chamada neste gráfico (decisões só no fechamento das velas)';
    chip.className = 'chart-call mono';
  }
  if (state.overlays.liq) {
    c.filter(k => k.liq).slice(-3).forEach(k =>
      addLine(k.liqLevel, k.liq === 1 ? 'rgba(14,203,129,0.65)' : 'rgba(246,70,93,0.65)', 'Liq', LS.Dotted, false));
  }

  const markers = [];
  if (state.overlays.bos) {
    c.forEach(k => {
      if (k.choch) markers.push({ time: t(k), position: k.choch === 1 ? 'belowBar' : 'aboveBar', color: YELLOW, shape: k.choch === 1 ? 'arrowUp' : 'arrowDown', text: 'CHoCH' });
      else if (k.bos) markers.push({ time: t(k), position: k.bos === 1 ? 'belowBar' : 'aboveBar', color: k.bos === 1 ? GREEN : RED, shape: k.bos === 1 ? 'arrowUp' : 'arrowDown', text: 'BOS' });
    });
  }
  if (state.overlays.ob) {
    c.filter(k => k.ob && !k.obMit).slice(-5).forEach(k =>
      markers.push({ time: t(k), position: k.ob === 1 ? 'belowBar' : 'aboveBar', color: k.ob === 1 ? 'rgba(14,203,129,0.9)' : 'rgba(246,70,93,0.9)', shape: 'circle', text: 'OB' }));
  }
  if (state.overlays.fvg) {
    c.filter(k => k.fvg && !k.fvgMit).slice(-5).forEach(k =>
      markers.push({ time: t(k), position: k.fvg === 1 ? 'belowBar' : 'aboveBar', color: k.fvg === 1 ? 'rgba(14,203,129,0.8)' : 'rgba(246,70,93,0.8)', shape: 'circle', text: 'FVG' }));
  }
  markers.sort((a, b) => a.time - b.time);
  S.candle.setMarkers(markers);

  if (state.fitNext) { try { state.chart.timeScale().fitContent(); } catch (e) {} state.fitNext = false; }
  drawTradeOverlay();
}

/* ---------------- overlay: chamada ativa plotada ---------------- */
let overlayCanvas = null, overlayCtx = null;
function ensureOverlay() {
  const wrap = $('chart');
  if (!overlayCanvas) {
    overlayCanvas = document.createElement('canvas');
    overlayCanvas.className = 'chart-overlay';
    wrap.appendChild(overlayCanvas);
    overlayCtx = overlayCanvas.getContext('2d');
  }
}
function drawTradeOverlay() {
  try {
    if (!state.lwReady || !state.chart || !state.series.candle) return;
    ensureOverlay();
    const wrap = $('chart');
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (w < 50 || h < 50) return;
    const dpr = window.devicePixelRatio || 1;
    if (overlayCanvas.width !== Math.round(w * dpr) || overlayCanvas.height !== Math.round(h * dpr)) {
      overlayCanvas.width = Math.round(w * dpr);
      overlayCanvas.height = Math.round(h * dpr);
      overlayCanvas.style.width = w + 'px';
      overlayCanvas.style.height = h + 'px';
    }
    const ctx = overlayCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const inc = state.incumbent;
    if (!inc || inc.symbol !== state.symbol || inc.tf !== state.tf) return;
    const p = inc;
    const ps = state.series.candle.priceScale();
    const yEntry = ps.priceToCoordinate(p.entry);
    const ySL = ps.priceToCoordinate(p.sl);
    const yTP1 = ps.priceToCoordinate(p.tp1);
    const yTP2 = ps.priceToCoordinate(p.tp2);
    if (yEntry == null || ySL == null || yTP2 == null) return;
    let plotW = w - 70;
    try { if (typeof ps.width === 'function' && ps.width() > 0) plotW = w - ps.width(); } catch (e) {}
    const lastC = state.candles[state.candles.length - 1];
    let x0 = lastC ? state.chart.timeScale().timeToCoordinate(Math.round(lastC.time / 1000)) : null;
    if (x0 == null || isNaN(x0)) x0 = plotW - 300;
    x0 = Math.max(8, Math.min(x0, Math.max(8, plotW - 220)));
    const x1 = Math.max(x0 + 60, plotW - 8);
    const yTopP = Math.min(yEntry, yTP2), yBotP = Math.max(yEntry, yTP2);
    const yTopR = Math.min(yEntry, ySL), yBotR = Math.max(yEntry, ySL);
    ctx.fillStyle = 'rgba(14,203,129,0.13)';
    ctx.fillRect(x0, yTopP, x1 - x0, Math.max(1, yBotP - yTopP));
    ctx.fillStyle = 'rgba(246,70,93,0.13)';
    ctx.fillRect(x0, yTopR, x1 - x0, Math.max(1, yBotR - yTopR));
    ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(14,203,129,0.8)';
    ctx.strokeRect(x0 + 0.5, yTopP + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, yBotP - yTopP - 1));
    ctx.strokeStyle = 'rgba(246,70,93,0.8)';
    ctx.strokeRect(x0 + 0.5, yTopR + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, yBotR - yTopR - 1));
    if (yTP1 != null) {
      ctx.strokeStyle = 'rgba(177,140,255,0.9)';
      ctx.beginPath(); ctx.moveTo(x0, yTP1); ctx.lineTo(x1, yTP1); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = '700 11px Inter, sans-serif';
    const lab = (txt, x, y, color) => {
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(11,14,17,0.75)';
      ctx.fillRect(x - 4, y - 11, tw + 8, 15);
      ctx.fillStyle = color;
      ctx.fillText(txt, x, y + 1);
    };
    lab('GAIN +' + Number(p.rr).toFixed(1) + 'R', x0 + 10, (yTopP + yBotP) / 2, '#0ecb81');
    lab('STOP −1R', x0 + 10, (yTopR + yBotR) / 2, '#f6465d');
    if (yTP1 != null) lab('TP1', x0 + 10, yTP1 - 6, '#b18cff');
    lab((p.mode === 'NOW' ? 'ENTRADA $' : 'LIMITE $') + fmtP(p.entry), x0 + 10, yEntry - 8, '#F0B90B');
  } catch (e) { /* o overlay nunca pode quebrar o terminal */ }
}

/* ---------------- renders ---------------- */
function renderTicker(tk) {
  if (!tk) return;
  const p = tk.lastPrice;
  const priceEl = $('price');
  priceEl.textContent = '$' + fmtP(p);
  if (state.prevPrice != null && p !== state.prevPrice) {
    priceEl.classList.remove('up', 'down');
    void priceEl.offsetWidth;
    priceEl.classList.add(p > state.prevPrice ? 'up' : 'down');
  }
  state.prevPrice = p;
  const chg = $('chg24');
  chg.textContent = (tk.changePct >= 0 ? '▲ ' : '▼ ') + (tk.changePct > 0 ? '+' : '') + tk.changePct.toFixed(2) + '%';
  chg.className = 'chg ' + (tk.changePct >= 0 ? 'pos' : 'neg');
  $('hi24').textContent = '24h H $' + fmtP(tk.high);
  $('lo24').textContent = '24h L $' + fmtP(tk.low);
}
function trendBadge(trend) {
  if (trend === 'ALTA') return '<span class="badge badge-long">ALTA ↑</span>';
  if (trend === 'BAIXA') return '<span class="badge badge-short">BAIXA ↓</span>';
  return '<span class="badge badge-range">RANGE →</span>';
}
function renderTiles(res) {
  const m = res.meta, last = res.candles[res.candles.length - 1];
  $('tTrend').outerHTML = trendBadge(res.trend).replace('class="badge', 'id="tTrend" class="badge');
  const rsiEl = $('tRsi');
  rsiEl.textContent = m.rsi != null ? m.rsi.toFixed(0) : '—';
  const bar = $('rsiBar');
  if (m.rsi != null) {
    bar.style.width = Math.max(0, Math.min(100, m.rsi)) + '%';
    bar.style.background = m.rsi >= 70 ? RED : m.rsi <= 30 ? GREEN : PURPLE;
  }
  $('tEma').textContent = '$' + fmtP(m.ema50);
  const emaDist = m.ema50 ? (last.close / m.ema50 - 1) * 100 : 0;
  const emaEl = $('tEmaDist');
  emaEl.textContent = (emaDist >= 0 ? '+' : '') + emaDist.toFixed(2) + '% vs preço';
  emaEl.className = 'tile-sub mono ' + (emaDist >= 0 ? 'pos' : 'neg');
  $('tAtr').textContent = '$' + fmtP(m.atr);
  $('tAtrPct').textContent = m.atr && last.close ? (m.atr / last.close * 100).toFixed(2) + '% do preço' : '—';
  const mh = m.macdHist;
  $('tMacd').textContent = mh == null ? '—' : fmtP(mh);
  const ms = $('tMacdSub');
  ms.textContent = mh == null ? '—' : mh > 0 ? 'histograma positivo' : 'histograma negativo';
  ms.className = 'tile-sub ' + (mh == null ? '' : mh > 0 ? 'pos' : 'neg');
  $('tVwap').textContent = '$' + fmtP(m.vwap);
  const vwDist = m.vwap ? (last.close / m.vwap - 1) * 100 : 0;
  const vwEl = $('tVwapDist');
  vwEl.textContent = (vwDist >= 0 ? '▲ acima · +' : '▼ abaixo · ') + vwDist.toFixed(2) + '%';
  vwEl.className = 'tile-sub mono ' + (vwDist >= 0 ? 'pos' : 'neg');

  const chg = (last.close - last.open) / last.open * 100;
  $('ohlcLegend').innerHTML =
    `O ${fmtP(last.open)}&nbsp; H ${fmtP(last.high)}&nbsp; L ${fmtP(last.low)}&nbsp; C ` +
    `<b class="${last.close >= last.open ? 'up-t' : 'down-t'}">${fmtP(last.close)}</b>&nbsp; ` +
    `<span class="${chg >= 0 ? 'up-t' : 'down-t'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>`;
  $('chartTitle').textContent = `${baseAsset(state.symbol)}/USDT · ${state.tf} · Binance`;
}
function renderVerdict(res, score) {
  // O veredito é a RECOMENDAÇÃO do auditor (chamada cometida), não o plano
  // instantâneo do TF em tela — esse oscila a cada tick e foi a fonte do
  // "as entradas mudam sem parar". Sem chamada ativa, o estado é AGUARDAR e
  // o score exibido é rotulado como diagnóstico do gráfico em tela.
  const card = $('verdictCard');
  const inc = state.incumbent;
  card.classList.remove('is-long', 'is-short');
  let items = score.items, scNum = score.valid ? score.score : '–', scGrade = score.grade, scVal = score.valid ? score.score : 0;
  if (inc) {
    card.classList.add(inc.dir === 'LONG' ? 'is-long' : 'is-short');
    $('verdictState').textContent = inc.dir;
    $('verdictSub').textContent = `${inc.poi} · ${inc.mode === 'NOW' ? 'entrada agora (a mercado)' : 'ordem limite programada'} · ${baseAsset(inc.symbol)}/USDT ${inc.tf} · chamada do auditor`;
    scNum = inc.score; scGrade = inc.grade; scVal = inc.score;
    if (inc.scoreItems && inc.scoreItems.length) items = inc.scoreItems;
  } else {
    const p = res.plan;
    $('verdictState').textContent = 'AGUARDAR';
    $('verdictSub').textContent = p.valid
      ? `Sem chamada do auditor — diagnóstico do gráfico: viés ${p.direction} (${p.poi_kind}), score ${score.score}. Não é recomendação.`
      : p.boleta.replace('AGUARDAR — ', '');
  }
  $('scoreNum').textContent = scNum;
  $('scoreGrade').textContent = scGrade;
  const fill = $('scoreBarFill');
  fill.style.width = scVal + '%';
  fill.className = 'score-fill ' + (!scVal ? '' : scVal >= 70 ? 't-high' : scVal >= 45 ? 't-mid' : 't-low');
  $('scoreReasons').innerHTML = items.map(it =>
    `<li class="${it.ok ? 'ok' : 'no'}"><span class="ic">${it.ok ? '✓' : '✗'}</span><span>${it.label}</span>` +
    (it.pts != null ? `<span class="pts">${it.pts}/${it.max}</span>` : '') + `</li>`).join('');
}
function renderBoleta(res, score) {
  // Boleta = SOMENTE a chamada cometida do auditor (níveis travados). Sem
  // chamada ativa, AGUARDAR — nunca o plano instantâneo do TF em tela
  // (era ele que "mudava a entrada a todo momento" no gráfico/painel).
  const el = $('boleta');
  const inc = state.incumbent;
  if (!inc) {
    const best = state.auditBest;
    el.innerHTML = `<div class="wait-box">⏳ <b>AGUARDAR</b> — nenhuma chamada ativa neste ciclo de fechamentos.` +
      (best ? `<div style="margin-top:6px;font-size:12px">Candidato em observação: <b>${baseAsset(best.symbol)} ${best.tf} ${best.plan.direction}</b> · score ${best.score}` +
        (best.plan.mode === 'LIMIT' ? ` · aguardando confirmação no fechamento (${Math.min(state.auditStreak ? state.auditStreak.count : 1, CONFIRM_EPOCHS)}/${CONFIRM_EPOCHS})` : '') +
        ` — só vira recomendação após confirmar no fechamento da vela.</div>` : '') +
      `</div>`;
    return;
  }
  const p = { direction: inc.dir, mode: inc.mode, poi_kind: inc.poi, entry: inc.entry, sl: inc.sl,
    tp1: inc.tp1, tp2: inc.tp2, rr: inc.rr, distPct: inc.distPct || 0, notes: inc.notes || [],
    leverage: inc.leverage || '—' };
  const refRes = (state.bySymbol[inc.symbol] || {})[inc.tf];
  const price = refRes ? refRes.meta.last_close : inc.entry;
  const dist = lvl => ((lvl - price) / price * 100);
  const notes = (p.notes || []).map(n => `<div class="warn-note">⚠️ ${n}</div>`).join('');
  const lvl = (label, val, color, sub) =>
    `<div class="plan-lvl"><div class="label" style="color:${color}">${label}</div>` +
    `<div class="value mono">$${fmtP(val)}</div><div class="sub mono">${sub}</div></div>`;
  const modeLine = p.mode === 'NOW'
    ? `<div class="mode-line now"><span class="mode-dot"></span><span><b>ENTRADA AGORA</b> — o preço estava dentro da zona (${p.poi_kind}) no fechamento que gerou a chamada. Entrada <b>a mercado</b> nos níveis travados abaixo.</span></div>`
    : `<div class="mode-line limit"><span class="mode-dot"></span><span><b>ENTRADA PROGRAMADA</b> — ordem <b>limite</b> em $${fmtP(p.entry)} (estava a ${(p.distPct || 0).toFixed(2)}% no fechamento da chamada). Só executa se o preço voltar à zona; expira sozinha sem toque.</span></div>`;
  el.innerHTML =
    `<div class="card plan-card ${p.direction === 'LONG' ? 'long' : 'short'}">
      <div class="plan-head">
        <span class="badge ${p.direction === 'LONG' ? 'badge-long' : 'badge-short'}">${p.direction}</span>
        <span class="plan-meta">${inc.symbol} · ${inc.tf} · ${p.poi_kind} · chamada do auditor</span>
        <button id="copyBtn" class="btn-mini" title="Copiar boleta como texto">⎘ Copiar</button>
      </div>
      ${modeLine}
      <div class="plan-grid">
        ${lvl('Entrada', p.entry, YELLOW, (dist(p.entry) >= 0 ? '+' : '') + dist(p.entry).toFixed(2) + '%')}
        ${lvl('Stop Loss', p.sl, RED, (dist(p.sl) >= 0 ? '+' : '') + dist(p.sl).toFixed(2) + '%')}
        ${lvl('Take Profit 1', p.tp1, PURPLE, (dist(p.tp1) >= 0 ? '+' : '') + dist(p.tp1).toFixed(2) + '%')}
        ${lvl('Gain (TP2)', p.tp2, GREEN, (dist(p.tp2) >= 0 ? '+' : '') + dist(p.tp2).toFixed(2) + '%')}
      </div>
      <div class="plan-foot">
        <span>Risk/Reward <b class="rr mono">1:${p.rr.toFixed(2)}</b></span>
        <span>Alavancagem sugerida <b>${p.leverage}</b></span>
        <span>Score <b class="mono">${inc.score} · ${inc.grade}</b></span>
      </div>
    </div>${notes}`;
}
function lvlMini(label, val, color) {
  return `<div class="plan-lvl"><div class="label" style="color:${color}">${label}</div>` +
    `<div class="value mono">$${fmtP(val)}</div></div>`;
}
function renderAuditor() {
  const el = $('decisionCard');
  const pill = $('auditorPill');
  const inc = state.incumbent;
  if (inc) {
    if (pill) { pill.className = 'auditor-pill call'; pill.textContent = `🛡️ AUDITOR · CHAMADA ATIVA ${baseAsset(inc.symbol)} ${inc.tf}`; }
    const resT = state.bySymbol && state.bySymbol[inc.symbol] && state.bySymbol[inc.symbol][inc.tf];
    const priceNow = resT ? resT.meta.last_close : null;
    const riskD = Math.abs(inc.entry - inc.sl);
    const curR = priceNow != null && riskD ? ((inc.dir === 'LONG' ? priceNow - inc.entry : inc.entry - priceNow) / riskD) : null;
    const since = new Date(inc.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const statusTxt = inc.filled
      ? 'Posição em andamento — o auditor monitora TP/SL até o desfecho.'
      : `Aguardando toque na zona · a ${priceNow != null ? (Math.abs(priceNow - inc.entry) / inc.entry * 100).toFixed(2) : '—'}% do preço atual.`;
    el.innerHTML =
      `<div class="dec-head"><div class="label">🛡️ Chamada ativa do auditor</div><span class="dec-tf mono">${baseAsset(inc.symbol)}/USDT · ${inc.tf}</span></div>
       <div class="dec-main">
         <span class="badge ${inc.dir === 'LONG' ? 'badge-long' : 'badge-short'}">${inc.dir}</span>
         <span class="dec-mode ${inc.mode === 'NOW' ? 'now' : 'limit'}">${inc.mode === 'NOW' ? '⚡ AGORA' : '🎯 PROGRAMADA · limite'}</span>
         <span class="muted" style="font-size:11.5px">desde ${since} · score ${inc.score} (${inc.grade})${inc.filled ? ' · <b style="color:var(--green)">preenchida</b>' : ''}</span>
       </div>
       <div class="dec-grid">
         ${lvlMini('Entrada', inc.entry, YELLOW)}${lvlMini('Stop Loss', inc.sl, RED)}${lvlMini('TP1', inc.tp1, PURPLE)}${lvlMini('Gain (TP2)', inc.tp2, GREEN)}
       </div>
       <div class="dec-live">${statusTxt}${curR != null ? ` Agora: <b class="mono" style="color:${curR >= 0 ? 'var(--green)' : 'var(--red)'}">${curR >= 0 ? '+' : ''}${curR.toFixed(2)}R</b>.` : ''}
       <br>🔒 Níveis travados no fechamento que gerou a chamada. Só mudam por decisão em <b>fechamento de vela</b>, invalidação estrutural ou desfecho — oscilações tick a tick nunca trocam esta recomendação.</div>
       <div class="dec-actions">
         <button class="btn-mini" data-action="goto" data-symbol="${inc.symbol}" data-tf="${inc.tf}">📊 Ver no gráfico</button>
         <button class="btn-mini" data-action="copy">⎘ Copiar boleta</button>
       </div>`;
    return;
  }
  if (pill) { pill.className = 'auditor-pill'; pill.textContent = '🛡️ AUDITOR · EM VIGÍLIA'; }
  const best = state.auditBest, near = state.auditNearest;
  const bestTxt = best ? `${baseAsset(best.symbol)} ${best.tf} ${best.plan.direction} · score ${best.score}` : '—';
  el.innerHTML =
    `<div class="label" style="margin-bottom:8px">🎯 Próximo trade · auditor em vigília</div>
     <div class="dec-wait">⏳ <b>AGUARDANDO O MELHOR CENÁRIO</b> — varrendo o BTC/USDT nos timeframes 15m–4h a cada ciclo.
     ${near ? `<div class="dec-near">⚠ Cena mais próxima: <b>${baseAsset(near.symbol)} ${near.tf}</b> · ${near.kind} a ${near.distPct.toFixed(2)}% do preço (ainda não é chamada válida).</div>` : ''}
     <div class="dec-sub">Candidato em observação (só muda no <b>fechamento das velas</b>): <b>${bestTxt}</b>${best ? ` (mínimo para virar chamada: <b>${MIN_SCORE}</b>${best.plan && best.plan.mode === 'LIMIT' ? ` + confirmação em ${CONFIRM_EPOCHS} fechamentos` : ''})` : ''}. Nenhuma ação necessária — o auditor decide, plota no gráfico e avisa sozinho.</div></div>`;
}
function renderMulti(res, multi) {
  const rows = [{ tf: state.tf, trend: res.trend, current: true }].concat(multi || []);
  $('multiBody').innerHTML = rows.map(r =>
    `<div class="row-item tf-row"><span class="tf-name">${r.tf}${r.current ? '<span class="cur-tag">ATUAL</span>' : ''}</span>` +
    `<span class="grow"></span>${trendBadge(r.trend)}</div>`).join('');
}
function renderStruct(res) {
  const c = res.candles, last = c[c.length - 1], price = last.close;
  const items = [];
  const tfmt = t => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const dist = lvl => ((lvl - price) / price * 100);
  for (let i = c.length - 1; i >= 0; i--) {
    if (c[i].choch || c[i].bos) {
      const up = (c[i].choch || c[i].bos) === 1;
      items.push({
        cls: c[i].choch ? 'choch' : (up ? 'bull' : 'bear'),
        label: `${c[i].choch ? 'CHoCH' : 'BOS'} ${up ? 'de alta' : 'de baixa'}`,
        price: c[i].close, sub: tfmt(c[i].time),
      });
      break;
    }
  }
  c.filter(k => k.ob && !k.obMit)
    .map(k => ({ dir: k.ob, top: k.obTop, bottom: k.obBottom, time: k.time }))
    .sort((a, b) => Math.abs((a.top + a.bottom) / 2 - price) - Math.abs((b.top + b.bottom) / 2 - price))
    .slice(0, 2)
    .forEach(o => items.push({
      cls: o.dir === 1 ? 'bull' : 'bear',
      label: `Order Block ${o.dir === 1 ? 'comprador' : 'vendedor'}`,
      price: (o.top + o.bottom) / 2,
      sub: `$${fmtP(o.bottom)} – $${fmtP(o.top)} · ${tfmt(o.time)}`,
    }));
  c.filter(k => k.fvg && !k.fvgMit)
    .map(k => ({ dir: k.fvg, top: k.fvgTop, bottom: k.fvgBottom, time: k.time }))
    .sort((a, b) => Math.abs((a.top + a.bottom) / 2 - price) - Math.abs((b.top + b.bottom) / 2 - price))
    .slice(0, 2)
    .forEach(o => items.push({
      cls: o.dir === 1 ? 'bull' : 'bear',
      label: `FVG ${o.dir === 1 ? 'de alta' : 'de baixa'}`,
      price: (o.top + o.bottom) / 2,
      sub: `$${fmtP(o.bottom)} – $${fmtP(o.top)} · ${tfmt(o.time)}`,
    }));
  c.filter(k => k.liq).slice(-2).reverse().forEach(k => items.push({
    cls: k.liq === 1 ? 'bull' : 'bear',
    label: `Liquidez ${k.liq === 1 ? 'compradora' : 'vendedora'}`,
    price: k.liqLevel, sub: tfmt(k.time),
  }));
  $('structList').innerHTML = items.length ? items.map(it =>
    `<div class="row-item"><span class="sdot ${it.cls}"></span>` +
    `<span class="grow"><span class="main">${it.label}</span><div class="sub">${it.sub}</div></span>` +
    `<span class="right"><div class="mono" style="font-weight:700">$${fmtP(it.price)}</div>` +
    `<div class="dist mono">${dist(it.price) >= 0 ? '+' : ''}${dist(it.price).toFixed(2)}%</div></span></div>`).join('')
    : '<div class="muted">Sem estruturas recentes.</div>';
}
function renderRisk(res) {
  const bal = parseFloat($('balance').value) || 0;
  const rp = parseFloat($('riskPct').value) || 0;
  $('rkSizeLabel').textContent = `Tamanho (${baseAsset(state.symbol)})`;
  if (!res) return;
  let entry, sl, dir, sim = false;
  if (state.incumbent) {
    entry = state.incumbent.entry; sl = state.incumbent.sl; dir = state.incumbent.dir;
    $('rkSizeLabel').textContent = `Tamanho (${baseAsset(state.incumbent.symbol)})`;
  } else {
    // Sem chamada: SIMULAÇÃO declarada no preço atual do gráfico em tela
    // (nunca apresentada como recomendação do auditor).
    entry = res.meta.last_close;
    dir = res.trend === 'BAIXA' ? 'SHORT' : 'LONG';
    const atr = res.meta.atr || entry * 0.005;
    sl = dir === 'LONG' ? entry - 1.5 * atr : entry + 1.5 * atr;
    sim = true;
  }
  const rc = riskCalculator(bal, rp, entry, sl, dir);
  $('riskNote').textContent = sim
    ? 'Simulação (sem chamada ativa): entrada no preço atual, SL = 1,5× ATR.'
    : 'Aplicado à chamada ativa do auditor.';
  $('rkRisk').textContent = fmtUsd(rc.riskUsdt);
  $('rkSize').textContent = rc.size ? rc.size.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—';
  $('rkNotional').textContent = fmtUsd(rc.notional);
  $('rkLev').textContent = rc.leverage ? rc.leverage.toFixed(2) + 'x' : '—';
  $('rkMargin').textContent = fmtUsd(rc.margin);
  $('rkLiq').textContent = rc.liqPrice ? '$' + fmtP(rc.liqPrice) : '—';
}

/* ---------------- diário de sinais (= chamadas do auditor) ---------------- */
function loadJournal() {
  try { return JSON.parse(localStorage.getItem(JR_KEY) || '[]'); } catch (e) { return []; }
}
function saveJournal(j) {
  try { localStorage.setItem(JR_KEY, JSON.stringify(j.slice(-200))); } catch (e) {}
}
function evaluateEntry(e, candles) {
  if (e.status !== 'ACTIVE') return false;
  const fut = candles.filter(k => k.time > e.candleTime);
  if (!fut.length) return false;
  const risk = Math.abs(e.entry - e.sl);
  if (!risk) return false;
  let changed = false;
  const r1 = Math.abs(e.tp1 - e.entry) / risk, r2 = Math.abs(e.tp2 - e.entry) / risk;
  const close = (status, R) => { e.status = status; e.achievedR = +R.toFixed(2); e.closedAt = Date.now(); changed = true; };
  for (const k of fut) {
    if (!e.filled) {
      const touched = e.dir === 'LONG' ? k.low <= e.entry : k.high >= e.entry;
      if (touched) { e.filled = true; changed = true; }
    }
    if (e.dir === 'LONG') {
      if (k.low <= e.sl) { if (!e.filled) close('MISSED', 0); else if (e.tp1Hit) close('TP1', r1); else close('SL', -1); break; }
      if (e.filled && k.high >= e.tp2) { close('TP2', r2); break; }
      if (e.filled && k.high >= e.tp1 && !e.tp1Hit) { e.tp1Hit = true; changed = true; }
    } else {
      if (k.high >= e.sl) { if (!e.filled) close('MISSED', 0); else if (e.tp1Hit) close('TP1', r1); else close('SL', -1); break; }
      if (e.filled && k.low <= e.tp2) { close('TP2', r2); break; }
      if (e.filled && k.low <= e.tp1 && !e.tp1Hit) { e.tp1Hit = true; changed = true; }
    }
  }
  if (e.status === 'ACTIVE' && fut.length > 240) close('EXPIRED', e.tp1Hit ? r1 : 0);
  return changed;
}
function evaluateJournalMulti(bySymbol) {
  const j = loadJournal();
  let changed = false;
  j.forEach(e => {
    const r = bySymbol && bySymbol[e.symbol] && bySymbol[e.symbol][e.tf];
    if (r && evaluateEntry(e, r.candles)) changed = true;
  });
  if (changed) saveJournal(j);
}
function sig5(v) { return v == null ? '—' : String(Number(Number(v).toPrecision(5))); }
// Identidade ESTÁVEL do setup: ativo|TF|direção|tipo|topo|fundo DA ZONA.
// Não inclui o preço de entrada: numa entrada "AGORA" o preço muda a cada
// tick, mas a zona (o OB/FVG) é a mesma — é ela que o auditor reconhece.
function zoneKeyOf(cand) {
  const poi = cand.poi || {};
  return `${cand.symbol}|${cand.tf}|${cand.plan.direction}|${poi.kind || cand.plan.poi_kind || '?'}|${sig5(poi.top)}|${sig5(poi.bottom)}`;
}
function incZoneKey(e) {
  return e.zoneKey || `${e.symbol}|${e.tf}|${e.dir}|${e.poi}|${sig5(e.zoneTop)}|${sig5(e.zoneBottom)}`;
}
function candKey(cand) {
  const last = cand.res.candles[cand.res.candles.length - 1];
  return `${zoneKeyOf(cand)}|${last.time}`;
}
function commitCall(cand) {
  const p = cand.plan;
  const last = cand.res.candles[cand.res.candles.length - 1];
  const key = candKey(cand);
  const j = loadJournal();
  const existing = j.find(e => e.key === key);
  if (existing) return existing;
  const e = {
    key, zoneKey: zoneKeyOf(cand), scoreItems: cand.scoreItems || null, notes: p.notes || [], leverage: p.leverage || null,
    symbol: cand.symbol, tf: cand.tf, dir: p.direction,
    entry: p.entry, sl: p.sl, tp1: p.tp1, tp2: p.tp2, rr: p.rr,
    score: cand.score, grade: cand.grade, poi: p.poi_kind, mode: p.mode || 'LIMIT', distPct: p.distPct || 0,
    zoneTop: cand.poi ? cand.poi.top : null, zoneBottom: cand.poi ? cand.poi.bottom : null,
    filled: p.mode === 'NOW',
    createdAt: Date.now(), candleTime: last.time,
    status: 'ACTIVE', tp1Hit: false, achievedR: null, closedAt: null,
  };
  j.push(e);
  saveJournal(j);
  return e;
}
function renderJournal() {
  const j = loadJournal();
  const filledOutcomes = j.filter(e => ['TP1', 'TP2', 'SL'].includes(e.status));
  const wins = filledOutcomes.filter(e => e.achievedR != null && e.achievedR > 0).length;
  const wr = filledOutcomes.length ? Math.round(wins / filledOutcomes.length * 100) : null;
  const avgR = filledOutcomes.length ? filledOutcomes.reduce((a, e) => a + (e.achievedR || 0), 0) / filledOutcomes.length : null;
  const open = j.filter(e => e.status === 'ACTIVE').length;
  const unfilled = j.filter(e => ['MISSED', 'EXPIRED', 'INVALIDATED', 'REPLACED'].includes(e.status)).length;
  $('jrStats').innerHTML =
    `<span class="chip">Chamadas <b>${j.length}</b></span>` +
    `<span class="chip">Ativa <b>${open}</b></span>` +
    `<span class="chip">Win rate* <b class="${wr == null ? '' : wr >= 50 ? 'pos' : 'neg'}">${wr == null ? '—' : wr + '%'}</b></span>` +
    `<span class="chip">R médio* <b class="${avgR == null ? '' : avgR > 0 ? 'pos' : 'neg'}">${avgR == null ? '—' : (avgR > 0 ? '+' : '') + avgR.toFixed(2)}</b></span>` +
    (unfilled ? `<span class="chip">Não preenchidas <b>${unfilled}</b></span>` : '');
  if (!j.length) {
    $('jrList').innerHTML = '<div class="muted">Nenhuma chamada registrada ainda. Quando o auditor falar, a chamada entra aqui e é acompanhada até o desfecho.</div>';
    return;
  }
  const pill = e => e.status === 'ACTIVE'
    ? (e.tp1Hit ? '<span class="st-pill st-TP1">TP1 ✓</span>' : '<span class="st-pill st-ACTIVE">ATIVA</span>')
    : `<span class="st-pill st-${e.status}">${e.status}</span>`;
  const rTxt = e => e.achievedR == null ? `<span class="jr-r zero">há ${ago(e.createdAt)}</span>`
    : `<span class="jr-r ${e.achievedR > 0 ? 'pos' : e.achievedR < 0 ? 'neg' : 'zero'}">${e.achievedR >= 0 ? '+' : ''}${e.achievedR.toFixed(2)}R</span>`;
  $('jrList').innerHTML = j.slice(-8).reverse().map(e =>
    `<div class="row-item"><span class="badge ${e.dir === 'LONG' ? 'badge-long' : 'badge-short'}" style="font-size:10.5px;padding:3px 8px">${e.dir === 'LONG' ? 'LONG' : 'SHORT'}</span>` +
    `<span class="grow"><span class="main mono" style="font-size:12px">${baseAsset(e.symbol)} · ${e.tf}</span>` +
    `<div class="sub mono">E $${fmtP(e.entry)} → $${fmtP(e.tp2)} · score ${e.score} (${e.grade}) · ${e.mode === 'NOW' ? 'AGORA' : 'LIMITE'}</div></span>` +
    `${rTxt(e)}${pill(e)}</div>`).join('') +
    `<div class="muted" style="font-size:10.5px;margin-top:6px">* Win rate e R médio calculados apenas sobre chamadas preenchidas (TP1/TP2/SL).</div>`;
}

/* ---------------- AUDITOR: máquina de estados anti flip-flop ---------------- */
function rankCmp(a, b) {
  return b.score - a.score ||
    (a.mode === 'NOW' ? 0 : 1) - (b.mode === 'NOW' ? 0 : 1) ||
    a.distPct - b.distPct ||
    b.rr - a.rr;
}
function eligibleCall(cand) {
  if (!cand) return false;
  if (cand.score < MIN_SCORE) return false;
  if (cand.plan.mode === 'LIMIT' && (cand.plan.distPct || 0) > 1.2) return false;
  return true;
}
function limitTtl(tf) { return LIMIT_TTL[tf] || 24; }
// Encerramento INTELIGENTE da chamada (sem drift de preço):
//  - LIMIT não preenchida expira após LIMIT_TTL velas DO SEU TF (validade
//    programada da ordem, como numa corretora) — o preço se afastar sozinho
//    NÃO cancela nem troca a recomendação;
//  - Invalidação só ESTRUTURAL, avaliada nas velas FECHADAS do TF da chamada:
//    tendência virar contra a direção, ou fechamento além do stop.
//  - Preenchida/AGORA: encerra só pelo desfecho (evaluateEntry: TP/SL).
function incumbentStatus(e, bySymbol, closedBySymbol) {
  const resClosed = closedBySymbol && closedBySymbol[e.symbol] && closedBySymbol[e.symbol][e.tf];
  const res = bySymbol && bySymbol[e.symbol] && bySymbol[e.symbol][e.tf];
  const closedCandles = (resClosed && resClosed.candles) || (res && res.candles) || [];
  if (resClosed) {
    const opposite = e.dir === 'LONG' ? resClosed.trend === 'BAIXA' : resClosed.trend === 'ALTA';
    if (opposite) return 'invalidated';
    const cp = resClosed.meta.last_close;
    if (e.dir === 'LONG' && cp < e.sl) return 'invalidated';
    if (e.dir === 'SHORT' && cp > e.sl) return 'invalidated';
  }
  if (e.mode === 'LIMIT' && !e.filled) {
    const ageCandles = closedCandles.filter(k => k.time > e.candleTime).length;
    if (ageCandles > limitTtl(e.tf)) return 'expired';
  }
  return 'alive';
}
// Confirmação progressiva: conta FECHAMENTOS consecutivos da mesma zona
// (épocas novas do TF candidato). Persistida para sobreviver ao reload.
function loadStreak() {
  if (state.auditStreak) return state.auditStreak;
  try {
    const s = JSON.parse(localStorage.getItem(STREAK_KEY) || 'null');
    if (s && s.key) state.auditStreak = s;
  } catch (e) {}
  return state.auditStreak;
}
function saveStreak(s) {
  state.auditStreak = s;
  try {
    if (s) localStorage.setItem(STREAK_KEY, JSON.stringify(s));
    else localStorage.removeItem(STREAK_KEY);
  } catch (e) {}
}
function auditCycle(bySymbol, closedBySymbol, epochs) {
  // bySymbol = análises com vela em formação (desfechos ao vivo: TP/SL/fill).
  // closedBySymbol = análises SÓ com velas fechadas (decisões do auditor) —
  // idênticas dentro da mesma vela, imunes ao ruído tick a tick.
  // epochs = { "SYM|tf": tempo do último fechamento } de cada TF auditado.
  closedBySymbol = closedBySymbol || bySymbol || {};
  epochs = epochs || {};

  // 1) Desfechos naturais das chamadas abertas (TP/SL/preenchimento)
  const beforeActive = new Set(loadJournal().filter(e => e.status === 'ACTIVE').map(e => e.key));
  evaluateJournalMulti(bySymbol);
  loadJournal().filter(e => beforeActive.has(e.key) && e.status !== 'ACTIVE').forEach(notifyOutcome);

  // 2) Incumbente = chamada ativa (se houver); encerra só por motivo estrutural
  let j = loadJournal();
  let inc = [...j].reverse().find(e => e.status === 'ACTIVE') || null;
  let event = null;
  if (inc) {
    const st = incumbentStatus(inc, bySymbol, closedBySymbol);
    if (st === 'invalidated' || st === 'expired') {
      inc.status = st === 'invalidated' ? 'INVALIDATED' : 'EXPIRED';
      inc.achievedR = 0; inc.closedAt = Date.now();
      saveJournal(j);
      event = { type: st, entry: inc };
      const sk = loadStreak();
      if (sk && sk.key === incZoneKey(inc)) saveStreak(null); // zona encerrada não se reconfirma sozinha
      inc = null;
    }
  }

  // 3) Varredura global sobre velas FECHADAS (símbolos × timeframes auditados)
  const picks = Object.entries(closedBySymbol || {}).map(([sym, byTf]) => pickNextTrade(byTf, sym));
  const cands = picks.flatMap(p => p.candidates.map(c => ({ ...c, symbol: p.symbol })));
  cands.sort(rankCmp);
  const best = cands[0] || null;
  let nearest = null;
  picks.forEach(p => {
    if (p.nearestMiss && (!nearest || p.nearestMiss.distPct < nearest.distPct)) {
      nearest = { ...p.nearestMiss, symbol: p.symbol };
    }
  });
  state.auditCands = cands; state.auditBest = best; state.auditNearest = nearest;

  // 4) Épocas: quais TFs fecharam vela nova desde a última decisão?
  const advanced = new Set();
  Object.entries(epochs).forEach(([k, t]) => {
    if (state.auditEpochs[k] !== t) { advanced.add(k); state.auditEpochs[k] = t; }
  });

  // 5) Confirmação em FECHAMENTOS da mesma zona (LIMIT: 2; NOW: o próprio
  //    fechamento já é o filtro — nada de reação a tick intra-vela).
  let streak = loadStreak();
  let confirmed = false;
  if (best && eligibleCall(best)) {
    const zk = zoneKeyOf(best);
    const bKey = best.symbol + '|' + best.tf;
    const bEpoch = epochs[bKey];
    if (!streak || streak.key !== zk) {
      streak = { key: zk, count: 1, symTf: bKey, lastEpoch: bEpoch };
      saveStreak(streak);
    } else if (advanced.has(bKey) && streak.lastEpoch !== bEpoch) {
      streak.count += 1; streak.lastEpoch = bEpoch;
      saveStreak(streak);
    }
    confirmed = best.plan.mode === 'NOW' || streak.count >= CONFIRM_EPOCHS;
  } else if (streak && advanced.has(streak.symTf)) {
    saveStreak(null); streak = null; // a zona sumiu num fechamento: confirmação zera
  }
  state.auditConfirmed = confirmed;

  // 6) Decisão — SEM incumbente: fala só com candidato elegível CONFIRMADO.
  //    COM incumbente LIMIT não preenchida: troca apenas por AGORA confirmado
  //    decisivamente superior (+UPGRADE_MARGIN) após a chamada ter vivido
  //    pelo menos 2 fechamentos do TF dela.
  if (!inc) {
    if (best && confirmed) {
      inc = commitCall(best);
      event = { type: 'call', entry: inc };
    }
  } else if (best && confirmed && !inc.filled && best.plan.mode === 'NOW' &&
             best.score >= inc.score + UPGRADE_MARGIN && zoneKeyOf(best) !== incZoneKey(inc)) {
    const incClosed = closedBySymbol[inc.symbol] && closedBySymbol[inc.symbol][inc.tf];
    const incAge = incClosed ? incClosed.candles.filter(k => k.time > inc.candleTime).length : 99;
    if (incAge >= 2) {
      const jj = loadJournal();
      const old = jj.find(e => e.key === inc.key);
      if (old) { old.status = 'REPLACED'; old.achievedR = 0; old.closedAt = Date.now(); saveJournal(jj); }
      if (streak && streak.key === incZoneKey(inc)) saveStreak(null);
      inc = commitCall(best);
      event = { type: 'upgrade', entry: inc };
    }
  }

  state.incumbent = loadJournal().reverse().find(e => e.status === 'ACTIVE') || null;
  if (event) notifyAudit(event);
  return event;
}
function notifyOutcome(e) {
  const sym = baseAsset(e.symbol);
  let title = '', body = '', kind = 'info';
  if (e.status === 'TP2') { title = '✓ Gain atingido!'; body = `${sym} ${e.tf} ${e.dir} · +${e.achievedR.toFixed(2)}R · Entrada $${fmtP(e.entry)} → Gain $${fmtP(e.tp2)}`; kind = 'long'; }
  else if (e.status === 'SL') { title = '✗ Stop atingido'; body = `${sym} ${e.tf} ${e.dir} · −1R · Entrada $${fmtP(e.entry)}`; kind = 'short'; }
  else if (e.status === 'TP1') { title = '✓ TP1 garantido'; body = `${sym} ${e.tf} ${e.dir} · +${e.achievedR.toFixed(2)}R travados`; kind = 'ok'; }
  else return;
  toast(title, body, kind);
  if (state.alertsOn) { beep(); notifyBrowser('BTC Vision — ' + title, body); }
}
function notifyAudit(ev) {
  const e = ev.entry, sym = baseAsset(e && e.symbol);
  if (ev.type === 'call') {
    const msg = `${e.symbol} ${e.tf} · ${e.dir} · ${e.mode === 'NOW' ? 'ENTRADA AGORA' : 'LIMITE'} · Score ${e.score} (${e.grade}) · E $${fmtP(e.entry)} · SL $${fmtP(e.sl)} · Gain $${fmtP(e.tp2)}`;
    toast('🎯 Nova chamada do auditor', msg, e.dir === 'LONG' ? 'long' : 'short');
    if (state.alertsOn) { beep(); notifyBrowser('BTC Vision — nova chamada', msg); }
  } else if (ev.type === 'upgrade') {
    toast('🔄 Auditor atualizou a chamada', `${e.symbol} ${e.tf} ${e.dir} · oportunidade superior detectada · Score ${e.score}`, 'ok');
    if (state.alertsOn) beep();
  } else if (ev.type === 'invalidated') {
    toast('⌛ Chamada encerrada', `${sym} ${e.tf} ${e.dir} invalidada pelo auditor (o preço se afastou) — nenhuma entrada foi feita.`, 'info');
  } else if (ev.type === 'expired') {
    toast('⌛ Chamada expirada', `${sym} ${e.tf} ${e.dir} expirou sem tocar a zona (nada foi executado).`, 'info');
  }
}

/* ---------------- carregamento principal (auditor + gráfico) ---------------- */
async function load() {
  if (state.loading) return;
  state.loading = true;
  document.body.classList.add('busy');
  setStatus('🛡️ Auditor varrendo o mercado…');
  try {
    const auditSymbols = [...AUDIT_BASE]; // somente BTC/USDT
    const tasks = [], seen = new Set();
    const addTask = (sym, tf) => {
      const k = sym + '|' + tf;
      if (!seen.has(k)) { seen.add(k); tasks.push([sym, tf]); }
    };
    auditSymbols.forEach(sym => { AUDIT_TFS.forEach(tf => addTask(sym, tf)); addTask(sym, '1d'); });
    addTask(state.symbol, state.tf);

    const fetchOne = async ([sym, tf]) => {
      try {
        const c = await fetchKlines(sym, tf, state.limit);
        return [sym, tf, c];
      } catch (e) { return [sym, tf, null]; }
    };
    const [pairs, ticker] = await Promise.all([
      Promise.all(tasks.map(fetchOne)),
      fetchTicker24h(state.symbol).catch(() => null),
    ]);
    const bySymbol = {}, closedBySymbol = {}, epochs = {};
    pairs.forEach(([sym, tf, c]) => {
      if (!c) return;
      (bySymbol[sym] = bySymbol[sym] || {})[tf] = analyze(c, tf, state.swing);
      // Auditoria: SÓ velas fechadas (descarta a vela em formação). Dentro da
      // mesma vela o resultado é idêntico a cada vigília — a recomendação
      // só pode mudar quando uma vela FECHA, nunca por tick intra-vela.
      if (AUDIT_TFS.includes(tf) || tf === '1d') {
        const closed = c.slice(0, -1);
        if (closed.length > 50) {
          (closedBySymbol[sym] = closedBySymbol[sym] || {})[tf] = analyze(closed, tf, state.swing);
          epochs[sym + '|' + tf] = closed[closed.length - 1].time;
        }
      }
    });
    const byTf = bySymbol[state.symbol] || {};
    const res = byTf[state.tf];
    if (!res) throw new Error('sem dados para ' + state.symbol + ' ' + state.tf + ' (tente novamente)');

    state.bySymbol = bySymbol;
    auditCycle(bySymbol, closedBySymbol, epochs); // decide/mantém a chamada ANTES de renderizar

    const higherFor = tf => LADDER.slice(LADDER.indexOf(tf) + 1)
      .map(t => byTf[t]).filter(Boolean)
      .map(x => ({ tf: x.meta.tf, trend: x.trend }));
    const score = scoreSetup(res, higherFor(state.tf));
    const multi = ['1h', '4h', '1d'].map(tf => ({ tf, trend: byTf[tf] ? byTf[tf].trend : '—' }));

    state.candles = res.candles; state.results = byTf; state.result = res;
    state.multi = multi; state.ticker = ticker; state.lastScore = score;
    state.decision = state.auditBest ? { chosen: state.auditBest } : null;

    renderTicker(ticker);
    renderTiles(res);
    renderVerdict(res, score);
    renderAuditor();
    renderBoleta(res, score);
    renderMulti(res, multi);
    renderStruct(res);
    renderRisk(res);
    updateChart(res);
    renderJournal();

    const inc = state.incumbent;
    setStatus(inc
      ? `🛡️ Chamada ativa: ${inc.symbol} ${inc.tf} ${inc.dir} (score ${inc.score}) · níveis travados no fechamento · atualizado às ${new Date().toLocaleTimeString('pt-BR')}`
      : `🛡️ Em vigília — decisões só no fechamento das velas${state.auditBest ? ` · candidato em observação score ${state.auditBest.score}` : ''} · atualizado às ${new Date().toLocaleTimeString('pt-BR')}`);
    setConn(true);
  } catch (e) {
    setStatus('Falha ao obter dados da Binance: ' + e.message, true);
    setConn(false);
  } finally {
    state.loading = false;
    document.body.classList.remove('busy');
  }
}

/* ---------------- vigília contínua / relógio ---------------- */
let autoTimer = null;
function restartAuto() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
  if (state.autoSec > 0) {
    autoTimer = setInterval(() => { if (!document.hidden) load(); }, state.autoSec * 1000);
  }
}
function startClock() {
  const tick = () => {
    $('clock').textContent = new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false });
    const last = state.candles[state.candles.length - 1];
    if (!last) return;
    let ms = last.time + TF_MIN[state.tf] * 60000 - Date.now();
    if (ms < 0) ms = 0;
    const s = Math.floor(ms / 1000);
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('countdown').textContent = TF_MIN[state.tf] >= 1440 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  tick();
  setInterval(tick, 1000);
}

/* ---------------- copiar / navegação / expandir ---------------- */
function planToText(symbol, tf, p, sc) {
  return [
    `${symbol} · ${tf} · ${p.direction} (${p.poi_kind})`,
    p.mode === 'NOW' ? 'Modo: ENTRADA AGORA (a mercado)' : `Modo: ordem limite em $${fmtP(p.entry)} (a ${(p.distPct || 0).toFixed(2)}% do preço)`,
    `Entrada: $${fmtP(p.entry)}`,
    `SL: $${fmtP(p.sl)}`,
    `TP1: $${fmtP(p.tp1)}`,
    `Gain (TP2): $${fmtP(p.tp2)}`,
    `RR: 1:${p.rr.toFixed(2)}${sc && sc.grade && sc.grade !== '—' ? ` · Score ${sc.score} (${sc.grade})` : ''}`,
  ].join('\n');
}
function copyText(txt) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt)
      .then(() => toast('Boleta copiada', 'Cole no seu app de trading.', 'ok'))
      .catch(() => toast('Boleta', txt.replace(/\n/g, ' · '), 'info'));
  } else {
    toast('Boleta', txt.replace(/\n/g, ' · '), 'info');
  }
}
function copyPlan() {
  // Copia SOMENTE a chamada cometida do auditor (nunca o plano instantâneo
  // do TF em tela, que oscila a cada tick).
  const inc = state.incumbent;
  if (!inc) { toast('Sem chamada ativa', 'O auditor está em vigília — nenhuma recomendação para copiar.', 'info'); return; }
  copyText(planToText(inc.symbol, inc.tf, incumbentAsPlan(inc), inc));
}
function incumbentAsPlan(e) {
  return {
    direction: e.dir, poi_kind: e.poi, mode: e.mode, distPct: 0,
    entry: e.entry, sl: e.sl, tp1: e.tp1, tp2: e.tp2, rr: e.rr,
  };
}
function setTf(tf) {
  if (!TFS.includes(tf)) return;
  state.tf = tf;
  state.fitNext = true;
  document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b.dataset.tf === tf));
  savePrefs();
  load();
}
function gotoCall(symbol, tf) {
  // Foco absoluto em BTC/USDT: só o timeframe da chamada pode mudar.
  state.symbol = 'BTCUSDT';
  if (tf && TFS.includes(tf)) state.tf = tf;
  state.fitNext = true;
  document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b.dataset.tf === state.tf));
  savePrefs();
  load();
}
function syncExpandBtn() {
  const on = !!document.fullscreenElement || document.body.classList.contains('chart-focus');
  const b = $('expandBtn');
  if (b) b.textContent = on ? '⛶ Recolher' : '⛶ Expandir';
}
function toggleExpand() {
  const card = $('chartCard');
  if (document.fullscreenElement) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    document.body.classList.remove('chart-focus');
    syncExpandBtn();
    setTimeout(() => drawTradeOverlay(), 80);
    return;
  }
  if (document.body.classList.contains('chart-focus')) {
    document.body.classList.remove('chart-focus');
    syncExpandBtn();
    setTimeout(() => drawTradeOverlay(), 80);
    return;
  }
  const fallback = () => {
    document.body.classList.add('chart-focus');
    syncExpandBtn();
    setTimeout(() => drawTradeOverlay(), 80);
  };
  try {
    if (card.requestFullscreen) {
      const pr = card.requestFullscreen();
      if (pr && pr.catch) pr.catch(fallback);
    } else fallback();
  } catch (e) { fallback(); }
}

/* ---------------- init ---------------- */
if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', () => {
  // Erros ficam VISÍVEIS na tela (nunca mais "dados sumiram" em silêncio).
  window.addEventListener('error', e => {
    try { setStatus('⚠️ Erro detectado: ' + (e.message || 'desconhecido') + ' — se os dados não carregarem, recarregue com Ctrl+F5.', true); } catch (_) {}
  });
  // Failsafe: garante o início do ciclo do auditor mesmo se algo na UI falhar.
  setTimeout(() => { if (!state.result) load(); }, 4000);
  loadPrefs();
  const prefs = state._prefs || {};

  if (prefs.balance != null) $('balance').value = prefs.balance;
  if (prefs.riskPct != null) $('riskPct').value = prefs.riskPct;
  const ovMap = { ovOB: 'ob', ovFVG: 'fvg', ovLiq: 'liq', ovBOS: 'bos', ovEMA: 'ema', ovVWAP: 'vwap' };
  Object.entries(ovMap).forEach(([id, key]) => { $(id).checked = !!state.overlays[key]; });
  document.querySelectorAll('.tf-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tf === state.tf));

  document.querySelectorAll('.tf-btn').forEach(btn => {
    btn.addEventListener('click', () => setTf(btn.dataset.tf));
  });
  Object.entries(ovMap).forEach(([id, key]) => {
    $(id).addEventListener('change', e => {
      state.overlays[key] = e.target.checked;
      savePrefs();
      if (state.result) updateChart(state.result);
    });
  });
  $('alertsBtn').addEventListener('click', async () => {
    state.alertsOn = !state.alertsOn;
    $('alertsBtn').classList.toggle('on', state.alertsOn);
    if (state.alertsOn) {
      if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (e) {}
      }
      beep();
      toast('Alertas ativados', 'Você será avisado (toast + notificação + som) quando o auditor fizer uma chamada ou ela tiver desfecho.', 'ok');
    } else {
      toast('Alertas desativados', 'Notificações sonoras desligadas.', 'info');
    }
  });
  $('refreshBtn').addEventListener('click', () => load());
  $('balance').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('riskPct').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('jrClear').addEventListener('click', () => {
    saveJournal([]);
    saveStreak(null);
    state.incumbent = null;
    renderJournal();
    renderAuditor();
    toast('Diário limpo', 'O histórico de chamadas foi apagado deste navegador.', 'info');
  });
  $('boleta').addEventListener('click', e => { if (e.target.id === 'copyBtn') copyPlan(); });
  $('decisionCard').addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'goto') gotoCall(btn.dataset.symbol, btn.dataset.tf);
    if (btn.dataset.action === 'copy') {
      const inc = state.incumbent;
      if (inc) copyText(planToText(inc.symbol, inc.tf, incumbentAsPlan(inc), inc));
    }
  });
  $('expandBtn').addEventListener('click', toggleExpand);
  $('chart').addEventListener('dblclick', toggleExpand);
  document.addEventListener('fullscreenchange', () => {
    syncExpandBtn();
    setTimeout(() => drawTradeOverlay(), 80);
  });

  renderJournal();
  startClock();
  restartAuto();

  loadLW(err => {
    if (!err && window.LightweightCharts) {
      try {
        initChart();
        $('chartMsg').hidden = true;
        if (state.result) updateChart(state.result);
      } catch (e) {
        showChartMsg('Erro ao inicializar o gráfico: ' + e.message + '. Os painéis ao lado continuam funcionando.');
      }
    } else {
      showChartMsg('Não foi possível carregar o gráfico (CDN indisponível). Verifique sua conexão — os painéis ao lado continuam funcionando normalmente.');
    }
  });

  load();
});

// Exporta para testes em Node (inofensivo no navegador).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    evaluateEntry, incumbentStatus, rankCmp, eligibleCall, auditCycle, commitCall,
    zoneKeyOf, incZoneKey, limitTtl, loadStreak, saveStreak,
    MIN_SCORE, UPGRADE_MARGIN, CONFIRM_EPOCHS, LIMIT_TTL, AUDIT_TFS, loadJournal, saveJournal, state,
  };
}
