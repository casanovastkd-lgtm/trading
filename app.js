/*
 * app.js — WYCKOFF HUNTER AI (BTC/USDT)
 * UI: gráfico por TF (1m–1M) com bordas do range Wyckoff, marcadores de
 * eventos e plano do Spring Hunter; radar MTF, feed Spring Ops ao vivo e
 * contexto de liquidez. Decisões somente sobre velas FECHADAS do TF em tela.
 * Análise/paper trading — sem ordens automáticas.
 */

const TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const VIGIL_SEC = 20;        // cadência de vigília (segundos) — sempre ligada
const YELLOW = '#F0B90B', GREEN = '#0ecb81', RED = '#f6465d', PURPLE = '#b18cff';
const PREF_KEY = 'wyck_prefs_v1';

const state = {
  symbol: 'BTCUSDT', tf: '1h', limit: 300,
  overlays: { wyck: true, springs: true, ema20: true, channel: false },
  wyckMode: 'CD', wyck: null, wyckHunter: null, wyckCompare: null, wyckAlertSeen: {}, wyckWebhook: '', wyckLeverage: 5,
  chartSprings: null,
  mtfScan: null, mtfScanRunning: false, mtfSeries: null, mtfTs: 0,
  liqRaw: {}, forceEvents: [], forceWs: null,
  candles: [], closedCandles: [], ticker: null,
  alertsOn: false, autoSec: VIGIL_SEC, loading: false,
  failStreak: 0, nextRetryAt: 0,
  chart: null, series: {}, priceLines: [], lwReady: false, fitNext: true,
  prevPrice: null, audioCtx: null,
  klineWs: null, klineWsTf: null,
  _prefs: {},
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

function fmtP(v) {
  if (v == null || isNaN(v)) return '—';
  const a = Math.abs(v);
  if (a >= 100) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a >= 1) return v.toFixed(3);
  return v.toFixed(5);
}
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

function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      tf: state.tf, overlays: state.overlays, wyckMode: state.wyckMode,
      balance: $('balance') ? $('balance').value : 1000,
      riskPct: $('riskPct') ? $('riskPct').value : 1,
    }));
  } catch (e) {}
}
function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) {}
  if (p.overlays) Object.assign(state.overlays, p.overlays);
  if (TFS.includes(p.tf)) state.tf = p.tf;
  if (['C', 'D', 'CD'].includes(p.wyckMode)) state.wyckMode = p.wyckMode;
  state._prefs = p;
}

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

/* ---------------- gráfico (Lightweight Charts v4) ---------------- */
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
  S.ema20 = chart.addLineSeries({ color: '#4db3ff', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });

  S.candle.priceScale().applyOptions({ scaleMargins: { top: 0.04, bottom: 0.22 } });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.76, bottom: 0 } });

  if ('ResizeObserver' in window) {
    new ResizeObserver(() => {
      try { chart.resize(Math.floor(el.clientWidth) || 900, Math.floor(el.clientHeight) || 620); } catch (e) {}
    }).observe(el);
  }
  state.chart = chart; state.series = S; state.lwReady = true;
}

