/*
 * app.js — BTC Institutional Vision · Terminal SMC
 * Gráfico TradingView (Lightweight Charts) + decisão automática do próximo
 * trade (varre 5m–4h, ranqueia por score e plota a operação completa),
 * veredito com score de confluência, calculadora de risco, diário de sinais
 * com estatísticas e alertas automáticos.
 */
const TFS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const TF_MIN = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
const DECISION_TFS = ['5m', '15m', '30m', '1h', '4h'];
const LADDER = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const YELLOW = '#F0B90B', GREEN = '#0ecb81', RED = '#f6465d', PURPLE = '#b18cff';
const PREF_KEY = 'biv_prefs_v1', JR_KEY = 'biv_journal_v1';

const state = {
  symbol: 'BTCUSDT', tf: '15m', swing: 5, limit: 300,
  overlays: { ob: true, fvg: true, liq: true, bos: true, ema: true, vwap: true },
  alertsOn: false, autoSec: 30, loading: false,
  candles: [], result: null, results: {}, multi: [], ticker: null, lastScore: null,
  decision: null, lastNotifyAt: 0,
  chart: null, series: {}, priceLines: [], lwReady: false, fitNext: true,
  prevPrice: null, audioCtx: null,
};
const $ = id => document.getElementById(id);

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
      symbol: state.symbol, tf: state.tf, swing: state.swing,
      overlays: state.overlays, autoSec: state.autoSec,
      balance: $('balance') ? $('balance').value : 1000,
      riskPct: $('riskPct') ? $('riskPct').value : 1,
    }));
  } catch (e) {}
}
function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) {}
  if (p.overlays) Object.assign(state.overlays, p.overlays);
  if (p.symbol) state.symbol = p.symbol;
  if (p.tf && TFS.includes(p.tf)) state.tf = p.tf;
  if (p.swing) state.swing = +p.swing;
  if (p.autoSec != null) state.autoSec = +p.autoSec;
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
  if (res.plan.valid) {
    addLine(res.plan.entry, YELLOW, 'Entrada', LS.Solid);
    addLine(res.plan.sl, RED, 'SL', LS.Solid);
    addLine(res.plan.tp1, PURPLE, 'TP1', LS.Solid);
    addLine(res.plan.tp2, GREEN, 'Gain', LS.Solid);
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

/* ---------------- overlay: operação completa plotada ---------------- */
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
    const dec = state.decision;
    if (!dec || !dec.chosen || dec.chosen.tf !== state.tf) return;
    const p = dec.chosen.plan;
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
    // Zonas: ganho (verde) e risco (vermelho)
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
    // Rótulos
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
  const card = $('verdictCard');
  const p = res.plan;
  card.classList.remove('is-long', 'is-short');
  if (p.valid) {
    card.classList.add(p.direction === 'LONG' ? 'is-long' : 'is-short');
    $('verdictState').textContent = p.direction;
    $('verdictSub').textContent = `${p.poi_kind} · ${p.mode === 'NOW' ? 'entrada agora (a mercado)' : 'ordem limite programada'} · alavancagem ${p.leverage}`;
  } else {
    $('verdictState').textContent = 'AGUARDAR';
    $('verdictSub').textContent = p.boleta.replace('AGUARDAR — ', '');
  }
  $('scoreNum').textContent = score.valid ? score.score : '–';
  $('scoreGrade').textContent = score.grade;
  const fill = $('scoreBarFill');
  fill.style.width = (score.valid ? score.score : 0) + '%';
  fill.className = 'score-fill ' + (!score.valid ? '' : score.score >= 70 ? 't-high' : score.score >= 45 ? 't-mid' : 't-low');
  $('scoreReasons').innerHTML = score.items.map(it =>
    `<li class="${it.ok ? 'ok' : 'no'}"><span class="ic">${it.ok ? '✓' : '✗'}</span><span>${it.label}</span>` +
    (it.pts != null ? `<span class="pts">${it.pts}/${it.max}</span>` : '') + `</li>`).join('');
}
function renderBoleta(res, score) {
  const p = res.plan, el = $('boleta');
  if (!p.valid) {
    el.innerHTML = `<div class="wait-box">⏳ ${p.boleta}</div>`;
    return;
  }
  const price = res.meta.last_close;
  const dist = lvl => ((lvl - price) / price * 100);
  const notes = (p.notes || []).map(n => `<div class="warn-note">⚠️ ${n}</div>`).join('');
  const lvl = (label, val, color, sub) =>
    `<div class="plan-lvl"><div class="label" style="color:${color}">${label}</div>` +
    `<div class="value mono">$${fmtP(val)}</div><div class="sub mono">${sub}</div></div>`;
  const modeLine = p.mode === 'NOW'
    ? `<div class="mode-line now"><span class="mode-dot"></span><span><b>ENTRADA AGORA</b> — preço dentro da zona (${p.poi_kind}). Entrada <b>a mercado</b>, no preço atual.</span></div>`
    : `<div class="mode-line limit"><span class="mode-dot"></span><span><b>ENTRADA PROGRAMADA</b> — ordem <b>limite</b> em $${fmtP(p.entry)} (${(p.distPct || 0).toFixed(2)}% do preço atual). Só executa se o preço voltar à zona.</span></div>`;
  el.innerHTML =
    `<div class="card plan-card ${p.direction === 'LONG' ? 'long' : 'short'}">
      <div class="plan-head">
        <span class="badge ${p.direction === 'LONG' ? 'badge-long' : 'badge-short'}">${p.direction}</span>
        <span class="plan-meta">${state.symbol} · ${state.tf} · ${p.poi_kind}</span>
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
        <span>Score <b class="mono">${score.valid ? score.score + ' · ' + score.grade : '–'}</b></span>
      </div>
    </div>${notes}`;
}
function renderDecision(dec) {
  const el = $('decisionCard');
  if (!dec || !dec.chosen) {
    const near = dec && dec.nearestMiss
      ? `<div class="dec-near">⚠ Mais próximo: <b>${dec.nearestMiss.tf}</b> · ${dec.nearestMiss.kind} a ${dec.nearestMiss.distPct.toFixed(2)}% do preço (ainda não é um trade válido).</div>`
      : '';
    el.innerHTML =
      `<div class="label" style="margin-bottom:8px">🎯 Próximo trade · decisão automática</div>
       <div class="dec-wait">⏳ <b>AGUARDAR</b> — nenhum setup válido (RR ≥ 1:2) nos timeframes 5m–4h neste momento.${near}
       <div class="dec-sub">A decisão é reavaliada a cada atualização — com os 🔔 Alertas ligados, você é avisado assim que houver um próximo trade.</div></div>`;
    return;
  }
  const c = dec.chosen, p = c.plan;
  const onChart = c.tf === state.tf;
  const lvl = (label, val, color) =>
    `<div class="plan-lvl"><div class="label" style="color:${color}">${label}</div>` +
    `<div class="value mono">$${fmtP(val)}</div></div>`;
  const others = dec.candidates.slice(1, 4)
    .map(x => `${x.tf} ${x.plan.direction} · score ${x.score}`).join(' · ');
  el.innerHTML =
    `<div class="dec-head">
       <div class="label">🎯 Próximo trade recomendado</div>
       <span class="dec-tf mono">${c.tf}</span>
     </div>
     <div class="dec-main">
       <span class="badge ${p.direction === 'LONG' ? 'badge-long' : 'badge-short'}">${p.direction}</span>
       <span class="dec-mode ${p.mode === 'NOW' ? 'now' : 'limit'}">${p.mode === 'NOW' ? '⚡ ENTRADA AGORA — a mercado' : '🎯 PROGRAMADA — ordem limite'}</span>
     </div>
     <div class="dec-grid">
       ${lvl('Entrada', p.entry, YELLOW)}
       ${lvl('Stop Loss', p.sl, RED)}
       ${lvl('TP1', p.tp1, PURPLE)}
       ${lvl('Gain (TP2)', p.tp2, GREEN)}
     </div>
     <div class="dec-meta">Risco/Retorno <b class="mono" style="color:var(--yellow)">1:${p.rr.toFixed(2)}</b> · Score <b class="mono">${c.score} (${c.grade})</b> · ${p.mode === 'NOW' ? 'Preço atual dentro da zona' : 'A ' + Number(p.distPct || 0).toFixed(2) + '% do preço atual'} · ${onChart ? '<b style="color:var(--green)">Operação plotada no gráfico ✓</b>' : '<b>Toque em “Ver no gráfico” para plotar</b>'}</div>
     <div class="dec-actions">
       <button class="btn-mini" data-action="goto" data-tf="${c.tf}">📊 Ver no gráfico (${c.tf})</button>
       <button class="btn-mini" data-action="copy">⎘ Copiar boleta</button>
     </div>
     ${others ? `<div class="dec-cands">Outros candidatos avaliados: ${others}</div>` : ''}`;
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
  if (state.decision && state.decision.chosen) {
    entry = state.decision.chosen.plan.entry;
    sl = state.decision.chosen.plan.sl;
    dir = state.decision.chosen.plan.direction;
  } else if (res.plan.valid) {
    entry = res.plan.entry; sl = res.plan.sl; dir = res.plan.direction;
  } else {
    entry = res.meta.last_close;
    dir = res.trend === 'BAIXA' ? 'SHORT' : 'LONG';
    const atr = res.meta.atr || entry * 0.005;
    sl = dir === 'LONG' ? entry - 1.5 * atr : entry + 1.5 * atr;
    sim = true;
  }
  const rc = riskCalculator(bal, rp, entry, sl, dir);
  $('riskNote').textContent = sim
    ? 'Simulação (sem trade decidido): entrada no preço atual, SL = 1,5× ATR.'
    : 'Aplicado ao próximo trade decidido.';
  $('rkRisk').textContent = fmtUsd(rc.riskUsdt);
  $('rkSize').textContent = rc.size ? rc.size.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—';
  $('rkNotional').textContent = fmtUsd(rc.notional);
  $('rkLev').textContent = rc.leverage ? rc.leverage.toFixed(2) + 'x' : '—';
  $('rkMargin').textContent = fmtUsd(rc.margin);
  $('rkLiq').textContent = rc.liqPrice ? '$' + fmtP(rc.liqPrice) : '—';
}

