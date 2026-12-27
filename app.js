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
const AUDIT_BASE = ['BTCUSDT']; // FOCO ABSOLUTO: somente BTC/USDT é analisado
const SWING = 5;             // sensibilidade SMC interna (visual) — NÃO é parâmetro do usuário
const VIGIL_SEC = 20;        // cadência fixa de vigília (segundos) — sempre ligado
const STREAK_KEY = 'biv_audit_streak_v1'; // legado (limpeza de migração no loadPrefs)
const COLH_KEY = 'biv_colheitadeira_v1';   // ciclos + guardas da COLHEITADEIRA
const COLH_TF = '1h';                      // timeframe de decisão da estratégia
const YELLOW = '#F0B90B', GREEN = '#0ecb81', RED = '#f6465d', PURPLE = '#b18cff';
const PREF_KEY = 'biv_prefs_v1', JR_KEY = 'biv_journal_v1';

const state = {
  symbol: 'BTCUSDT', tf: COLH_TF, swing: SWING, limit: 300,
  overlays: { ob: true, fvg: true, liq: true, bos: true, ema: true, vwap: true, bb: true, ema20: true, flush: true, sr: true, ops: true },
  srZones: [], chartOps: [], chartOpsKey: 0,
  cycleMargin: 200, colh: null, colhInfo: null,
  alertsOn: false, autoSec: VIGIL_SEC, loading: false,
  candles: [], result: null, results: {}, bySymbol: {}, multi: [], ticker: null,
  auditEpochs: {}, _lastEpoch1h: 0, failStreak: 0, nextRetryAt: 0,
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
      overlays: state.overlays, cycleMargin: state.cycleMargin,
      balance: $('balance') ? $('balance').value : 1000,
      riskPct: $('riskPct') ? $('riskPct').value : 1,
    }));
  } catch (e) {}
}
function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) {}
  if (p.overlays) Object.assign(state.overlays, p.overlays);
  if (p.cycleMargin > 0) state.cycleMargin = p.cycleMargin;
  // FOCO BTC: o ativo é sempre BTC/USDT — símbolo salvo em versões antigas é ignorado.
  state.symbol = 'BTCUSDT';
  // COLHEITADEIRA decide em 1h: o gráfico abre em 1h (os demais TFs são só visualização).
  state.tf = COLH_TF;
  // Migração: diário/streak do antigo auditor SMC são órfãos — remover de vez.
  try { localStorage.removeItem(JR_KEY); localStorage.removeItem(STREAK_KEY); } catch (e) {}
  // Sem margem salva: padrão coerente com a banca (20% — guarda diária calibrada no mesmo número).
  if (!(p.cycleMargin > 0) && parseFloat(p.balance) > 0) state.cycleMargin = Math.round(parseFloat(p.balance) * 0.2 * 100) / 100;
  // swing/vigília são internos do auditor (SWING/VIGIL_SEC): preferências antigas são ignoradas.
  state._prefs = p;
}