function updateChart() {
  if (!state.lwReady || !state.chart || !state.candles.length) return;
  const S = state.series, c = state.candles;
  const t = k => Math.round(k.time / 1000);
  const toLine = arr => arr.map((v, i) => v == null ? null : { time: t(c[i]), value: v }).filter(Boolean);

  S.candle.setData(c.map(k => ({ time: t(k), open: k.open, high: k.high, low: k.low, close: k.close })));
  S.vol.setData(c.map(k => ({
    time: t(k), value: k.volume,
    color: k.close >= k.open ? 'rgba(14,203,129,0.45)' : 'rgba(246,70,93,0.45)',
  })));
  if (S.ema20) S.ema20.setData(state.overlays.ema20 ? toLine(ema(c.map(k => k.close), 20)) : []);

  state.priceLines.forEach(l => { try { S.candle.removePriceLine(l); } catch (e) {} });
  state.priceLines = [];
  const LS = window.LightweightCharts.LineStyle;
  const addLine = (price, color, title, style, axis) => {
    if (price == null) return;
    const l = S.candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: axis !== false, title });
    state.priceLines.push(l);
  };
  const chip = $('chartCall');

  // WYCKOFF: bordas tracejadas do range + plano do setup ATIVO (linha amarela só após gatilho confirmado)
  if (state.overlays.wyck && state.wyck && state.wyck.state) {
    const ws2 = state.wyck.state;
    const accW = ws2.side === 'ACC';
    const edgeCol = accW ? 'rgba(240,185,11,0.8)' : 'rgba(168,85,247,0.8)';
    if (ws2.top != null) addLine(ws2.top, edgeCol, 'TOPO $' + fmtP(ws2.top), LS.Dashed, false);
    if (ws2.bot != null) addLine(ws2.bot, edgeCol, 'FUNDO $' + fmtP(ws2.bot), LS.Dashed, false);
    const wSetups = state.wyck.setups || [];
    const wLast = wSetups.length ? wSetups[wSetups.length - 1] : null;
    if (wLast && wLast.status === 'ATIVO') {
      addLine(wLast.entry, '#F0B90B', 'WYCKOFF ' + wLast.kind + ' $' + fmtP(wLast.entry), LS.Solid);
      addLine(wLast.stop, '#f6465d', 'STOP $' + fmtP(wLast.stop), LS.Solid);
      addLine(wLast.target, '#0ecb81', 'ALVO $' + fmtP(wLast.target), LS.Solid);
      chip.textContent = `🧭 Wyckoff ${wLast.kind} ${wLast.dir} ATIVO · entrada $${fmtP(wLast.entry)} · R:R 1:${Number(wLast.rr).toFixed(2)} · fase ${ws2.phase}`;
      chip.className = 'chart-call mono on';
    } else {
      chip.textContent = `🧭 Wyckoff: range de ${accW ? 'acumulação' : 'distribuição'} · fase ${ws2.phase}${ws2.top != null ? ` · $${fmtP(ws2.bot)}–$${fmtP(ws2.top)}` : ''} — ${ws2.phase === 'A' || ws2.phase === 'B' ? 'sem entrada (só contexto)' : 'aguardando gatilho · modo ' + (state.wyckMode || 'CD')}`;
      chip.className = 'chart-call mono';
    }
    // SPRING HUNTER: linha de invalidação (extrema) + TPs só da modalidade VALIDADA ativa;
    // modalidade A (preliminar) aparece tracejada em cinza — nunca como entrada validada.
    const hp = state.wyckHunter;
    if (hp && hp.spring && hp.spring.life !== 'INVALIDADO') {
      addLine(hp.spring.extreme, accW ? 'rgba(246,70,93,0.75)' : 'rgba(14,203,129,0.75)', (accW ? 'INVAL SPRING $' : 'INVAL UTAD $') + fmtP(hp.spring.extreme), LS.Dashed, false);
    }
    const hLvOf = k => hp && hp.modalities && hp.modalities[k] && hp.modalities[k].status === 'VALIDADA' ? hp.modalities[k].levels : null;
    const hLv = (wLast && wLast.status === 'ATIVO') ? (['LPS', 'LPSY'].includes(wLast.kind) ? hLvOf('C') : hLvOf('B')) : null;
    if (hLv) {
      addLine(hLv.tp1, 'rgba(14,203,129,0.75)', 'TP1 $' + fmtP(hLv.tp1), LS.Dashed);
      addLine(hLv.tp2, 'rgba(14,203,129,0.9)', 'TP2 $' + fmtP(hLv.tp2), LS.Dashed);
      addLine(hLv.tp3, '#0ecb81', 'TP3 $' + fmtP(hLv.tp3), LS.Solid);
    } else if (hp && hp.modalities && hp.modalities.A && hp.modalities.A.status.indexOf('PRELIMINAR') === 0 && hp.modalities.A.levels) {
      addLine(hp.modalities.A.levels.entry, 'rgba(148,163,184,0.9)', 'A PRELIMINAR $' + fmtP(hp.modalities.A.levels.entry), LS.Dashed, false);
      addLine(hp.modalities.A.levels.stop, 'rgba(148,163,184,0.7)', 'STOP-A $' + fmtP(hp.modalities.A.levels.stop), LS.Dashed, false);
    }
  } else {
    chip.textContent = '🧭 Wyckoff Hunter — sem range ativo neste TF · varrendo clímax (SC/BC)…';
    chip.className = 'chart-call mono';
  }

  // SPRING OPS AO VIVO: operação ATIVA do TF do gráfico (todas as estruturas).
  // B/avulsa = validada (amarela); A = preliminar tracejada cinza (nunca validada).
  if (state.overlays.springs && state.chartSprings && state.chartSprings.ops.length) {
    const sprAct = state.chartSprings.ops.filter(o2 => o2.status === 'ATIVO').pop();
    if (sprAct) {
      const sprPrelim = sprAct.modality === 'A';
      addLine(sprAct.entry, sprPrelim ? 'rgba(148,163,184,0.9)' : '#F0B90B', (sprPrelim ? 'A PRELIM ' : 'SPRING OP ') + sprAct.springKind + ' $' + fmtP(sprAct.entry) + (sprAct.subtype && sprAct.subtype !== 'CLÁSSICO' ? ' · ' + sprAct.subtype : ''), sprPrelim ? LS.Dashed : LS.Solid);
      addLine(sprAct.stop, sprPrelim ? 'rgba(148,163,184,0.7)' : '#f6465d', 'STOP $' + fmtP(sprAct.stop), sprPrelim ? LS.Dashed : LS.Solid);
      if (!sprPrelim) {
        addLine(sprAct.tp1, 'rgba(14,203,129,0.75)', 'TP1 $' + fmtP(sprAct.tp1), LS.Dashed);
        addLine(sprAct.tp2, 'rgba(14,203,129,0.9)', 'TP2 $' + fmtP(sprAct.tp2), LS.Dashed);
        addLine(sprAct.tp3, '#0ecb81', 'TP3 $' + fmtP(sprAct.tp3), LS.Solid);
      }
      addLine(sprAct.extreme, 'rgba(246,70,93,0.6)', 'EXTREMO $' + fmtP(sprAct.extreme), LS.Dashed, false);
    }
  }

  // CANAL ADAPTATIVO (V5.1): limites da regressão das 48 barras anteriores
  // (a barra atual nunca define o próprio limite). Desligado por padrão.
  if (state.overlays.channel) {
    const chNow = wyckAdaptiveChannel(c, c.length - 1, 48, atrSMA(c, 14));
    if (chNow) {
      addLine(chNow.upper, 'rgba(77,179,255,0.75)', 'CANAL SUP $' + fmtP(chNow.upper), LS.Dashed, false);
      addLine(chNow.lower, 'rgba(77,179,255,0.75)', 'CANAL INF $' + fmtP(chNow.lower), LS.Dashed, false);
    }
  }

  const markers = [];
  if (state.overlays.wyck && state.wyck && state.wyck.state) {
    // Eventos do range ativo: SC/BC→AR→ST→Spring/UTAD→Teste→SOS/SOW→LPS/LPSY→JOC/ICE.
    // Só candles que existem na série do gráfico; 1 marcador por candle (LPS/LPSY tem prioridade).
    const accM = state.wyck.state.side === 'ACC';
    const evColM = { SC: '#F0B90B', BC: '#a855f7', AR: 'rgba(148,163,184,0.95)', ST: 'rgba(148,163,184,0.95)', SPRING: '#0ecb81', UTAD: '#f6465d', TEST: '#0ecb81', UTEST: '#f6465d', SOS: '#0ecb81', SOW: '#f6465d', LPS: '#F0B90B', LPSY: '#a855f7', JOC: '#F0B90B', ICE: '#a855f7' };
    const chartTimes = new Set(c.map(k => t(k)));
    const wyByTime = {};
    state.wyck.state.events.forEach(ev2 => {
      const mt = Math.round(ev2.time / 1000);
      if (!chartTimes.has(mt)) return;
      const isLps = ev2.type === 'LPS' || ev2.type === 'LPSY';
      if (wyByTime[mt] && !isLps) return;
      wyByTime[mt] = { time: mt, position: accM ? 'belowBar' : 'aboveBar', color: evColM[ev2.type] || 'rgba(148,163,184,0.9)', shape: 'circle', text: ev2.type };
    });
    Object.values(wyByTime).forEach(mk2 => markers.push(mk2));
  }
  if (state.overlays.springs && state.chartSprings && state.chartSprings.ops.length) {
    // Histórico de operações de Spring do TF em tela (range + avulsos), por status:
    // verde = alvo atingido, âmbar = ativa, vermelho = stop/invalidada.
    const takenSpr = new Set(markers.map(m => m.time));
    const chartTimes3 = new Set(c.map(k => t(k)));
    state.chartSprings.ops.slice(-40).forEach(op => {
      if (op.status === 'NAO_ASSUMIDA' && !(op.blockReason && op.blockReason.indexOf('risco') === 0)) return; // jornal; só a recusa de risco marca × (V6.2)
      const mt = Math.round((op.confirmTime || op.time) / 1000);
      if (!chartTimes3.has(mt) || takenSpr.has(mt)) return;
      takenSpr.add(mt);
      const rejected = op.status === 'NAO_ASSUMIDA';
      const col = rejected ? 'rgba(148,163,184,0.95)' : op.status === 'LUCRO' ? 'rgba(14,203,129,0.95)' : (op.status === 'ATIVO' ? '#F0B90B' : op.status === 'EXPIRADA' ? 'rgba(148,163,184,0.9)' : 'rgba(246,70,93,0.85)');
      const lbl = rejected ? '×' : op.springKind + (op.subtype === 'SHAKEOUT' ? ' OUT' : op.subtype === 'WICK' ? ' WICK' : '');
      markers.push({ time: mt, position: op.dir === 'LONG' ? 'belowBar' : 'aboveBar', color: col, shape: 'circle', text: lbl });
    });
  }
  markers.sort((a, b) => a.time - b.time);
  S.candle.setMarkers(markers);

  if (state.fitNext) { try { state.chart.timeScale().fitContent(); } catch (e) {} state.fitNext = false; }
}