/* ---------------- diário de sinais ---------------- */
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
    if (e.dir === 'LONG') {
      if (k.low <= e.sl) { e.tp1Hit ? close('TP1', r1) : close('SL', -1); break; }
      if (k.high >= e.tp2) { close('TP2', r2); break; }
      if (k.high >= e.tp1 && !e.tp1Hit) { e.tp1Hit = true; changed = true; }
    } else {
      if (k.high >= e.sl) { e.tp1Hit ? close('TP1', r1) : close('SL', -1); break; }
      if (k.low <= e.tp2) { close('TP2', r2); break; }
      if (k.low <= e.tp1 && !e.tp1Hit) { e.tp1Hit = true; changed = true; }
    }
  }
  if (e.status === 'ACTIVE' && fut.length > 240) close('EXPIRED', e.tp1Hit ? r1 : 0);
  return changed;
}
function evaluateJournalMulti(byTf) {
  const j = loadJournal();
  let changed = false;
  j.forEach(e => {
    const r = byTf[e.tf];
    if (r && evaluateEntry(e, r.candles)) changed = true;
  });
  if (changed) saveJournal(j);
}
function addDecisionSignal(dec) {
  if (!dec || !dec.chosen) return false;
  const c = dec.chosen, p = c.plan;
  const last = c.res.candles[c.res.candles.length - 1];
  const key = `${state.symbol}|${c.tf}|${p.direction}|${p.entry.toFixed(4)}|${last.time}`;
  const j = loadJournal();
  if (j.some(e => e.key === key)) return false;
  j.push({
    key, symbol: state.symbol, tf: c.tf, dir: p.direction,
    entry: p.entry, sl: p.sl, tp1: p.tp1, tp2: p.tp2, rr: p.rr,
    score: c.score, grade: c.grade, poi: p.poi_kind, mode: p.mode || 'LIMIT',
    createdAt: Date.now(), candleTime: last.time,
    status: 'ACTIVE', tp1Hit: false, achievedR: null, closedAt: null,
  });
  saveJournal(j);
  return true;
}
function renderJournal() {
  const j = loadJournal();
  const closed = j.filter(e => e.status !== 'ACTIVE');
  const wins = closed.filter(e => e.achievedR != null && e.achievedR > 0).length;
  const wr = closed.length ? Math.round(wins / closed.length * 100) : null;
  const avgR = closed.length ? closed.reduce((a, e) => a + (e.achievedR || 0), 0) / closed.length : null;
  const open = j.filter(e => e.status === 'ACTIVE').length;
  $('jrStats').innerHTML =
    `<span class="chip">Sinais <b>${j.length}</b></span>` +
    `<span class="chip">Abertos <b>${open}</b></span>` +
    `<span class="chip">Win rate <b class="${wr == null ? '' : wr >= 50 ? 'pos' : 'neg'}">${wr == null ? '—' : wr + '%'}</b></span>` +
    `<span class="chip">R médio <b class="${avgR == null ? '' : avgR > 0 ? 'pos' : 'neg'}">${avgR == null ? '—' : (avgR > 0 ? '+' : '') + avgR.toFixed(2)}</b></span>`;
  if (!j.length) {
    $('jrList').innerHTML = '<div class="muted">Nenhum sinal registrado ainda. O próximo trade decidido entra aqui automaticamente.</div>';
    return;
  }
  const pill = e => e.status === 'ACTIVE'
    ? (e.tp1Hit ? '<span class="st-pill st-TP1">TP1 ✓</span>' : '<span class="st-pill st-ACTIVE">ATIVO</span>')
    : `<span class="st-pill st-${e.status}">${e.status}</span>`;
  const rTxt = e => e.achievedR == null ? `<span class="jr-r zero">há ${ago(e.createdAt)}</span>`
    : `<span class="jr-r ${e.achievedR > 0 ? 'pos' : e.achievedR < 0 ? 'neg' : 'zero'}">${e.achievedR > 0 ? '+' : ''}${e.achievedR.toFixed(2)}R</span>`;
  $('jrList').innerHTML = j.slice(-8).reverse().map(e =>
    `<div class="row-item"><span class="badge ${e.dir === 'LONG' ? 'badge-long' : 'badge-short'}" style="font-size:10.5px;padding:3px 8px">${e.dir === 'LONG' ? 'LONG' : 'SHORT'}</span>` +
    `<span class="grow"><span class="main mono" style="font-size:12px">${baseAsset(e.symbol)} · ${e.tf}</span>` +
    `<div class="sub mono">E $${fmtP(e.entry)} → $${fmtP(e.tp2)} · score ${e.score} (${e.grade}) · ${e.mode === 'NOW' ? 'AGORA' : 'LIMITE'}</div></span>` +
    `${rTxt(e)}${pill(e)}</div>`).join('');
}