/* ---------------- gráfico (Lightweight Charts v4) ---------------- */
function loadLW(cb) {
  if (window.LightweightCharts) return cb();
  // SRI no CDN primário (hash do tarball oficial npm 4.2.3); reserva sem SRI p/ disponibilidade.
  const urls = [
    { src: 'https://unpkg.com/lightweight-charts@4.2.3/dist/lightweight-charts.standalone.production.js',
      integrity: 'sha384-stKllnUqA9AD0gsKCuUtf5XlqAW7PwIgDagoNsTWkjkBmJ/GZ/uHTgEBxdLV2VSK' },
    { src: 'https://cdnjs.cloudflare.com/ajax/libs/lightweight-charts/4.2.3/lightweight-charts.standalone.production.js' },
  ];
  let i = 0;
  const next = () => {
    if (i >= urls.length) return cb(new Error('CDN indisponível'));
    const u = urls[i++];
    const s = document.createElement('script');
    s.src = u.src;
    if (u.integrity) { s.integrity = u.integrity; s.crossOrigin = 'anonymous'; }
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
  S.ema20 = chart.addLineSeries({ color: '#4db3ff', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  S.bbU = chart.addLineSeries({ color: 'rgba(177,140,255,0.45)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  S.bbL = chart.addLineSeries({ color: 'rgba(177,140,255,0.45)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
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
  if (S.ema20) S.ema20.setData(state.overlays.ema20 && res.ema20 ? toLine(res.ema20) : []);
  if (S.bbU && res.bb) {
    S.bbU.setData(state.overlays.bb ? toLine(res.bb.upper) : []);
    S.bbL.setData(state.overlays.bb ? toLine(res.bb.lower) : []);
  }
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
  // COLHEITADEIRA: o gráfico (em 1h) plota a ESCADA do ciclo — base/C2/C3/C4,
  // preço médio preenchido e disjuntor — e nada mais como "recomendação".
  // Em outros TFs, nenhum nível de trade é desenhado (só SMC/BB/EMA20 como
  // leitura visual do operador).
  const cyc = activeColheitaCycle();
  const chip = $('chartCall');
  if (cyc && state.tf === COLH_TF) {
    const avg = cycleAvg(cyc);
    cyc.layers.forEach(l => {
      if (l.cancelled) return;
      const col = l.filled ? 'rgba(14,203,129,0.85)' : (l.name === 'C1' ? YELLOW : 'rgba(148,163,184,0.85)');
      addLine(l.price, col, l.name, l.filled ? LS.Solid : LS.Dashed);
    });
    if (avg != null) addLine(avg, '#4db3ff', 'MÉDIO', LS.Solid);
    addLine(cyc.sl, RED, 'DISJUNTOR', LS.Solid);
    if (cyc.trailActive && cyc.trailExtreme != null) {
      addLine(trailTriggerPrice(cyc), PURPLE, 'TRAIL', LS.Dotted);
    }
    chip.textContent = `🚜 Ciclo ${cyc.dir} · médio $${fmtP(avg != null ? avg : cyc.base)} · ${cycleFilledCount(cyc)}/4 camadas · disjuntor $${fmtP(cyc.sl)}${cyc.srZone ? ` · 🧱 ${cyc.srZone.grade} c/ ${cyc.srZone.role}` : ''}`;
    chip.className = 'chart-call mono on';
  } else if (cyc) {
    chip.textContent = `🚜 Ciclo ${cyc.dir} ativo no BTC 1h — volte para o 1h para ver a escada`;
    chip.className = 'chart-call mono';
  } else {
    const info = state.colhInfo;
    chip.textContent = state.tf === COLH_TF && info && info.rsi != null
      ? `🚜 Colheitadeira em vigília · RSI 1h ${info.rsi.toFixed(0)} · fecha ${info.dir === 'LONG' ? 'abaixo' : 'acima'} da banda $${fmtP(info.dir === 'LONG' ? info.bbLower : info.bbUpper)} p/ disparar`
      : '🚜 Colheitadeira em vigília — decisões só no fechamento do candle 1h';
    chip.className = 'chart-call mono';
  }
  if (state.overlays.sr && state.srZones && state.srZones.length) {
    const pxNow = c[c.length - 1].close;
    [...state.srZones].sort((a, b) => Math.abs(a.mid - pxNow) - Math.abs(b.mid - pxNow)).slice(0, 6).forEach(z => {
      const isRes = z.mid >= pxNow;
      const col = isRes ? 'rgba(246,70,93,0.5)' : 'rgba(14,203,129,0.5)';
      addLine(z.top, col, '', LS.Dotted, false);
      addLine(z.bottom, col, '', LS.Dotted, false);
      addLine(z.mid, col, isRes ? 'RESIST' : 'SUPORTE', LS.Dashed, false);
    });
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
  if (state.overlays.flush && state.tf === COLH_TF) {
    // Entradas históricas CONFLUENTES com S/R (Extremômetro PLENA/FORTE): é onde
    // a reversão teria armado — marcadas como VENDA/COMPRA programadas na zona.
    const zonesNow = state.srZones || [];
    const atrArrM = atrSMA(c.slice(0, -1), 14);
    let lastKeptIdx = -99;
    detectExtremeEvents(c.slice(0, -1)).slice(-14).forEach(p => {
      if (p.index - lastKeptIdx < 6) return;
      const conf = srConfluence(zonesNow, p.close, p.dir, atrArrM[p.index] || 0, { lo: c[p.index].low, hi: c[p.index].high });
      if (conf.grade !== 'PLENA' && conf.grade !== 'FORTE') return;
      lastKeptIdx = p.index;
      markers.push({
        time: t(c[p.index]),
        position: p.dir === 'SHORT' ? 'aboveBar' : 'belowBar',
        color: p.dir === 'SHORT' ? RED : GREEN,
        shape: 'circle', text: p.dir === 'SHORT' ? 'VENDA' : 'COMPRA',
      });
    });
  }
  markers.sort((a, b) => a.time - b.time);
  S.candle.setMarkers(markers);

  if (state.fitNext) {
    try {
      const ts = state.chart.timeScale(), n = c.length;
      if (typeof ts.setVisibleLogicalRange === 'function') ts.setVisibleLogicalRange({ from: Math.max(0, n - 200), to: n - 1 });
      else ts.fitContent();
    } catch (e) { try { state.chart.timeScale().fitContent(); } catch (e2) {} }
    state.fitNext = false;
  }
  drawTradeOverlay();
}


/* ---------------- operações indicadas no gráfico (histórico 1h) ---------------- */
// Espelho do simulate() de backtest.js sobre os candles 1h já carregados:
// mesmos estágios (Extremômetro -> candidata S/R -> confirmação), escada,
// guardas e saídas. Devolve os ciclos para plotagem estilo foto no gráfico.
function simulateChartCycles(candles, opts) {
  const o = Object.assign({ margin: 200, banca: 1000, feeEntry: 0.02, feeExit: 0.05 }, opts || {});
  const HH = 3600000;
  const ind = extremeIndicators(candles);
  const ema20 = ind.ema20;
  const guards = { rearmLong: true, rearmShort: true, cooldownUntil: 0 };
  const dayPnl = new Map();
  const dayKey = t => new Date(t).toISOString().slice(0, 10);
  const ret24 = i => (i >= 24 && candles[i - 24].close > 0) ? (candles[i].close / candles[i - 24].close - 1) * 100 : null;
  const filledOf = cyc => cyc.layers.filter(l => l.filled);
  const avgOf = cyc => { const f = filledOf(cyc); const q = f.reduce((a, l) => a + l.qty, 0); return q > 0 ? f.reduce((a, l) => a + l.qty * l.price, 0) / q : null; };
  const pnlOf = (cyc, exitPx) => {
    const sgn = cyc.dir === 'LONG' ? 1 : -1;
    let gross = 0, notional = 0, entryFees = 0;
    filledOf(cyc).forEach(l => { gross += sgn * l.qty * (exitPx - l.price); notional += l.qty * l.price; entryFees += l.qty * l.price * o.feeEntry / 100; });
    return gross - entryFees - notional * o.feeExit / 100;
  };
  const guardBlocked = (dir, idx) => {
    const cnd = candles[idx];
    const r24 = ret24(idx);
    const today = dayPnl.get(dayKey(cnd.time)) || 0;
    return cnd.time < guards.cooldownUntil ? 'cooldown' :
      (today / o.banca * 100) <= COLH.DAY_GUARD_PCT ? 'guarda-diaria' :
      (r24 != null && Math.abs(r24) > COLH.CASCADE_PCT) ? 'cascata' :
      dir === 'LONG' && !guards.rearmLong ? 'histerese-long' :
      dir === 'SHORT' && !guards.rearmShort ? 'histerese-short' : null;
  };
  const stageAt = (idx, dir, score) => {
    const cnd = candles[idx];
    const _win = candles.slice(Math.max(0, idx - 299), idx + 1);
    const _zones = detectSRZones(_win);
    const _conf = srConfluence(_zones, cnd.close, dir, ind.atr[idx] || 0, { lo: cnd.low, hi: cnd.high });
    if (_conf.grade !== 'PLENA' && _conf.grade !== 'FORTE') return null;
    const ctx = topContextAt(candles, ind, idx, dir, _zones);
    return { dir, idx, score, contextScore: ctx.score, conf: _conf, tz: srTargetZone(_zones, cnd.close, dir), atr: ind.atr[idx] || 0 };
  };
  const out = [];
  let i = 80, cand = null;
  while (i < candles.length) {
    const c = candles[i];
    const ex = extremeAt(candles, ind, i);
    const rsi = ind.rsi[i];
    if (rsi != null) {
      if (rsi >= COLH.REARM_LONG_RSI) guards.rearmLong = true;
      if (rsi <= COLH.REARM_SHORT_RSI) guards.rearmShort = true;
    }
    let trig = null;
    if (ex && ex.triggerOB) trig = { dir: 'SHORT', score: ex.scoreOB };
    else if (ex && ex.triggerOS) trig = { dir: 'LONG', score: ex.scoreOS };
    if (cand) {
      const cc0 = candles[cand.idx];
      const retraced = cand.dir === 'SHORT' ? (cc0.high - c.close) / cc0.high * 100 : (c.close - cc0.low) / cc0.low * 100;
      if (i - cand.idx > 12 || retraced > 3.5) cand = null;
    }
    if (cand && trig && trig.dir === cand.dir) {
      const cc0 = candles[cand.idx];
      if (trig.dir === 'SHORT' ? c.high > cc0.high : c.low < cc0.low) {
        cand = stageAt(i, trig.dir, trig.score) || cand; // esticou: extrema nova, não vende cedo
        i++; continue;
      }
    }
    if (cand && trig && trig.dir !== cand.dir) cand = null;
    if (!cand && trig) { cand = stageAt(i, trig.dir, trig.score); i++; continue; }
    if (!cand) { i++; continue; }
    const cc = candles[cand.idx];
    const conf = confirmTop(cc, c, cand.dir);
    if (!conf.confirmed || (conf.strength !== 'Forte' && cand.contextScore < 50)) { i++; continue; }
    if (guardBlocked(cand.dir, i)) { i++; continue; } // candidata segue viva p/ o próximo fechamento
    // alvo recalculado da BASE real (fechamento da confirmação), como no ciclo ao vivo;
    // zona do lado errado da base vira null (o overlay usa o fallback de 1,5R)
    const tzArm = srTargetZone(detectSRZones(candles.slice(Math.max(0, i - 299), i + 1)), c.close, cand.dir) || cand.tz;
    const tgtMid = tzArm && (cand.dir === 'SHORT' ? tzArm.mid < c.close : tzArm.mid > c.close) ? tzArm.mid : null;
    const lad = buildLadder(c.close, cand.dir, o.margin);
    const cyc = {
      dir: cand.dir, score: cand.score, base: c.close, baseTime: c.time, baseIdx: i,
      layers: lad.layers.map(l => ({ ...l, filled: false })),
      sl: lad.sl, srTargetMid: tgtMid,
      trailActive: false, trailExtreme: null, outcome: null, exitPrice: null, exitTime: null,
    };
    const sgn = cand.dir === 'LONG' ? 1 : -1;
    let j = i + 1;
    for (; j < candles.length; j++) {
      const k = candles[j];
      cyc.layers.forEach(l => { if (!l.filled && (cand.dir === 'LONG' ? k.low <= l.price : k.high >= l.price)) l.filled = true; });
      const avg = avgOf(cyc);
      const gainPct = avg != null ? sgn * (k.close - avg) / avg * 100 : null;
      const slHit = cand.dir === 'LONG' ? k.low <= cyc.sl : k.high >= cyc.sl;
      if (slHit && filledOf(cyc).length) { cyc.outcome = 'DISJUNTOR'; cyc.exitPrice = cyc.sl; break; }
      if (cyc.trailActive) {
        cyc.trailExtreme = cand.dir === 'LONG' ? Math.max(cyc.trailExtreme, k.high) : Math.min(cyc.trailExtreme, k.low);
        const tpx = cand.dir === 'LONG' ? cyc.trailExtreme * (1 - COLH.TRAIL_OFF_PCT / 100) : cyc.trailExtreme * (1 + COLH.TRAIL_OFF_PCT / 100);
        if ((cand.dir === 'LONG' && k.low <= tpx) || (cand.dir === 'SHORT' && k.high >= tpx)) { cyc.outcome = 'TRAILING'; cyc.exitPrice = tpx; break; }
      } else if (avg != null && gainPct != null) {
        const fav = cand.dir === 'LONG' ? k.high : k.low;
        const favGain = sgn * (fav - avg) / avg * 100;
        if (favGain >= COLH.TRAIL_ON_PCT) {
          cyc.trailActive = true; cyc.trailExtreme = fav;
          cyc.layers.forEach(l => { if (!l.filled) l.cancelled = true; });
        }
      }
      const e20 = ema20[j];
      if (avg != null && e20 != null && gainPct != null && gainPct >= COLH.MIN_GAIN_PCT &&
          (cand.dir === 'LONG' ? k.high >= e20 : k.low <= e20)) { cyc.outcome = 'COLHEITA'; cyc.exitPrice = e20; break; }
      if (j - i > COLH.TIME_STOP_H) { cyc.outcome = 'TEMPO'; cyc.exitPrice = k.close; break; }
    }
    if (!cyc.outcome) { cyc.outcome = 'ABERTO'; cyc.exitPrice = candles[candles.length - 1].close; j = candles.length - 1; }
    cyc.exitTime = candles[j].time;
    const fills = filledOf(cyc).length;
    let pnl = 0;
    if (fills) pnl = +pnlOf(cyc, cyc.exitPrice).toFixed(2);
    else cyc.outcome = 'SEM-FILL';
    out.push({
      dir: cyc.dir, score: cyc.score, base: cyc.base, baseTime: cyc.baseTime, sl: cyc.sl,
      srTargetMid: cyc.srTargetMid, outcome: cyc.outcome, exitPrice: cyc.exitPrice,
      exitTime: cyc.exitTime, pnl, margin: o.margin, fills,
    });
    if (cyc.dir === 'LONG') guards.rearmLong = false; else guards.rearmShort = false;
    if (cyc.outcome === 'DISJUNTOR') guards.cooldownUntil = cyc.exitTime + COLH.COOLDOWN_H * HH;
    if (pnl) dayPnl.set(dayKey(cyc.exitTime), (dayPnl.get(dayKey(cyc.exitTime)) || 0) + pnl);
    cand = null;
    i = j + 1; // um ciclo por vez, como no app/backtest
  }
  return out;
}
function computeChartOps(candles1h) {
  try {
    if (!candles1h || candles1h.length < 120) return [];
    const cs = candles1h.slice(0, -1); // só fechadas: a vela em formação não redesenha o histórico
    const key = cs.length ? cs[cs.length - 1].time : 0;
    if (key && key === state.chartOpsKey && Array.isArray(state.chartOps) && state.chartOps.length) return state.chartOps;
    let banca = 1000;
    try { banca = bancaUsdt(); } catch (e) {}
    const ops = simulateChartCycles(cs, { margin: state.cycleMargin || 200, banca });
    state.chartOpsKey = key;
    return ops;
  } catch (e) { return []; }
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
function drawOpBoxOnChart(ctx, ps, ts, plotW, op) {
  if (!op || op.outcome === 'SEM-FILL') return;
  const x0 = ts.timeToCoordinate(Math.round(op.baseTime / 1000));
  if (x0 == null || isNaN(x0)) return;
  const active = op.outcome === 'ABERTO' || op.exitTime == null;
  const x1 = active ? plotW - 6 : ts.timeToCoordinate(Math.round(op.exitTime / 1000));
  if (x1 == null || isNaN(x1) || x1 <= x0 + 2) return;
  const long = op.dir === 'LONG';
  const yEntry = ps.priceToCoordinate(op.base);
  const ySL = ps.priceToCoordinate(op.sl);
  const R = Math.abs(op.base - op.sl);
  const tgt = op.srTargetMid != null ? op.srTargetMid : (long ? op.base + 1.5 * R : op.base - 1.5 * R);
  const yTgt = ps.priceToCoordinate(tgt);
  const yExit = !active && op.exitPrice != null ? ps.priceToCoordinate(op.exitPrice) : null;
  if (yEntry == null || ySL == null || yTgt == null) return;
  const rect = (yA, yB, fill, border) => {
    const y1 = Math.min(yA, yB), hh = Math.max(1, Math.abs(yB - yA));
    ctx.fillStyle = fill; ctx.fillRect(x0, y1, x1 - x0, hh);
    ctx.strokeStyle = border; ctx.lineWidth = 2;
    ctx.strokeRect(x0 + 1, y1 + 1, Math.max(1, x1 - x0 - 2), Math.max(1, hh - 2));
  };
  rect(yEntry, yTgt, 'rgba(14,203,129,0.42)', '#0ecb81');   // lucro: entrada -> alvo (zona oposta)
  rect(yEntry, ySL, 'rgba(246,70,93,0.42)', '#f6465d');    // risco: entrada -> disjuntor
  ctx.strokeStyle = '#e8b64c'; ctx.lineWidth = 2;          // linha da entrada
  ctx.beginPath(); ctx.moveTo(x0, yEntry); ctx.lineTo(x1, yEntry); ctx.stroke();
  ctx.font = '700 11px Inter, sans-serif';
  const tagTxt = `${long ? 'COMPRA' : 'VENDA'} $${fmtP(op.base)}`;
  const tw = ctx.measureText(tagTxt).width;
  const tagX = x0 + 6, tagY = long ? yEntry + 6 : yEntry - 22;
  ctx.fillStyle = long ? '#0ecb81' : '#f6465d';
  ctx.fillRect(tagX, tagY, tw + 12, 16);
  ctx.fillStyle = long ? '#04150c' : '#ffffff';
  ctx.fillText(tagTxt, tagX + 6, tagY + 12);
  if (active || yExit == null) return;
  // X grande no preco de saida (como o X da foto)
  const colX = op.outcome === 'DISJUNTOR' || (op.pnl != null && op.pnl < 0) ? '#f6465d' : '#0ecb81';
  ctx.strokeStyle = colX; ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x1 - 6, yExit - 6); ctx.lineTo(x1 + 6, yExit + 6);
  ctx.moveTo(x1 - 6, yExit + 6); ctx.lineTo(x1 + 6, yExit - 6);
  ctx.stroke();
  // resultado da operacao ao lado da saida
  if (op.pnl != null && op.margin > 0) {
    const pct = op.pnl / op.margin * 100;
    const rTxt = `${op.outcome} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
    const rw = ctx.measureText(rTxt).width;
    const rx = Math.max(4, x1 - rw - 18), ry = long ? yExit - 12 : yExit + 20;
    ctx.fillStyle = 'rgba(11,14,17,0.8)';
    ctx.fillRect(rx - 4, ry - 11, rw + 8, 15);
    ctx.fillStyle = colX;
    ctx.fillText(rTxt, rx, ry + 1);
  }
  // TP no canto do alvo quando atingido (como o TP2 da foto)
  const reached = op.outcome !== 'DISJUNTOR' && op.exitPrice != null && (long ? op.exitPrice >= tgt : op.exitPrice <= tgt);
  if (reached) {
    ctx.font = '800 13px Inter, sans-serif';
    ctx.fillStyle = '#0ecb81';
    ctx.textAlign = 'right';
    ctx.fillText('TP', x1 + 4, long ? yTgt - 8 : yTgt + 18);
    ctx.textAlign = 'left';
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
    ctx.textAlign = 'left';
    // Bandas S/R do 1h (níveis de preço: valem em qualquer TF em tela)
    if (state.overlays.sr && state.srZones && state.srZones.length && state.candles.length) {
      const pxNow0 = state.candles[state.candles.length - 1].close;
      const ps0 = state.series.candle.priceScale();
      [...state.srZones].sort((a, b) => Math.abs(a.mid - pxNow0) - Math.abs(b.mid - pxNow0)).slice(0, 6).forEach(z => {
        const yT = ps0.priceToCoordinate(z.top), yB = ps0.priceToCoordinate(z.bottom);
        if (yT == null || yB == null) return;
        const isRes = z.mid >= pxNow0;
        ctx.fillStyle = isRes ? 'rgba(246,70,93,0.07)' : 'rgba(14,203,129,0.07)';
        ctx.fillRect(0, yT, w, Math.max(1, yB - yT));
        ctx.fillStyle = isRes ? 'rgba(246,70,93,0.95)' : 'rgba(14,203,129,0.95)';
        ctx.font = '600 10px Inter, sans-serif';
        ctx.fillText(`${isRes ? 'RESISTÊNCIA' : 'SUPORTE'} $${fmtP(z.mid)}`, 8, Math.max(12, yT - 4));
      });
    }
    // Operações indicadas (histórico 1h) em caixas estilo foto — só no TF de decisão
    if (state.tf !== COLH_TF || !state.overlays.ops) return;
    const ps = state.series.candle.priceScale();
    const ts = state.chart.timeScale();
    let plotW = w - 70;
    try { if (typeof ps.width === 'function' && ps.width() > 0) plotW = w - ps.width(); } catch (e) {}
    (state.chartOps || []).forEach(op => { if (op.outcome !== 'ABERTO') drawOpBoxOnChart(ctx, ps, ts, plotW, op); });
    const live = activeColheitaCycle();
    if (live && live.baseTime != null) {
      drawOpBoxOnChart(ctx, ps, ts, plotW, {
        dir: live.dir, base: live.base, baseTime: live.baseTime, sl: live.sl,
        srTargetMid: live.srTarget ? live.srTarget.mid : null,
        outcome: 'ABERTO', exitPrice: null, exitTime: null, pnl: null,
        margin: live.marginTotal || state.cycleMargin || 200,
      });
    }
  } catch (e) { /* o overlay nunca pode quebrar o terminal */ }
}
/* ---------------- COLHEITADEIRA: estado, guardas, auditoria e diretivas ---------------- */
function freshColhGuards() { return { rearmLong: true, rearmShort: true, cooldownUntil: 0, lastHandledEpoch: 0, topCand: null }; }
function loadColheita() {
  if (state.colh) return state.colh;
  let c = null;
  try { c = JSON.parse(localStorage.getItem(COLH_KEY) || 'null'); } catch (e) {}
  if (!c || !Array.isArray(c.cycles)) c = { cycles: [], guards: freshColhGuards() };
  c.guards = Object.assign(freshColhGuards(), c.guards || {}); // completa campos novos (ex.: lastHandledEpoch)
  state.colh = c;
  return c;
}
function saveColheita() { try { localStorage.setItem(COLH_KEY, JSON.stringify(state.colh)); } catch (e) {} }
function activeColheitaCycle() {
  const c = loadColheita();
  return c.cycles.find(x => x.status === 'ARMED' || x.status === 'ACTIVE') || null;
}
function cycleFilledLayers(cyc) { return cyc.layers.filter(l => l.filled); }
function cycleFilledCount(cyc) { return cycleFilledLayers(cyc).length; }
function cycleAvg(cyc) {
  const f = cycleFilledLayers(cyc);
  if (!f.length) return null;
  const q = f.reduce((a, l) => a + l.qty, 0);
  return q > 0 ? f.reduce((a, l) => a + l.fillPrice * l.qty, 0) / q : null;
}
function cycleFilledQty(cyc) { return cycleFilledLayers(cyc).reduce((a, l) => a + l.qty, 0); }
function cycleFilledMargin(cyc) { return cycleFilledLayers(cyc).reduce((a, l) => a + l.margin, 0); }
function cycleFilledNotional(cyc) { return cycleFilledLayers(cyc).reduce((a, l) => a + l.fillPrice * l.qty, 0); }
function cyclePnl(cyc, price) {
  const sgn = cyc.dir === 'LONG' ? 1 : -1;
  let pnl = 0;
  cycleFilledLayers(cyc).forEach(l => { pnl += sgn * l.qty * (price - l.fillPrice); });
  pnl -= cycleFilledNotional(cyc) * (COLH.COST_PCT / 100);
  return pnl;
}
function trailTriggerPrice(cyc) {
  if (!cyc.trailActive || cyc.trailExtreme == null) return null;
  return cyc.dir === 'LONG'
    ? cyc.trailExtreme * (1 - COLH.TRAIL_OFF_PCT / 100)
    : cyc.trailExtreme * (1 + COLH.TRAIL_OFF_PCT / 100);
}
function colheitaRatio() {
  const c = loadColheita();
  const col = c.cycles.filter(x => x.outcome === 'COLHEITA' || x.outcome === 'TRAILING').length;
  const dis = c.cycles.filter(x => x.outcome === 'DISJUNTOR').length;
  return { col, dis, ratio: dis === 0 ? (col > 0 ? '∞' : '—') : (col / dis).toFixed(1) };
}
function todayPnlUsdt() {
  const c = loadColheita();
  const t = new Date().toDateString();
  return c.cycles
    .filter(x => x.closedAt && new Date(x.closedAt).toDateString() === t && x.pnlUsdt != null)
    .reduce((a, x) => a + x.pnlUsdt, 0);
}
function bancaUsdt() {
  const el = $('balance');
  const v = el ? parseFloat(el.value) : NaN;
  return v > 0 ? v : 1000;
}
function guardStatus(info) {
  const g = loadColheita().guards;
  const now = Date.now();
  const items = [];
  const cd = g.cooldownUntil && g.cooldownUntil > now;
  items.push({ ok: !cd, label: cd ? `Cooldown pós-disjuntor — faltam ${Math.max(0, Math.ceil((g.cooldownUntil - now) / 360000) / 10)}h` : 'Cooldown livre (6h só após disjuntor)' });
  const dyPct = todayPnlUsdt() / bancaUsdt() * 100;
  items.push({ ok: dyPct > COLH.DAY_GUARD_PCT, label: `Guarda diária: ${dyPct >= 0 ? '+' : ''}${dyPct.toFixed(2)}% da banca hoje (pausa abaixo de ${COLH.DAY_GUARD_PCT}%)` });
  const r24 = info ? info.ret24 : null;
  items.push({ ok: r24 == null || Math.abs(r24) <= COLH.CASCADE_PCT, label: `Cascata: retorno 24h ${r24 == null ? '—' : (r24 >= 0 ? '+' : '') + r24.toFixed(1) + '%'} (bloqueia novos ciclos acima de ${COLH.CASCADE_PCT}%)` });
  items.push({ ok: g.rearmLong, label: g.rearmLong ? 'Histerese LONG rearmada' : `Histerese LONG bloqueada — rearma quando o RSI14 voltar a ${COLH.REARM_LONG_RSI}` });
  items.push({ ok: g.rearmShort, label: g.rearmShort ? 'Histerese SHORT rearmada' : `Histerese SHORT bloqueada — rearma quando o RSI14 voltar a ${COLH.REARM_SHORT_RSI}` });
  if (info && info.sr && info.sr.near && info.sr.near.zone) {
    const nr = info.sr.near;
    items.push({ ok: nr.grade === 'PLENA' || nr.grade === 'FORTE', label: `Confluência S/R: ${nr.role} $${fmtP(nr.zone.mid)} a ${nr.distAtr.toFixed(1)}×ATR (${nr.grade}) — só arma PLENA/FORTE` });
  }
  return items;
}
function nextDirective(cyc, price, ema20Now) {
  if (!cyc) return '';
  if (cyc.status === 'ARMED') return 'Posicione as ordens na corretora (perpétuo BTC, margem isolada 5x) e toque em "✓ Ordens posicionadas".';
  if (cyc.trailActive) {
    return `Trailing ativo — extremo $${fmtP(cyc.trailExtreme)}: FECHAR TUDO se voltar a $${fmtP(trailTriggerPrice(cyc))} (recuo de ${COLH.TRAIL_OFF_PCT}%).`;
  }
  const avg = cycleAvg(cyc);
  if (price != null && avg != null) {
    const sgn = cyc.dir === 'LONG' ? 1 : -1;
    const gainPct = sgn * (price - avg) / avg * 100;
    if (ema20Now != null) {
      const touched = cyc.dir === 'LONG' ? price >= ema20Now : price <= ema20Now;
      if (touched && gainPct >= COLH.MIN_GAIN_PCT) return `FECHAR TUDO — toque na EMA20 ($${fmtP(ema20Now)}) com ganho de ${gainPct.toFixed(2)}% sobre o médio.`;
      if (touched) return `Preço na EMA20, mas o ganho sobre o médio é ${gainPct.toFixed(2)}% (< ${COLH.MIN_GAIN_PCT}%) — aguardando.`;
    }
  }
  const pend = cyc.layers.find(l => !l.filled && !l.cancelled);
  if (pend && price != null) {
    const falta = Math.abs(price - pend.price) / price * 100;
    return `Aguardando ${pend.name} @ $${fmtP(pend.price)} — faltam ${falta.toFixed(2)}% do preço atual.`;
  }
  return 'Auditando o ciclo — próximos eventos: preenchimento de camada, toque na EMA20, trailing ou disjuntor.';
}
function ordersText(cyc) {
  const side = cyc.dir === 'LONG' ? 'compra' : 'venda';
  const lines = [
    `🚜 COLHEITADEIRA · BTC/USDT PERP (isolada ${COLH.LEVERAGE}x) · ${cyc.dir}`,
    `Base/gatilho: $${fmtP(cyc.base)} · RSI ${cyc.triggerRsi != null ? cyc.triggerRsi.toFixed(0) : '—'} · origem: ${cyc.extremeScore != null ? `EXTREMO de ${cyc.extremeSide === 'OB' ? 'SOBRECOMPRA — venda 📸' : 'SOBREVenda — compra'} (score ${cyc.extremeScore}/100 multi-indicador)${cyc.pattern ? ` + ${cyc.pattern.dir === 'UP' ? 'TOPO&FLUSH' : 'FUNDO&RECOVERY'} (pernada ${cyc.pattern.legPct}% → ${cyc.pattern.dir === 'UP' ? 'topo' : 'flush'} ${cyc.pattern.flushPct}%)` : ''}` : cyc.source === 'FLUSH' ? `FLUSH&RECOVER (pernada ${cyc.pattern ? cyc.pattern.legPct : '?'}% → flush ${cyc.pattern ? cyc.pattern.flushPct : '?'}%)` : 'ciclo anterior (gatilho RSI+Bollinger)'} · margem do ciclo $${fmtP(cyc.marginTotal)}`,
    '',
  ];
  if (cyc.srZone) {
    lines.push(`Zona de confluência: ${cyc.srZone.role || 'S/R'} $${fmtP(cyc.srZone.bottom)}–$${fmtP(cyc.srZone.top)} (mid $${fmtP(cyc.srZone.mid)} · ${cyc.srZone.grade} · extrema a ${cyc.srZone.distAtr}×ATR)`);
    if (cyc.srStop != null) lines.push(`Stop estrutural da zona: $${fmtP(cyc.srStop)} (disjuntor ±${COLH.SL_PCT}% segue como stop de execução)`);
    if (cyc.srTarget) lines.push(`Alvo pela zona oposta: $${fmtP(cyc.srTarget.mid)} (saída continua no toque da EMA20)`);
  }
  if (cyc.topExtreme != null) {
    lines.push(`Ponto exato do movimento: $${fmtP(cyc.topExtreme)} · contexto ${cyc.contextScore}/100 · confirmação ${cyc.confirmStrength || '—'} (${cyc.confirmReason || ''})`);
  }
  cyc.layers.forEach(l => {
    lines.push(`${l.name} · LIMITE ${side} ${l.qty.toFixed(3)} BTC @ $${fmtP(l.price)} (margem $${fmtP(l.margin)})`);
  });
  lines.push(`DISJUNTOR · STOP-MARKET ${cyc.dir === 'LONG' ? 'venda' : 'compra'} reduceOnly @ $${fmtP(cyc.sl)}`);
  lines.push('', `Saída: fechar tudo no toque da EMA20(1h) (ganho mín +${COLH.MIN_GAIN_PCT}% s/ médio) · trailing ${COLH.TRAIL_ON_PCT}%/${COLH.TRAIL_OFF_PCT}% · time stop ${COLH.TIME_STOP_H}h`);
  return lines.join('\n');
}
function ordersRowsHtml(cyc) {
  const side = cyc.dir === 'LONG' ? 'COMPRA' : 'VENDA';
  let h = cyc.layers.map(l => {
    const st = l.cancelled ? '<span class="ord-state" style="color:var(--muted)">CANCELADA</span>'
      : l.filled ? '<span class="ord-state" style="color:var(--green)">✓ PREENCHIDA</span>'
      : '<span class="ord-state" style="color:var(--yellow)">LIMITE</span>';
    return `<div class="ord-row"><span class="ord-name">${l.name} <span class="muted">${side} ${l.qty.toFixed(3)} BTC</span></span><span class="mono">$${fmtP(l.price)}</span>${st}</div>`;
  }).join('');
  h += `<div class="ord-row"><span class="ord-name" style="color:var(--red)">DISJUNTOR <span class="muted">STOP-MARKET reduceOnly</span></span><span class="mono">$${fmtP(cyc.sl)}</span><span class="ord-state" style="color:var(--red)">±${COLH.SL_PCT}% da base</span></div>`;
  return h;
}
function closeColheitaCycle(cyc, outcome, price) {
  const c = loadColheita();
  cyc.status = 'CLOSED'; cyc.outcome = outcome; cyc.closePrice = price; cyc.closedAt = Date.now();
  cyc.pnlUsdt = +cyclePnl(cyc, price).toFixed(2);
  if (cyc.dir === 'LONG') c.guards.rearmLong = false; else c.guards.rearmShort = false;
  if (outcome === 'DISJUNTOR') c.guards.cooldownUntil = Date.now() + COLH.COOLDOWN_H * 3600000;
  saveColheita();
  const pnlTxt = `${cyc.pnlUsdt >= 0 ? '+' : ''}$${fmtP(cyc.pnlUsdt)}`;
  let title = '', body = '', kind = 'info';
  if (outcome === 'COLHEITA') { title = '🚜 Colheita realizada!'; body = `BTC 1h ${cyc.dir} · toque na EMA20 · PnL est. ${pnlTxt}`; kind = 'long'; }
  else if (outcome === 'TRAILING') { title = '🚜 Colheita com trailing!'; body = `BTC 1h ${cyc.dir} · overshoot realizado · PnL est. ${pnlTxt}`; kind = 'long'; }
  else if (outcome === 'DISJUNTOR') { title = '🛑 Disjuntor atingido'; body = `BTC 1h ${cyc.dir} · stop a ±${COLH.SL_PCT}% da base · PnL est. ${pnlTxt} · cooldown de ${COLH.COOLDOWN_H}h`; kind = 'short'; }
  else if (outcome === 'TEMPO') { title = `⌛ Time stop (${COLH.TIME_STOP_H}h)`; body = `BTC 1h ${cyc.dir} · extremo não reverteu · PnL est. ${pnlTxt}`; kind = 'info'; }
  else return;
  toast(title, body, kind);
  if (state.alertsOn) { beep(); notifyBrowser('Colheitadeira — ' + title, body); }
}
function colheitaCycle(bySymbol, closedBySymbol, epochs, tickerPrice) {
  const col = loadColheita();
  const closed1h = closedBySymbol && closedBySymbol.BTCUSDT && closedBySymbol.BTCUSDT[COLH_TF];
  const full1h = bySymbol && bySymbol.BTCUSDT && bySymbol.BTCUSDT[COLH_TF];
  epochs = epochs || {};
  const epKey = 'BTCUSDT|' + COLH_TF;
  const epochNow = epochs[epKey];
  // "Fechamento novo" = epoch ainda NÃO TRATADO, persistido nas guardas: sobrevive
  // ao reload — um ciclo descartado NÃO ressuscita ao recarregar na mesma hora.
  const advanced1h = epochNow != null && epochNow > (col.guards.lastHandledEpoch || 0);
  if (epochNow != null) state.auditEpochs[epKey] = epochNow;
  if (advanced1h) { col.guards.lastHandledEpoch = epochNow; saveColheita(); }
  if (closed1h) {
    const _ex = extremeAt(closed1h.candles, extremeIndicators(closed1h.candles), closed1h.candles.length - 1);
    const _zones = detectSRZones(closed1h.candles);
    state.colhInfo = {
      rsi: closed1h.meta.rsi, close: closed1h.meta.last_close,
      bbLower: closed1h.meta.bbLower, bbUpper: closed1h.meta.bbUpper, ema20: closed1h.meta.ema20,
      ret24: ret24h(closed1h.candles),
      flush: latestFlushPattern(closed1h.candles),
      extreme: _ex,
      topCand: col.guards.topCand || null,
      sr: { zones: _zones, near: srConfluence(_zones, closed1h.meta.last_close, null, closed1h.meta.atr || 0) },
    };
  }
  // Histerese: rearma o lado quando o RSI14 do fechamento volta à zona neutra.
  if (advanced1h && closed1h && closed1h.meta.rsi != null) {
    const r = closed1h.meta.rsi;
    let ch = false;
    if (r >= COLH.REARM_LONG_RSI && !col.guards.rearmLong) { col.guards.rearmLong = true; ch = true; }
    if (r <= COLH.REARM_SHORT_RSI && !col.guards.rearmShort) { col.guards.rearmShort = true; ch = true; }
    if (ch) saveColheita();
  }
  // Auditoria de ciclo confirmado: fills por toque de preço + saídas.
  let cyc = activeColheitaCycle();
  if (cyc && cyc.status === 'ACTIVE' && full1h) {
    const price = tickerPrice != null ? tickerPrice : full1h.meta.last_close;
    const fut = full1h.candles.filter(k => k.time > cyc.baseTime);
    let filledNew = false;
    cyc.layers.forEach(l => {
      if (l.filled || l.cancelled) return;
      const hit = fut.find(k => cyc.dir === 'LONG' ? k.low <= l.price : k.high >= l.price);
      if (hit) {
        l.filled = true; l.fillPrice = l.price; l.filledAt = hit.time; filledNew = true;
        toast('🚜 Camada preenchida', `${l.name} ${cyc.dir} @ $${fmtP(l.price)} · médio agora $${fmtP(cycleAvg(cyc))}`, 'ok');
      }
    });
    if (filledNew) saveColheita();
    const avg = cycleAvg(cyc);
    const emaNow = full1h.meta.ema20;
    if (cyc.trailActive && avg != null) {
      const since = fut.filter(k => k.time >= (cyc.trailAt || 0));
      if (cyc.dir === 'LONG') {
        const mx = Math.max(price, ...since.map(k => k.high));
        if (mx > cyc.trailExtreme) { cyc.trailExtreme = mx; saveColheita(); }
      } else {
        const mn = Math.min(price, ...since.map(k => k.low));
        if (mn < cyc.trailExtreme) { cyc.trailExtreme = mn; saveColheita(); }
      }
    }
    const sgn = cyc.dir === 'LONG' ? 1 : -1;
    const gainPct = avg != null ? sgn * (price - avg) / avg * 100 : null;
    const slHit = cyc.dir === 'LONG'
      ? (price <= cyc.sl || fut.some(k => k.low <= cyc.sl))
      : (price >= cyc.sl || fut.some(k => k.high >= cyc.sl));
    const trig = trailTriggerPrice(cyc);
    if (slHit) { closeColheitaCycle(cyc, 'DISJUNTOR', cyc.sl); cyc = null; }
    else if (cyc.trailActive && trig != null && (cyc.dir === 'LONG' ? price <= trig : price >= trig)) { closeColheitaCycle(cyc, 'TRAILING', price); cyc = null; }
    else if (avg != null && emaNow != null && gainPct >= COLH.MIN_GAIN_PCT &&
             (cyc.dir === 'LONG' ? price >= emaNow : price <= emaNow)) { closeColheitaCycle(cyc, 'COLHEITA', price); cyc = null; }
    else if (avg != null && !cyc.trailActive && gainPct >= COLH.TRAIL_ON_PCT) {
      cyc.trailActive = true; cyc.trailAt = Date.now(); cyc.trailExtreme = price;
      cyc.layers.forEach(l => { if (!l.filled) l.cancelled = true; });
      saveColheita();
      toast('🚜 Overshoot — trailing ativado', `Médio $${fmtP(avg)}: acompanhando o extremo; camadas pendentes canceladas.`, 'ok');
    }
    if (cyc && (Date.now() - (cyc.baseTime + 3600000)) > COLH.TIME_STOP_H * 3600000) {
      closeColheitaCycle(cyc, 'TEMPO', price); cyc = null;
    }
  }
  // Novo sinal em DOIS ESTÁGIOS (correção dos gatilhos antecipados):
  //  1) o EXTREMÔMETRO dispara -> CANDIDATO a topo/fundo (contexto + zona S/R);
  //  2) o fechamento de CONFIRMAÇÃO (rejeição) -> arma o ciclo, ancorado no
  //     fechamento da confirmação e com a extrema real do movimento registrada.
  // Vender no primeiro extremo era vender no meio da pernada — cedo demais.
  if (!activeColheitaCycle() && advanced1h && closed1h) {
    const g = col.guards;
    const candlesC = closed1h.candles;
    const lastIdx = candlesC.length - 1;
    const lastC = candlesC[lastIdx];
    const ex = state.colhInfo.extreme;
    let trig = null;
    if (ex && ex.triggerOB) trig = { dir: 'SHORT', side: 'OB', score: ex.scoreOB, rsi: ex.rsi };
    else if (ex && ex.triggerOS) trig = { dir: 'LONG', side: 'OS', score: ex.scoreOS, rsi: ex.rsi };
    const zonesNow = state.colhInfo.sr ? state.colhInfo.sr.zones : [];
    const atrNow = closed1h.meta.atr || lastC.close * 0.003;

    const guardReason = (dir) => { // guardas duras: prioridade de mensagem no estágio e checagem final na confirmação
      if (g.cooldownUntil > Date.now()) return 'cooldown pós-disjuntor';
      if (todayPnlUsdt() / bancaUsdt() * 100 <= COLH.DAY_GUARD_PCT) return 'guarda diária (−8%)';
      if (state.colhInfo.ret24 != null && Math.abs(state.colhInfo.ret24) > COLH.CASCADE_PCT) return 'cascata 24h';
      if (dir === 'LONG' && !g.rearmLong) return 'histerese LONG';
      if (dir === 'SHORT' && !g.rearmShort) return 'histerese SHORT';
      return null;
    };
    const stageCandidate = (t, idx) => {
      const cnd = candlesC[idx];
      const conf = srConfluence(zonesNow, cnd.close, t.dir, atrNow, { lo: cnd.low, hi: cnd.high });
      if (conf.grade !== 'PLENA' && conf.grade !== 'FORTE') {
        state.colhInfo.blocked = guardReason(t.dir) || `sem confluência S/R (extrema a ${conf.distAtr === Infinity ? '∞' : conf.distAtr.toFixed(1)}×ATR da zona — exige PLENA/FORTE)`;
        g.topCand = null; saveColheita();
        return false;
      }
      const announce = !g.topCand || g.topCand.dir !== t.dir;
      const indC = extremeIndicators(candlesC);
      const ctx = topContextAt(candlesC, indC, idx, t.dir, zonesNow);
      const tz = srTargetZone(zonesNow, cnd.close, t.dir);
      const fp = latestFlushPattern(candlesC.slice(0, idx + 1));
      g.topCand = {
        dir: t.dir, side: t.side, score: t.score, rsi: t.rsi,
        time: cnd.time, open: cnd.open, high: cnd.high, low: cnd.low, close: cnd.close,
        contextScore: ctx.score, context: ctx.items,
        srZone: conf.zone ? { top: conf.zone.top, bottom: conf.zone.bottom, mid: conf.zone.mid, grade: conf.grade, distAtr: +conf.distAtr.toFixed(2), role: conf.role, side: conf.side } : null,
        srStop: conf.zone ? (t.dir === 'SHORT' ? conf.zone.top + 0.5 * atrNow : conf.zone.bottom - 0.5 * atrNow) : null,
        srTarget: tz ? { top: tz.top, bottom: tz.bottom, mid: tz.mid } : null,
        pattern: fp && fp.fresh && ((t.side === 'OB' && fp.dir === 'UP') || (t.side === 'OS' && fp.dir === 'DOWN'))
          ? { dir: fp.dir, kind: fp.kind || null, legPct: +fp.legPct.toFixed(2), flushPct: +fp.flushPct.toFixed(2), atrMult: +fp.atrMult.toFixed(1) } : null,
      };
      saveColheita();
      const grStage = guardReason(t.dir);
      if (grStage) state.colhInfo.blocked = grStage; // candidata viva; a confirmação reavalia a guarda
      if (announce) {
        toast(t.dir === 'SHORT' ? '🎯 TOPO EM FORMAÇÃO — aguardando confirmação' : '🎯 FUNDO EM FORMAÇÃO — aguardando confirmação',
          `${t.dir === 'SHORT' ? 'Sobrecompra extrema' : 'Sobrevenda extrema'} (score ${t.score}/100) · contexto ${ctx.score}/100 · extrema $${fmtP(t.dir === 'SHORT' ? cnd.high : cnd.low)} — NÃO opera ainda: arma só no fechamento de rejeição.`, 'info');
      }
      return true;
    };

    let cand = g.topCand || null;
    if (cand) { // expira: fora da janela de 300, velho demais ou flush já passou
      const candIdx = candlesC.findIndex(k => k.time === cand.time);
      const age = candIdx >= 0 ? lastIdx - candIdx : 999;
      const retraced = cand.dir === 'SHORT' ? (cand.high - lastC.close) / cand.high * 100 : (lastC.close - cand.low) / cand.low * 100;
      if (candIdx < 0 || age > 12 || retraced > 3.5) { g.topCand = null; cand = null; saveColheita(); }
    }
    if (trig && cand && trig.dir === cand.dir && (trig.dir === 'SHORT' ? lastC.high > cand.high : lastC.low < cand.low)) {
      stageCandidate(trig, lastIdx); // topo ainda esticando: atualiza a extrema, NÃO vende cedo
      trig = null; cand = g.topCand;
    } else if (trig && cand && trig.dir !== cand.dir) {
      g.topCand = null; cand = null; saveColheita(); // virou o outro extremo: relê o contexto
    }
    if (!cand && trig) { stageCandidate(trig, lastIdx); cand = g.topCand; }

    if (cand && !activeColheitaCycle()) {
      const candIdx = candlesC.findIndex(k => k.time === cand.time);
      if (candIdx >= 0 && candIdx < lastIdx) {
        const conf = confirmTop(cand, lastC, cand.dir);
        if (conf.confirmed && (conf.strength === 'Forte' || cand.contextScore >= 50)) {
          const blocked = guardReason(cand.dir);
          if (!blocked) {
            const tzArm = srTargetZone(zonesNow, lastC.close, cand.dir) || cand.srTarget; // alvo recalculado a partir da BASE real (fechamento da confirmação)
            const lad = buildLadder(lastC.close, cand.dir, state.cycleMargin);
            const nc = {
              key: `COLH|${cand.dir}|${lastC.time}`, symbol: 'BTCUSDT', tf: COLH_TF, dir: cand.dir,
              source: 'EXTREMO', extremeScore: cand.score, extremeSide: cand.side,
              pattern: cand.pattern,
              srZone: cand.srZone, srStop: cand.srStop, srTarget: tzArm,
              topExtreme: cand.dir === 'SHORT' ? Math.max(cand.high, lastC.high) : Math.min(cand.low, lastC.low), topTime: cand.time, // extrema real: fakeout da confirmação também conta
              contextScore: cand.contextScore, context: cand.context,
              confirmStrength: conf.strength, confirmReason: conf.reason,
              base: lastC.close, baseTime: lastC.time, triggerRsi: ex ? ex.rsi : cand.rsi,
              marginTotal: state.cycleMargin, leverage: COLH.LEVERAGE,
              layers: lad.layers, sl: lad.sl, fullAvg: lad.fullAvg, fullAvgPct: lad.fullAvgPct,
              status: 'ARMED', outcome: null, trailActive: false, trailExtreme: null, trailAt: null,
              createdAt: Date.now(), closedAt: null, closePrice: null, pnlUsdt: null,
            };
            col.cycles.push(nc);
            if (col.cycles.length > 200) col.cycles = col.cycles.slice(-200);
            g.topCand = null;
            saveColheita();
            const msg = `🎯 ${cand.dir} CONFIRMADO no ponto — extrema $${fmtP(nc.topExtreme)} · score ${cand.score}/100 · contexto ${cand.contextScore}/100 · confirmação ${conf.strength} (${conf.reason}) · base $${fmtP(nc.base)} · disjuntor $${fmtP(nc.sl)}${cand.srZone ? ` · 🧱 ${cand.srZone.grade} c/ ${cand.srZone.role} $${fmtP(cand.srZone.mid)}` : ''} — veja o FAÇA ISSO.`;
            toast('🚜 COLHEITADEIRA — FAÇA ISSO', msg, cand.dir === 'LONG' ? 'long' : 'short');
            if (state.alertsOn) { beep(); notifyBrowser('Colheitadeira — sinal ' + cand.dir + ' confirmado', msg); }
          } else {
            state.colhInfo.blocked = blocked; // candidato segue vivo p/ o próximo fechamento
          }
        } else if (conf.confirmed) {
          state.colhInfo.blocked = `confirmação fraca, mas contexto ${cand.contextScore}/100 (<50) — aguardando rejeição forte`;
        }
      }
    }
    state.colhInfo.topCand = g.topCand || null;
  }
}
function confirmColheita() {
  const cyc = activeColheitaCycle();
  if (!cyc || cyc.status !== 'ARMED') return;
  cyc.status = 'ACTIVE'; cyc.confirmedAt = Date.now();
  saveColheita();
  toast('🚜 Ordens confirmadas', 'O auditor passa a acompanhar fills, médio, EMA20, trailing e disjuntor.', 'ok');
  renderAuditor(); renderBoleta(state.result); renderJournal(); updateChart(state.result);
}
function discardColheita() {
  const cyc = activeColheitaCycle();
  if (!cyc || cyc.status !== 'ARMED') return;
  cyc.status = 'CLOSED'; cyc.outcome = 'CANCELLED'; cyc.closedAt = Date.now();
  saveColheita();
  toast('🚜 Ciclo descartado', 'Nenhuma ordem foi posicionada — o auditor volta à vigília.', 'info');
  renderAuditor(); renderBoleta(state.result); renderJournal(); updateChart(state.result);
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
  const tb = $('tTrend');
  tb.className = res.trend === 'ALTA' ? 'badge badge-long' : res.trend === 'BAIXA' ? 'badge badge-short' : 'badge badge-range';
  tb.textContent = res.trend === 'ALTA' ? 'ALTA ↑' : res.trend === 'BAIXA' ? 'BAIXA ↓' : 'RANGE →';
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
function renderVerdict() {
  // RECOMENDAÇÃO = decisão da Colheitadeira, travada no FECHAMENTO do candle
  // 1h (Extremômetro). Este card lê ESSA decisão em QUALQUER timeframe do
  // gráfico: trocar o TF da tela muda só a leitura visual (velas/SMC/tiles),
  // NUNCA a recomendação. Fonte única: o ciclo ativo (se houver) e o
  // Extremômetro computado em colheitaCycle (state.colhInfo.extreme).
  const card = $('verdictCard');
  card.classList.remove('is-long', 'is-short');
  const renderReasons = items => {
    $('scoreReasons').innerHTML = items.map(it =>
      `<li class="${it.ok ? 'ok' : 'no'}"><span class="ic">${it.ok ? '✓' : '✗'}</span><span>${it.label}</span>` +
      (it.pts != null ? `<span class="pts">${it.pts}/${it.max}</span>` : '') + `</li>`).join('');
  };
  const gradeOf = v => v >= 85 ? 'A+' : v >= 70 ? 'A' : v >= 55 ? 'B' : v >= 35 ? 'C' : 'D';
  const setScore = (num, grade, val) => {
    $('scoreNum').textContent = num;
    $('scoreGrade').textContent = grade;
    const fill = $('scoreBarFill');
    fill.style.width = val + '%';
    fill.className = 'score-fill ' + (!val ? '' : val >= 70 ? 't-high' : val >= 45 ? 't-mid' : 't-low');
  };
  const FIXED = ' · decisão no fechamento 1h — trocar o TF do gráfico não muda isto';
  // 1) Ciclo ativo: o veredito É o ciclo (armado ou em auditoria), em qualquer TF.
  const cyc = activeColheitaCycle();
  if (cyc) {
    card.classList.add(cyc.dir === 'LONG' ? 'is-long' : 'is-short');
    const armed = cyc.status === 'ARMED';
    $('verdictState').textContent = armed
      ? `EXTREMO 🎯 ${cyc.dir === 'SHORT' ? 'VENDA' : 'COMPRA'} — FAÇA ISSO`
      : `REVERSÃO ${cyc.dir} EM ANDAMENTO`;
    const when = new Date(cyc.baseTime).toLocaleString('pt-BR', { day: '2-digit', hour: '2-digit', minute: '2-digit' });
    $('verdictSub').textContent =
      `gatilho ${when} · base $${fmtP(cyc.base)} · disjuntor $${fmtP(cyc.sl)} · camadas ${cycleFilledCount(cyc)}/4` + FIXED;
    const sc = cyc.extremeScore != null ? cyc.extremeScore : 0;
    setScore(sc || '–', sc ? gradeOf(sc) : '—', sc);
    renderReasons([
      { ok: true, label: `Origem: EXTREMO de ${cyc.extremeSide === 'OB' ? 'sobrecompra (venda 📸)' : cyc.extremeSide === 'OS' ? 'sobrevenda (compra)' : cyc.source || 'Colheitadeira'}`, pts: sc || null, max: sc ? 100 : null },
      { ok: true, label: `RSI do fechamento 1h: ${cyc.triggerRsi != null ? cyc.triggerRsi.toFixed(0) : '—'}` },
      ...(cyc.contextScore != null ? [
        { ok: cyc.contextScore >= 50, label: `Contexto do movimento: ${cyc.contextScore}/100 (divergência/sweep/clímax/pernada)` },
        { ok: true, label: `Confirmação ${cyc.confirmStrength || '—'}: ${cyc.confirmReason || ''}` },
        { ok: true, label: `Extrema exata do movimento: $${fmtP(cyc.topExtreme)}` },
      ] : []),
      ...(cyc.srZone ? [
        { ok: cyc.srZone.grade === 'PLENA' || cyc.srZone.grade === 'FORTE', label: `Confluência ${cyc.srZone.grade} com ${cyc.srZone.role} $${fmtP(cyc.srZone.mid)} (extrema a ${cyc.srZone.distAtr}×ATR da banda)` },
        ...(cyc.srStop != null ? [{ ok: true, label: `Stop estrutural da zona: $${fmtP(cyc.srStop)} (disjuntor ±${COLH.SL_PCT}% é o de execução)` }] : []),
        ...(cyc.srTarget ? [{ ok: true, label: `Alvo pela zona oposta: $${fmtP(cyc.srTarget.mid)} (saída pela regra segue na EMA20)` }] : []),
      ] : []),
      { ok: true, label: `Base $${fmtP(cyc.base)} · disjuntor $${fmtP(cyc.sl)} (stop ±${COLH.SL_PCT}% da base)` },
      { ok: cycleFilledCount(cyc) > 0, label: cycleFilledCount(cyc) > 0 ? `${cycleFilledCount(cyc)}/4 camadas preenchidas — auditoria ao vivo no card acima` : 'Nenhuma camada preenchida ainda — posicione as ordens (FAÇA ISSO)' },
      ...(cyc.pattern ? [{ ok: true, label: `📸 Padrão ${cyc.pattern.dir === 'UP' ? 'TOPO&FLUSH (venda da euforia)' : 'FUNDO&RECOVERY (compra do pânico)'} — pernada ${cyc.pattern.legPct}%` }] : []),
    ]);
    return;
  }
  // 2) Sem ciclo: o Extremômetro do último fechamento 1h, em qualquer TF.
  let ex = state.colhInfo && state.colhInfo.extreme;
  let pat = state.colhInfo ? state.colhInfo.flush : null;
  if (!ex) {
    const ref1h = state.bySymbol && state.bySymbol.BTCUSDT && state.bySymbol.BTCUSDT[COLH_TF];
    const closed = ref1h ? ref1h.candles.slice(0, -1) : [];
    if (closed.length > 40) { ex = extremeAt(closed, extremeIndicators(closed), closed.length - 1); pat = latestFlushPattern(closed); }
  }
  if (!ex) {
    $('verdictState').textContent = 'AGUARDAR';
    $('verdictSub').textContent = 'Extremômetro coletando candles fechados de 1h…' + FIXED;
    setScore('–', '—', 0);
    renderReasons([]);
    return;
  }
  const tc = state.colhInfo && state.colhInfo.topCand;
  if (tc) {
    card.classList.add(tc.dir === 'SHORT' ? 'is-short' : 'is-long');
    $('verdictState').textContent = tc.dir === 'SHORT' ? 'TOPO EM FORMAÇÃO ⏳ — NÃO VENDE AINDA' : 'FUNDO EM FORMAÇÃO ⏳ — NÃO COMPRA AINDA';
    $('verdictSub').textContent =
      `extrema $${fmtP(tc.dir === 'SHORT' ? tc.high : tc.low)} · contexto ${tc.contextScore}/100 · arma ao fechar ${tc.dir === 'SHORT' ? 'abaixo de' : 'acima de'} $${fmtP(tc.close)} (rejeição) — o primeiro extremo não é o topo` +
      (tc.srZone ? ` · 🧱 ${tc.srZone.grade} c/ ${tc.srZone.role} $${fmtP(tc.srZone.mid)}` : '') + FIXED;
    setScore(tc.score, gradeOf(tc.score), tc.score);
    renderReasons(tc.context && tc.context.length ? tc.context : []);
    return;
  }
  const domOB = ex.scoreOB >= ex.scoreOS;
  const domScore = domOB ? ex.scoreOB : ex.scoreOS;
  const triggered = domOB ? ex.triggerOB : ex.triggerOS;
  const srNear = state.colhInfo && state.colhInfo.sr ? state.colhInfo.sr.near : null;
  const srBlocked = triggered && srNear && srNear.grade !== 'PLENA' && srNear.grade !== 'FORTE';
  if (srBlocked) card.classList.remove('is-long', 'is-short');
  else if (triggered || domScore >= 55) card.classList.add(domOB ? 'is-short' : 'is-long');
  $('verdictState').textContent = srBlocked
    ? 'EXTREMO SEM CONFLUÊNCIA S/R ⏳'
    : triggered
      ? (domOB ? 'EXTREMO DE SOBRECOMPRA 🎯 VENDA' : 'EXTREMO DE SOBREVenda 🎯 COMPRA')
      : domScore >= 55
        ? (domOB ? 'ESTICADO P/ CIMA — quase lá' : 'ESTICADO P/ BAIXO — quase lá')
        : 'ZONA NEUTRA';
  $('verdictSub').textContent =
    `RSI 1h ${ex.rsi.toFixed(0)} · Bollinger z ${ex.z >= 0 ? '+' : ''}${ex.z.toFixed(1)}σ · vs EMA20 ${domOB ? '+' : '−'}${(domOB ? ex.stretchUpPct : ex.stretchDnPct).toFixed(2)}% · pernada 36h ${ex.legPct.toFixed(1)}%` +
    (srBlocked ? ` · 🧱 zona mais próxima a ${srNear.distAtr === Infinity ? '∞' : srNear.distAtr.toFixed(1)}×ATR — só arma em PLENA/FORTE (≤1,5×ATR)`
      : triggered ? ' · 🎯 gatilho de REVERSÃO (aguardando guardas/FAÇA ISSO)'
      : ` · faltam ${Math.max(0, EXTREMO_CFG.TRIGGER_SCORE - domScore)} pts p/ o gatilho de ${domOB ? 'venda' : 'compra'}`) +
    (srNear && srNear.zone ? ` · 🧱 ${srNear.role} $${fmtP(srNear.zone.mid)} (${srNear.grade})` : '') +
    (pat && pat.fresh ? ` · 📸 clímax/flush detectado (${pat.dir === 'UP' ? 'topo' : 'fundo'})` : '') + FIXED;
  setScore(domScore, gradeOf(domScore), domScore);
  renderReasons(domOB ? ex.itemsOB : ex.itemsOS);
}
function renderBoleta(res) {
  // Boleta = ordens da COLHEITADEIRA (FAÇA ISSO) quando há ciclo; sem ciclo,
  // o estado das guardas que podem bloquear o próximo gatilho.
  const el = $('boleta');
  const cyc = activeColheitaCycle();
  if (!cyc) {
    const info = state.colhInfo;
    const items = guardStatus(info);
    el.innerHTML = `<div class="wait-box">⏳ <b>AGUARDAR EXTREMO</b> — nenhum ciclo armado.` +
      `<div class="mono" style="font-size:11.5px;margin-top:6px">Gatilho 1h fechado (Extremômetro): sobrecompra ≥${EXTREMO_CFG.TRIGGER_SCORE} + RSI ≥${EXTREMO_CFG.RSI_OB} + esticamento/Bollinger → VENDA 📸 · sobrevenda espelhada → COMPRA` +
      (info && info.rsi != null ? `<br>Último fechamento: RSI ${info.rsi.toFixed(0)} · $${fmtP(info.close)} · BB $${fmtP(info.bbLower)}–$${fmtP(info.bbUpper)}` : '') +
      (info && info.extreme ? `<br>🎯 SOBRECOMPRA <b>${info.extreme.scoreOB}/100</b> · SOBREVenda ${info.extreme.scoreOS}/100` : '') +
      (info && info.flush ? `<br>📸 ${info.flush.dir === 'UP' ? `TOPO&FLUSH (venda): euforia ${info.flush.flushPct.toFixed(1)}% após pernada ${info.flush.legPct.toFixed(1)}%` : `Flush ${info.flush.flushPct.toFixed(1)}% após pernada ${info.flush.legPct.toFixed(1)}%`} — estágio <b>${info.flush.stage}</b> (score ${info.flush.score})` : '') +
      `</div><ul class="reasons" style="margin-top:8px">${items.map(it =>
        `<li class="${it.ok ? 'ok' : 'no'}"><span class="ic">${it.ok ? '✓' : '✗'}</span><span>${it.label}</span></li>`).join('')}</ul></div>`;
    return;
  }
  el.innerHTML =
    `<div class="card plan-card ${cyc.dir === 'LONG' ? 'long' : 'short'}">
      <div class="plan-head">
        <span class="badge ${cyc.dir === 'LONG' ? 'badge-long' : 'badge-short'}">${cyc.dir}</span>
        <span class="plan-meta">🚜 COLHEITADEIRA · ${cyc.status === 'ARMED' ? 'FAÇA ISSO' : 'AUDITANDO'} · BTC/USDT perp 1h</span>
        <button id="copyBtn" class="btn-mini" title="Copiar as ordens como texto">⎘ Copiar ordens</button>
      </div>
      <div class="mono" style="font-size:11px;color:var(--muted);margin-bottom:4px">
        Margem $${fmtP(cyc.marginTotal)} · isolada ${COLH.LEVERAGE}x · médio com escada cheia $${fmtP(cyc.fullAvg)} (${cyc.fullAvgPct >= 0 ? '+' : ''}${cyc.fullAvgPct.toFixed(2)}% da base) · RSI gatilho ${cyc.triggerRsi != null ? cyc.triggerRsi.toFixed(0) : '—'}
      </div>
      ${ordersRowsHtml(cyc)}
      <div class="plan-foot">
        <span>Saída: toque na EMA20</span><span>Trailing ${COLH.TRAIL_ON_PCT}%→${COLH.TRAIL_OFF_PCT}%</span><span>Time stop ${COLH.TIME_STOP_H}h</span>
      </div>
    </div>`;
}
function lvlMini(label, val, color) {
  return `<div class="plan-lvl"><div class="label" style="color:${color}">${label}</div>` +
    `<div class="value mono">$${fmtP(val)}</div></div>`;
}
function renderAuditor() {
  // Card principal = COLHEITADEIRA: vigília de extremos, FAÇA ISSO ao armar o
  // ciclo, e diretiva ao vivo (camada pendente / EMA20 / trailing) auditando.
  const el = $('decisionCard');
  const pill = $('auditorPill');
  const cyc = activeColheitaCycle();
  const ref = state.bySymbol && state.bySymbol.BTCUSDT && state.bySymbol.BTCUSDT[COLH_TF];
  const priceNow = ref ? ref.meta.last_close : (state.colhInfo ? state.colhInfo.close : null);
  const emaNow = ref ? ref.meta.ema20 : (state.colhInfo ? state.colhInfo.ema20 : null);
  if (cyc) {
    const armed = cyc.status === 'ARMED';
    if (pill) { pill.className = 'auditor-pill' + (armed ? ' call' : ''); pill.textContent = armed ? '🎯 EXTREMO · FAÇA ISSO' : `🎯 REVERSÃO ${cyc.dir} EM ANDAMENTO`; }
    const avg = cycleAvg(cyc);
    const pnlNow = avg != null && priceNow != null ? cyclePnl(cyc, priceNow) : null;
    const since = new Date(cyc.baseTime).toLocaleString('pt-BR', { day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const layersTxt = cyc.layers.map(l =>
      l.cancelled ? `<span style="color:var(--muted)">${l.name}✗</span>`
      : l.filled ? `<span style="color:var(--green)">${l.name}✓</span>`
      : `<span style="color:var(--yellow)">${l.name}…</span>`).join(' ');
    el.innerHTML =
      `<div class="dec-head"><div class="label">🚜 ${armed ? 'Sinal de extremo — FAÇA ISSO' : 'Ciclo em auditoria'}</div><span class="dec-tf mono">BTC/USDT perp · 1h</span></div>
       <div class="dec-main">
         <span class="badge ${cyc.dir === 'LONG' ? 'badge-long' : 'badge-short'}">${cyc.dir}</span>
         <span class="dec-mode ${armed ? 'limit' : 'now'}">${armed ? '🎯 ARMAR ORDENS' : '🛰️ AUDITANDO'}</span>
         <span class="muted" style="font-size:11.5px">gatilho ${since} · RSI ${cyc.triggerRsi != null ? cyc.triggerRsi.toFixed(0) : '—'} · margem $${fmtP(cyc.marginTotal)} (escada cheia: médio ${cyc.fullAvgPct >= 0 ? '+' : ''}${cyc.fullAvgPct.toFixed(2)}%)${cyc.extremeScore != null ? ` · origem <b>🎯 EXTREMO ${cyc.extremeSide === 'OB' ? 'sobrecompra (VENDA 📸)' : 'sobrevenda (COMPRA)'}</b> score ${cyc.extremeScore}/100${cyc.pattern ? ` + ${cyc.pattern.dir === 'UP' ? 'TOPO&FLUSH' : 'FUNDO&RECOVERY'}` : ''}${cyc.srZone ? ` · 🧱 zona <b>${cyc.srZone.role} $${fmtP(cyc.srZone.mid)}</b> (${cyc.srZone.grade})${cyc.srTarget ? ` · alvo zona $${fmtP(cyc.srTarget.mid)}` : ''}${cyc.srStop != null ? ` · stop estrutural $${fmtP(cyc.srStop)}` : ''}` : ''}` : ''}</span>
       </div>
       <div class="dec-grid">
         ${lvlMini('Base', cyc.base, YELLOW)}${lvlMini('Médio (preenchido)', avg != null ? avg : '—', '#4db3ff')}${lvlMini('Alvo EMA20', emaNow != null ? emaNow : '—', GREEN)}${lvlMini('Disjuntor', cyc.sl, RED)}
       </div>
       <div class="dec-live">Camadas: <b class="mono">${layersTxt}</b>${pnlNow != null ? ` · PnL est. agora <b class="mono" style="color:${pnlNow >= 0 ? 'var(--green)' : 'var(--red)'}">${pnlNow >= 0 ? '+' : ''}$${fmtP(pnlNow)}</b>` : ''}<br>➡️ ${nextDirective(cyc, priceNow, emaNow)}</div>
       <div class="dec-actions">
         ${armed ? `<button class="btn-mini" data-action="confirm">✓ Ordens posicionadas</button><button class="btn-mini" data-action="discard">✕ Descartar</button>` : ''}
         <button class="btn-mini" data-action="goto" data-symbol="BTCUSDT" data-tf="1h">📊 Ver escada no 1h</button>
         <button class="btn-mini" data-action="copy">⎘ Copiar ordens</button>
       </div>`;
    return;
  }
  if (pill) { pill.className = 'auditor-pill'; pill.textContent = '🎯 CAÇADOR DE EXTREMOS · EM VIGÍLIA'; }
  const info = state.colhInfo;
  const ratio = colheitaRatio();
  el.innerHTML =
    `<div class="label" style="margin-bottom:8px">🎯 CAÇADOR DE EXTREMOS · reversão contra o movimento (BTC perp 1h)</div>
     <div class="dec-wait">⏳ <b>VIGÍLIA DE EXTREMOS</b> — sobrecompra extrema → <b>VENDE 📸</b> · sobrevenda extrema → <b>COMPRA</b>, só no <b>fechamento</b> de candle 1h.
     ${info && info.rsi != null ? `<div class="dec-near mono">Último fechamento: RSI ${info.rsi.toFixed(0)} · fech. $${fmtP(info.close)} · BB $${fmtP(info.bbLower)}–$${fmtP(info.bbUpper)} · EMA20 $${fmtP(info.ema20)}${info.blocked ? ` · <b style="color:var(--yellow)">gatilho bloqueado: ${info.blocked}</b>` : ''}</div>` : ''}
     ${info && info.extreme ? `<div class="dec-near mono">🎯 Extremômetro: <b>SOBRECOMPRA ${info.extreme.scoreOB}/100</b> · SOBREVenda ${info.extreme.scoreOS}/100 · gatilho em 70 + RSI ${'≥75/≤25'}</div>` : ''}
     ${info && info.sr && info.sr.zones && info.sr.zones.length && info.close != null ? (() => { const zs = info.sr.zones; const ab = zs.filter(z => z.mid >= info.close).sort((a, b) => a.mid - b.mid)[0]; const be = zs.filter(z => z.mid < info.close).sort((a, b) => b.mid - a.mid)[0]; return `<div class="dec-near mono">🧱 Zonas S/R 1h: ${ab ? `<span style="color:var(--red)">R $${fmtP(ab.mid)}</span>` : ''}${ab && be ? ' · ' : ''}${be ? `<span style="color:var(--green)">S $${fmtP(be.mid)}</span>` : ''} — o extremo só arma a ≤1,5×ATR de uma zona (PLENA/FORTE)</div>`; })() : ''}
     ${info && info.topCand ? `<div class="dec-near mono">🎯 ${info.topCand.dir === 'SHORT' ? 'Topo' : 'Fundo'} em formação: extrema $${fmtP(info.topCand.dir === 'SHORT' ? info.topCand.high : info.topCand.low)} · contexto ${info.topCand.contextScore}/100 — arma na confirmação (fechar ${info.topCand.dir === 'SHORT' ? 'abaixo de' : 'acima de'} $${fmtP(info.topCand.close)}), não no primeiro extremo</div>` : ''}
     ${info && info.flush ? `<div class="dec-near mono">📸 Contexto flush/clímax: ${info.flush.dir === 'UP' ? `<b>TOPO&FLUSH — VENDA</b>: euforia de ${info.flush.flushPct.toFixed(1)}% após pernada de ${info.flush.legPct.toFixed(1)}%` : `flush de capitulação ${info.flush.flushPct.toFixed(1)}% após pernada de ${info.flush.legPct.toFixed(1)}%`} há ${info.flush.age} candle(s) — estágio <b>${info.flush.stage}</b> (score ${info.flush.score}/100)</div>` : `<div class="dec-sub">📸 Nenhum topo/flush tipo foto nas últimas 30h — procurando pernada + clímax.</div>`}
     <div class="dec-sub">Métrica-mestra: colheitas : disjuntores = <b>${ratio.col} : ${ratio.dis}</b> (razão ${ratio.ratio} — a tese vive acima de 4:1). Quando disparar, o app mostra o <b>FAÇA ISSO</b> com preço e quantidade de cada camada; você posiciona uma vez e o auditor acompanha tudo.</div></div>`;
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
  $('rkSizeLabel').textContent = 'Tamanho (BTC)';
  if (!res) return;
  const cyc = activeColheitaCycle();
  const avg = cyc ? cycleAvg(cyc) : null;
  if (cyc && avg != null) {
    const ref = state.bySymbol && state.bySymbol.BTCUSDT && state.bySymbol.BTCUSDT[COLH_TF];
    const price = ref ? ref.meta.last_close : avg;
    const pnlSL = cyclePnl(cyc, cyc.sl);
    const pnlNow = cyclePnl(cyc, price);
    $('riskNote').textContent = `Ciclo ${cyc.dir}: ${cycleFilledCount(cyc)}/4 camadas preenchidas · médio $${fmtP(avg)} · PnL est. agora ${pnlNow >= 0 ? '+' : ''}$${fmtP(pnlNow)}.`;
    $('rkRisk').textContent = '$' + fmtP(Math.abs(pnlSL)) + ' no disjuntor';
    $('rkSize').textContent = cycleFilledQty(cyc).toFixed(3) + ' BTC';
    $('rkNotional').textContent = fmtUsd(cycleFilledNotional(cyc));
    $('rkLev').textContent = COLH.LEVERAGE + 'x isolada';
    $('rkMargin').textContent = fmtUsd(cycleFilledMargin(cyc));
    $('rkLiq').textContent = '$' + fmtP(cyc.sl);
    return;
  }
  // Sem ciclo preenchido: simulação ancorada SEMPRE no 1h (TF em tela não
  // pode virar a direção da simulação — a recomendação é do 1h fechado).
  const ref1h = (state.bySymbol && state.bySymbol.BTCUSDT && state.bySymbol.BTCUSDT[COLH_TF]) || res;
  let entry, sl, dir;
  entry = ref1h.meta.last_close;
  dir = ref1h.trend === 'BAIXA' ? 'SHORT' : 'LONG';
  const atr = ref1h.meta.atr || entry * 0.005;
  sl = dir === 'LONG' ? entry - 1.5 * atr : entry + 1.5 * atr;
  const rc = riskCalculator(bal, rp, entry, sl, dir);
  $('riskNote').textContent = cyc
    ? `Ciclo ${cyc.dir} armado aguardando preenchimento — simulação ancorada no 1h (tendência ${ref1h.trend}).`
    : `Simulação (sem ciclo): entrada no fechamento 1h, SL = 1,5× ATR(1h) — o TF do gráfico não interfere.`;
  $('rkRisk').textContent = fmtUsd(rc.riskUsdt);
  $('rkSize').textContent = rc.size ? rc.size.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—';
  $('rkNotional').textContent = fmtUsd(rc.notional);
  $('rkLev').textContent = rc.leverage ? rc.leverage.toFixed(2) + 'x' : '—';
  $('rkMargin').textContent = fmtUsd(rc.margin);
  $('rkLiq').textContent = rc.liqPrice ? '$' + fmtP(rc.liqPrice) : '—';
}

/* ---------------- diário de sinais (= chamadas do auditor) ---------------- */
function exportJournalCsv() {
  const cycs = loadColheita().cycles;
  if (!cycs.length) { toast('Diário vazio', 'Nenhum ciclo para exportar ainda.', 'info'); return; }
  const head = ['data','direcao','base','score_extremo','lado_extremo','rsi_gatilho','margem_usdt','status','desfecho','pnl_usdt','camadas_preenchidas','padrao'].join(';');
  const rows = cycs.map(x => [
    new Date(x.createdAt).toISOString(), x.dir, x.base,
    x.extremeScore != null ? x.extremeScore : '', x.extremeSide || '',
    x.triggerRsi != null ? x.triggerRsi.toFixed(1) : '', x.marginTotal, x.status, x.outcome || '',
    x.pnlUsdt != null ? x.pnlUsdt : '', x.layers.filter(l => l.filled).length,
    x.pattern ? (x.pattern.dir === 'UP' ? 'TOPO&FLUSH' : 'FUNDO&RECOVERY') : '',
  ].join(';'));
  const csv = '\ufeff' + head + '\n' + rows.join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'cacador-de-extremos-diario.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  toast('Diário exportado', `${cycs.length} ciclo(s) em ${'cacador-de-extremos-diario.csv'}.`, 'ok');
}
function renderJournal() {
  // Diário = ciclos da COLHEITADEIRA (colheitas, disjuntores e a razão-mestra).
  const c = loadColheita();
  const j = c.cycles;
  const ratio = colheitaRatio();
  const totalPnl = j.reduce((a, x) => a + (x.pnlUsdt || 0), 0);
  const open = j.filter(e => e.status === 'ARMED' || e.status === 'ACTIVE').length;
  $('jrStats').innerHTML =
    `<span class="chip">Ciclos <b>${j.length}</b></span>` +
    `<span class="chip">Abertos <b>${open}</b></span>` +
    `<span class="chip">Colheitas <b>${ratio.col}</b></span>` +
    `<span class="chip">Disjuntores <b>${ratio.dis}</b></span>` +
    `<span class="chip" title="A tese vive acima de 4 colheitas por disjuntor">Razão <b class="${ratio.dis && ratio.col / ratio.dis >= 4 ? 'pos' : ''}">${ratio.col} : ${ratio.dis} (${ratio.ratio})</b></span>` +
    `<span class="chip">PnL total est. <b class="${totalPnl > 0 ? 'pos' : totalPnl < 0 ? 'neg' : ''}">${totalPnl >= 0 ? '+' : ''}$${fmtP(totalPnl)}</b></span>`;
  if (!j.length) {
    $('jrList').innerHTML = '<div class="muted">Nenhum ciclo ainda. Quando um fechamento 1h disparar o EXTREMÔMETRO (score ≥70 + RSI extremo + esticamento confirmado), o ciclo entra aqui automaticamente.</div>';
    return;
  }
  const pill = e => e.status === 'ARMED'
    ? '<span class="st-pill st-ARMED">ARMADO</span>'
    : e.status === 'ACTIVE'
    ? '<span class="st-pill st-ACTIVE">AUDITANDO</span>'
    : `<span class="st-pill st-${e.outcome || 'CLOSED'}">${e.outcome || 'ENCERRADO'}</span>`;
  const rTxt = e => e.pnlUsdt == null
    ? `<span class="jr-r zero">há ${ago(e.createdAt)}</span>`
    : `<span class="jr-r ${e.pnlUsdt > 0 ? 'pos' : e.pnlUsdt < 0 ? 'neg' : 'zero'}">${e.pnlUsdt >= 0 ? '+' : ''}$${fmtP(e.pnlUsdt)}</span>`;
  const avgTxt = e => {
    const f = e.layers.filter(l => l.filled);
    if (!f.length) return 'sem fill';
    const q = f.reduce((a2, l) => a2 + l.qty, 0);
    return '$' + fmtP(f.reduce((a2, l) => a2 + l.fillPrice * l.qty, 0) / q);
  };
  $('jrList').innerHTML = j.slice(-8).reverse().map(e =>
    `<div class="row-item"><span class="badge ${e.dir === 'LONG' ? 'badge-long' : 'badge-short'}" style="font-size:10.5px;padding:3px 8px">${e.dir}</span>` +
    `<span class="grow"><span class="main mono" style="font-size:12px">BTC · 1h · base $${fmtP(e.base)}</span>` +
    `<div class="sub mono">Médio ${avgTxt(e)} · ${e.layers.filter(l => l.filled).length}/4 camadas · margem $${fmtP(e.marginTotal)} · RSI ${e.triggerRsi != null ? e.triggerRsi.toFixed(0) : '—'}</div></span>` +
    `${rTxt(e)}${pill(e)}</div>`).join('') +
    `<div class="muted" style="font-size:10.5px;margin-top:6px">* PnL estimado (preço de saída × camadas preenchidas, custo de ${COLH.COST_PCT}% do nocional embutido; sem funding/slippage). A métrica que julga a estratégia é a razão colheitas:disjuntores.</div>`;
}

/* ---------------- carregamento principal (auditor + gráfico) ---------------- */
async function load() {
  if (state.loading) return;
  if (Date.now() < (state.nextRetryAt || 0)) return; // backoff após falha (não martela a Binance)
  state.loading = true;
  document.body.classList.add('busy');
  setStatus('🛡️ Auditor varrendo o mercado…');
  try {
    const tasks = [], seen = new Set();
    const addTask = (sym, tf) => {
      const k = sym + '|' + tf;
      if (!seen.has(k)) { seen.add(k); tasks.push([sym, tf]); }
    };
    // Modo enxuto: a decisão mora no 1h (full + fechado); 4h/1d alimentam o card
    // multi-TF; o TF em tela é só o gráfico. (15m/30m não são mais buscados.)
    AUDIT_BASE.forEach(sym => { addTask(sym, COLH_TF); addTask(sym, '4h'); addTask(sym, '1d'); });
    addTask(state.symbol, state.tf);

    const fetchOne = async ([sym, tf]) => {
      try {
        const lim = (sym === 'BTCUSDT' && tf === COLH_TF) ? 1000 : state.limit;
        const c = await fetchKlines(sym, tf, lim);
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
      // Auditoria: SÓ velas fechadas do 1h (decisão imune ao tick intra-vela).
      // Cópias rasas: analyze(fechada) não pode mutar os objetos da série completa.
      if (tf === COLH_TF) {
        const closed = c.slice(0, -1).map(k => ({ ...k }));
        if (closed.length > 50) {
          (closedBySymbol[sym] = closedBySymbol[sym] || {})[tf] = analyze(closed, tf, state.swing);
          epochs[sym + '|' + tf] = closed[closed.length - 1].time;
        }
      }
    });
    state._lastEpoch1h = epochs['BTCUSDT|1h'] || 0;
    const ref1hNow = bySymbol.BTCUSDT && bySymbol.BTCUSDT[COLH_TF];
    state.srZones = ref1hNow ? detectSRZones(ref1hNow.candles) : [];
    state.chartOps = computeChartOps(ref1hNow && ref1hNow.candles);
    const byTf = bySymbol[state.symbol] || {};
    state.bySymbol = bySymbol;
    colheitaCycle(bySymbol, closedBySymbol, epochs, ticker ? ticker.lastPrice : null); // núcleo 1h ANTES de cobrar o TF em tela

    // Degradação graciosa: sem o TF em tela, mostra o 1h — a decisão continua.
    let res = byTf[state.tf];
    const degraded = !res;
    if (degraded) res = byTf[COLH_TF];
    if (!res) throw new Error('sem dados do BTC 1h (tente novamente)');

    const multi = ['1h', '4h', '1d'].map(tf => ({ tf, trend: byTf[tf] ? byTf[tf].trend : '—' }));

    state.candles = res.candles; state.results = byTf; state.result = res;
    state.multi = multi; state.ticker = ticker;
    state.failStreak = 0; state.nextRetryAt = 0;

    renderTicker(ticker);
    renderTiles(res);
    renderVerdict(); // recomendação fixa do 1h — independente do TF do gráfico
    renderAuditor();
    renderBoleta(res);
    renderMulti(res, multi);
    renderStruct(res);
    renderRisk(res);
    updateChart(res);
    renderJournal();
    if (degraded) showChartMsg(`O TF ${state.tf} não respondeu agora — exibindo o 1h. A recomendação continua normal.`);
    else $('chartMsg').hidden = true;

    const cycNow = activeColheitaCycle();
    const infoNow = state.colhInfo;
    const baseStatus = cycNow
      ? `🚜 Colheitadeira: ciclo ${cycNow.dir} ${cycNow.status === 'ARMED' ? 'armado — FAÇA ISSO' : 'em auditoria'} · atualizado às ${new Date().toLocaleTimeString('pt-BR')}`
      : `🎯 Caçador de extremos em vigília${infoNow && infoNow.extreme ? ` · sobrecompra ${infoNow.extreme.scoreOB}/100 · sobrevenda ${infoNow.extreme.scoreOS}/100` : ''}${infoNow && infoNow.rsi != null ? ` · RSI 1h ${infoNow.rsi.toFixed(0)}` : ''} · decisões no fechamento do candle 1h · atualizado às ${new Date().toLocaleTimeString('pt-BR')}`;
    setStatus(baseStatus + (degraded ? ' · ⚠️ TF em tela indisponível — mostrando 1h' : ''));
    setConn(true);
  } catch (e) {
    state.failStreak = (state.failStreak || 0) + 1;
    const delaySec = Math.min(300, VIGIL_SEC * Math.pow(2, Math.min(state.failStreak - 1, 4)));
    state.nextRetryAt = Date.now() + delaySec * 1000;
    setStatus(`Falha ao obter dados da Binance: ${e.message} · nova tentativa em ~${delaySec}s (ou ⟳ Atualizar)`, true);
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
    // Regressiva da DECISÃO: tempo até o próximo fechamento 1h (não do TF em tela).
    const now = Date.now();
    const ms = (Math.floor(now / 3600000) + 1) * 3600000 - now;
    const s = Math.floor(ms / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('countdown').textContent = `${mm}:${ss}`;
  };
  tick();
  setInterval(tick, 1000);
}

/* ---------------- copiar / navegação / expandir ---------------- */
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
  // Copia as ORDENS do ciclo da Colheitadeira (preço/quantidade exatos).
  const cyc = activeColheitaCycle();
  if (!cyc) { toast('Sem ciclo ativo', 'A Colheitadeira está em vigília — nenhuma ordem para copiar.', 'info'); return; }
  copyText(ordersText(cyc));
}
function syncTfButtons() {
  document.querySelectorAll('.tf-btn').forEach(b => {
    const on = b.dataset.tf === state.tf;
    b.classList.toggle('active', on);
    if (b.setAttribute) b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function setTf(tf) {
  if (!TFS.includes(tf)) return;
  state.tf = tf;
  state.fitNext = true;
  state.nextRetryAt = 0; // ação do usuário fura o backoff
  syncTfButtons();
  savePrefs();
  load();
}
function gotoCall(symbol, tf) {
  // Foco absoluto em BTC/USDT: só o timeframe da chamada pode mudar.
  state.symbol = 'BTCUSDT';
  if (tf && TFS.includes(tf)) state.tf = tf;
  state.fitNext = true;
  state.nextRetryAt = 0;
  syncTfButtons();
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
  const ovMap = { ovOB: 'ob', ovFVG: 'fvg', ovLiq: 'liq', ovBOS: 'bos', ovEMA: 'ema', ovVWAP: 'vwap', ovBB: 'bb', ovEMA20: 'ema20', ovFlush: 'flush', ovSR: 'sr', ovOps: 'ops' };
  Object.entries(ovMap).forEach(([id, key]) => { $(id).checked = !!state.overlays[key]; });
  syncTfButtons();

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
      toast('Alertas ativados', 'Você será avisado (toast + notificação + som) quando a Colheitadeira armar um ciclo, preencher camadas ou encerrar (colheita/disjuntor).', 'ok');
    } else {
      toast('Alertas desativados', 'Notificações sonoras desligadas.', 'info');
    }
  });
  $('refreshBtn').addEventListener('click', () => { state.nextRetryAt = 0; load(); });
  $('jrExport').addEventListener('click', exportJournalCsv);
  // Multi-abas: outra aba mexeu no estado salvo -> recarrega ele aqui na hora.
  window.addEventListener('storage', e => {
    if (e.key !== COLH_KEY) return;
    state.colh = null; loadColheita();
    renderVerdict(); renderAuditor(); renderBoleta(state.result); renderJournal();
  });
  $('cycleMargin').value = state.cycleMargin;
  $('cycleMargin').addEventListener('input', e => {
    const v = parseFloat(e.target.value);
    if (v > 0) { state.cycleMargin = v; savePrefs(); }
    if (state.result) { renderAuditor(); renderBoleta(state.result); }
  });
  $('balance').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('riskPct').addEventListener('input', () => { renderRisk(state.result); savePrefs(); });
  $('jrClear').addEventListener('click', () => {
    state.colh = { cycles: [], guards: freshColhGuards() };
    state.colh.guards.lastHandledEpoch = state._lastEpoch1h || 0; // não rearmar o fechamento já tratado
    state.colhInfo = null;
    saveColheita();
    renderJournal();
    renderAuditor();
    renderBoleta(state.result);
    updateChart(state.result);
    toast('Diário limpo', 'O histórico de ciclos da Colheitadeira foi apagado deste navegador.', 'info');
  });
  $('boleta').addEventListener('click', e => { if (e.target.id === 'copyBtn') copyPlan(); });
  $('decisionCard').addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'goto') gotoCall(btn.dataset.symbol, btn.dataset.tf);
    if (btn.dataset.action === 'copy') copyPlan();
    if (btn.dataset.action === 'confirm') confirmColheita();
    if (btn.dataset.action === 'discard') discardColheita();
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
    loadColheita, saveColheita, activeColheitaCycle, colheitaCycle, confirmColheita, discardColheita,
    cycleAvg, cyclePnl, cycleFilledCount, nextDirective, ordersText, guardStatus, colheitaRatio, freshColhGuards,
    renderVerdict, renderRisk, exportJournalCsv, simulateChartCycles, computeChartOps, state,
  };
}