function renderWyckoff() {
  try {
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const mode = state.wyckMode || 'CD';
    ['C', 'D', 'CD'].forEach(m => { const b = $('wyMode' + m); if (b) b.classList.toggle('on', m === mode); });
    const w = state.wyck;
    const stW = w && w.state;
    const price = state.ticker && state.ticker.lastPrice != null ? state.ticker.lastPrice : (state.candles.length ? state.candles[state.candles.length - 1].close : null);
    const sideEl = $('wySide'), phEl = $('wyPhase');
    if (!stW) {
      if (sideEl) { sideEl.textContent = '—'; sideEl.className = 'wy-badge wy-side'; }
      if (phEl) { phEl.textContent = 'SEM RANGE'; phEl.className = 'wy-badge wy-phase-a'; }
      const provW = (state.candles && state.candles.length > 1) ? wyckProvisionalLevels(state.candles.slice(0, -1)) : null;
      set('wyNarrative', w ? 'Nenhum trading range Wyckoff ativo no histórico recente — aguardando clímax (SC/BC) com spread largo e volume extremo após uma pernada. Sem causa construída, não há efeito para operar.' + (provW ? ' Referência provisória (' + provW.source + ', sem faixa validada): topo ~$' + fmtP(provW.high) + ' · fundo ~$' + fmtP(provW.low) + ' (largura ' + provW.widthAtr + '×ATR) — só vigia de aproximação.' : '') : 'Aguardando histórico do TF em tela…');
      set('wyTop', provW ? '~$' + fmtP(provW.high) : '—'); set('wyBot', provW ? '~$' + fmtP(provW.low) : '—'); set('wyHeight', provW ? provW.widthAtr + '×ATR (prov.)' : '—'); set('wyBars', '—'); set('wySpring', '—'); set('wyLastEv', '—');
      set('wyEvents', '—');
      set('wyKind', '—'); set('wyEntry', '—'); set('wyStop', '—'); set('wyTarget', '—'); set('wyRR', '—');
      set('wyStatus', w ? 'sem setup' : '—');
    } else {
      const acc = stW.side === 'ACC';
      if (sideEl) { sideEl.textContent = acc ? 'ACUMULAÇÃO' : 'DISTRIBUIÇÃO'; sideEl.className = 'wy-badge wy-side ' + (acc ? 'wy-acc' : 'wy-dist'); }
      if (phEl) { phEl.textContent = 'FASE ' + stW.phase; phEl.className = 'wy-badge wy-phase-' + stW.phase.toLowerCase(); }
      set('wyNarrative', wyckNarrative(stW, price));
      set('wyTop', stW.top != null ? '$' + fmtP(stW.top) : '—');
      set('wyBot', stW.bot != null ? '$' + fmtP(stW.bot) : '—');
      set('wyHeight', stW.height != null ? '$' + fmtP(stW.height) : '— (janela AR formando)');
      set('wyBars', String(stW.bars));
      set('wySpring', stW.springType ? (stW.springType + ' · ' + (stW.springState || '')) : '—');
      const lastEv = stW.events[stW.events.length - 1];
      set('wyLastEv', lastEv ? lastEv.type + ' · $' + fmtP(lastEv.price) : '—');
      set('wyEvents', stW.events.map(e => e.type).join(' → '));
      const setups = w.setups || [];
      const last = setups.length ? setups[setups.length - 1] : null;
      if (last) {
        set('wyKind', last.kind + ' · ' + last.dir);
        set('wyEntry', '$' + fmtP(last.entry) + (last.status === 'ATIVO' ? '' : ' (' + last.status + ')'));
        set('wyStop', '$' + fmtP(last.stop));
        set('wyTarget', '$' + fmtP(last.target));
        set('wyRR', '1:' + Number(last.rr).toFixed(2));
        set('wyStatus', last.status + (last.r != null ? ' (' + (last.r >= 0 ? '+' : '') + Number(last.r).toFixed(2) + 'R)' : ''));
      } else {
        set('wyKind', '—');
        set('wyEntry', '—'); set('wyStop', '—'); set('wyTarget', '—'); set('wyRR', '—');
        set('wyStatus', stW.phase === 'A' || stW.phase === 'B' ? 'sem entrada — Fase ' + stW.phase + ' é só contexto' : 'aguardando gatilho (modo ' + mode + ')');
      }
    }
    const cmp = state.wyckCompare;
    const cmpEl = $('wyCompare');
    if (cmpEl) cmpEl.innerHTML = cmp && cmp.C && cmp.C.metrics
      ? `C (Spring/UTAD testado): ${cmp.C.trades} ops · PF ${cmp.C.metrics.profitFactor} · expectancy ${cmp.C.metrics.expectancyR}R · MAE ${cmp.C.metrics.maeRMean}R<br>` +
        `D (LPS/LPSY): ${cmp.D.trades} ops · PF ${cmp.D.metrics.profitFactor} · expectancy ${cmp.D.metrics.expectancyR}R · MAE ${cmp.D.metrics.maeRMean}R<br>` +
        `CD (1º gatilho): ${cmp.CD.trades} ops · PF ${cmp.CD.metrics.profitFactor} · expectancy ${cmp.CD.metrics.expectancyR}R · MAE ${cmp.CD.metrics.maeRMean}R` +
        `<br><span class="muted">Mesmo histórico, cálculo causal, custos de 0,14% incluídos. Não é promessa de resultado.</span>`
      : 'Comparador C/D/CD: calculando sobre o histórico do TF…';
  } catch (e) { /* painel Wyckoff nunca quebra o terminal */ }
}