/* ---------------- alerta do próximo trade ---------------- */
function notifyDecision(cand) {
  const now = Date.now();
  if (now - (state.lastNotifyAt || 0) < 90000) return; // cooldown anti-spam
  state.lastNotifyAt = now;
  const p = cand.plan;
  toast('🎯 Próximo trade decidido',
    `${state.symbol} · ${cand.tf} · ${p.direction} · ${p.mode === 'NOW' ? 'ENTRADA AGORA (a mercado)' : 'ordem limite programada'} · Score ${cand.score} (${cand.grade}) · ` +
    `Entrada $${fmtP(p.entry)} · SL $${fmtP(p.sl)} · Gain $${fmtP(p.tp2)}`,
    p.direction === 'LONG' ? 'long' : 'short');
  if (state.alertsOn) {
    beep();
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification('BTC Vision — próximo trade', {
          body: `${state.symbol} ${cand.tf} ${p.direction} · ${p.mode === 'NOW' ? 'AGORA' : 'LIMITE'} · Score ${cand.score} · Entrada $${fmtP(p.entry)} · SL $${fmtP(p.sl)} · Gain $${fmtP(p.tp2)}`,
        });
      } catch (e) {}
    }
  }
}

/* ---------------- carregamento principal (multi-timeframe) ---------------- */
async function load() {
  if (state.loading) return;
  state.loading = true;
  document.body.classList.add('busy');
  setStatus('Analisando todos os timeframes na Binance…');
  try {
    const needTfs = [...new Set([state.tf, ...DECISION_TFS, '1h', '4h', '1d'])];
    const fetchOne = async tf => {
      try {
        const c = await fetchKlines(state.symbol, tf, state.limit);
        return [tf, analyze(c, tf, state.swing)];
      } catch (e) { return [tf, null]; }
    };
    const [pairs, ticker] = await Promise.all([
      Promise.all(needTfs.map(fetchOne)),
      fetchTicker24h(state.symbol).catch(() => null),
    ]);
    const byTf = {};
    pairs.forEach(([tf, r]) => { if (r) byTf[tf] = r; });
    const res = byTf[state.tf];
    if (!res) throw new Error('sem dados para o timeframe ' + state.tf + ' (tente novamente)');

    const higherFor = tf => LADDER.slice(LADDER.indexOf(tf) + 1)
      .map(t => byTf[t]).filter(Boolean)
      .map(x => ({ tf: x.meta.tf, trend: x.trend }));
    const decision = pickNextTrade(byTf, state.symbol);
    const score = scoreSetup(res, higherFor(state.tf));
    const multi = ['1h', '4h', '1d'].map(tf => ({ tf, trend: byTf[tf] ? byTf[tf].trend : '—' }));

    state.candles = res.candles; state.results = byTf; state.result = res;
    state.multi = multi; state.ticker = ticker; state.lastScore = score; state.decision = decision;

    renderTicker(ticker);
    renderTiles(res);
    renderVerdict(res, score);
    renderDecision(decision);
    renderBoleta(res, score);
    renderMulti(res, multi);
    renderStruct(res);
    renderRisk(res);
    updateChart(res);

    evaluateJournalMulti(byTf);
    const added = addDecisionSignal(decision);
    renderJournal();
    if (added && decision.chosen) notifyDecision(decision.chosen);

    setStatus(`${state.symbol} · decisão: ${decision.chosen ? decision.chosen.tf + ' ' + decision.chosen.plan.direction + ' (score ' + decision.chosen.score + ')' : 'AGUARDAR'} · atualizado às ${new Date().toLocaleTimeString('pt-BR')}`);
    setConn(true);
  } catch (e) {
    setStatus('Falha ao obter dados da Binance: ' + e.message, true);
    setConn(false);
  } finally {
    state.loading = false;
    document.body.classList.remove('busy');
  }
}

