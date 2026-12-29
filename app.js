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
const TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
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
  overlays: { ob: true, fvg: true, liq: true, bos: true, ema: true, vwap: true, bb: true, ema20: true, flush: true, sr: true, wyck: true, springs: true },
  srZones: [], btiEval: null, btiStats: null, btiClean: [], btiStatsKey: 0, btiTs: 0, ws: null, wsTf: null, wsTimer: null, btiHistFilter: 'ALL', btiJournalView: [], btiZonesKey: 0, bti15m: null, btiSrCompare: null,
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
    // Motor v2: só zonas FORTE/PLENA perto do preço (2 acima + 2 abaixo + a que contém o preço)
    const pxNow = c[c.length - 1].close;
    const zs = state.srZones.filter(z => z.strength >= 48);
    const byDist = (a, b) => Math.abs(a.mid - pxNow) - Math.abs(b.mid - pxNow);
    const showZ = [...zs.filter(z => z.state === 'DENTRO').slice(0, 1),
      ...zs.filter(z => z.mid >= pxNow).sort(byDist).slice(0, 2),
      ...zs.filter(z => z.mid < pxNow).sort(byDist).slice(0, 2)];
    showZ.forEach(z => {
      let isRes = z.mid >= pxNow;
      if (z.flipped) isRes = !isRes;
      const col = z.broken ? 'rgba(148,163,184,0.5)' : isRes ? 'rgba(246,70,93,0.42)' : 'rgba(14,203,129,0.42)';
      const lbl = z.broken ? 'ROMPIDA' : (z.flipped ? 'INVERSÃO ' : '') + (isRes ? 'RESIST' : 'SUPORTE') + '·' + z.originTf + '·' + z.strength;
      addLine(z.top, col, '', LS.Dotted, false);
      addLine(z.bottom, col, '', LS.Dotted, false);
      addLine(z.mid, col, lbl, LS.Dashed, false);
    });
  }
  if (state.overlays.liq) {
    c.filter(k => k.liq).slice(-3).forEach(k =>
      addLine(k.liqLevel, k.liq === 1 ? 'rgba(14,203,129,0.65)' : 'rgba(246,70,93,0.65)', 'Liq', LS.Dotted, false));
  }
  // BTI: plano validado no grafico — entrada AMARRELA, stop VERMELHO, alvo VERDE
  if (state.btiEval && state.btiEval.setup && state.btiEval.status === 'ATIVO') {
    const s2 = state.btiEval.setup;
    addLine(s2.entry, '#F0B90B', 'ENTRADA $' + fmtP(s2.entry), LS.Solid);
    addLine(s2.stop, '#f6465d', 'STOP $' + fmtP(s2.stop), LS.Solid);
    addLine(s2.target, '#0ecb81', 'ALVO $' + fmtP(s2.target), LS.Solid);
    chip.textContent = `🎯 BTI ${s2.dir} ATIVA (gatilho ${s2.triggerKind || '—'}) · entrada $${fmtP(s2.entry)} · R:R 1:${s2.rr.toFixed(2)} · score ${s2.score}`;
    chip.className = 'chart-call mono on';
  } else if (state.btiEval && state.btiEval.setup && state.btiEval.status === 'EM_FORMACAO') {
    // zona de interesse preliminar (NÃO é entrada): tracejado cinza, sem linha amarela
    const s2 = state.btiEval.setup;
    if (s2.zoneTop != null) addLine(s2.zoneTop, 'rgba(148,163,184,0.85)', 'ZONA $' + fmtP(s2.zoneTop), LS.Dashed, false);
    if (s2.zoneBottom != null) addLine(s2.zoneBottom, 'rgba(148,163,184,0.85)', 'ZONA $' + fmtP(s2.zoneBottom), LS.Dashed, false);
    chip.textContent = `setup em formação ${s2.dir} — aguardando gatilho de execução (sem entrada liberada) · score ${s2.score}`;
    chip.className = 'chart-call mono';
  }
  // WYCKOFF: bordas tracejadas do range + plano do setup ATIVO (linha amarela só após gatilho confirmado)
  if (state.overlays.wyck && state.tf === COLH_TF && state.wyck && state.wyck.state) {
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
      if (chip.className.indexOf('on') < 0) {
        chip.textContent = `🧭 Wyckoff ${wLast.kind} ${wLast.dir} ATIVO · entrada $${fmtP(wLast.entry)} · R:R 1:${Number(wLast.rr).toFixed(2)} · fase ${ws2.phase}`;
        chip.className = 'chart-call mono on';
      }
    } else if (chip.className.indexOf('on') < 0) {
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

  const markers = [];
  if (state.overlays.bos) {
    c.slice(-250).forEach(k => { // relevância: só marcações recentes (undefined = sem poluição)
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
  if (state.overlays.wyck && state.tf === COLH_TF && state.wyck && state.wyck.state) {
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
      const mt = Math.round((op.confirmTime || op.time) / 1000);
      if (!chartTimes3.has(mt) || takenSpr.has(mt)) return;
      takenSpr.add(mt);
      const col = op.status === 'LUCRO' ? 'rgba(14,203,129,0.95)' : (op.status === 'ATIVO' ? '#F0B90B' : 'rgba(246,70,93,0.85)');
      const lbl = op.springKind + (op.subtype === 'SHAKEOUT' ? ' OUT' : op.subtype === 'WICK' ? ' WICK' : '');
      markers.push({ time: mt, position: op.dir === 'LONG' ? 'belowBar' : 'aboveBar', color: col, shape: 'circle', text: lbl });
    });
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
    const cyc = activeColheitaCycle();
    if (!cyc || state.tf !== COLH_TF) return;
    const avg = cycleAvg(cyc);
    if (avg == null) return;
    const ema20Now = state.result && state.result.meta ? state.result.meta.ema20 : null;
    const ps = state.series.candle.priceScale();
    const yEntry = ps.priceToCoordinate(avg);
    const ySL = ps.priceToCoordinate(cyc.sl);
    const yTP2 = ema20Now != null ? ps.priceToCoordinate(ema20Now) : null;
    const yTP1 = null;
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
    lab('ALVO · toque EMA20', x0 + 10, (yTopP + yBotP) / 2, '#0ecb81');
    lab('DISJUNTOR', x0 + 10, (yTopR + yBotR) / 2, '#f6465d');
    lab('MÉDIO $' + fmtP(avg), x0 + 10, yEntry - 8, '#4db3ff');
  } catch (e) { /* o overlay nunca pode quebrar o terminal */ }
}

/* ---------------- BTC TRADE INTELLIGENCE (BTI) ---------------- */
// Camada nova sobre o motor existente: regime + confluência multi-TF +
// plano entrada/stop/alvo com ciclo de vida. Sem execução de ordens;
// decisões sobre candles 1h FECHADOS (a vela em formação não redesenha sinais).
const BTI_KEY = 'bti_journal_v1';
function loadBtiJournal() {
  let j = null;
  try { j = JSON.parse(localStorage.getItem(BTI_KEY) || 'null'); } catch (e) {}
  return Array.isArray(j) ? j : [];
}
function saveBtiJournal(j) { try { localStorage.setItem(BTI_KEY, JSON.stringify(j.slice(-100))); } catch (e) {} }
function btiTrendNum(tf) {
  const r = state.bySymbol && state.bySymbol.BTCUSDT && state.bySymbol.BTCUSDT[tf];
  return r && r.trend === 'ALTA' ? 1 : r && r.trend === 'BAIXA' ? -1 : 0;
}
// Tendências históricas por timeframe agregado: mapa idx(1h) -> {d1,h4,h1} (-1/0/1)
function btiTrendsFnFor(cs) {
  const h1t = btiTrendSeries(cs);
  const agg4 = btiAggregateCandles(cs, 4 * 3600000);
  const agg1 = btiAggregateCandles(cs, 24 * 3600000);
  const t4 = btiTrendSeries(agg4), t1d = btiTrendSeries(agg1);
  const lastAt = (agg, arr, time) => {
    let v = 0;
    for (let i = 0; i < agg.length; i++) { if (agg[i].time <= time) v = arr[i]; else break; }
    return v || 0;
  };
  return idx => {
    const t = cs[idx] ? cs[idx].time : 0;
    return { d1: lastAt(agg1, t1d, t), h4: lastAt(agg4, t4, t), h1: h1t[idx] || 0 };
  };
}
async function updateBTI(refCandles) {
  try {
    // Histórico 1h de 1000 velas da Binance (cache de 5 min) p/ setups/backtest estáveis
    if (!state.btiClean.length || Date.now() - state.btiTs > 5 * 60 * 1000) {
      try {
        const c = await fetchKlines('BTCUSDT', COLH_TF, 1000);
        if (c && c.length > 120) state.btiClean = c;
      } catch (e) {}
      try {
        const c15 = await fetchKlines('BTCUSDT', '15m', 500);
        if (c15 && c15.length > 100) state.bti15m = c15.slice(0, -1); // só fechados: refinamento de banda
      } catch (e) {}
      state.btiTs = Date.now();
    }
    const src = state.btiClean.length > 120 ? state.btiClean : (refCandles || []);
    const cs = src.slice(0, -1); // só fechadas
    if (cs.length < 120) { state.btiEval = null; return; }
    // FONTE ÚNICA de zonas: motor v2 sobre candles FECHADOS — o gráfico desenha
    // exatamente as zonas que a decisão usa (fim da divergência com candle em formação)
    const zKey = cs[cs.length - 1].time;
    if (zKey !== state.btiZonesKey) {
      state.srZones = srMtfZones(cs, { candles15m: state.bti15m || null });
      state.btiZonesKey = zKey;
    }
    // WYCKOFF: máquina de estados sobre candles 1h FECHADOS (causal; nunca no candle em formação)
    try { state.wyck = wyckMachine(cs, { entryMode: state.wyckMode || 'CD' }); } catch (e) { state.wyck = null; }
    // SPRING HUNTER: plano com modalidades A/B/C + TP1-3 + sizing (1h fechado)
    try {
      state.wyckHunter = wyckHunterPlan(cs, {
        zones: state.srZones || null,
        calibration: state.wyckCal || null,
        balance: parseFloat(($('balance') || {}).value) || 1000,
        riskPct: parseFloat(($('riskPct') || {}).value) || 1,
        leverage: state.wyckLeverage || 5,
        facts: wyckLiqFacts(),
      });
    } catch (e) { state.wyckHunter = null; }
    try { wyckAlertCheck(); } catch (e) {}
    const trendsFn = btiTrendsFnFor(cs);
    const rejected = [];
    const setups = btiFindSetups(cs, { trendsFn, rejectedOut: rejected, candles15m: state.bti15m || null });
    const last = setups.length ? setups[setups.length - 1] : null;
    // journal operacional (paper): validados + rejeitados, deduplicados por tempo+direção
    const journal = loadBtiJournal();
    const jAdd = rec => { if (!journal.some(s2 => s2.time === rec.time && s2.dir === rec.dir)) journal.push(Object.assign({}, rec)); };
    rejected.forEach(jAdd);
    const lastIsNew = last ? !journal.some(s2 => s2.time === last.time && s2.dir === last.dir) : false;
    setups.forEach(jAdd); // TODOS os setups novos entram no journal (não só o último)
    if (last) {
      const isNew = lastIsNew;
      if (isNew && state.alertsOn) {
        beep();
        toast('🎯 BTI — sinal validado', `${last.dir} · score ${last.score} (${last.band}) · entrada $${fmtP(last.entry)} · stop $${fmtP(last.stop)} · alvo $${fmtP(last.target)} · R:R 1:${last.rr.toFixed(2)}`, last.dir === 'LONG' ? 'long' : 'short');
      }
    }
    const byKey = new Map();
    setups.forEach(s2 => byKey.set(s2.time + '|' + s2.dir, s2));
    state.btiJournalView = journal.map(rec => {
      const cur = byKey.get(rec.time + '|' + rec.dir);
      return cur ? Object.assign({}, rec, { status: cur.status, exitPrice: cur.exitPrice, exitTime: cur.exitTime, r: cur.r, filled: cur.filled }) : rec;
    }).slice(-100);
    saveBtiJournal(journal);
    state.btiEval = last ? { setup: last, status: last.status } : null;
    const key = cs[cs.length - 1].time;
    if (key !== state.btiStatsKey) {
      state.btiStats = btiBacktest(cs, { trendsFn });
      state.btiCompare = btiCompareTiming(cs, { trendsFn });
      try { state.btiSrCompare = srCompareSystems(cs, { trendsFn, candles15m: state.bti15m || null }); } catch (e) { state.btiSrCompare = null; }
      try { state.wyckCompare = wyckCompare(cs, {}); } catch (e) { state.wyckCompare = null; }
      try { state.wyckCal = wyckSpringCalibration(cs, {}); } catch (e) { state.wyckCal = null; }
      if (!state.mtfTs || Date.now() - state.mtfTs > 5 * 60 * 1000) scheduleMtfScan();
      state.btiStatsKey = key;
    }
    renderBTI();
  } catch (e) { /* a camada BTI nunca pode quebrar o terminal */ }
}
function btiTrendWord(v) { return v > 0 ? 'ALTA' : v < 0 ? 'BAIXA' : 'NEUTRO'; }
function renderBTI() {
  try {
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const price = state.ticker && state.ticker.lastPrice != null ? state.ticker.lastPrice : (state.candles.length ? state.candles[state.candles.length - 1].close : null);
    set('btiPrice', price != null ? '$' + fmtP(price) : '—');
    const chg = state.ticker && state.ticker.priceChangePercent != null ? state.ticker.priceChangePercent : null;
    set('btiChg', chg != null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : '—');
    const cs = state.btiClean.length > 120 ? state.btiClean.slice(0, -1) : state.candles;
    let regimeTxt = '—', volTxt = '—';
    if (cs && cs.length > 60) {
      const rg = btiRegime(cs, extremeIndicators(cs), cs.length - 1);
      if (rg) { regimeTxt = rg.regime; volTxt = `${rg.volRegime} · ATR ${rg.atrPct != null ? rg.atrPct.toFixed(2) + '%' : '—'}`; }
    }
    set('btiRegime', regimeTxt);
    set('btiVol', volTxt);
    set('btiTrend', `1D ${btiTrendWord(btiTrendNum('1d'))} · 4H ${btiTrendWord(btiTrendNum('4h'))}`);
    set('btiConn', state.wsTf ? 'WS ao vivo' : 'REST (polling)');
    set('btiUpdated', 'atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour12: false }));
    const stEl = $('btiOppState'), subEl = $('btiOppSub'), fillEl = $('btiScoreFill');
    const prosEl = $('btiPros'), consEl = $('btiCons'), blkEl = $('btiBlockers'), tfEl = $('btiTfAlign');
    const ev = state.btiEval;
    if (!ev || !ev.setup) {
      if (stEl) { stEl.textContent = 'AGUARDANDO OPORTUNIDADE — NÃO OPERAR'; stEl.className = 'bti-opp-state'; }
      const zIn = (state.srZones || []).find(z => z.state === 'DENTRO' && z.strength >= 48);
      if (subEl) subEl.textContent = zIn
        ? `Preço DENTRO de zona de ${zIn.mid >= (price || 0) ? 'resistência' : 'suporte'} ${zIn.grade} (origem ${zIn.originTf} · força ${zIn.strength} · ${zIn.reactions} reações) — região de interesse, NÃO é sinal: aguardando rejeição/sweep e gatilho de execução.`
        : 'Nenhuma configuração validada (score ≥75, S/R PLENA/FORTE e sem bloqueios) no histórico recente.';
      if (fillEl) fillEl.style.width = '0%';
      set('btiScore', '—'); set('btiEntry', '—'); set('btiStop', '—'); set('btiTarget', '—'); set('btiRR', '—'); set('btiValid', '—');
      if (prosEl) prosEl.innerHTML = '';
      if (consEl) consEl.innerHTML = '';
      if (blkEl) blkEl.textContent = '';
    } else {
      const s2 = ev.setup;
      const statusTxt = { AGUARDANDO: 'AGUARDANDO ENTRADA', EM_FORMACAO: 'EM FORMAÇÃO — AGUARDANDO GATILHO', ATIVO: 'ENTRADA VALIDADA · ATIVA', LUCRO: 'ENCERRADA NO LUCRO (TP)', PREJUIZO: 'ENCERRADA NO PREJUÍZO (SL)', CANCELADO: 'SINAL CANCELADO' }[ev.status] || ev.status;
      if (stEl) {
        stEl.textContent = `${s2.dir} · ${statusTxt}`;
        stEl.className = 'bti-opp-state ' + (ev.status === 'LUCRO' ? 'long' : (ev.status === 'PREJUIZO' || ev.status === 'CANCELADO') ? 'closed' : ev.status === 'EM_FORMACAO' ? '' : (s2.dir === 'LONG' ? 'long' : 'short'));
      }
      const lastT = cs && cs.length ? cs[cs.length - 1].time : s2.time;
      const validTxt = ev.status === 'EM_FORMACAO'
        ? `${Math.max(0, Math.round(((s2.time + (s2.gateBars || 36) * 3600000) - lastT) / 3600000))}h p/ o gatilho de execução`
        : ev.status === 'ATIVO' ? 'sem validade — aguarda TP/SL'
        : ev.status === 'AGUARDANDO' ? `${Math.max(0, Math.round((s2.validUntilTime - lastT) / 3600000))}h p/ tocar a entrada`
        : 'encerrada em ' + (s2.exitTime ? new Date(s2.exitTime).toLocaleString('pt-BR') : '—');
      if (subEl) subEl.textContent = `${s2.band} · regime ${s2.regime} · sinal em ${new Date(s2.time).toLocaleString('pt-BR')} · alvo pela ${s2.targetSrc === 'ZONA_OPOSTA' ? 'zona oposta' : 'múltiplo R'}` + (s2.zoneStrength != null ? ` · zona $${fmtP(s2.zoneMid)} força ${s2.zoneStrength} (${s2.zoneOriginTf})` : '') + (s2.liqSweep ? ` · sweep ${s2.liqSweep.side}` : '') + (ev.status === 'EM_FORMACAO' ? ' · plano provisório — recalcula no gatilho' : s2.triggerKind ? ` · gatilho ${s2.triggerKind} (modo ${s2.mode || s2.execMode || '—'})` : '');
      if (fillEl) fillEl.style.width = s2.score + '%';
      set('btiScore', `${s2.score}/100 · ${s2.band}`);
      set('btiEntry', '$' + fmtP(s2.entry));
      set('btiStop', '$' + fmtP(s2.stop));
      set('btiTarget', '$' + fmtP(s2.target));
      set('btiRR', `1:${s2.rr.toFixed(2)} (risco ${s2.riskPct}% · alvo ${s2.rewardPct}%)`);
      set('btiValid', validTxt);
      if (prosEl) prosEl.innerHTML = (s2.pros || []).map(p => `<li class="ok"><span class="ic">✓</span>${p}</li>`).join('');
      if (consEl) consEl.innerHTML = (s2.cons || []).map(p => `<li class="no"><span class="ic">✕</span>${p}</li>`).join('');
      if (blkEl) blkEl.textContent = (s2.blockers || []).map(b => '🚫 ' + b).join('\n');
    }
    if (tfEl) {
      const ta2 = ev && ev.setup ? ev.setup.tfAlign : null;
      const mk = v => v > 0 ? 'alinhado ✓' : v < 0 ? 'contra ✕' : 'neutro ·';
      tfEl.textContent = ta2 ? `Alinhamento — 1D ${mk(ta2.d1)} · 4H ${mk(ta2.h4)} · 1H ${mk(ta2.h1)}` : `1D ${btiTrendWord(btiTrendNum('1d'))} · 4H ${btiTrendWord(btiTrendNum('4h'))} · 1H ${btiTrendWord(btiTrendNum('1h'))}`;
    }
    const pipeEl = $('btiPipe');
    if (pipeEl) {
      const s3 = ev && ev.setup;
      const execDone = s3 && (ev.status === 'ATIVO' || ev.status === 'LUCRO' || ev.status === 'PREJUIZO');
      const steps = s3 ? [
        ['CONTEXTO', true, s3.regime],
        ['REGIÃO S/R', true, s3.srGrade + (s3.zoneStrength != null ? '·' + s3.zoneStrength : '')],
        ['LIQUIDEZ', !!s3.liqSweep, s3.liqSweep ? ('sweep ' + s3.liqSweep.side) : 'sem captura'],
        ['GATILHO', s3.extScore >= 70, s3.extScore + '/100'],
        ['CONFIRMAÇÃO', true, s3.confirmStrength || 'rejeição'],
        ['EXECUÇÃO', execDone, ev.status === 'EM_FORMACAO' ? 'aguardando gatilho' : (s3.triggerKind || ev.status)],
        ['ENTRADA', execDone, execDone ? ('$' + fmtP(s3.entry)) : '—'],
      ] : [['CONTEXTO', true, regimeTxt], ['REGIÃO S/R', false, '—'], ['LIQUIDEZ', false, '—'], ['GATILHO', false, '—'], ['CONFIRMAÇÃO', false, '—'], ['EXECUÇÃO', false, '—'], ['ENTRADA', false, '—']];
      pipeEl.innerHTML = steps.map((st2, ix) => `<span class="bti-pipe-step ${st2[1] ? 'done' : ''}">${ix + 1}. ${st2[0]}<small>${st2[2]}</small></span>`).join('<span class="bti-pipe-arrow">→</span>');
    }
    const st = state.btiStats, stEl2 = $('btiStats'), calEl = $('btiCalib');
    if (stEl2) {
      stEl2.innerHTML = st && st.trades
        ? `Operações fechadas: <b>${st.trades}</b> (de ${st.setups} sinais) · Win rate <b>${st.metrics.winrate}%</b> · PF <b>${st.metrics.profitFactor}</b><br>` +
          `Expectancy <b>${st.metrics.expectancyR}R</b> · DD máx <b>${st.metrics.maxDdR}R</b> · Sharpe/trade ${st.metrics.sharpe} · buy&hold ${st.buyHoldPct}%<br>` +
          `LONG ${st.byDir.LONG.n} ops (${st.byDir.LONG.winrate != null ? st.byDir.LONG.winrate + '%' : '—'}) · SHORT ${st.byDir.SHORT.n} ops (${st.byDir.SHORT.winrate != null ? st.byDir.SHORT.winrate + '%' : '—'})<br>` +
          `${Object.entries(st.byRegime || {}).map(([r2, m2]) => `${r2}: ${m2.n} ops · expectancy ${m2.expectancyR}R`).join(' · ')}<br>` +
          (state.btiCompare ? `Timing A→D: ops ${state.btiCompare.A.trades}→${state.btiCompare.D.trades} · expectancy ${state.btiCompare.A.metrics.expectancyR}R→${state.btiCompare.D.metrics.expectancyR}R · MAE médio ${state.btiCompare.A.metrics.maeRMean}R→${state.btiCompare.D.metrics.maeRMean}R · PF ${state.btiCompare.A.metrics.profitFactor}→${state.btiCompare.D.metrics.profitFactor}<br>` : '') +
          (state.btiSrCompare ? `S/R A→D (legado→pivôs→+volume/MTF→+liquidez): ops ${state.btiSrCompare.A.trades}→${state.btiSrCompare.B.trades}→${state.btiSrCompare.C.trades}→${state.btiSrCompare.D.trades} · PF ${state.btiSrCompare.A.metrics.profitFactor}→${state.btiSrCompare.B.metrics.profitFactor}→${state.btiSrCompare.C.metrics.profitFactor}→${state.btiSrCompare.D.metrics.profitFactor} · expectancy ${state.btiSrCompare.A.metrics.expectancyR}R→${state.btiSrCompare.D.metrics.expectancyR}R · MAE ${state.btiSrCompare.A.metrics.maeRMean}R→${state.btiSrCompare.D.metrics.maeRMean}R<br>` : '') +
          (state.wyckCompare && state.wyckCompare.C && state.wyckCompare.C.metrics ? `Wyckoff C→D→CD (Spring testado→LPS/LPSY→1º gatilho): ops ${state.wyckCompare.C.trades}→${state.wyckCompare.D.trades}→${state.wyckCompare.CD.trades} · PF ${state.wyckCompare.C.metrics.profitFactor}→${state.wyckCompare.D.metrics.profitFactor}→${state.wyckCompare.CD.metrics.profitFactor} · expectancy ${state.wyckCompare.C.metrics.expectancyR}R→${state.wyckCompare.D.metrics.expectancyR}R→${state.wyckCompare.CD.metrics.expectancyR}R · MAE ${state.wyckCompare.C.metrics.maeRMean}R→${state.wyckCompare.D.metrics.maeRMean}R→${state.wyckCompare.CD.metrics.maeRMean}R<br>` : '') +
          `<span class="muted">2ª metade (fora da 1ª): ${st.secondHalf.n} ops · expectancy ${st.secondHalf.expectancyR}R. Custos de 0,14% (round-trip+slippage) já descontados.</span>`
        : 'Sem operações fechadas no histórico carregado — qualidade acima de quantidade.';
    }
    if (calEl) {
      const cal = ev && st ? st.calibration[ev.setup.band] : null;
      calEl.textContent = cal && cal.n >= 10
        ? `Calibração histórica desta faixa (${ev.setup.band}): ${cal.winrate}% de acerto em ${cal.n} operações fechadas.`
        : 'Calibração desta faixa: amostra histórica insuficiente ainda (score não é probabilidade).';
    }
    if (state.result && state.lwReady) { try { updateChart(state.result); } catch (e) {} }
    const chipEl = $('chartCall');
    if (chipEl) {
      if (!ev || !ev.setup) { chipEl.textContent = 'AGUARDANDO OPORTUNIDADE — NÃO OPERAR'; chipEl.className = 'chart-call mono'; }
      else if (ev.status === 'LUCRO' || ev.status === 'PREJUIZO' || ev.status === 'CANCELADO') { chipEl.textContent = `🎯 BTI ${ev.setup.dir} · ${ev.status} · score ${ev.setup.score}`; chipEl.className = 'chart-call mono'; }
    }
    renderBTIHistory();
    renderWyckoff();
    renderHunter();
    renderRadar();
    renderLiquidity();
  } catch (e) { /* idem */ }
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
      set('wyNarrative', w ? 'Nenhum trading range Wyckoff ativo no histórico recente — aguardando clímax (SC/BC) com spread largo e volume extremo após uma pernada. Sem causa construída, não há efeito para operar.' : 'Aguardando histórico 1h…');
      set('wyTop', '—'); set('wyBot', '—'); set('wyHeight', '—'); set('wyBars', '—'); set('wySpring', '—'); set('wyLastEv', '—');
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
      : 'Comparador C/D/CD: calculando sobre o histórico 1h…';
  } catch (e) { /* painel Wyckoff nunca quebra o terminal */ }
}

/* ---------------- WYCKOFF HUNTER (v26): scan MTF, Spring Hunter, liquidez ----------------
   Três motores sobre a máquina Wyckoff causal: RADAR (15 TFs), SPRING HUNTER
   (ciclo de vida + modalidades A/B/C com TP1-3) e LIQUIDEZ (OI/funding/L-S/
   CVD taker/liquidações/book — sempre rotulados como observados). Alertas:
   toast + notificação do navegador + som + webhook opcional do usuário. */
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
  const cs = state.btiClean && state.btiClean.length > 120 ? state.btiClean.slice(0, -1) : state.candles;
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
          if (tf === '1h' && state.btiClean && state.btiClean.length > 120) arr = state.btiClean;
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
  if (life === 'POTENCIAL') wyckNotify('🧭 ' + nome + ' POTENCIAL — BTCUSDT 1h', 'Preço a ' + plan.springWatch.distAtr + '×ATR da borda de ' + plan.springWatch.edge.toLowerCase() + ' (' + (st.side === 'ACC' ? 'acumulação' : 'distribuição') + ', Fase ' + st.phase + '). Aproximação da zona — ainda NÃO é sinal.', dirTxt);
  else if (life.indexOf('IDENTIFICADO') === 0) wyckNotify('🚨 ' + nome + ' DETECTADO — BTCUSDT 1h', 'Varredura com retorno à faixa (volume ' + (plan.spring ? plan.spring.volRel : '?') + '×). Status: aguardando teste — modalidade A preliminar, risco alto.', dirTxt);
  else if (life.indexOf('COM FORÇA') >= 0) wyckNotify('🚀 ' + nome + ' CONFIRMADO COM FORÇA — possível ' + dirTxt, 'Teste bem-sucedido + SOS/SOW. Plano validado no painel Spring Hunter (modalidades B/C).', dirTxt);
  else if (life.indexOf('CONFIRMADO') === 0) wyckNotify('✅ ' + nome + ' CONFIRMADO — possível ' + dirTxt, 'Teste bem-sucedido na zona varrida. Modalidade B validada no painel Spring Hunter.', dirTxt);
  else if (life === 'INVALIDADO') wyckNotify('⚠️ ' + nome + ' INVALIDADO', 'A estrutura perdeu a condição de validade (undercut ou sem teste na janela).', 'info');
}