function fmtNum0(v) { return Math.round(+v || 0).toLocaleString('pt-BR'); }
function depthImbalance(depth) {
  if (!depth || !depth.bids || !depth.asks || !depth.bids.length || !depth.asks.length) return null;
  const mid = (parseFloat(depth.bids[0][0]) + parseFloat(depth.asks[0][0])) / 2;
  if (!(mid > 0)) return null;
  const sum = arr => arr.reduce((s2, lvl) => { const p = +lvl[0], q = +lvl[1]; return (isFinite(p) && isFinite(q) && Math.abs(p / mid - 1) <= 0.005) ? s2 + p * q : s2; }, 0);
  const b = sum(depth.bids), a = sum(depth.asks);
  return { bidUsd: b, askUsd: a, bidShare: (b + a) > 0 ? +(100 * b / (b + a)).toFixed(1) : null, mid };
}
function pruneForceEvents() {
  const cut = Date.now() - 15 * 60 * 1000;
  const arr = state.forceEvents || (state.forceEvents = []);
  while (arr.length && arr[0].t < cut) arr.shift();
}
function forceAgg15m() {
  pruneForceEvents();
  let longLiq = 0, shortLiq = 0;
  (state.forceEvents || []).forEach(f => { if (f.side === 'SELL') longLiq += f.usd; else shortLiq += f.usd; }); // SELL forçado = LONG liquidado
  return { longLiqUsd: longLiq, shortLiqUsd: shortLiq, n: (state.forceEvents || []).length };
}
function startForceOrderWs() {
  try {
    if (typeof WebSocket === 'undefined' || state.forceWs) return;
    const ws = new WebSocket('wss://fstream.binance.com/ws/!forceOrder@arr');
    state.forceWs = ws;
    state.forceEvents = state.forceEvents || [];
    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        const o = msg && msg.data && msg.data.o;
        if (!o || o.s !== 'BTCUSDT') return;
        const usd = (+o.ap || 0) * (+o.q || 0);
        if (!(usd > 0)) return;
        state.forceEvents.push({ t: Date.now(), side: o.S, usd });
        pruneForceEvents();
      } catch (e) {}
    };
    ws.onopen = () => { renderLiquidity(); };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
    ws.onclose = () => { state.forceWs = null; setTimeout(startForceOrderWs, 5000); };
  } catch (e) { /* stream é reforço: sem ele o painel mostra '—' */ }
}
function liqContext() {
  const raw = state.liqRaw || {};
  const cs = state.closedCandles && state.closedCandles.length > 50 ? state.closedCandles : state.candles;
  return {
    oi: wyckOiContext(raw.oiHist),
    funding: wyckFundingContext(raw.fuHist),
    ls: wyckLsContext(raw.lsHist),
    cvd: wyckTakerCvd(cs, 100),
    force: forceAgg15m(),
    depth: depthImbalance(raw.depth),
  };
}
// Fatos de liquidez observados (para a justificativa do plano) + leitura
// explicitamente rotulada como inferência quando cruza com o Spring.
function wyckLiqFacts() {
  try {
    const ctx = liqContext();
    const facts = [];
    if (ctx.oi) facts.push('OI atual ' + fmtNum0(ctx.oi.now) + ' BTC (' + (ctx.oi.change24hPct >= 0 ? '+' : '') + ctx.oi.change24hPct + '% em 24h) — observado.');
    if (ctx.funding) facts.push('Funding ' + ctx.funding.last + '%/8h (percentil ' + ctx.funding.pctRank + ', ' + ctx.funding.streak + ' seguidos no mesmo sinal) — observado.');
    if (ctx.cvd && ctx.cvd.buyShare != null) facts.push('Fluxo taker/CVD (100 barras de 1h): agressão compradora em ' + ctx.cvd.buyShare + '% — observado.');
    if (ctx.force && ctx.force.n > 0) facts.push('Liquidações forçadas (15m): LONGs $' + fmtNum0(ctx.force.longLiqUsd) + ' · SHORTs $' + fmtNum0(ctx.force.shortLiqUsd) + ' — observado (stream público).');
    const st = state.wyck && state.wyck.state;
    if (st && st.spring && ctx.oi && ctx.oi.change24hPct != null && ctx.oi.change24hPct < 0) {
      facts.push('Leitura (INFERÊNCIA, não fato): OI em queda durante a varredura é compatível com fechamento de posições e armadilha de liquidez — a confirmar pelo teste.');
    }
    return facts;
  } catch (e) { return []; }
}
// Score 0-10 de contexto de liquidez p/ o confluence score (null = sem dados).
function wyckLiqScore() {
  try {
    const ctx = liqContext();
    const st = state.wyck && state.wyck.state;
    const springSide = st && st.spring ? st.side : null;
    let score = 5, has = false;
    if (ctx.oi && ctx.oi.change24hPct != null) { has = true; if (ctx.oi.change24hPct < -2) score += springSide === 'ACC' ? 2 : 1; else if (ctx.oi.change24hPct > 4) score -= 1; }
    if (ctx.funding) { has = true; const pr = ctx.funding.pctRank; if (springSide === 'ACC' && pr <= 25) score += 2; if (springSide === 'DIST' && pr >= 75) score += 2; if (pr >= 90 || pr <= 10) score += 1; }
    if (ctx.cvd && ctx.cvd.buyShare != null) { has = true; if (springSide === 'ACC' && ctx.cvd.buyShare >= 54) score += 1; if (springSide === 'DIST' && ctx.cvd.buyShare <= 46) score += 1; }
    return has ? Math.max(0, Math.min(10, score)) : null;
  } catch (e) { return null; }
}
async function fetchLiquidity() {
  try {
    const [oiHist, fuHist, lsHist, depth] = await Promise.all([
      fetchJsonTimeout('https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=500').catch(() => null),
      fetchJsonTimeout('https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=100').catch(() => null),
      fetchJsonTimeout('https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=72').catch(() => null),
      fetchJsonTimeout('https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=100').catch(() => null),
    ]);
    state.liqRaw = { oiHist, fuHist, lsHist, depth, ts: Date.now() };
  } catch (e) { /* liquidez é reforço: o resto do terminal segue */ }
  renderLiquidity();
}
function renderLiquidity() {
  try {
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const ctx = liqContext();
    set('liqOi', ctx.oi ? fmtNum0(ctx.oi.now) + ' BTC · 24h ' + (ctx.oi.change24hPct >= 0 ? '+' : '') + ctx.oi.change24hPct + '% · 7d ' + (ctx.oi.change7dPct >= 0 ? '+' : '') + ctx.oi.change7dPct + '%' : '—');
    set('liqFunding', ctx.funding ? ctx.funding.last + '% · pct ' + ctx.funding.pctRank + ' · faixa ' + ctx.funding.min + '% … ' + ctx.funding.max + '%' : '—');
    set('liqLs', ctx.ls ? ctx.ls.longPct + '% long · razão ' + ctx.ls.ratio : '—');
    set('liqCvd', ctx.cvd ? 'Δ ' + (ctx.cvd.delta >= 0 ? '+' : '') + fmtNum0(ctx.cvd.delta) + ' BTC · comprador ' + ctx.cvd.buyShare + '%' : '—');
    set('liqForce', ctx.force && ctx.force.n > 0 ? 'LONG $' + fmtNum0(ctx.force.longLiqUsd) + ' · SHORT $' + fmtNum0(ctx.force.shortLiqUsd) + ' (' + ctx.force.n + ' ev.)' : (state.forceWs ? 'stream conectado — sem liquidações em 15m' : '—'));
    set('liqDepth', ctx.depth ? 'compras ' + ctx.depth.bidShare + '% × vendas ' + (100 - ctx.depth.bidShare).toFixed(1) + '%' : '—');
  } catch (e) {}
}