/* ---------------- auto-refresh / relógio ---------------- */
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

/* ---------------- copiar boleta / navegação / expandir ---------------- */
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
  const res = state.result;
  if (!res || !res.plan.valid) return;
  copyText(planToText(state.symbol, state.tf, res.plan, state.lastScore));
}
function setTf(tf) {
  if (!TFS.includes(tf)) return;
  state.tf = tf;
  state.fitNext = true;
  document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b.dataset.tf === tf));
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
window.addEventListener('DOMContentLoaded', () => {
  loadPrefs();
  const prefs = state._prefs || {};

  $('symbolSel').value = state.symbol;
  $('swingRange').value = state.swing;
  $('swingVal').textContent = state.swing;
  $('autoSel').value = String(state.autoSec);
  if (prefs.balance != null) $('balance').value = prefs.balance;
  if (prefs.riskPct != null) $('riskPct').value = prefs.riskPct;
  const ovMap = { ovOB: 'ob', ovFVG: 'fvg', ovLiq: 'liq', ovBOS: 'bos', ovEMA: 'ema', ovVWAP: 'vwap' };
  Object.entries(ovMap).forEach(([id, key]) => { $(id).checked = !!state.overlays[key]; });
  document.querySelectorAll('.tf-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tf === state.tf));

  document.querySelectorAll('.tf-btn').forEach(btn => {
    btn.addEventListener('click', () => setTf(btn.dataset.tf));
  });
  $('symbolSel').addEventListener('change', e => {
    state.symbol = e.target.value;
    state.fitNext = true;
    state.prevPrice = null;
    savePrefs();
    load();
  });
  Object.entries(ovMap).forEach(([id, key]) => {
    $(id).addEventListener('change', e => {
      state.overlays[key] = e.target.checked;
      savePrefs();
      if (state.result) updateChart(state.result);
    });
  });
  $('swingRange').addEventListener('input', e => {
    state.swing = +e.target.value;
    $('swingVal').textContent = e.target.value;
  });
  $('swingRange').addEventListener('change', () => { savePrefs(); load(); });
  $('autoSel').addEventListener('change', e => {
    state.autoSec = +e.target.value;
    savePrefs();
    restartAuto();
  });
  $('alertsBtn').addEventListener('click', async () => {
    state.alertsOn = !state.alertsOn;
    $('alertsBtn').classList.toggle('on', state.alertsOn);
    if (state.alertsOn) {
      if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (e) {}
      }
      beep();
      toast('Alertas ativados', 'Você será avisado (toast + notificação + som) quando o motor decidir o próximo trade.', 'ok');
    } else {
      toast('Alertas desativados', 'Notificações sonoras desligadas.', 'info');
    }
  });
  $('analyzeBtn').addEventListener('click', () => load());
  $('balance').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('riskPct').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('jrClear').addEventListener('click', () => {
    saveJournal([]);
    renderJournal();
    toast('Diário limpo', 'O histórico de sinais foi apagado deste navegador.', 'info');
  });
  $('boleta').addEventListener('click', e => { if (e.target.id === 'copyBtn') copyPlan(); });
  $('decisionCard').addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'goto') setTf(btn.dataset.tf);
    if (btn.dataset.action === 'copy') {
      const c = state.decision && state.decision.chosen;
      if (c) copyText(planToText(state.symbol, c.tf, c.plan, c));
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