/* ---------------- SPRING OPS AO VIVO (v28): gráfico que caça Springs ----------------
   O gráfico do TF em tela desenha TODAS as operações de Spring/UTAD detectadas
   (range BASE/REACC/REDIST + avulsos de pivô), alimenta o feed cross-TF e
   vigia a vela EM FORMAÇÃO (observação preliminar — nunca entrada validada). */
// Vigia da vela em formação: varredura intra-candle da borda do range com o
// preço atual já de volta dentro. É observação ao vivo, NÃO gatilho (o
// gatilho só existe no fechamento do candle — regra causal do sistema).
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
function updateSpringWatchBadge(forming) {
  try {
    const el = $('springWatch'); if (!el) return;
    const rs = state.chartSprings && state.chartSprings.state;
    const w = forming ? springWatchNow(forming, rs) : null;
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
    const put = (tf, op) => { if (op && (!byTf[tf] || op.time > byTf[tf].time)) byTf[tf] = op; };
    ((state.mtfScan && state.mtfScan.rows) || []).forEach(r => { if (r.lastOp) put(r.tf, Object.assign({ tf: r.tf }, r.lastOp)); });
    if (state.chartSprings) state.chartSprings.ops.forEach(op => put(state.tf, Object.assign({ tf: state.tf }, op)));
    let list = Object.values(byTf);
    list.sort((x, y) => ((x.status === 'ATIVO' ? 0 : 1) - (y.status === 'ATIVO' ? 0 : 1)) || (y.time - x.time));
    list = list.slice(0, 10);
    if (!list.length) {
      el.innerHTML = '<div class="muted">Nenhum Spring/UTAD recente nos TFs escaneados — a vigia continua a cada candle fechado.</div>';
      return;
    }
    const stCls = s2 => s2 === 'ATIVO' ? 'st-ativo' : s2 === 'LUCRO' ? 'st-lucro' : 'st-loss';
    el.innerHTML = list.map(op => `<div class="wy-op-row" data-tf="${op.tf}" data-time="${op.confirmTime || op.time}">
      <span class="wy-op-tf">${op.tf}</span>
      <b>${op.springKind}${op.subtype && op.subtype !== 'CLÁSSICO' ? ' · ' + op.subtype : ''}</b>
      <span class="wy-op-struct">${op.structure}${op.modality === 'A' ? ' · A-prelim' : ''}</span>
      <span class="wy-op-status ${stCls(op.status)}">${op.status}${op.r != null ? ' (' + (op.r >= 0 ? '+' : '') + Number(op.r).toFixed(2) + 'R)' : ''}</span>
      <span class="mono wy-op-levels">$${fmtP(op.entry)} → TP3 $${fmtP(op.tp3)} · R:R 1:${op.rr3}</span>
    </div>`).join('');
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
      if (modsEl) modsEl.innerHTML = '<div class="muted">Sem trading range Wyckoff ativo no 1h — o Spring Hunter segue vigiando: o estado POTENCIAL aparece na aproximação da borda do range.</div>';
      if (juEl) juEl.innerHTML = '';
      set('wyInvalidate', plan ? plan.invalidation : '');
      set('wySizing', '');
      return;
    }
    if (stEl) {
      stEl.textContent = plan.status + ' · ' + (plan.dir || '') + ' · estrutura 1h';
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
        <div><span>Entrada</span><b class="${m.status === 'VALIDADA' ? 'bti-yellow' : ''}">${fmt$(lv.entry)}</b></div>
        <div><span>Stop-loss</span><b class="bti-red">${fmt$(lv.stop)}</b></div>
        <div><span>TP1</span><b class="bti-green">${fmt$(lv.tp1)} (R:R 1:${lv.rr1})</b></div>
        <div><span>TP2</span><b class="bti-green">${fmt$(lv.tp2)} (R:R 1:${lv.rr2})</b></div>
        <div><span>TP3 · projeção da causa</span><b class="bti-green">${fmt$(lv.tp3)} (R:R 1:${lv.rr3})</b></div></div>` : '';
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
function renderBTIHistory() {
  try {
    const body = $('btiHistBody');
    if (!body) return;
    const f = state.btiHistFilter || 'ALL';
    const rows = (state.btiJournalView || loadBtiJournal()).slice().reverse()
      .filter(r => f === 'ALL' ? true : f === 'LONG' ? r.dir === 'LONG' : f === 'SHORT' ? r.dir === 'SHORT' : r.status === f);
    const stCls = s2 => s2 === 'LUCRO' ? 'bti-green' : s2 === 'PREJUIZO' ? 'bti-red' : s2 === 'REJEITADO' || s2 === 'CANCELADO' ? 'bti-muted' : 'bti-yellow';
    body.innerHTML = rows.map(r => `<tr>
      <td>${new Date(r.time).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
      <td class="${r.dir === 'LONG' ? 'bti-green' : 'bti-red'}"><b>${r.dir}</b></td>
      <td>$${fmtP(r.entry)}</td><td>$${fmtP(r.stop)}</td><td>$${fmtP(r.target)}</td>
      <td>${r.score}</td><td>${r.regime || '—'}</td>
      <td class="${stCls(r.status)}">${r.status}${r.r != null ? ' (' + (r.r >= 0 ? '+' : '') + Number(r.r).toFixed(2) + 'R)' : ''}</td>
      <td class="bti-hist-reason">${r.status === 'REJEITADO' ? (r.reason || '') : (r.blockers && r.blockers.length ? r.blockers.join('; ') : '')}</td>
    </tr>`).join('');
    const empty = $('btiHistEmpty');
    if (empty) empty.style.display = rows.length ? 'none' : '';
    const closed = (state.btiJournalView || []).filter(r => r.r != null);
    const m = btiMetrics(closed.map(r => ({ r: r.r })));
    const sEl = $('btiHistStats');
    if (sEl) sEl.innerHTML = closed.length
      ? `Paper (sinais registrados): ${closed.length} fechadas · win ${m.winrate}% · PF ${m.profitFactor} · expectancy ${m.expectancyR}R · DD ${m.maxDdR}R — <span class="muted">simulação operacional, não conta real.</span>`
      : 'Paper: nenhuma operação registrada fechada ainda.';
  } catch (e) {}
}
function startBTIWs() {
  try {
    const tf = state.tf;
    if (state.ws && state.wsTf === tf) return;
    if (state.ws) { try { state.ws.onclose = null; state.ws.close(); } catch (e) {} state.ws = null; }
    if (state.wsTimer) { clearTimeout(state.wsTimer); state.wsTimer = null; }
    if (typeof WebSocket === 'undefined') return;
    const ws = new WebSocket(`wss://fstream.binance.com/ws/btcusdt@kline_${tf}`);
    state.ws = ws; state.wsTf = tf;
    const connEl = $('btiConn');
    if (connEl) connEl.textContent = 'WS conectando…';
    ws.onopen = () => { if (connEl) connEl.textContent = 'WS ao vivo'; };
    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        const k = msg && msg.k;
        if (!k || msg.e !== 'kline' || state.tf !== tf || !state.lwReady) return;
        const S = state.series;
        const t = Math.round(k.t / 1000);
        const bar = { time: t, open: +k.o, high: +k.h, low: +k.l, close: +k.c };
        S.candle.update(bar);
        if (S.vol) S.vol.update({ time: t, value: +k.v, color: k.c >= k.o ? 'rgba(14,203,129,0.45)' : 'rgba(246,70,93,0.45)' });
        const pe = $('btiPrice'); if (pe) pe.textContent = '$' + fmtP(bar.close);
        const upEl = $('btiUpdated'); if (upEl) upEl.textContent = 'atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour12: false });
        const hp = $('price'); if (hp) hp.textContent = fmtP(bar.close);
        updateSpringWatchBadge(bar);
        if (k.x) { clearTimeout(state._sprRefreshT); state._sprRefreshT = setTimeout(() => { refreshChartSprings(); if (state.result) updateChart(state.result); }, 250); }
      } catch (e) {}
    };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
    ws.onclose = () => {
      if (state.ws === ws) state.ws = null;
      if (connEl) connEl.textContent = 'WS reconectando…';
      if (!state.wsTimer) state.wsTimer = setTimeout(() => { state.wsTimer = null; state.wsTf = null; startBTIWs(); }, 3000);
    };
  } catch (e) {}
}
function hideLegacyBTI() {
  const hide = el => {
    if (!el) return;
    const card = el.closest ? (el.closest('.card') || el) : el;
    card.style.display = 'none';
  };
  ['decisionCard', 'verdictCard', 'boleta', 'multiBody', 'structList', 'jrList'].forEach(id => hide($(id)));
  hide($('balance'));
  document.querySelectorAll('.cycle-input, #auditorPill').forEach(el => { el.style.display = 'none'; });
  if (document.querySelector) { const tilesEl = document.querySelector('.tiles'); if (tilesEl) tilesEl.style.display = 'none'; }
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
    // state.srZones agora vem de updateBTI: motor v2 sobre candles fechados (fonte única).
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
    refreshChartSprings();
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
    startBTIWs();
    updateBTI(ref1hNow && ref1hNow.candles);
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
  hideLegacyBTI();
  const histFilters = $('btiHistFilters');
  if (histFilters) histFilters.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest('[data-f]') : null;
    if (!b) return;
    state.btiHistFilter = b.dataset.f;
    histFilters.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b));
    renderBTIHistory();
  });
  const prefs = state._prefs || {};

  if (prefs.balance != null) $('balance').value = prefs.balance;
  if (prefs.riskPct != null) $('riskPct').value = prefs.riskPct;
  const ovMap = { ovOB: 'ob', ovFVG: 'fvg', ovLiq: 'liq', ovBOS: 'bos', ovEMA: 'ema', ovVWAP: 'vwap', ovBB: 'bb', ovEMA20: 'ema20', ovFlush: 'flush', ovSR: 'sr', ovWyck: 'wyck', ovSprings: 'springs' };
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
  ['C', 'D', 'CD'].forEach(m => {
    const b = $('wyMode' + m);
    if (b) b.addEventListener('click', () => {
      state.wyckMode = m;
      try {
        const csW = state.btiClean && state.btiClean.length > 120 ? state.btiClean.slice(0, -1) : null;
        if (csW) state.wyck = wyckMachine(csW, { entryMode: m });
      } catch (e) {}
      renderWyckoff();
      if (state.result) updateChart(state.result);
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
    renderVerdict, renderRisk, exportJournalCsv, updateBTI, renderBTI, hideLegacyBTI, state, springWatchNow, refreshChartSprings, renderSpringFeed,
  };
}