const WYCK_SCAN_TFS = [['1m', 500], ['3m', 500], ['5m', 500], ['15m', 500], ['30m', 500], ['1h', 1000], ['2h', 500], ['4h', 500], ['6h', 500], ['8h', 500], ['12h', 500], ['1d', 500], ['3d', 300], ['1w', 300], ['1M', 200]];
async function refreshMtfScan() {
  if (state.mtfScanRunning) return;
  state.mtfScanRunning = true;
  try {
    const series = {};
    for (let bi = 0; bi < WYCK_SCAN_TFS.length; bi += 4) {
      const batch = WYCK_SCAN_TFS.slice(bi, bi + 4);
      await Promise.all(batch.map(async ([tf, lim]) => {
        try {
          let arr = null;
          if (tf === state.tf && state.closedCandles && state.closedCandles.length > 120) arr = state.closedCandles;
          else arr = await fetchKlines('BTCUSDT', tf, lim);
          const closed = arr.slice(0, -1); // decisões só sobre candles FECHADOS
          series[tf] = closed.length >= 90 ? closed : arr;
        } catch (e) { series[tf] = state.mtfSeries && state.mtfSeries[tf] ? state.mtfSeries[tf] : null; }
      }));
    }
    state.mtfSeries = series;
    state.mtfTs = Date.now();
    state.mtfScan = wyckMtfScan(series, { withOps: true, hunter: state.wyckHunter, liquidityScore: wyckLiqScore() });
  } catch (e) { /* radar nunca quebra o terminal */ }
  state.mtfScanRunning = false;
  renderRadar();
  renderSpringFeed();
}
function scheduleMtfScan() { setTimeout(() => { refreshMtfScan(); }, 1200); }
function renderRadar() {
  try {
    const body = $('wyRadarBody'); if (!body) return;
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const scan = state.mtfScan;
    if (!scan) { set('wyPredominant', 'Escaneando os 15 timeframes…'); return; }
    body.innerHTML = scan.rows.map(r => `<tr data-tf="${r.tf}" class="wy-radar-row ${r.springLife && r.springLife !== 'INVALIDADO' ? 'wy-radar-hot' : ''}"><td><b>${r.tf}</b></td><td>${r.cond}</td><td>${r.springLife || '—'}</td><td>${r.lastEvent || '—'}</td><td>${r.trend === 'ALTA' ? '▲' : r.trend === 'BAIXA' ? '▼' : '●'} ${r.trend}</td></tr>`).join('');
    if (body.querySelectorAll) body.querySelectorAll('.wy-radar-row').forEach(tr => { tr.addEventListener('click', () => setTf(tr.dataset.tf)); });
    set('wyPredominant', 'Estrutura predominante: ' + scan.predominant + (scan.alignedSpring ? ' · 🎯 spring em TF inferior dentro da estrutura maior' : '') + (scan.conflict ? ' · ⚠️ conflito entre o melhor Spring e o contexto maior' : ''));
    const p = scan.score.parts;
    set('wyScoreLine', 'Score de confluência ' + scan.score.total + '/100 (contexto ponderado — NÃO é probabilidade) · contexto ' + p.contexto + ' · spring ' + p.spring + ' · volume ' + p.volume + ' · liquidez ' + p.liquidez + ' · confirmação ' + p.confirmação + ' · alinhamento ' + p.alinhamento + ' · RR ' + p.rr);
    set('wyScanNote', 'Scan ' + new Date(state.mtfTs || Date.now()).toLocaleTimeString('pt-BR', { hour12: false }) + ' · 15 TFs (klines públicos Binance, só candles fechados). Clique numa linha para abrir o TF no gráfico.');
  } catch (e) {}
}
function wyckWebhookSend(payload) {
  try {
    const url = state.wyckWebhook || '';
    if (!url) return;
    fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).catch(() => {});
  } catch (e) {}
}
function wyckNotify(title, body, kind2) {
  try { toast(title, body, kind2 === 'SHORT' ? 'short' : kind2 === 'LONG' ? 'long' : 'info'); } catch (e) {}
  try { beep(); } catch (e) {}
  try {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') new Notification(title, { body });
  } catch (e) {}
  wyckWebhookSend({ app: 'WYCKOFF HUNTER AI', event: title, body, time: new Date().toISOString() });
}
// Alertas de transição do ciclo do Spring (dedup por range+estado, persistido).
function wyckAlertCheck() {
  const plan = state.wyckHunter;
  if (!plan || !plan.state) return;
  const st = plan.state;
  const life = plan.spring ? plan.spring.life : (plan.springWatch ? 'POTENCIAL' : null);
  if (!life) return;
  let seen = state.wyckAlertSeen;
  if (!seen) { try { seen = state.wyckAlertSeen = JSON.parse(localStorage.getItem('wyck_alerts_v1') || '{}'); } catch (e) { seen = state.wyckAlertSeen = {}; } }
  const sig = st.id + '|' + life;
  if (seen[sig]) return;
  seen[sig] = Date.now();
  try { localStorage.setItem('wyck_alerts_v1', JSON.stringify(seen)); } catch (e) {}
  const dirTxt = st.side === 'ACC' ? 'LONG' : 'SHORT';
  const nome = st.side === 'ACC' ? 'SPRING' : 'UPTHRUST';
  // Disciplina de carteira (v32): com posição assumida em direção oposta neste
  // TF, o sinal do Hunter fica como contexto no painel — sem alerta contraditório.
  const oppActive = state.chartSprings && state.chartSprings.ops.find(o2 => o2.status === 'ATIVO' && o2.dir !== dirTxt);
  if (oppActive && life !== 'POTENCIAL' && life !== 'INVALIDADO') return;
  if (life === 'POTENCIAL') wyckNotify('🧭 ' + nome + ' POTENCIAL — BTCUSDT ' + state.tf, 'Preço a ' + plan.springWatch.distAtr + '×ATR da borda de ' + plan.springWatch.edge.toLowerCase() + ' (' + (st.side === 'ACC' ? 'acumulação' : 'distribuição') + ', Fase ' + st.phase + '). Aproximação da zona — ainda NÃO é sinal.', dirTxt);
  else if (life.indexOf('IDENTIFICADO') === 0) wyckNotify('🚨 ' + nome + ' DETECTADO — BTCUSDT ' + state.tf, 'Varredura com retorno à faixa (volume ' + (plan.spring ? plan.spring.volRel : '?') + '×). Status: aguardando teste — modalidade A preliminar, risco alto.', dirTxt);
  else if (life.indexOf('COM FORÇA') >= 0) wyckNotify('🚀 ' + nome + ' CONFIRMADO COM FORÇA — possível ' + dirTxt + ' · ' + state.tf, 'Teste bem-sucedido + SOS/SOW. Plano validado no painel Spring Hunter (modalidades B/C).', dirTxt);
  else if (life.indexOf('CONFIRMADO') === 0) wyckNotify('✅ ' + nome + ' CONFIRMADO — possível ' + dirTxt + ' · ' + state.tf, 'Teste bem-sucedido na zona varrida. Modalidade B validada no painel Spring Hunter.', dirTxt);
  else if (life === 'INVALIDADO') wyckNotify('⚠️ ' + nome + ' INVALIDADO', 'A estrutura perdeu a condição de validade (undercut ou sem teste na janela).', 'info');
}

function springWatchNow(forming, rs) {
  if (!forming || !rs || rs.top == null || rs.bot == null) return null;
  if (rs.side === 'ACC' && forming.low < rs.bot && forming.close >= rs.bot) {
    return { kind: 'SPRING', text: '🟡 SPRING EM FORMAÇÃO — varredura abaixo de $' + fmtP(rs.bot) + '; aguardando o fechamento', side: 'ACC' };
  }
  if (rs.side === 'DIST' && forming.high > rs.top && forming.close <= rs.top) {
    return { kind: 'UTAD', text: '🟡 UTAD EM FORMAÇÃO — varredura acima de $' + fmtP(rs.top) + '; aguardando o fechamento', side: 'DIST' };
  }
  return null;
}
// Varredura/rejeição sobre nível PROVISÓRIO (sem faixa validada): só vigia.
function provWatchNow(forming, prov) {
  if (!forming || !prov) return null;
  if (forming.low < prov.low && forming.close >= prov.low) {
    return { kind: 'SPRING', text: '🟡 SPRING EM FORMAÇÃO (nível provisório) — varredura abaixo de $' + fmtP(prov.low) + '; aguardando o fechamento — faixa NÃO validada', side: 'ACC' };
  }
  if (forming.high > prov.high && forming.close <= prov.high) {
    return { kind: 'UTAD', text: '🟡 UTAD EM FORMAÇÃO (nível provisório) — varredura acima de $' + fmtP(prov.high) + '; aguardando o fechamento — faixa NÃO validada', side: 'DIST' };
  }
  return null;
}
// Teste do Spring/UTAD se formando AGORA na vela aberta (espelho visual do
// teste da máquina; a confirmação oficial só vem no candle fechado).
function springTestWatchNow(forming, ctx) {
  if (!forming || !ctx || !(ctx.atr > 0) || ctx.extreme == null) return null;
  const acc = ctx.side === 'ACC';
  const volOk = ctx.volRelNow != null && ctx.volRelSpring != null ? ctx.volRelNow < ctx.volRelSpring : true;
  const ok = acc
    ? (forming.low > ctx.extreme && forming.low <= ctx.bot + 0.75 * ctx.atr && forming.close >= ctx.bot - 0.25 * ctx.atr)
    : (forming.high < ctx.extreme && forming.high >= ctx.top - 0.75 * ctx.atr && forming.close <= ctx.top + 0.25 * ctx.atr);
  if (ok && volOk) {
    return { kind: 'TEST', text: '🧪 TESTE EM FORMAÇÃO na vela aberta — ' + (acc ? 'Spring' : 'UTAD') + ' segurando a borda com volume menor; confirma só no fechamento', side: ctx.side };
  }
  return null;
}
// SOS/SOW se formando agora (força pós-teste ainda na vela aberta).
function strengthWatchNow(forming, ctx) {
  if (!forming || !ctx || !(ctx.atr > 0)) return null;
  const acc = ctx.side === 'ACC';
  const spreadOk = (forming.high - forming.low) >= 1.0 * ctx.atr;
  const volOk = ctx.volRelNow == null || ctx.volRelNow >= 1.3;
  const ok = acc ? (forming.close >= ctx.top) : (forming.close <= ctx.bot);
  if (ok && spreadOk && volOk) {
    return { kind: acc ? 'SOS' : 'SOW', text: '🚀 ' + (acc ? 'SOS' : 'SOW') + ' EM FORMAÇÃO na vela aberta — ' + (acc ? 'demanda' : 'oferta') + ' rompendo ' + (acc ? 'o topo' : 'o fundo') + ' do range; confirma só no fechamento', side: ctx.side };
  }
  return null;
}
function updateSpringWatchBadge(forming) {
  try {
    const el = $('springWatch'); if (!el) return;
    const rs = state.chartSprings && state.chartSprings.state;
    let w = forming ? springWatchNow(forming, rs) : null;
    if (!w && forming) {
      // Vigilância ao vivo (V6.2 adaptada): teste/força do plano e, sem faixa,
      // níveis provisórios. Antecipação visual na vela aberta — nunca sinal.
      const closed = state.candles && state.candles.length > 1 ? state.candles.slice(0, -1) : [];
      const plan = state.wyckHunter;
      if (plan && plan.spring && plan.state && closed.length >= 21) {
        const atrArr = atrSMA(closed, 14);
        const atrNow = atrArr[atrArr.length - 1] || 0;
        const vAvg = closed.slice(-20).reduce((s2, k) => s2 + (k.volume || 0), 0) / 20;
        const volRelNow = vAvg > 0 ? (forming.volume || 0) / vAvg : null;
        const ctx = { side: plan.state.side, top: plan.state.top, bot: plan.state.bot, extreme: plan.spring.extreme, volRelSpring: plan.spring.volRel, volRelNow, atr: atrNow };
        if (plan.spring.testedIdx == null && plan.spring.failedIdx == null && plan.spring.life && plan.spring.life.indexOf('IDENTIFICADO') === 0) w = springTestWatchNow(forming, ctx);
        else if (plan.spring.life === 'CONFIRMADO') w = strengthWatchNow(forming, ctx);
      }
      if (!w && closed.length >= 30) w = provWatchNow(forming, wyckProvisionalLevels(closed));
    }
    if (w) { el.textContent = w.text; el.hidden = false; }
    else { el.hidden = true; el.textContent = ''; }
  } catch (e) {}
}
// Recalcula as operações de Spring do TF do gráfico (candles FECHADOS).
function refreshChartSprings() {
  try {
    const all = state.candles && state.candles.length ? state.candles : [];
    const closed = all.slice(0, -1);
    state.chartSprings = closed.length >= 90 ? wyckSpringOps(closed, {}) : null;
    updateSpringWatchBadge(null);
    renderSpringFeed();
  } catch (e) { state.chartSprings = null; }
}
// Feed ao vivo: última operação de Spring por TF (radar) + TF do gráfico.
function renderSpringFeed() {
  try {
    const el = $('wyOpsFeed'); if (!el) return;
    const byTf = {};
    const put = (tf, op, minutes) => { if (op && op.status !== 'NAO_ASSUMIDA' && (!byTf[tf] || op.time > byTf[tf].time)) byTf[tf] = Object.assign({}, op, { tf, minutes: minutes || 0 }); };
    ((state.mtfScan && state.mtfScan.rows) || []).forEach(r => { if (r.lastOp) put(r.tf, r.lastOp, r.minutes); });
    if (state.chartSprings) state.chartSprings.ops.forEach(op => put(state.tf, op, WYCK_TF_MIN[state.tf] || 60));
    let list = Object.values(byTf);
    // UMA operação em foco (v32): apenas uma op ATIVA recebe ênfase operacional
    // — a do TF do gráfico; sem ela, a do maior TF. ATIVAS de outros TFs
    // permanecem como vigia (contexto multi-TF), nunca como "operação em foco".
    const actRows = list.filter(x => x.status === 'ATIVO');
    const primary = actRows.find(x => x.tf === state.tf) || actRows.slice().sort((a, b2) => ((b2.minutes || 0) - (a.minutes || 0)) || ((b2.time || 0) - (a.time || 0)))[0] || null;
    const rankOf = x => x === primary ? 0 : x.status === 'ATIVO' ? 1 : 2;
    list.sort((x, y) => (rankOf(x) - rankOf(y)) || ((y.time || 0) - (x.time || 0)));
    list = list.slice(0, 10);
    if (!list.length) {
      el.innerHTML = '<div class="muted">Nenhum Spring/UTAD recente nos TFs escaneados — a vigia continua a cada candle fechado.</div>';
      return;
    }
    const stCls = s2 => s2 === 'ATIVO' ? 'st-ativo' : s2 === 'LUCRO' ? 'st-lucro' : s2 === 'EXPIRADA' ? 'st-vigia' : 'st-loss';
    const focusHtml = primary
      ? `<div class="wy-op-focus">Operação em foco: <b>${primary.tf} · ${primary.dir} · ${primary.springKind}</b> — única operação ativa no momento; os demais TFs ficam em vigia.</div>`
      : '<div class="wy-op-focus">Nenhuma operação ativa nos TFs escaneados — vigia ligada, aguardando candle fechado.</div>';
    el.innerHTML = focusHtml + list.map(op => {
      const isPrim = op === primary;
      const stTxt = op.status + (op.status === 'ATIVO' && !isPrim ? ' · vigia' : '');
      const stClass = op.status === 'ATIVO' && !isPrim ? 'st-vigia' : stCls(op.status);
      return `<div class="wy-op-row" data-tf="${op.tf}" data-time="${op.confirmTime || op.time}">
      <span class="wy-op-tf">${op.tf}</span>
      <b>${op.springKind}${op.subtype && op.subtype !== 'CLÁSSICO' ? ' · ' + op.subtype : ''}</b>
      <span class="wy-op-struct">${op.structure}${op.modality === 'A' ? ' · A-prelim' : ''}${op.riskBlocked ? ' · ⚠️ risco >3×ATR' : ''}${op.rsiDiv ? ' · RSI ' + op.rsiDiv.toLowerCase().replace('_', ' ') : ''}${op.chaseAtr != null && op.chaseAtr > 1 ? ' · ⚠️ perseguição ' + op.chaseAtr + '×ATR' : ''}${op.rr1 != null && op.rr1 < 1 ? ' · espaço <1R' : ''}</span>
      <span class="wy-op-status ${stClass}">${stTxt}${op.r != null ? ' (' + (op.r >= 0 ? '+' : '') + Number(op.r).toFixed(2) + 'R)' : ''}</span>
      <span class="mono wy-op-levels">$${fmtP(op.entry)} → TP3 $${fmtP(op.tp3)} · R:R 1:${op.rr3}${op.rsiAt != null ? ' · RSI ' + op.rsiAt : '' }${op.quality != null ? ' · Q ' + op.quality : ''}</span>
    </div>`;
    }).join('');
    if (el.querySelectorAll) el.querySelectorAll('.wy-op-row').forEach(row => {
      row.addEventListener('click', () => {
        const tf2 = row.dataset.tf, t2 = +row.dataset.time;
        const switched = tf2 && tf2 !== state.tf;
        if (switched) setTf(tf2);
        setTimeout(() => {
          try {
            if (state.chart && state.chart.timeScale && t2) {
              const sec = Math.round(t2 / 1000);
              const tfSec = (WYCK_TF_MIN[tf2] || 60) * 60;
              state.chart.timeScale().setVisibleRange({ from: sec - 70 * tfSec, to: sec + 45 * tfSec });
            }
          } catch (e) {}
        }, switched ? 900 : 60);
      });
    });
    const stEl = $('wyOpsStats');
    if (stEl && state.chartSprings) {
      const opsAll = state.chartSprings.ops;
      const w = opsAll.filter(o => o.status === 'LUCRO').length;
      const l = opsAll.filter(o => o.status === 'PREJUIZO').length;
      const a = opsAll.filter(o => o.status === 'ATIVO').length;
      const na = opsAll.filter(o => o.status === 'NAO_ASSUMIDA').length;
      const ex = opsAll.filter(o => o.status === 'EXPIRADA').length;
      const closedOps = opsAll.filter(o => (o.status === 'LUCRO' || o.status === 'PREJUIZO') && typeof o.r === 'number');
      let perf = '';
      if (closedOps.length) {
        let cum = 0, peak = 0, dd = 0, gw = 0, gl = 0;
        closedOps.forEach(o2 => { cum += o2.r; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); if (o2.r > 0) gw += o2.r; else gl -= o2.r; });
        const expR = cum / closedOps.length;
        perf = ' · exp ' + (expR >= 0 ? '+' : '') + expR.toFixed(2) + 'R/op · PF ' + (gl > 0 ? (gw / gl).toFixed(2) : '∞') + ' · DDmáx ' + dd.toFixed(1) + 'R';
      }
      stEl.textContent = 'Histórico ' + state.tf + ': ' + opsAll.length + ' ops · ' + w + 'W/' + l + 'L' + (w + l ? ' (W/L ' + (l ? (w / l).toFixed(2) : '∞') + ')' : '') + ' · ' + a + ' ativa(s)' + (na ? ' · ' + na + ' não assumida(s) (ocupada/risco)' : '') + (ex ? ' · ' + ex + ' expirada(s) por tempo' : '') + perf + ' · simulação interna, sem taxas/funding.';
    }
  } catch (e) {}
}
function renderHunter() {
  try {
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const fmt$ = v => '$' + fmtP(v);
    const plan = state.wyckHunter;
    const stEl = $('wyHunterStatus'), lifeEl = $('wyLifeSteps'), modsEl = $('wyMods'), juEl = $('wyJustify'), szEl = $('wySizing');
    if (!plan || !plan.state) {
      if (stEl) { stEl.textContent = 'SEM SETUP OPERACIONAL'; stEl.className = 'wy-hunter-status wy-hs-none'; }
      if (lifeEl) lifeEl.innerHTML = '';
      if (modsEl) modsEl.innerHTML = '<div class="muted">Sem trading range Wyckoff ativo neste TF — o Spring Hunter segue vigiando: POTENCIAL na aproximação da borda do range; sem faixa, só os níveis provisórios de pivôs (painel Wyckoff, com ~) servem de referência — varredura neles é vigia, nunca estrutura validada.</div>';
      if (juEl) juEl.innerHTML = '';
      set('wyInvalidate', plan ? plan.invalidation : '');
      set('wySizing', '');
      return;
    }
    if (stEl) {
      stEl.textContent = plan.status + ' · ' + (plan.dir || '') + ' · estrutura ' + state.tf;
      stEl.className = 'wy-hunter-status ' + (plan.status.indexOf('VALIDADA') >= 0 ? 'wy-hs-valid' : plan.status.indexOf('FORMAÇÃO') >= 0 ? 'wy-hs-form' : plan.status.indexOf('POTENCIAL') >= 0 ? 'wy-hs-pot' : 'wy-hs-none');
    }
    const life = plan.spring ? plan.spring.life : (plan.springWatch ? 'POTENCIAL' : null);
    const steps = ['POTENCIAL', 'IDENTIFICADO', 'CONFIRMADO', 'COM FORÇA'];
    const idxOf = life == null ? -1 : life === 'INVALIDADO' ? -2 : life.indexOf('COM FORÇA') >= 0 ? 3 : life.indexOf('CONFIRMADO') === 0 ? 2 : life.indexOf('IDENTIFICADO') === 0 ? 1 : 0;
    if (lifeEl) lifeEl.innerHTML = life === 'INVALIDADO'
      ? '<span class="wy-life-step wy-life-invalid">✕ SPRING/UTAD INVALIDADO</span>'
      : steps.map((s2, ix) => `<span class="wy-life-step ${ix <= idxOf ? 'done' : ''}">${ix + 1}. ${s2}</span>`).join('<span class="wy-life-arrow">→</span>') + (plan.quality != null ? '<span class="wy-quality">qualidade ' + plan.quality + '/100</span>' : '');
    const modHtml = m => {
      const lv = m.levels;
      const cls = m.status.indexOf('VALIDADA') === 0 ? 'valid' : m.status.indexOf('PRELIMINAR') === 0 ? 'prelim' : 'idle';
      const lvRows = lv ? `<div class="mono wy-mod-levels">
        <div><span>Entrada</span><b class="${m.status === 'VALIDADA' ? 'wy-yellow' : ''}">${fmt$(lv.entry)}</b></div>
        <div><span>Stop-loss</span><b class="wy-red">${fmt$(lv.stop)}</b></div>
        <div><span>TP1</span><b class="wy-green">${fmt$(lv.tp1)} (R:R 1:${lv.rr1})</b></div>
        <div><span>TP2</span><b class="wy-green">${fmt$(lv.tp2)} (R:R 1:${lv.rr2})</b></div>
        <div><span>TP3 · projeção da causa</span><b class="wy-green">${fmt$(lv.tp3)} (R:R 1:${lv.rr3})</b></div></div>` : '';
      return `<div class="wy-mod wy-mod-${cls}"><div class="wy-mod-head"><b>${m.label}</b><span class="wy-mod-status">${m.status}</span></div>${lvRows}<div class="muted">${m.note}</div></div>`;
    };
    if (modsEl) modsEl.innerHTML = ['A', 'B', 'C'].map(k => plan.modalities[k] ? modHtml(plan.modalities[k]) : '').join('');
    if (juEl) juEl.innerHTML = (plan.justification || []).map(j => `<li>${j}</li>`).join('');
    set('wyInvalidate', 'Invalidação: ' + plan.invalidation);
    if (szEl) szEl.innerHTML = plan.sizing
      ? 'Sizing sugerido (paper): risco $' + plan.sizing.riskUsd + ' · ' + plan.sizing.qty + ' BTC · nocional $' + plan.sizing.notional + ' · margem $' + plan.sizing.margin + ' a ' + plan.sizing.leverage + 'x' + (plan.sizing.warnings.length ? '<br>⚠️ ' + plan.sizing.warnings.join('<br>⚠️ ') : '')
      : 'Sizing: calculado quando a modalidade B/C estiver VALIDADA (usa banca/risco dos campos abaixo).';
  } catch (e) { /* Hunter nunca quebra o terminal */ }
}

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

/* ---------------- núcleo Wyckoff sobre o TF em tela (só velas fechadas) ---------------- */
function computeWyck() {
  const cs = state.closedCandles && state.closedCandles.length > 50 ? state.closedCandles : null;
  if (!cs) { state.wyck = null; state.wyckHunter = null; return; }
  try { state.wyck = wyckMachine(cs, { entryMode: state.wyckMode || 'CD' }); } catch (e) { state.wyck = null; }
  try {
    state.wyckHunter = wyckHunterPlan(cs, {
      zones: null, // sem camada de S/R: TP1 usa a borda oposta do range (fallback da estrutura)
      calibration: null,
      balance: parseFloat(($('balance') || {}).value) || 1000,
      riskPct: parseFloat(($('riskPct') || {}).value) || 1,
      leverage: state.wyckLeverage || 5,
      facts: wyckLiqFacts(),
    });
  } catch (e) { state.wyckHunter = null; }
  try { state.wyckCompare = wyckCompare(cs, {}); } catch (e) { state.wyckCompare = null; }
}

/* ---------------- carregamento (TF em tela) ---------------- */
async function load() {
  if (state.loading) return;
  if (Date.now() < (state.nextRetryAt || 0)) return; // backoff após falha (não martela a Binance)
  state.loading = true;
  document.body.classList.add('busy');
  setStatus('🎯 Wyckoff Hunter varrendo BTC/USDT ' + state.tf + '…');
  try {
    const [c, ticker] = await Promise.all([
      fetchKlines(state.symbol, state.tf, state.limit),
      fetchTicker24h(state.symbol).catch(() => null),
    ]);
    if (!c || !c.length) throw new Error('sem dados do BTC ' + state.tf + ' (tente novamente)');
    state.candles = c;
    // Cópias rasas: decisões somente sobre velas FECHADAS do TF em tela.
    state.closedCandles = c.slice(0, -1).map(k => ({ ...k }));
    state.ticker = ticker;
    state.failStreak = 0; state.nextRetryAt = 0;
    computeWyck();
    refreshChartSprings();
    renderTicker(ticker);
    renderWyckoff();
    renderHunter();
    renderSpringFeed();
    updateSpringWatchBadge(c[c.length - 1]);
    updateChart();
    try { wyckAlertCheck(); } catch (e) {}
    if (state.lwReady) $('chartMsg').hidden = true;
    setStatus('🧭 Wyckoff Hunter · BTC/USDT ' + state.tf + ' · atualizado às ' + new Date().toLocaleTimeString('pt-BR'));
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

/* ---------------- stream de velas do TF em tela ---------------- */
function startKlineWs() {
  try {
    if (typeof WebSocket === 'undefined') return;
    if (state.klineWs) { try { state.klineWs.close(); } catch (e) {} state.klineWs = null; }
    const ws = new WebSocket('wss://stream.binance.com:9443/ws/btcusdt@kline_' + state.tf);
    state.klineWs = ws;
    state.klineWsTf = state.tf;
    let lastChart = 0, reloadTimer = null;
    const scheduleReload = () => { if (!reloadTimer) reloadTimer = setTimeout(() => { reloadTimer = null; load(); }, 300); };
    ws.onmessage = ev => {
      try {
        const m = JSON.parse(ev.data);
        const k = m && m.k;
        if (!k) return;
        const forming = { time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v };
        updateSpringWatchBadge(forming);
        const last = state.candles[state.candles.length - 1];
        if (!last || last.time !== forming.time) { if (k.x) scheduleReload(); return; }
        state.candles[state.candles.length - 1] = { ...last, ...forming };
        const now = Date.now();
        if (now - lastChart > 2000 || k.x) { lastChart = now; updateChart(); refreshChartSprings(); }
        if (k.x) scheduleReload();
      } catch (e) {}
    };
    ws.onclose = () => {
      if (state.klineWs !== ws) return; // trocado de TF: o novo socket cuida de si
      state.klineWs = null;
      setTimeout(() => { if (state.klineWsTf === state.tf) startKlineWs(); }, 4000);
    };
  } catch (e) { /* stream é reforço: a vigília de 20s cobre */ }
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
    // Regressiva do TF em tela: tempo até o próximo fechamento.
    const now = Date.now();
    const step = (WYCK_TF_MIN[state.tf] || 60) * 60000;
    const ms = (Math.floor(now / step) + 1) * step - now;
    const s = Math.floor(ms / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('countdown').textContent = `${mm}:${ss}`;
  };
  tick();
  setInterval(tick, 1000);
}

/* ---------------- navegação / expandir ---------------- */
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
  startKlineWs();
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
    return;
  }
  if (document.body.classList.contains('chart-focus')) {
    document.body.classList.remove('chart-focus');
    syncExpandBtn();
    return;
  }
  const fallback = () => {
    document.body.classList.add('chart-focus');
    syncExpandBtn();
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
  // Failsafe: garante o início do ciclo mesmo se algo na UI falhar.
  setTimeout(() => { if (!state.candles.length) load(); }, 4000);
  loadPrefs();
  const prefs = state._prefs || {};

  if (prefs.balance != null) $('balance').value = prefs.balance;
  if (prefs.riskPct != null) $('riskPct').value = prefs.riskPct;
  const ovMap = { ovWyck: 'wyck', ovSprings: 'springs', ovEMA20: 'ema20', ovChannel: 'channel' };
  Object.entries(ovMap).forEach(([id, key]) => { $(id).checked = !!state.overlays[key]; });
  syncTfButtons();

  document.querySelectorAll('.tf-btn').forEach(btn => {
    btn.addEventListener('click', () => setTf(btn.dataset.tf));
  });
  Object.entries(ovMap).forEach(([id, key]) => {
    $(id).addEventListener('change', e => {
      state.overlays[key] = e.target.checked;
      savePrefs();
      updateChart();
    });
  });
  ['C', 'D', 'CD'].forEach(m => {
    const b = $('wyMode' + m);
    if (b) b.addEventListener('click', () => {
      state.wyckMode = m;
      computeWyck();
      renderWyckoff();
      renderHunter();
      updateChart();
      savePrefs();
    });
  });
  const wyScanBtn = $('wyScanBtn'); if (wyScanBtn) wyScanBtn.addEventListener('click', () => refreshMtfScan());
  const liqBtn = $('liqRefreshBtn'); if (liqBtn) liqBtn.addEventListener('click', () => fetchLiquidity());
  const whIn = $('wyWebhook');
  if (whIn) { try { whIn.value = localStorage.getItem('wyck_webhook_v1') || ''; } catch (e) {} state.wyckWebhook = whIn.value || ''; }
  const whSave = $('wyWebhookSave');
  if (whSave) whSave.addEventListener('click', () => {
    const v = (($('wyWebhook') || {}).value || '').trim();
    state.wyckWebhook = v;
    try { localStorage.setItem('wyck_webhook_v1', v); } catch (e) {}
    toast('Webhook Wyckoff Hunter', v ? 'Alertas serão enviados para a sua ponte (Telegram/n8n/etc.).' : 'Webhook desligado.', 'ok');
  });
  const whTest = $('wyWebhookTest');
  if (whTest) whTest.addEventListener('click', () => {
    wyckWebhookSend({ app: 'WYCKOFF HUNTER AI', event: 'TESTE', body: 'Conexão do webhook Wyckoff Hunter AI.', time: new Date().toISOString() });
    toast('Ping enviado', 'Se a sua ponte estiver ouvindo, o teste chegou (requisição no-cors: o navegador não lê a resposta).', 'info');
  });
  scheduleMtfScan();
  fetchLiquidity();
  startForceOrderWs();
  startKlineWs();
  $('alertsBtn').addEventListener('click', async () => {
    state.alertsOn = !state.alertsOn;
    $('alertsBtn').classList.toggle('on', state.alertsOn);
    if (state.alertsOn) {
      if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (e) {}
      }
      beep();
      toast('Alertas ativados', 'Você será avisado (toast + notificação + som) quando o motor confirmar um Spring/UTAD novo ou um setup ficar ativo.', 'ok');
    } else {
      toast('Alertas desativados', 'Notificações sonoras desligadas.', 'info');
    }
  });
  $('refreshBtn').addEventListener('click', () => { state.nextRetryAt = 0; load(); });
  $('balance').addEventListener('input', () => { computeWyck(); renderHunter(); savePrefs(); });
  $('riskPct').addEventListener('input', () => { computeWyck(); renderHunter(); savePrefs(); });
  $('expandBtn').addEventListener('click', toggleExpand);
  $('chart').addEventListener('dblclick', toggleExpand);
  document.addEventListener('fullscreenchange', () => { syncExpandBtn(); });

  startClock();
  restartAuto();

  loadLW(err => {
    if (!err && window.LightweightCharts) {
      try {
        initChart();
        $('chartMsg').hidden = true;
        if (state.candles.length) updateChart();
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
    state, load, computeWyck, updateChart,
    springWatchNow, provWatchNow, springTestWatchNow, strengthWatchNow, refreshChartSprings, renderSpringFeed,
    renderWyckoff, renderHunter, renderRadar, renderLiquidity, wyckAlertCheck,
  };
}
