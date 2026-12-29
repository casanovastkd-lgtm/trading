/*
 * engine.js — BTC Institutional Vision (Web, sem IA)
 * Análise 100% em código (sem IA). Roda no navegador e busca cripto na Binance.
 * SMC puro (Order Blocks, FVG, Liquidez, BOS/CHoCH) + RSI/EMA/ATR/MACD/VWAP,
 * score de confluência, análise multi-timeframe e plano com RR mínimo 1:2.
 */

// --------------------------------------------------------------------------
// Coleta de dados (Binance pública — CORS liberado, com endpoint reserva)
// --------------------------------------------------------------------------
async function fetchJsonTimeout(url, ms = 8000) {
  // Timeout explícito: se um endpoint travar (rede lenta/blackhole), aborta e
  // o chamador tenta o próximo — nunca fica em carregamento infinito.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchKlines(symbol, tf, limit) {
  if (typeof tf === 'number') { limit = tf; tf = symbol; symbol = 'BTCUSDT'; }
  // Perpétuo primeiro (mesmo preço da corretora do FAÇA ISSO); spot como reserva.
  const urls = [
    `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`,
    `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`,
    `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`,
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const raw = await fetchJsonTimeout(url);
      return raw.map(k => ({
        time: k[0],
        open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], takerBuy: +k[9] || 0,
      }));
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Falha ao buscar klines da Binance');
}

async function fetchTicker24h(symbol) {
  const urls = [
    `https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${symbol}`,
    `https://api.binance.com/api/v3/ticker/24hr?symbol=${symbol}`,
    `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${symbol}`,
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const t = await fetchJsonTimeout(url);
      return {
        lastPrice: +t.lastPrice, changePct: +t.priceChangePercent,
        high: +t.highPrice, low: +t.lowPrice, volume: +t.volume,
      };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Falha ao buscar ticker da Binance');
}

// --------------------------------------------------------------------------
// Indicadores clássicos (cálculo nativo)
// --------------------------------------------------------------------------
function ema(arr, period) {
  const k = 2 / (period + 1);
  const out = new Array(arr.length).fill(null);
  let prev = arr[0];
  for (let i = 0; i < arr.length; i++) {
    prev = i === 0 ? arr[0] : arr[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function rsi(close, period = 14) {
  const out = new Array(close.length).fill(null);
  let gain = 0, loss = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= period) {
      gain += g; loss += l;
      if (i === period) {
        gain /= period; loss /= period;
        out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
      }
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
  }
  return out;
}

function atr(candles, period = 14) {
  const n = candles.length;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (i === 0) { tr[i] = candles[i].high - candles[i].low; continue; }
    const pc = candles[i - 1].close;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - pc),
      Math.abs(candles[i].low - pc),
    );
  }
  const out = new Array(n).fill(null);
  let prev = 0;
  for (let i = 1; i < n; i++) {
    if (i <= period) {
      const slice = tr.slice(1, i + 1);
      prev = slice.reduce((a, b) => a + b, 0) / i;
    } else {
      prev = (prev * (period - 1) + tr[i]) / period;
    }
    out[i] = prev;
  }
  return out;
}

function macd(close, fast = 12, slow = 26, signal = 9) {
  const ef = ema(close, fast), es = ema(close, slow);
  const line = close.map((_, i) => ef[i] - es[i]);
  const sig = ema(line, signal);
  const hist = line.map((v, i) => v - sig[i]);
  return { line, signal: sig, hist };
}

function vwap(candles) {
  // VWAP ancorado no dia (UTC): reseta à virada do dia.
  const out = new Array(candles.length).fill(null);
  let pv = 0, vol = 0, curDay = null;
  candles.forEach((c, i) => {
    const day = Math.floor(c.time / 86400000);
    if (day !== curDay) { curDay = day; pv = 0; vol = 0; }
    const tp = (c.high + c.low + c.close) / 3;
    pv += tp * c.volume; vol += c.volume;
    out[i] = vol > 0 ? pv / vol : null;
  });
  return out;
}

// --------------------------------------------------------------------------
// Smart Money Concepts
// --------------------------------------------------------------------------
function computeSwing(candles, L = 5) {
  for (let i = L; i < candles.length - L; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - L; j <= i + L; j++) {
      if (candles[j].high > candles[i].high) isHigh = false;
      if (candles[j].low < candles[i].low) isLow = false;
    }
    if (isHigh) { candles[i].shl = 1; candles[i].shlLevel = candles[i].high; }
    else if (isLow) { candles[i].shl = -1; candles[i].shlLevel = candles[i].low; }
  }
}

function computeFVG(candles) {
  for (let i = 1; i < candles.length - 1; i++) {
    const c = candles[i];
    if (c.close > c.open && candles[i - 1].high < candles[i + 1].low) {
      c.fvg = 1; c.fvgTop = candles[i - 1].high; c.fvgBottom = candles[i + 1].low;
    } else if (c.close < c.open && candles[i - 1].low > candles[i + 1].high) {
      c.fvg = -1; c.fvgTop = candles[i + 1].high; c.fvgBottom = candles[i - 1].low;
    }
  }
  for (let j = 0; j < candles.length; j++) {
    if (!candles[j].fvg) continue;
    const top = candles[j].fvgTop, bot = candles[j].fvgBottom, dir = candles[j].fvg;
    for (let k = j + 1; k < candles.length; k++) {
      if (dir === 1 && candles[k].low <= bot) { candles[j].fvgMit = true; break; }
      if (dir === -1 && candles[k].high >= top) { candles[j].fvgMit = true; break; }
    }
  }
}

function computeOB(candles) {
  const bodies = candles.map(c => Math.abs(c.close - c.open));
  const avgBody = bodies.reduce((a, b) => a + b, 0) / bodies.length;
  for (let i = 1; i < candles.length; i++) {
    const body = Math.abs(candles[i].close - candles[i].open);
    const isBull = candles[i].close > candles[i].open;
    if (body > 1.4 * avgBody) {
      const j = i - 1;
      if (j < 0) continue;
      if (isBull && candles[j].close < candles[j].open) {
        candles[j].ob = 1; candles[j].obTop = candles[j].high; candles[j].obBottom = candles[j].low;
      } else if (!isBull && candles[j].close > candles[j].open) {
        candles[j].ob = -1; candles[j].obTop = candles[j].high; candles[j].obBottom = candles[j].low;
      }
    }
  }
  for (let j = 0; j < candles.length; j++) {
    if (!candles[j].ob) continue;
    const top = candles[j].obTop, bot = candles[j].obBottom, dir = candles[j].ob;
    for (let k = j + 1; k < candles.length; k++) {
      if (dir === 1 && candles[k].low <= bot) { candles[j].obMit = true; break; }
      if (dir === -1 && candles[k].high >= top) { candles[j].obMit = true; break; }
    }
  }
}

function computeLiquidity(candles, rangePct = 0.01) {
  const swings = [];
  candles.forEach((c, i) => { if (c.shl) swings.push({ i, type: c.shl, level: c.shlLevel }); });
  let i = 0;
  while (i < swings.length) {
    let j = i;
    while (j + 1 < swings.length && swings[j + 1].type === swings[i].type &&
           Math.abs(swings[j + 1].level - swings[i].level) / swings[i].level <= rangePct) j++;
    if (j > i) {
      const lvl = swings.slice(i, j + 1).reduce((a, s) => a + s.level, 0) / (j - i + 1);
      const endIdx = swings[j].i;
      candles[endIdx].liq = swings[i].type;
      candles[endIdx].liqLevel = lvl;
    }
    i = j + 1;
  }
}

function computeStructure(candles) {
  let lastHigh = null, lastLow = null, prevDir = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.shl === 1) lastHigh = { i, level: c.shlLevel };
    if (c.shl === -1) lastLow = { i, level: c.shlLevel };
    if (lastHigh && c.close > lastHigh.level) {
      c.bos = 1; c.structDir = 1;
      if (prevDir === -1) c.choch = 1;
      prevDir = 1;
    } else if (lastLow && c.close < lastLow.level) {
      c.bos = -1; c.structDir = -1;
      if (prevDir === 1) c.choch = -1;
      prevDir = -1;
    }
  }
}

// --------------------------------------------------------------------------
// Estrutura de mercado (HH/HL vs LH/LL)
// --------------------------------------------------------------------------
function detectTrend(candles) {
  const highs = [], lows = [];
  candles.forEach(c => {
    if (c.shl === 1) highs.push(c.shlLevel);
    if (c.shl === -1) lows.push(c.shlLevel);
  });
  if (highs.length < 2 || lows.length < 2) return 'RANGE';
  const hh = highs[highs.length - 1] > highs[highs.length - 2];
  const hl = lows[lows.length - 1] > lows[lows.length - 2];
  const lh = highs[highs.length - 1] < highs[highs.length - 2];
  const ll = lows[lows.length - 1] < lows[lows.length - 2];
  if (hh && hl) return 'ALTA';
  if (lh && ll) return 'BAIXA';
  return 'RANGE';
}

// --------------------------------------------------------------------------
// Calculadora de risco (tamanho, margem e preço de liquidação estimado)
// --------------------------------------------------------------------------
function riskCalculator(balance, riskPct, entry, sl, dir) {
  const riskUsdt = balance * riskPct / 100;
  const perUnit = Math.abs(entry - sl);
  if (perUnit <= 0 || entry <= 0) return { riskUsdt, size: 0, sizeBtc: 0, notional: 0, leverage: 0, margin: 0, liqPrice: null };
  const size = riskUsdt / perUnit;
  const notional = size * entry;
  const leverage = balance > 0 ? notional / balance : 0;
  const margin = leverage > 0 ? notional / leverage : 0;
  let liqPrice = null;
  if (dir && leverage > 1) {
    const mmr = 0.005; // margem de manutenção aprox. (estimativa)
    liqPrice = dir === 'SHORT' ? entry * (1 + 1 / leverage - mmr) : entry * (1 - 1 / leverage + mmr);
  }
  return { riskUsdt, size, sizeBtc: size, notional, leverage, margin, liqPrice };
}

// --------------------------------------------------------------------------
// Orquestração
// --------------------------------------------------------------------------
function bollinger(closes, period = 20, mult = 2.6) {
  // Bandas de Bollinger com desvio-padrão POPULACIONAL (convenção TradingView).
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);
  const mid = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;
    let va = 0;
    for (let j = i - period + 1; j <= i; j++) va += (closes[j] - mean) ** 2;
    const sd = Math.sqrt(va / period);
    mid[i] = mean; upper[i] = mean + mult * sd; lower[i] = mean - mult * sd;
  }
  return { upper, lower, mid };
}

function analyze(candles, tf = '15m', swing = 5) {
  const close = candles.map(c => c.close);
  const emaArr = ema(close, 50);
  const ema20Arr = ema(close, 20);
  const bbArr = bollinger(close, 20, 2.6);
  const rsiArr = rsi(close, 14);
  const atrArr = atr(candles, 14);
  const m = macd(close);
  const vwArr = vwap(candles);
  candles.forEach((c, i) => {
    c.ema = emaArr[i]; c.ema20 = ema20Arr[i];
    c.bbUpper = bbArr.upper[i]; c.bbLower = bbArr.lower[i]; c.bbMid = bbArr.mid[i];
    c.rsi = rsiArr[i]; c.atr = atrArr[i];
    c.macd = m.line[i]; c.macdSignal = m.signal[i]; c.macdHist = m.hist[i];
    c.vwap = vwArr[i];
    c.shl = c.shl || 0; c.fvg = c.fvg || 0; c.ob = c.ob || 0; c.liq = c.liq || 0;
  });
  // Reset: analyze pode rodar sobre objetos já marcados (full × fechada) —
  // flags antigas não podem vazar entre séries.
  candles.forEach(c => {
    c.shl = 0; c.shlLevel = null; c.fvg = 0; c.fvgTop = null; c.fvgBottom = null; c.fvgMit = false;
    c.ob = 0; c.obTop = null; c.obBottom = null; c.obMit = false;
    c.liq = 0; c.liqLevel = null; c.bos = 0; c.choch = 0; c.structDir = 0;
  });
  computeSwing(candles, swing);
  computeFVG(candles);
  computeOB(candles);
  computeLiquidity(candles);
  computeStructure(candles);

  const trend = detectTrend(candles);
  const last = candles[candles.length - 1];
  const meta = {
    tf, limit: candles.length,
    last_close: last.close, rsi: last.rsi, ema50: last.ema, ema20: last.ema20, atr: last.atr,
    bbUpper: last.bbUpper, bbLower: last.bbLower, bbMid: last.bbMid,
    macdHist: last.macdHist, vwap: last.vwap,
    trend, updated: new Date().toLocaleString('pt-BR'),
  };
  return { candles, trend, meta, ema: emaArr, ema20: ema20Arr, bb: bbArr, rsi: rsiArr, macd: m, vwap: vwArr };
}

// --------------------------------------------------------------------------
// COLHEITADEIRA — reversão à média em extremos de 1h (BTC/USDT perpétuo)
// Gatilho (candle 1h FECHADO): RSI14 ≤18 + fechamento abaixo da BB(20,2.6σ)
// inferior = LONG; RSI14 ≥82 + fechamento acima da superior = SHORT.
// Escada retrocarregada, realização no toque da EMA20(1h) com trailing de
// overshoot, disjuntor STOP-MARKET a ±8,5% da base, time stop de 72h.
// --------------------------------------------------------------------------
const COLH = {
  RSI_LONG: 18, RSI_SHORT: 82, BB_PERIOD: 20, BB_MULT: 2.6,
  LEVERAGE: 5, STEP: 0.001,
  LAYERS: [
    { name: 'C1', distPct: 0, weight: 0.10 },
    { name: 'C2', distPct: 1.5, weight: 0.175 },
    { name: 'C3', distPct: 3.5, weight: 0.275 },
    { name: 'C4', distPct: 6.0, weight: 0.45 },
  ],
  SL_PCT: 8.5, TRAIL_ON_PCT: 1.2, TRAIL_OFF_PCT: 0.8, MIN_GAIN_PCT: 0.05,
  TIME_STOP_H: 72, COOLDOWN_H: 6, DAY_GUARD_PCT: -8, CASCADE_PCT: 12,
  REARM_LONG_RSI: 40, REARM_SHORT_RSI: 60, COST_PCT: 0.07,
};
function stepQty(qty, step = COLH.STEP) {
  return Math.round(Math.floor(qty / step) * step * 1e6) / 1e6;
}
function buildLadder(base, dir, marginTotal) {
  const s = dir === 'LONG' ? 1 : -1;
  const layers = COLH.LAYERS.map(L => {
    const price = base * (1 - s * L.distPct / 100);
    const margin = marginTotal * L.weight;
    const notional = margin * COLH.LEVERAGE;
    return {
      name: L.name, distPct: L.distPct, weight: L.weight, price,
      margin, notional, qty: stepQty(notional / price),
      filled: false, cancelled: false, fillPrice: null, filledAt: null,
    };
  });
  const fullQty = layers.reduce((a, l) => a + l.qty, 0);
  const fullAvg = fullQty > 0 ? layers.reduce((a, l) => a + l.price * l.qty, 0) / fullQty : base;
  return {
    layers, fullAvg, fullQty,
    fullAvgPct: (fullAvg - base) / base * 100,
    sl: dir === 'LONG' ? base * (1 - COLH.SL_PCT / 100) : base * (1 + COLH.SL_PCT / 100),
  };
}
function ret24h(candles) {
  if (!candles || candles.length < 25) return null;
  const last = candles[candles.length - 1].close;
  const prev = candles[candles.length - 25].close;
  return prev > 0 ? (last / prev - 1) * 100 : null;
}

// --------------------------------------------------------------------------
// FLUSH & RECOVER (padrão "foto"): pernada impulsiva → candle climático de
// flush contrário (corpo grande, fechamento na extrema, ≥1,6×ATR, RSI em
// crash/spike) → recuperação segurando a extrema / recomprando o meio do
// corpo. DOWN = capitulação após pernada de alta (fade LONG); UP = euforia
// após pernada de baixa (fade SHORT).
// --------------------------------------------------------------------------
function atrSMA(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  const trs = [];
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) { trs.push(candles[0].high - candles[0].low); continue; }
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  for (let i = 0; i < candles.length; i++) {
    const a = Math.max(0, i - period + 1);
    let s = 0;
    for (let j = a; j <= i; j++) s += trs[j];
    out[i] = s / (i - a + 1);
  }
  return out;
}
const FLUSH_CFG = {
  LEG_LOOKBACK: 36, LEG_MIN_PCT: 2.0, BODY_MIN_PCT: 1.2, DISP_MIN_PCT: 1.0,
  RANGE_MIN_PCT: 1.5, ATR_MULT_MIN: 1.6, CLOSE_EXTREME_FRAC: 0.30,
};
function detectFlushes(candles) {
  const out = [];
  if (!candles || candles.length < 40) return out;
  const closes = candles.map(c => c.close);
  const rsiArr = rsi(closes, 14);
  const atrArr = atrSMA(candles, 14);
  const cfg = FLUSH_CFG;
  for (let f = cfg.LEG_LOOKBACK; f < candles.length; f++) {
    const c = candles[f], prev = candles[f - 1];
    const range = c.high - c.low;
    if (range <= 0 || !atrArr[f]) continue;
    const atrMult = range / atrArr[f];
    let lo = Infinity, hi = -Infinity;
    for (let j = f - cfg.LEG_LOOKBACK; j < f; j++) {
      if (candles[j].low < lo) lo = candles[j].low;
      if (candles[j].high > hi) hi = candles[j].high;
    }
    const legPct = (hi / lo - 1) * 100;
    if (legPct < cfg.LEG_MIN_PCT) continue;
    // O flush/clímax precisa fazer NOVA extrema (12 candles) — a vela de
    // recuperação do evento em V não é um flush oposto novo.
    let lo12 = Infinity, hi12 = -Infinity;
    for (let j = Math.max(0, f - 12); j < f; j++) {
      if (candles[j].low < lo12) lo12 = candles[j].low;
      if (candles[j].high > hi12) hi12 = candles[j].high;
    }
    const lastF = out[out.length - 1];
    const echoOfLast = lastF && (f - lastF.index) <= 2;
    const r = rsiArr[f], rPrev = rsiArr[f - 1];
    const rangePct = range / c.close * 100;
    const mid36 = (lo + hi) / 2;
    // Limiares relaxam com RSI extremo (o candle de clímax da FOTO tem corpo
    // moderado, mas RSI ~85: euforia exausta, não continuação saudável).
    const relaxDown = r != null && r <= 25;
    const relaxUp = r != null && r >= 75;
    const bodyMin = relax => relax ? 0.8 : cfg.BODY_MIN_PCT;
    const dispMin = relax => relax ? 0.8 : cfg.DISP_MIN_PCT;
    const rangeMin = relax => relax ? 1.2 : cfg.RANGE_MIN_PCT;
    const atrMin = relax => relax ? 1.3 : cfg.ATR_MULT_MIN;
    // DOWN: flush de capitulação (fade LONG). Dois contextos:
    //  - FLUSH_IN_UP: flush dentro/após pernada de alta (prev perto dos topos)
    //  - CAPITULATION: fundo após pernada de baixa (prev perto das mínimas)
    const bodyDown = (c.open - c.close) / c.open * 100;
    const dispDown = (prev.close - c.close) / prev.close * 100;
    const rsiCrash = r != null && (r <= 45 || (rPrev != null && r - rPrev <= -15));
    const downInUp = prev.close >= lo * 1.02;
    const downCapit = prev.close <= hi * 0.98;
    if (c.close < c.open && bodyDown >= bodyMin(relaxDown) && dispDown >= dispMin(relaxDown) &&
        rangePct >= rangeMin(relaxDown) && atrMult >= atrMin(relaxDown) &&
        (c.close - c.low) / range <= cfg.CLOSE_EXTREME_FRAC &&
        (downInUp || downCapit) && rsiCrash && c.low < lo12 &&
        !(echoOfLast && lastF.dir === 'UP')) {
      out.push({
        index: f, time: c.time, dir: 'DOWN',
        kind: downCapit && prev.close < mid36 ? 'CAPITULATION' : 'FLUSH_IN_UP',
        legPct, flushPct: bodyDown, dispPct: dispDown,
        rangePct, atrMult, rsi: r, open: c.open, high: c.high, low: c.low, close: c.close,
      });
      continue;
    }
    // UP: clímax de euforia (fade SHORT — o trade da FOTO é a venda no topo).
    //  - CLIMAX_TOP: candle de euforia fechando no HIGH após pernada de ALTA
    //    (prev perto dos topos) — a seta vermelha da foto;
    //  - SPIKE: spike de euforia após pernada de baixa (prev perto das mínimas).
    const bodyUp = (c.close - c.open) / c.open * 100;
    const dispUp = (c.close - prev.close) / prev.close * 100;
    const rsiSpike = r != null && (r >= 55 || (rPrev != null && r - rPrev >= 15));
    const upClimaxTop = prev.close >= lo * 1.02;
    const upSpike = prev.close <= hi * 0.98;
    if (c.close > c.open && bodyUp >= bodyMin(relaxUp) && dispUp >= dispMin(relaxUp) &&
        rangePct >= rangeMin(relaxUp) && atrMult >= atrMin(relaxUp) &&
        (c.high - c.close) / range <= cfg.CLOSE_EXTREME_FRAC &&
        (upClimaxTop || upSpike) && rsiSpike && c.high > hi12 &&
        !(echoOfLast && lastF.dir === 'DOWN')) {
      out.push({
        index: f, time: c.time, dir: 'UP',
        kind: upClimaxTop && prev.close > mid36 ? 'CLIMAX_TOP' : 'SPIKE',
        legPct, flushPct: bodyUp, dispPct: dispUp,
        rangePct, atrMult, rsi: r, open: c.open, high: c.high, low: c.low, close: c.close,
      });
    }
  }
  return out;
}
function latestFlushPattern(candles) {
  const fl = detectFlushes(candles);
  if (!fl.length) return null;
  const p = fl[fl.length - 1];
  const lastIdx = candles.length - 1;
  const age = lastIdx - p.index;
  if (age > 30) return null;
  const midpoint = (p.open + p.close) / 2;
  let stage = 'flush';
  if (age > 0) {
    const later = candles.slice(p.index + 1);
    if (p.dir === 'DOWN') {
      if (later.some(k => k.low < p.low * 0.997)) stage = 'failed';
      else if (later.some(k => k.close >= midpoint)) stage = 'recovered';
      else stage = 'recovering';
    } else {
      if (later.some(k => k.high > p.high * 1.003)) stage = 'failed';
      else if (later.some(k => k.close <= midpoint)) stage = 'recovered';
      else stage = 'recovering';
    }
  }
  const body = Math.abs(p.open - p.close);
  const lastClose = candles[lastIdx].close;
  const recPct = body > 0
    ? (p.dir === 'DOWN' ? (lastClose - midpoint) / body * 100 : (midpoint - lastClose) / body * 100)
    : 0;
  let score = Math.min(35, p.legPct * 8) + Math.min(35, p.flushPct * 12);
  score += stage === 'recovered' ? 30 : stage === 'recovering' ? 18 : stage === 'flush' ? 10 : 0;
  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    ...p, age, stage, midpoint, fresh: age === 0,
    recPct: +recPct.toFixed(1), score,
  };
}
// --------------------------------------------------------------------------
// EXTREMÔMETRO — score multi-indicador de sobrecompra/sobrevenda (1h fechado)
// Objetivo do app: pegar PICOS de movimento e operar a REVERSÃO.
// Componentes (0-100 por lado): RSI extremo + posição vs Bollinger/z-score +
// stretch vs EMA20 + pernada impulsiva (36h) + candle de clímax + MACD exausto
// + volume de clímax. Gatilho SHORT: scoreOB ≥70 com RSI ≥75 e (rompeu a banda
// superior OU z ≥2,2 OU stretch ≥1,2%). Espelho LONG simétrico.
// --------------------------------------------------------------------------
const EXTREMO_CFG = { TRIGGER_SCORE: 70, RSI_OB: 75, RSI_OS: 25, BB_MULT: 2.6 };
function extremeIndicators(candles) {
  const closes = candles.map(c => c.close);
  return {
    rsi: rsi(closes, 14),
    bb: bollinger(closes, 20, EXTREMO_CFG.BB_MULT),
    ema20: ema(closes, 20),
    macd: macd(closes),
    atr: atrSMA(candles, 14),
  };
}
function extremeAt(candles, ind, i) {
  const c = candles[i];
  if (!c) return null;
  const r = ind.rsi[i], ema20 = ind.ema20[i];
  const bbU = ind.bb.upper[i], bbL = ind.bb.lower[i], bbMid = ind.bb.mid[i];
  if (r == null || bbU == null || ema20 == null) return null;
  const sd = (bbU - bbMid) / EXTREMO_CFG.BB_MULT;
  const z = sd > 0 ? (c.close - bbMid) / sd : 0;
  const atr = ind.atr[i] || 0;
  const range = c.high - c.low;
  let lo = Infinity, hi = -Infinity;
  for (let j = Math.max(0, i - 36); j < i; j++) {
    if (candles[j].low < lo) lo = candles[j].low;
    if (candles[j].high > hi) hi = candles[j].high;
  }
  const legPct = lo > 0 && isFinite(hi) ? (hi / lo - 1) * 100 : 0;
  const pos36 = hi > lo ? (c.close - lo) / (hi - lo) : 0.5;
  let vSum = 0, vN = 0;
  for (let j = Math.max(0, i - 20); j < i; j++) { vSum += candles[j].volume || 0; vN++; }
  const volMult = vN && vSum > 0 ? (c.volume || 0) / (vSum / vN) : 0;
  const hist = ind.macd ? ind.macd.hist[i] : null;
  const histPrev = ind.macd && i > 0 ? ind.macd.hist[i - 1] : null;
  let histMax24 = -Infinity, histMin24 = Infinity;
  if (ind.macd) {
    for (let j = Math.max(0, i - 24); j <= i; j++) {
      const hv = ind.macd.hist[j] == null ? (j < i ? ind.macd.hist[j] : null) : ind.macd.hist[j];
      if (hv != null) { histMax24 = Math.max(histMax24, hv); histMin24 = Math.min(histMin24, hv); }
    }
  }
  const stretchUpPct = (c.close / ema20 - 1) * 100;
  const stretchDnPct = (ema20 / Math.max(c.close, 1e-9) - 1) * 100;
  const atrStretch = atr > 0 ? Math.abs(c.close - ema20) / atr : 0;
  const legBase = legPct >= 4 ? 12 : legPct >= 3 ? 9 : legPct >= 2 ? 5 : 0;
  // ---- SOBRECOMPRA (lado vendedor) ----
  const obRsi = r >= 85 ? 30 : r >= 80 ? 24 : r >= 75 ? 16 : r >= 70 ? 8 : 0;
  const obBb = c.close > bbU ? 24 : z >= 2.2 ? 18 : z >= 1.8 ? 10 : 0;
  let obStretch = stretchUpPct >= 2.5 ? 16 : stretchUpPct >= 1.8 ? 12 : stretchUpPct >= 1.2 ? 7 : 0;
  if (atrStretch >= 3.5) obStretch = Math.max(obStretch, 16); else if (atrStretch >= 3) obStretch = Math.max(obStretch, 10);
  const obLeg = pos36 >= 0.75 ? legBase : pos36 >= 0.6 ? Math.round(legBase / 2) : 0;
  const obClimax = atr > 0 && range >= 1.6 * atr && c.close > c.open && range > 0 && (c.high - c.close) / range <= 0.3 ? 10
    : atr > 0 && range >= 1.3 * atr && c.close > c.open && range > 0 && (c.high - c.close) / range <= 0.3 ? 6 : 0;
  const obMacd = hist != null && hist > 0 && histPrev != null && hist < histPrev ? 6
    : hist != null && hist > 0 && hist >= histMax24 ? 4 : 0;
  const obVol = volMult >= 2 ? 8 : volMult >= 1.5 ? 5 : 0;
  const scoreOB = Math.min(100, obRsi + obBb + obStretch + obLeg + obClimax + obMacd + obVol);
  const itemsOB = [
    { label: `RSI14 ${r.toFixed(0)} (euforia ≥75)`, ok: r >= 75, pts: obRsi, max: 30 },
    { label: c.close > bbU ? `Fechou ACIMA da Bollinger sup. ($${bbU.toFixed(0)})` : `Bollinger z-score ${z.toFixed(1)}σ`, ok: obBb >= 18, pts: obBb, max: 24 },
    { label: `Stretch vs EMA20 +${stretchUpPct.toFixed(2)}%`, ok: obStretch >= 12, pts: obStretch, max: 16 },
    { label: `Pernada de alta ${legPct.toFixed(1)}% (36h)`, ok: obLeg >= 9, pts: obLeg, max: 12 },
    { label: 'Candle de clímax no topo', ok: obClimax >= 6, pts: obClimax, max: 10 },
    { label: 'MACD exausto/rodando', ok: obMacd >= 6, pts: obMacd, max: 6 },
    { label: `Volume de euforia (${volMult.toFixed(1)}×)`, ok: obVol >= 5, pts: obVol, max: 8 },
  ];
  // ---- SOBREVenda (lado comprador) ----
  const osRsi = r <= 15 ? 30 : r <= 20 ? 24 : r <= 25 ? 16 : r <= 30 ? 8 : 0;
  const osBb = c.close < bbL ? 24 : z <= -2.2 ? 18 : z <= -1.8 ? 10 : 0;
  let osStretch = stretchDnPct >= 2.5 ? 16 : stretchDnPct >= 1.8 ? 12 : stretchDnPct >= 1.2 ? 7 : 0;
  if (atrStretch >= 3.5) osStretch = Math.max(osStretch, 16); else if (atrStretch >= 3) osStretch = Math.max(osStretch, 10);
  const osLeg = pos36 <= 0.25 ? legBase : pos36 <= 0.4 ? Math.round(legBase / 2) : 0;
  const osClimax = atr > 0 && range >= 1.6 * atr && c.close < c.open && range > 0 && (c.close - c.low) / range <= 0.3 ? 10
    : atr > 0 && range >= 1.3 * atr && c.close < c.open && range > 0 && (c.close - c.low) / range <= 0.3 ? 6 : 0;
  const osMacd = hist != null && hist < 0 && histPrev != null && hist > histPrev ? 6
    : hist != null && hist < 0 && hist <= histMin24 ? 4 : 0;
  const osVol = volMult >= 2 ? 8 : volMult >= 1.5 ? 5 : 0;
  const scoreOS = Math.min(100, osRsi + osBb + osStretch + osLeg + osClimax + osMacd + osVol);
  const itemsOS = [
    { label: `RSI14 ${r.toFixed(0)} (pânico ≤25)`, ok: r <= 25, pts: osRsi, max: 30 },
    { label: c.close < bbL ? `Fechou ABAIXO da Bollinger inf. ($${bbL.toFixed(0)})` : `Bollinger z-score ${z.toFixed(1)}σ`, ok: osBb >= 18, pts: osBb, max: 24 },
    { label: `Stretch vs EMA20 −${stretchDnPct.toFixed(2)}%`, ok: osStretch >= 12, pts: osStretch, max: 16 },
    { label: `Pernada de baixa ${legPct.toFixed(1)}% (36h)`, ok: osLeg >= 9, pts: osLeg, max: 12 },
    { label: 'Candle de capitulação no fundo', ok: osClimax >= 6, pts: osClimax, max: 10 },
    { label: 'MACD exausto/virando', ok: osMacd >= 6, pts: osMacd, max: 6 },
    { label: `Volume de pânico (${volMult.toFixed(1)}×)`, ok: osVol >= 5, pts: osVol, max: 8 },
  ];
  return {
    time: c.time, close: c.close, rsi: r, z, ema20, bbUpper: bbU, bbLower: bbL,
    stretchUpPct, stretchDnPct, legPct, pos36, volMult,
    scoreOB, scoreOS, itemsOB, itemsOS,
    triggerOB: scoreOB >= EXTREMO_CFG.TRIGGER_SCORE && r >= EXTREMO_CFG.RSI_OB &&
      (c.close > bbU || z >= 2.2 || stretchUpPct >= 1.2),
    triggerOS: scoreOS >= EXTREMO_CFG.TRIGGER_SCORE && r <= EXTREMO_CFG.RSI_OS &&
      (c.close < bbL || z <= -2.2 || stretchDnPct >= 1.2),
  };
}
// --------------------------------------------------------------------------
// ZONAS DE SUPORTE/RESISTÊNCIA (1h): clusters de swing highs/lows tocados
// >=2 vezes viram bandas horizontais. A decisão de reversão só arma com
// CONFLUÊNCIA: a extrema do candle de clímax tocando/perto de uma zona
// (PLENA <=0,5xATR, FORTE <=1,5xATR; FRACA/NENHUMA não arma).
// --------------------------------------------------------------------------
function detectSRZones(candles, opts) {
  const o = Object.assign({ lookback: 300, minTouches: 2, maxZones: 8, swingL: 5 }, opts || {});
  if (!candles || candles.length < 60) return [];
  const win = candles.slice(-o.lookback);
  const n = win.length, L = o.swingL;
  const atrArr = atrSMA(win, 14);
  let atrRef = 0;
  for (let i = atrArr.length - 1; i >= 0; i--) { if (atrArr[i]) { atrRef = atrArr[i]; break; } }
  if (!(atrRef > 0)) atrRef = win[n - 1].close * 0.003;
  const levels = [];
  for (let i = L; i < n - L; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - L; j <= i + L; j++) {
      if (win[j].high > win[i].high) isHigh = false;
      if (win[j].low < win[i].low) isLow = false;
    }
    if (isHigh) levels.push({ price: win[i].high, idx: i, type: 'high' });
    else if (isLow) levels.push({ price: win[i].low, idx: i, type: 'low' });
  }
  if (levels.length < 4) return [];
  levels.sort((a, b) => a.price - b.price);
  const tol = 0.5 * atrRef;
  const clusters = [];
  let cur = [levels[0]];
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].price - levels[i - 1].price <= tol) cur.push(levels[i]);
    else { clusters.push(cur); cur = [levels[i]]; }
  }
  clusters.push(cur);
  const zones = [];
  for (const cl of clusters) {
    if (cl.length < o.minTouches) continue;
    let top = -Infinity, bottom = Infinity, lastIdx = 0;
    cl.forEach(lv => { top = Math.max(top, lv.price); bottom = Math.min(bottom, lv.price); lastIdx = Math.max(lastIdx, lv.idx); });
    let mid = (top + bottom) / 2;
    const minW = 0.3 * atrRef;
    if (top - bottom < minW) { top = mid + minW / 2; bottom = mid - minW / 2; }
    zones.push({
      top, bottom, mid: (top + bottom) / 2, touches: cl.length,
      lastIdx, lastTime: win[lastIdx].time,
      strength: cl.length * 10 + (lastIdx / n) * 5,
    });
  }
  zones.sort((a, b) => b.strength - a.strength);
  return zones.slice(0, o.maxZones).sort((a, b) => a.mid - b.mid);
}
function srConfluence(zones, price, dir, atr, rangePx) {
  // Distância do RANGE do candle de clímax {lo,hi} (ou de um preço pontual, na
  // vigília) até a banda: sobreposição de intervalos = distância zero.
  const lo = rangePx == null ? price : (typeof rangePx === 'object' ? rangePx.lo : rangePx);
  const hi = rangePx == null ? price : (typeof rangePx === 'object' ? rangePx.hi : rangePx);
  const ref = hi;
  const none = { grade: 'NENHUMA', zone: null, distAtr: Infinity, distPct: Infinity, side: null, role: null };
  if (!zones || !zones.length || !(price > 0)) return none;
  const atrSafe = atr > 0 ? atr : price * 0.003;
  const pref = side => dir === 'SHORT' ? (side === 'dentro' ? 0 : side === 'acima' ? 1 : 2)
                                  : dir === 'LONG' ? (side === 'dentro' ? 0 : side === 'abaixo' ? 1 : 2) : 0;
  let best = null;
  for (const z of zones) {
    const dist = hi < z.bottom ? z.bottom - hi : lo > z.top ? lo - z.top : 0;
    const side = dist === 0 ? 'dentro' : (z.bottom > hi ? 'acima' : 'abaixo'); // posição da ZONA vs preço
    const cand = { zone: z, dist, side, pref: pref(side) };
    if (!best || cand.dist < best.dist - 1e-9 ||
        (Math.abs(cand.dist - best.dist) <= 1e-9 && (cand.pref < best.pref || (cand.pref === best.pref && z.touches > best.zone.touches)))) best = cand;
  }
  if (!best) return none;
  const distAtr = best.dist / atrSafe;
  return {
    grade: distAtr <= 0.5 ? 'PLENA' : distAtr <= 1.5 ? 'FORTE' : distAtr <= 3 ? 'FRACA' : 'NENHUMA',
    zone: best.zone, distAtr, distPct: best.dist / price * 100, side: best.side,
    role: dir === 'SHORT' ? 'Resistência' : dir === 'LONG' ? 'Suporte' : (best.zone.mid >= price ? 'Resistência' : 'Suporte'),
  };
}
function srTargetZone(zones, price, dir) {
  // Zona-alvo do lado oposto: SHORT vende rumo ao suporte abaixo; LONG compra rumo à resistência acima.
  if (!zones || !zones.length) return null;
  if (dir === 'SHORT') {
    const below = zones.filter(z => z.mid < price).sort((a, b) => b.mid - a.mid);
    return below[0] || null;
  }
  const above = zones.filter(z => z.mid > price).sort((a, b) => a.mid - b.mid);
  return above[0] || null;
}
// --------------------------------------------------------------------------
// CONTEXTO DO TOPO/FUNDO + CONFIRMAÇÃO — o gatilho do Extremômetro sozinho
// dispara CEDO (primeiro extremo da pernada). Aqui o extremo vira apenas
// CANDIDATO: a operação arma na CONFIRMAÇÃO (fechamento de rejeição), com o
// contexto do movimento medido (divergência RSI/MACD, varredura da zona,
// esforço de clímax, tamanho da pernada).
// --------------------------------------------------------------------------
function topContextAt(candles, ind, i, dir, zones) {
  const items = [];
  const c = candles[i];
  if (!c || !ind) return { score: 0, items, divRsi: false, divMacd: false, swept: false };
  const short = dir === 'SHORT';
  const win0 = Math.max(0, i - 36);
  let pIdx = -1, pPx = short ? -Infinity : Infinity;
  for (let j = win0; j < i; j++) {
    const px = short ? candles[j].high : candles[j].low;
    if (short ? px > pPx : px < pPx) { pPx = px; pIdx = j; }
  }
  const rsiNow = ind.rsi[i], rsiPrev = pIdx >= 0 ? ind.rsi[pIdx] : null;
  const divRsi = pIdx >= 0 && rsiNow != null && rsiPrev != null &&
    (short ? (c.high > pPx && rsiNow < rsiPrev - 2) : (c.low < pPx && rsiNow > rsiPrev + 2));
  items.push({ label: divRsi ? 'Divergência de RSI no extremo (preço novo, RSI menor)' : 'Sem divergência de RSI', ok: divRsi, pts: divRsi ? 30 : 0, max: 30 });
  const macdOk = !!(ind.macd && ind.macd.hist);
  const hNow = macdOk ? ind.macd.hist[i] : null;
  const hPrev = macdOk && pIdx >= 0 ? ind.macd.hist[pIdx] : null;
  const hPrev1 = macdOk && i > 0 ? ind.macd.hist[i - 1] : null;
  const divMacd = hNow != null && hPrev != null && (short ? hNow < hPrev : hNow > hPrev);
  const macdTurning = hNow != null && hPrev1 != null && (short ? hNow < hPrev1 : hNow > hPrev1);
  let macdPts = 0;
  if (divMacd) macdPts = 20; else if (macdTurning) macdPts = 10;
  items.push({ label: divMacd ? 'Divergência de MACD no extremo' : macdTurning ? 'MACD virando contra o movimento' : 'MACD ainda a favor do movimento', ok: macdPts >= 10, pts: macdPts, max: 20 });
  let swept = false;
  if (zones) for (const z of zones) {
    if (short ? (c.high > z.top && c.close <= z.top) : (c.low < z.bottom && c.close >= z.bottom)) { swept = true; break; }
  }
  items.push({ label: swept ? 'Varreu a zona e fechou de volta (fakeout)' : 'Não varreu/fechou de volta na zona', ok: swept, pts: swept ? 25 : 0, max: 25 });
  const atr = ind.atr ? ind.atr[i] : 0;
  const range = c.high - c.low;
  const climax = atr > 0 && range >= 1.3 * atr && range > 0 &&
    (short ? (c.high - c.close) / range <= 0.3 : (c.close - c.low) / range <= 0.3);
  items.push({ label: climax ? 'Candle de esforço/clímax na extrema' : 'Sem candle de clímax na extrema', ok: climax, pts: climax ? 15 : 0, max: 15 });
  let lo = Infinity, hi = -Infinity;
  for (let j = win0; j < i; j++) { if (candles[j].low < lo) lo = candles[j].low; if (candles[j].high > hi) hi = candles[j].high; }
  const legPct = lo > 0 && isFinite(hi) ? (hi / lo - 1) * 100 : 0;
  const legPts = legPct >= 4 ? 10 : legPct >= 3 ? 6 : legPct >= 2 ? 3 : 0;
  items.push({ label: `Pernada impulsiva de ${legPct.toFixed(1)}% (36h)`, ok: legPts >= 6, pts: legPts, max: 10 });
  const score = Math.min(100, items.reduce((a, it) => a + it.pts, 0));
  return { score, items, divRsi, divMacd: macdPts >= 20, swept };
}
function confirmTop(cand, k, dir) {
  // cand = candle candidato (extremo); k = candle seguinte avaliado.
  // Forte: fechou além do meio do clímax ou fakeout (nova extrema + fechou de volta).
  // Fraca: corpo de reação fechando além do fechamento do candidato.
  if (!cand || !k) return { confirmed: false };
  const mid = (cand.open + cand.close) / 2;
  if (dir === 'SHORT') {
    if (!(k.close < cand.close)) return { confirmed: false };
    const sweepFail = k.high > cand.high;
    if (k.close < mid || sweepFail) return { confirmed: true, strength: 'Forte', reason: sweepFail ? 'nova máxima com fechamento de rejeição (fakeout)' : 'fechou abaixo do meio do candle de clímax' };
    if (k.close < k.open) return { confirmed: true, strength: 'Fraca', reason: 'corpo de rejeição abaixo do fechamento do clímax' };
    return { confirmed: false };
  }
  if (!(k.close > cand.close)) return { confirmed: false };
  const sweepFail = k.low < cand.low;
  if (k.close > mid || sweepFail) return { confirmed: true, strength: 'Forte', reason: sweepFail ? 'nova mínima com fechamento de rejeição (fakeout)' : 'fechou acima do meio do candle de clímax' };
  if (k.close > k.open) return { confirmed: true, strength: 'Fraca', reason: 'corpo de rejeição acima do fechamento do clímax' };
  return { confirmed: false };
}
function detectExtremeEvents(candles) {
  if (!candles || candles.length < 40) return [];
  const ind = extremeIndicators(candles);
  const out = [];
  for (let i = 36; i < candles.length; i++) {
    const e = extremeAt(candles, ind, i);
    if (!e) continue;
    if (e.triggerOB) out.push({ index: i, time: e.time, dir: 'SHORT', score: e.scoreOB, rsi: e.rsi, close: e.close });
    else if (e.triggerOS) out.push({ index: i, time: e.time, dir: 'LONG', score: e.scoreOS, rsi: e.rsi, close: e.close });
  }
  return out;
}

// --------------------------------------------------------------------------
// BTC TRADE INTELLIGENCE (BTI) — camada de inteligência operacional.
// Reaproveita os indicadores acima (Extremômetro, S/R, contexto, confirmação)
// com uma camada NOVA de interpretação: regime de mercado 1h, score de
// confluência contextual (não é só somar indicadores), plano estrutural
// entrada/stop/alvo e ciclo de vida do sinal. Decisões só em candle FECHADO.
// --------------------------------------------------------------------------

// Série de tendência (-1/0/1) por barra: preço vs EMA20 + inclinação da EMA20.
function btiTrendSeries(candles) {
  if (!candles || !candles.length) return [];
  const e = ema(candles.map(c => c.close), 20);
  return candles.map((c, i) => {
    if (e[i] == null || i < 8 || e[i - 8] == null) return 0;
    const slope = (e[i] / e[i - 8] - 1) * 100;
    if (c.close > e[i] && slope > 0.05) return 1;
    if (c.close < e[i] && slope < -0.05) return -1;
    return 0;
  });
}

// Agrega candles 1h em buckets maiores (4h/1d) p/ tendência histórica multi-TF.
function btiAggregateCandles(candles, bucketMs) {
  const out = [];
  let cur = null;
  for (const c of candles) {
    const b = Math.floor(c.time / bucketMs) * bucketMs;
    if (!cur || cur.time !== b) { cur = { time: b, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 }; out.push(cur); }
    else { cur.high = Math.max(cur.high, c.high); cur.low = Math.min(cur.low, c.low); cur.close = c.close; cur.volume += (c.volume || 0); }
  }
  return out;
}

// Regime de mercado no candle idx (fechado): tendência + volatilidade + exaustão bruta.
function btiRegime(candles, ind, idx) {
  const c = candles && candles[idx];
  if (!c) return null;
  const e20 = ind && ind.ema20 ? ind.ema20[idx] : null;
  const atr = ind && ind.atr ? ind.atr[idx] : null;
  let atrMed = null;
  if (ind && ind.atr) {
    const w = ind.atr.slice(Math.max(0, idx - 49), idx + 1).filter(v => v != null);
    if (w.length >= 10) atrMed = w.reduce((a, b) => a + b, 0) / w.length;
  }
  const volRatio = (atr && atrMed) ? atr / atrMed : 1;
  const volRegime = volRatio >= 1.25 ? 'EXPANSION' : volRatio <= 0.8 ? 'COMPRESSION' : 'NORMAL';
  const slope = (e20 != null && idx >= 8 && ind.ema20[idx - 8] != null) ? (e20 / ind.ema20[idx - 8] - 1) * 100 : 0;
  const ret36 = idx >= 36 && candles[idx - 36].close > 0 ? (c.close / candles[idx - 36].close - 1) * 100 : 0;
  let trendDir = 0;
  if (e20 != null && c.close > e20 && slope > 0.05 && ret36 > 0.8) trendDir = 1;
  else if (e20 != null && c.close < e20 && slope < -0.05 && ret36 < -0.8) trendDir = -1;
  const regime = trendDir > 0 ? 'UPTREND' : trendDir < 0 ? 'DOWNTREND' : 'RANGE';
  const stretchPct = e20 ? (c.close / e20 - 1) * 100 : 0;
  return {
    regime, trendDir, volRegime, volRatio: +volRatio.toFixed(2),
    atr: atr != null ? atr : null, atrPct: atr ? +(atr / c.close * 100).toFixed(3) : null,
    stretchPct: +stretchPct.toFixed(2), ret36: +ret36.toFixed(2), ema20: e20,
  };
}

// Score de confluência CONTEXTUAL (0–100). Não é probabilidade de lucro:
// é uma medida de alinhamento de evidências, calibrável pelo backtest.
// p: {dir, regime, trendD1, trendH4, trendH1 (-1/0/1), confGrade (0..3),
//     ctxScore, extScore, macdTurn, volMult, stretchPct, rr}
function btiScoreSetup(p) {
  const pros = [], cons = [], blockers = [];
  let score = 0;
  const dirSign = p.dir === 'LONG' ? 1 : -1;
  const align = t => (t == null || t === 0) ? 0 : (Math.sign(t) === dirSign ? 1 : -1);
  // Zona S/R (a região importa mais no RANGE)
  const srPts = p.confGrade >= 3 ? 25 : p.confGrade === 2 ? 18 : p.confGrade === 1 ? 6 : 0;
  score += srPts;
  if (p.confGrade >= 2) pros.push(`Confluência S/R ${p.confGrade >= 3 ? 'PLENA' : 'FORTE'}${p.zoneRole ? ' · ' + p.zoneRole : ''}`);
  else if (p.confGrade === 1) cons.push('Zona S/R apenas FRACA');
  else blockers.push('Sem zona S/R — exige PLENA/FORTE');
  // Contexto da pernada (divergências, sweep, clímax) e Extremômetro
  score += Math.round((p.ctxScore || 0) * 0.25);
  if ((p.ctxScore || 0) >= 60) pros.push(`Contexto da pernada ${Math.round(p.ctxScore)}/100`);
  else if ((p.ctxScore || 0) < 30) cons.push(`Contexto fraco (${Math.round(p.ctxScore || 0)}/100)`);
  score += Math.round((p.extScore || 0) * 0.15);
  if ((p.extScore || 0) >= 70) pros.push(`Extremômetro ${Math.round(p.extScore)}/100`);
  // Força estrutural da zona (motor v2) e captura de liquidez
  if (p.zoneStrength != null) {
    if (p.zoneStrength >= 65) { score += 6; pros.push(`Zona forte (relevância ${Math.round(p.zoneStrength)})${p.zoneOriginTf && p.zoneOriginTf !== '1h' ? ' · origem ' + p.zoneOriginTf : ''}`); }
    else if (p.zoneStrength >= 48) score += 3;
  }
  if (p.liqSweep) { score += 6; pros.push('Captura de liquidez (sweep) na zona antes da rejeição'); }
  // Hierarquia multi-TF: 1D manda mais, 4H estrutura, 1H confirma (pesos caem no RANGE)
  const rangeMode = p.regime === 'RANGE';
  const wD = rangeMode ? 5 : 10, w4 = rangeMode ? 5 : 10, w1 = rangeMode ? 3 : 5;
  const aD = align(p.trendD1), a4 = align(p.trendH4), a1 = align(p.trendH1);
  score += aD * wD + a4 * w4 + a1 * w1;
  if (aD > 0) pros.push('Tendência diária alinhada'); else if (aD < 0) cons.push('Tendência diária contra');
  if (a4 > 0) pros.push('Estrutura 4H alinhada'); else if (a4 < 0) cons.push('Estrutura 4H contra');
  if (a1 > 0) pros.push('1H alinhado'); else if (a1 < 0) cons.push('1H contra (operação de reversão)');
  if (aD < 0 && !(p.confGrade >= 3 && (p.ctxScore || 0) >= 60)) blockers.push('Contra a tendência diária sem PLENA + contexto ≥60 para compensar');
  if (a1 < 0 && (p.ctxScore || 0) < 50) blockers.push('Reversão contra o 1H com contexto <50');
  // Momentum e volume no momento da confirmação
  if (p.macdTurn) { score += 8; pros.push('MACD virando a favor'); }
  else { score -= 4; cons.push('Momentum (MACD) ainda contra'); }
  const vm = p.volMult || 0;
  if (vm >= 2) { score += 8; pros.push(`Volume de clímax ${vm.toFixed(1)}× a média`); }
  else if (vm >= 1.5) { score += 6; pros.push(`Volume ${vm.toFixed(1)}× acima da média`); }
  else if (vm > 0 && vm < 1) { score -= 3; cons.push('Volume abaixo da média'); }
  // Exaustão (alongamento vs EMA20 alimenta a reversão; sem exaustão, reversão é fraca)
  const st = Math.abs(p.stretchPct || 0);
  if (st >= 1.2) { score += 6; pros.push(`Alongamento vs EMA20 ${st.toFixed(1)}% (exaustão)`); }
  else if (st < 0.4) score -= 2;
  // Qualidade do plano
  if (p.rr == null || p.rr < 1.5) blockers.push(`R:R insuficiente (${p.rr == null ? '—' : p.rr.toFixed(2)})`);
  else if (p.rr >= 2) { score += 5; pros.push(`R:R ${p.rr.toFixed(2)}`); }
  else { score += 3; pros.push(`R:R ${p.rr.toFixed(2)} (mínimo aceitável)`); }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= 85 ? 'ALTA_CONFLUENCIA' : score >= 75 ? 'INTERESSANTE' : score >= 60 ? 'EM_DESENVOLVIMENTO' : score >= 40 ? 'FRACA' : 'NENHUMA';
  return { score, band, pros, cons, blockers, tfAlign: { d1: aD, h4: a4, h1: a1 } };
}

// Plano estrutural: entrada no fechamento de confirmação; stop além da zona
// (+0,5×ATR) com distância mínima de 0,75×ATR; alvo na zona oposta se der
// R:R ≥1,5, senão R múltiplo fixo (parâmetro, avaliado no backtest).
function btiPlan(o) {
  const entry = o.entry, dir = o.dir, sign = dir === 'LONG' ? 1 : -1;
  const atr = o.atr && o.atr > 0 ? o.atr : entry * 0.01;
  let stop;
  if (o.zone) {
    const structStop = dir === 'LONG' ? o.zone.bottom - 0.5 * atr : o.zone.top + 0.5 * atr;
    stop = dir === 'LONG' ? Math.min(structStop, entry - 0.75 * atr) : Math.max(structStop, entry + 0.75 * atr);
  } else stop = entry - sign * 0.75 * atr;
  const risk = Math.abs(entry - stop);
  let target = null, targetSrc = 'R';
  if (o.tzMid != null && (sign > 0 ? o.tzMid > entry : o.tzMid < entry) && Math.abs(o.tzMid - entry) / risk >= 1.5) {
    target = o.tzMid; targetSrc = 'ZONA_OPOSTA';
  }
  if (target == null) target = entry + sign * (o.rr || 2) * risk;
  const rr = risk > 0 ? Math.abs(target - entry) / risk : 0;
  return {
    entry, stop, target, rr: +rr.toFixed(3), targetSrc,
    riskPct: +(risk / entry * 100).toFixed(3), rewardPct: +(Math.abs(target - entry) / entry * 100).toFixed(3),
  };
}

// Ciclo de vida do sinal sobre as velas seguintes (todas já fechadas na chamada):
// AGUARDANDO (não tocou a entrada) -> ATIVO (tocou) -> LUCRO/PREJUIZO;
// CANCELADO se invalidar antes da entrada ou vencer a validade. Conservador:
// invalidação antes do toque na mesma vela cancela; SL antes do TP na mesma vela.
function btiSetupOutcome(candles, setup) {
  const long = setup.dir === 'LONG';
  const modeReq = setup.execMode || 'A';
  let mode = modeReq;
  if (mode === 'D') mode = setup.volRegime === 'EXPANSION' ? 'Bm' : 'B'; // adaptativo: volatilidade expandindo pede momentum; senão, estrutural
  const gateBars = setup.gateBars || 36;
  const provStop = setup.stop; // stop provisório (pré-gatilho) só p/ invalidação da hipótese
  const confirmClose = setup.entry;
  const indCache = { v: null };
  const getInd = () => indCache.v || (indCache.v = extremeIndicators(candles));
  const macdTurnAt = j => {
    const h = getInd().macd.hist;
    const a = h[j], b = j > 0 ? h[j - 1] : a;
    if (a == null || b == null) return false;
    return long ? a > b : a < b;
  };
  const breakNow = k => long
    ? (setup.confirmHigh != null && k.close > setup.confirmHigh)
    : (setup.confirmLow != null && k.close < setup.confirmLow);
  const finalizePlan = (newEntry, j) => {
    const atr = setup.atr || (getInd().atr[j] || setup.entry * 0.01);
    const zone = setup.zoneTop != null ? { top: setup.zoneTop, bottom: setup.zoneBottom } : null;
    const tzMid = setup.targetSrc === 'ZONA_OPOSTA' ? setup.srTargetMid : null;
    const plan = btiPlan({ entry: newEntry, dir: setup.dir, zone, tzMid, atr, rr: setup.rrTarget || 2 });
    return plan;
  };
  let filled = false, fillIdx = null, triggerIdx = null, triggerKind = null;
  let entry = setup.entry, stop = setup.stop, target = setup.target, rrFinal = setup.rr;
  let maePrePct = 0;
  const trackPre = k => {
    const adv = long ? (confirmClose - k.low) / confirmClose * 100 : (k.high - confirmClose) / confirmClose * 100;
    if (adv > maePrePct) maePrePct = adv;
  };
  const base = { mode, modeReq, triggerKind, maePrePct: +maePrePct.toFixed(3) };
  if (mode === 'A') {
    filled = true; fillIdx = setup.confirmIdx; triggerIdx = setup.confirmIdx; triggerKind = 'IMEDIATO'; base.triggerKind = 'IMEDIATO';
  } else {
    const trigLevel = long ? setup.confirmHigh : setup.confirmLow;
    let breakIdx = null;
    for (let j = setup.confirmIdx + 1; j < candles.length; j++) {
      const k = candles[j];
      trackPre(k);
      if (long ? k.low <= provStop : k.high >= provStop) {
        return Object.assign({}, base, { status: 'CANCELADO', exitPrice: provStop, exitTime: k.time, exitIdx: j, filled: false, fillIdx: null, triggerIdx: null, entry, stop, target, rr: rrFinal, maeR: null, mfeR: null, reason: 'invalidação pré-gatilho' });
      }
      if (j - setup.confirmIdx > gateBars) {
        return Object.assign({}, base, { status: 'CANCELADO', exitPrice: null, exitTime: k.time, exitIdx: j, filled: false, fillIdx: null, triggerIdx: null, entry, stop, target, rr: rrFinal, maeR: null, mfeR: null, reason: 'sem gatilho (validade de execução)' });
      }
      if (mode === 'C') {
        if (breakIdx == null) {
          if (breakNow(k)) breakIdx = j;
          continue;
        }
        if (j - breakIdx > 24) {
          return Object.assign({}, base, { status: 'CANCELADO', exitPrice: null, exitTime: k.time, exitIdx: j, filled: false, fillIdx: null, triggerIdx: null, entry, stop, target, rr: rrFinal, maeR: null, mfeR: null, reason: 'sem reteste' });
        }
        const touch = long ? k.low <= trigLevel : k.high >= trigLevel;
        if (touch) {
          const plan = finalizePlan(trigLevel, j);
          entry = plan.entry; stop = plan.stop; target = plan.target; rrFinal = plan.rr;
          triggerIdx = j; triggerKind = 'RETESTE'; filled = true; fillIdx = j;
        }
        if (filled) break;
        continue;
      }
      let trig = false;
      if (mode === 'B') trig = breakNow(k);
      else if (mode === 'Bm') {
        const e20 = getInd().ema20[j];
        const cross = e20 != null && (long ? k.close > e20 : k.close < e20);
        trig = cross && macdTurnAt(j);
      }
      if (trig) {
        const plan = finalizePlan(k.close, j);
        entry = plan.entry; stop = plan.stop; target = plan.target; rrFinal = plan.rr;
        triggerIdx = j; triggerKind = mode === 'B' ? 'ESTRUTURAL' : 'MOMENTUM_EMA'; filled = true; fillIdx = j;
        break;
      }
    }
    if (!filled) {
      return { status: 'EM_FORMACAO', exitPrice: null, exitTime: null, exitIdx: candles.length - 1, filled: false, fillIdx: null, triggerIdx: null, triggerKind: null, mode, modeReq, entry, stop, target, rr: rrFinal, maeR: null, mfeR: null, maePrePct: +maePrePct.toFixed(3) };
    }
    base.triggerKind = triggerKind; base.maePrePct = +maePrePct.toFixed(3);
  }
  // fase executada: MAE/MFE em R a partir do fill, SL antes do TP na mesma vela
  const riskF = Math.abs(entry - stop) || 1;
  let maeR = 0, mfeR = 0;
  const track = k => {
    if (long) {
      maeR = Math.max(maeR, (entry - k.low) / riskF);
      mfeR = Math.max(mfeR, (k.high - entry) / riskF);
    } else {
      maeR = Math.max(maeR, (k.high - entry) / riskF);
      mfeR = Math.max(mfeR, (entry - k.low) / riskF);
    }
  };
  const startScan = mode === 'C' ? fillIdx : fillIdx + 1; // B/Bm entram no fechamento do gatilho (range da vela é pré-entrada); C toca intrabar
  for (let j = startScan; j < candles.length; j++) {
    const k = candles[j];
    track(k);
    const slHit = long ? k.low <= stop : k.high >= stop;
    const tpHit = long ? k.high >= target : k.low <= target;
    if (slHit) return Object.assign({}, base, { status: 'PREJUIZO', exitPrice: stop, exitTime: k.time, exitIdx: j, filled: true, fillIdx, triggerIdx, entry, stop, target, rr: rrFinal, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) });
    if (tpHit) return Object.assign({}, base, { status: 'LUCRO', exitPrice: target, exitTime: k.time, exitIdx: j, filled: true, fillIdx, triggerIdx, entry, stop, target, rr: rrFinal, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) });
  }
  return Object.assign({}, base, { status: 'ATIVO', exitPrice: null, exitTime: null, exitIdx: candles.length - 1, filled: true, fillIdx, triggerIdx, entry, stop, target, rr: rrFinal, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) });
}

// Retorno líquido em R (R = distância entrada->stop), descontando custo de
// execução round-trip + slippage como % do preço de entrada (padrão 0,14%).
function btiTradeR(setup, exitPrice, feePct) {
  const risk = Math.abs(setup.entry - setup.stop);
  if (!risk || exitPrice == null) return null;
  const sgn = setup.dir === 'LONG' ? 1 : -1;
  const grossR = sgn * (exitPrice - setup.entry) / risk;
  const costR = ((feePct == null ? 0.14 : feePct) / 100 * setup.entry) / risk;
  return +(grossR - costR).toFixed(4);
}

// Varre candles 1h (fechados) procurando setups validados: dois estágios
// (Extremômetro+S/R -> confirmação de rejeição) + score contextual ≥ minScore
// e sem bloqueios. opts: {trendsFn(idx)->{d1,h4,h1}, minScore, validityBars, rr, withOutcome}
function btiFindSetups(candles, opts) {
  const o = Object.assign({ minScore: 75, validityBars: 48, rr: 2, withOutcome: true, trendsFn: null, execMode: 'D', gateBars: 36, srMode: 'D', zoneCooldownBars: 48, candles15m: null }, opts || {});
  const HH = 3600000;
  const ind = extremeIndicators(candles);
  const hist = ind.macd ? ind.macd.hist : [];
  const volSma = candles.map((c, i) => i >= 20 ? candles.slice(i - 20, i).reduce((a, k) => a + (k.volume || 0), 0) / 20 : null);
  const ret24 = i => (i >= 24 && candles[i - 24].close > 0) ? (candles[i].close / candles[i - 24].close - 1) * 100 : null;
  const legacySR = o.srMode === 'A';
  const zonesFor = idx => {
    const win = candles.slice(Math.max(0, idx - 399), idx + 1);
    if (legacySR) return detectSRZones(candles.slice(Math.max(0, idx - 299), idx + 1));
    if (o.srMode === 'B') return srBuildZones(win, { L: 5, tf: '1h' });
    return srMtfZones(win, { candles15m: o.candles15m || null });
  };
  // Anti-repetição: zona operada fica bloqueada até o preço sair da banda por
  // >=1,5xATR (nova disputa) OU vencer o cooldown — fim dos SHORTs repetidos
  // no mesmo ponto do gráfico enquanto o preço orbita a mesma resistência.
  const zoneBlocks = new Map();
  const zoneKey = (dir, zone, atr) => dir + '|' + Math.round(zone.mid / Math.max(1, 0.5 * (atr || zone.width || 1)));
  const isZoneBlocked = (dir, zone, atrI) => {
    let hit = false;
    zoneBlocks.forEach(b => {
      if (hit || b.dir !== dir) return;
      const overlap = Math.min(b.top, zone.top) - Math.max(b.bottom, zone.bottom);
      const refW = Math.min(b.top - b.bottom, zone.top - zone.bottom);
      if (overlap > 0.5 * refW) hit = true;
      // clusters vizinhos (~2,5xATR) são a mesma região disputada: a banda
      // estreita de cada ataque não se sobrepõe, mas o ponto do gráfico é o mesmo
      else if (atrI > 0 && Math.abs(b.mid - zone.mid) <= 2.5 * atrI) hit = true;
      else if (Math.abs(b.mid - zone.mid) <= 1.0 * Math.max(b.top - b.bottom, zone.top - zone.bottom)) hit = true;
    });
    return hit;
  };
  const releaseBlocks = idx => {
    const c = candles[idx], atrI = ind.atr[idx] || 0;
    zoneBlocks.forEach((b, k) => {
      // Lado "externo" da zona operada: resistência vendida (SHORT) libera só
      // quando o preço FECHA acima da banda por >=1,5xATR (rompeu p/ cima —
      // nova disputa); suporte comprado (LONG), o espelho. O lucro rumo ao
      // alvo NÃO libera: repetir o mesmo sinal no mesmo ponto é o defeito.
      if (b.dir === 'SHORT' && c.close > b.top + 1.5 * atrI) b.left = true;
      if (b.dir === 'LONG' && c.close < b.bottom - 1.5 * atrI) b.left = true;
      if (idx > b.untilIdx && b.left) zoneBlocks.delete(k);
      else if (idx > b.untilIdx + 240) zoneBlocks.delete(k); // teto de segurança
    });
  };
  const stageAt = (idx, dir, score) => {
    const cnd = candles[idx];
    const zones = zonesFor(idx);
    const atrI = ind.atr[idx] || 0;
    const conf = legacySR
      ? srConfluence(zones, cnd.close, dir, atrI, { lo: cnd.low, hi: cnd.high })
      : srConfluence2(zones, { lo: cnd.low, hi: cnd.high }, dir, atrI);
    if (conf.grade !== 'PLENA' && conf.grade !== 'FORTE') return null;
    const ctx = topContextAt(candles, ind, idx, dir, zones);
    const zc = conf.zone;
    // Liquidez (modo D): captura de liquidez recente na zona reforça; sem sweep
    // nem rejeição e zona apenas FORTE-baixa, a hipótese não arma.
    let liqSweep = null;
    if (!legacySR && zc && zc.sweeps) {
      liqSweep = zc.sweeps.filter(sv => Math.abs(sv.idx - idx) <= 12 &&
        Math.abs(sv.zoneMid - zc.mid) <= Math.max(0.75 * atrI, zc.width)).slice(-1)[0] || null;
    }
    if (o.srMode === 'D' && !legacySR && !liqSweep && !ctx.swept && zc && zc.strength < 65) return null;
    let blocked = !legacySR && zc ? isZoneBlocked(dir, zc, atrI) : false;
    if (!blocked && !legacySR && zc) {
      // Repetição pelo PREÇO: novo candidato a <1,25xATR da entrada anterior
      // na mesma direção, dentro do cooldown = mesmo ponto do gráfico.
      zoneBlocks.forEach(b => {
        if (!blocked && b.dir === dir && b.entry != null && Math.abs(cnd.close - b.entry) <= 1.25 * (atrI || 1)) blocked = true;
      });
    }
    return { dir, idx, score, contextScore: ctx.score, conf, atr: atrI, zones, liqSweep, sweaptCtx: ctx.swept, blocked };
  };
  const gradeNum = g => g === 'PLENA' ? 3 : g === 'FORTE' ? 2 : g === 'FRACA' ? 1 : 0;
  const out = [];
  let i = 80, cand = null;
  while (i < candles.length) {
    const c = candles[i];
    const ex = extremeAt(candles, ind, i);
    let trig = null;
    if (ex && ex.triggerOB) trig = { dir: 'SHORT', score: ex.scoreOB };
    else if (ex && ex.triggerOS) trig = { dir: 'LONG', score: ex.scoreOS };
    if (cand) {
      const cc0 = candles[cand.idx];
      const retraced = cand.dir === 'SHORT' ? (cc0.high - c.close) / cc0.high * 100 : (c.close - cc0.low) / cc0.low * 100;
      if (i - cand.idx > 12 || retraced > 3.5) cand = null;
    }
    releaseBlocks(i);
    if (cand && trig && trig.dir === cand.dir) {
      const cc0 = candles[cand.idx];
      if (trig.dir === 'SHORT' ? c.high > cc0.high : c.low < cc0.low) {
        const rearms = (cand.rearms || 0) + 1;
        if (rearms > 2) { cand = null; i++; continue; } // preço moendo a mesma extrema: não rearma infinito
        const nc = stageAt(i, trig.dir, trig.score);
        if (nc) { nc.rearms = rearms; cand = nc; }
        i++; continue;
      }
    }
    if (cand && trig && trig.dir !== cand.dir) cand = null;
    if (!cand && trig) {
      cand = stageAt(i, trig.dir, trig.score);
      if (cand && cand.blocked && o.rejectedOut) {
        o.rejectedOut.push({
          dir: cand.dir, time: c.time, confirmIdx: i, entry: c.close, stop: c.close, target: c.close,
          rr: 0, riskPct: 0, rewardPct: 0, targetSrc: 'ANTI_REPETICAO', score: 0, band: 'NENHUMA',
          blockers: ['Zona já operada recentemente — repetir o mesmo sinal no mesmo ponto é proibido (anti-repetição)'],
          pros: [], cons: [], tfAlign: { d1: 0, h4: 0, h1: 0 }, regime: 'RANGE', volRegime: 'NORMAL',
          srGrade: cand.conf.grade, ctxScore: cand.contextScore, extScore: cand.score,
          confirmStrength: '—', status: 'REJEITADO', reason: 'anti-repetição: mesma zona já operada',
        });
        cand = null;
      }
      i++; continue;
    }
    if (!cand) { i++; continue; }
    if (cand.blocked) {
      if (o.rejectedOut && !cand._rejLogged) {
        cand._rejLogged = true;
        o.rejectedOut.push({
          dir: cand.dir, time: c.time, confirmIdx: i, entry: c.close, stop: c.close, target: c.close,
          rr: 0, riskPct: 0, rewardPct: 0, targetSrc: 'ANTI_REPETICAO', score: 0, band: 'NENHUMA',
          blockers: ['Zona já operada recentemente — repetir o mesmo sinal no mesmo ponto é proibido (anti-repetição)'],
          pros: [], cons: [], tfAlign: { d1: 0, h4: 0, h1: 0 }, regime: cand.regime || 'RANGE', volRegime: 'NORMAL',
          srGrade: cand.conf.grade, ctxScore: cand.contextScore, extScore: cand.score,
          confirmStrength: '—', status: 'REJEITADO', reason: 'anti-repetição: mesma zona já operada',
        });
      }
      cand = null; i++; continue;
    }
    const cc = candles[cand.idx];
    const conf = confirmTop(cc, c, cand.dir);
    if (!conf.confirmed || (conf.strength !== 'Forte' && cand.contextScore < 50)) { i++; continue; }
    const r24 = ret24(i);
    if (r24 != null && Math.abs(r24) > 12) { i++; continue; } // mercado anormal: não opera (cascata)
    // plano (alvo recalculado da base real, como no ciclo ao vivo)
    const zonesNow = legacySR ? detectSRZones(candles.slice(Math.max(0, i - 299), i + 1)) : (cand.zones && cand.zones.length ? cand.zones : zonesFor(i));
    const tzArm = legacySR ? srTargetZone(zonesNow, c.close, cand.dir) : srTargetZone2(zonesNow, c.close, cand.dir);
    const plan = btiPlan({ entry: c.close, dir: cand.dir, zone: cand.conf.zone, tzMid: tzArm ? tzArm.mid : null, atr: cand.atr || ind.atr[i] || 0, rr: o.rr });
    const reg = btiRegime(candles, ind, i);
    const tr = o.trendsFn ? o.trendsFn(i) : { d1: 0, h4: 0, h1: 0 };
    const hNow = hist[i] != null ? hist[i] : 0, hPrev = i > 0 && hist[i - 1] != null ? hist[i - 1] : 0;
    const macdTurn = cand.dir === 'LONG' ? (hNow > hPrev) : (hNow < hPrev);
    const volMult = volSma[i] && volSma[i] > 0 ? (c.volume || 0) / volSma[i] : 0;
    const sc = btiScoreSetup({
      dir: cand.dir, regime: reg ? reg.regime : 'RANGE',
      trendD1: tr.d1, trendH4: tr.h4, trendH1: tr.h1 != null ? tr.h1 : (reg ? reg.trendDir : 0),
      confGrade: gradeNum(cand.conf.grade), zoneRole: cand.conf.zone ? cand.conf.role : null,
      ctxScore: cand.contextScore, extScore: cand.score,
      macdTurn, volMult, stretchPct: reg ? reg.stretchPct : 0, rr: plan.rr,
      zoneStrength: cand.conf.zone ? cand.conf.zone.strength : null,
      zoneOriginTf: cand.conf.zone ? cand.conf.zone.originTf : null,
      liqSweep: !!cand.liqSweep,
    });
    if (sc.score < o.minScore || sc.blockers.length) {
      if (o.rejectedOut && !cand._rejLogged) {
        cand._rejLogged = true;
        o.rejectedOut.push({
          dir: cand.dir, time: c.time, confirmIdx: i, entry: plan.entry, stop: plan.stop, target: plan.target,
          rr: plan.rr, riskPct: plan.riskPct, rewardPct: plan.rewardPct, targetSrc: plan.targetSrc,
          score: sc.score, band: sc.band, blockers: sc.blockers, pros: sc.pros, cons: sc.cons, tfAlign: sc.tfAlign,
          regime: reg ? reg.regime : 'RANGE', volRegime: reg ? reg.volRegime : 'NORMAL',
          srGrade: cand.conf.grade, ctxScore: cand.contextScore, extScore: cand.score,
          confirmStrength: conf.strength, status: 'REJEITADO',
          reason: sc.blockers.length ? sc.blockers[0] : `score ${sc.score} abaixo do mínimo ${o.minScore}`,
        });
      }
      i++; continue;
    } // candidata segue viva até expirar (rejeição registrada 1× por candidata)
    const setup = {
      dir: cand.dir, confirmIdx: i, time: c.time,
      entry: plan.entry, stop: plan.stop, target: plan.target, rr: plan.rr,
      confirmHigh: cc.high, confirmLow: cc.low, confirmClose: c.close,
      zoneTop: cand.conf.zone ? cand.conf.zone.top : null, zoneBottom: cand.conf.zone ? cand.conf.zone.bottom : null,
      srTargetMid: tzArm ? tzArm.mid : null, atr: cand.atr || ind.atr[i] || null, rrTarget: o.rr,
      execMode: o.execMode, gateBars: o.gateBars,
      riskPct: plan.riskPct, rewardPct: plan.rewardPct, targetSrc: plan.targetSrc,
      score: sc.score, band: sc.band, pros: sc.pros, cons: sc.cons, blockers: sc.blockers, tfAlign: sc.tfAlign,
      regime: reg ? reg.regime : 'RANGE', volRegime: reg ? reg.volRegime : 'NORMAL',
      srGrade: cand.conf.grade, ctxScore: cand.contextScore, extScore: cand.score,
      srMode: o.srMode,
      zoneMid: cand.conf.zone ? cand.conf.zone.mid : null,
      zoneStrength: cand.conf.zone ? (cand.conf.zone.strength != null ? cand.conf.zone.strength : null) : null,
      zoneOriginTf: cand.conf.zone ? cand.conf.zone.originTf : null,
      zoneReactions: cand.conf.zone ? (cand.conf.zone.reactions != null ? cand.conf.zone.reactions : null) : null,
      zoneFlipped: cand.conf.zone ? !!cand.conf.zone.flipped : false,
      zoneBroken: cand.conf.zone ? !!cand.conf.zone.broken : false,
      liqSweep: cand.liqSweep ? { idx: cand.liqSweep.idx, side: cand.liqSweep.side } : (cand.sweaptCtx ? { idx: cand.idx, side: cand.dir === 'SHORT' ? 'BSL' : 'SSL' } : null),
      confirmStrength: conf.strength,
      validUntilTime: c.time + o.validityBars * HH,
    };
    if (o.withOutcome) {
      const oc = btiSetupOutcome(candles, setup);
      Object.assign(setup, oc);
      setup.r = oc.filled && oc.exitPrice != null ? btiTradeR(setup, oc.exitPrice, o.feePct) : null;
      out.push(setup);
      if (!legacySR && cand.conf.zone) {
        const exitI = oc.exitIdx != null ? oc.exitIdx : i;
        zoneBlocks.set(zoneKey(setup.dir, cand.conf.zone, cand.atr), {
          dir: setup.dir, top: cand.conf.zone.top, bottom: cand.conf.zone.bottom, mid: cand.conf.zone.mid,
          entry: setup.entry,
          untilIdx: exitI + (o.zoneCooldownBars != null ? o.zoneCooldownBars : 48),
        });
      }
      cand = null;
      i = (oc.exitIdx != null ? oc.exitIdx + 1 : i + 1);
    } else {
      out.push(setup);
      if (!legacySR && cand.conf.zone) {
        zoneBlocks.set(zoneKey(setup.dir, cand.conf.zone, cand.atr), {
          dir: setup.dir, top: cand.conf.zone.top, bottom: cand.conf.zone.bottom, mid: cand.conf.zone.mid,
          entry: setup.entry,
          untilIdx: i + (o.zoneCooldownBars != null ? o.zoneCooldownBars : 48),
        });
      }
      cand = null;
      i++;
    }
  }
  return out;
}

// Métricas sobre trades fechados (vetor com campo r em múltiplos de R).
function btiMetrics(trades) {
  const list = (trades || []).filter(t => t && t.r != null);
  const n = list.length;
  if (!n) return { n: 0, winrate: null, profitFactor: null, expectancyR: null, avgWinR: null, avgLossR: null, maxDdR: 0, maeRMean: null, maeRMedian: null, mfeRMean: null, sharpe: null, sortino: null, netR: 0 };
  const wins = list.filter(t => t.r > 0), losses = list.filter(t => t.r <= 0);
  const grossW = wins.reduce((a, t) => a + t.r, 0);
  const grossL = Math.abs(losses.reduce((a, t) => a + t.r, 0));
  const netR = +list.reduce((a, t) => a + t.r, 0).toFixed(3);
  const mean = netR / n;
  const sd = Math.sqrt(list.reduce((a, t) => a + (t.r - mean) * (t.r - mean), 0) / n);
  const downside = Math.sqrt(list.reduce((a, t) => a + (t.r < 0 ? t.r * t.r : 0), 0) / n);
  let eq = 0, peak = 0, maxDd = 0;
  list.forEach(t => { eq += t.r; peak = Math.max(peak, eq); maxDd = Math.min(maxDd, eq - peak); });
  const r3 = v => v == null ? null : +v.toFixed(3);
  const maeList = list.filter(t => t.maeR != null).map(t => t.maeR).sort((x, y) => x - y);
  const mfeList = list.filter(t => t.mfeR != null).map(t => t.mfeR);
  const maeRMean = maeList.length ? maeList.reduce((x, y) => x + y, 0) / maeList.length : null;
  const maeRMedian = maeList.length ? maeList[Math.floor(maeList.length / 2)] : null;
  const mfeRMean = mfeList.length ? mfeList.reduce((x, y) => x + y, 0) / mfeList.length : null;
  return {
    n, winrate: +(wins.length / n * 100).toFixed(1),
    profitFactor: grossL > 0 ? r3(grossW / grossL) : (grossW > 0 ? 999 : 0),
    expectancyR: r3(mean), avgWinR: wins.length ? r3(grossW / wins.length) : null,
    avgLossR: losses.length ? r3(-grossL / losses.length) : null,
    maxDdR: r3(maxDd), maeRMean: r3(maeRMean), maeRMedian: r3(maeRMedian), mfeRMean: r3(mfeRMean), netR,
    sharpe: sd > 0 ? r3(mean / sd) : null, sortino: downside > 0 ? r3(mean / downside) : null,
  };
}

// Backtest BTI sobre candles 1h reais: setups validados -> desfecho -> métricas,
// recortes LONG/SHORT e regime, calibração por faixa de score, metades do
// período (validação fora da primeira metade) e baseline buy&hold do período.
function btiBacktest(candles, opts) {
  const setups = btiFindSetups(candles, opts || {});
  const closed = setups.filter(s2 => s2.filled && (s2.status === 'LUCRO' || s2.status === 'PREJUIZO'));
  const byDir = {}, byRegime = {}, calib = {};
  ['LONG', 'SHORT'].forEach(d => { byDir[d] = btiMetrics(closed.filter(t => t.dir === d)); });
  [...new Set(closed.map(t => t.regime))].forEach(r => { byRegime[r] = btiMetrics(closed.filter(t => t.regime === r)); });
  [...new Set(closed.map(t => t.band))].forEach(b => {
    const g = closed.filter(t => t.band === b);
    calib[b] = { n: g.length, winrate: g.length ? +(g.filter(t => t.r > 0).length / g.length * 100).toFixed(1) : null };
  });
  const half = Math.floor(closed.length / 2);
  const buyHoldPct = candles.length > 81 && candles[80].close > 0
    ? +((candles[candles.length - 1].close / candles[80].close - 1) * 100).toFixed(2) : null;
  return {
    setups: setups.length, trades: closed.length,
    metrics: btiMetrics(closed), byDir, byRegime, calibration: calib,
    firstHalf: btiMetrics(closed.slice(0, half)), secondHalf: btiMetrics(closed.slice(half)),
    buyHoldPct,
    detail: closed.slice(-60).map(t => ({
      time: new Date(t.time).toISOString(), dir: t.dir, score: t.score, band: t.band, regime: t.regime,
      entry: +t.entry.toFixed(2), stop: +t.stop.toFixed(2), target: +t.target.toFixed(2), rr: t.rr,
      outcome: t.status, r: t.r, exitTime: t.exitTime ? new Date(t.exitTime).toISOString() : null,
    })),
  };
}


// Comparação de timing: A imediato (legado), B estrutural, C reteste, D adaptativo.
// Mesmos setups validados; muda só o gatilho de execução e o plano recai no gatilho.
function btiCompareTiming(candles, opts) {
  const out = {};
  ['A', 'B', 'C', 'D'].forEach(m => {
    const bt = btiBacktest(candles, Object.assign({}, opts || {}, { execMode: m }));
    out[m] = { setups: bt.setups, trades: bt.trades, metrics: bt.metrics, calibration: bt.calibration };
  });
  return out;
}

// ---------------------------------------------------------------------------
// MOTOR DE SUPORTE/RESISTÊNCIA v2 — reconstrução completa (v24).
// Princípio: o BTC não respeita linhas do app; o motor identifica REGIÕES onde
// o mercado historicamente disputou preço. Pivôs só "existem" após L barras
// (confirmados, sem repaint); zonas nascem de agrupamento de pivôs relevantes
// com largura ∝ volatilidade; força vem de REAÇÕES distintas (episódios de
// disputa com deslocamento), volume das reações, recência e proeminência —
// nunca da contagem bruta de toques. Tudo causal: srBuildZones(candles[0..t])
// só usa informação disponível em t.
// ---------------------------------------------------------------------------
function srAtrRef(atrArr) {
  const w = (atrArr || []).slice(-60).filter(v => v != null && v > 0).sort((x, y) => x - y);
  return w.length ? w[Math.floor(w.length / 2)] : 0;
}
function srPivots(candles, L, atrArr) {
  const n = candles.length, out = [];
  const atrAt = i => (atrArr && atrArr[i]) || 0;
  for (let i = L; i < n - L; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - L; j <= i + L; j++) {
      if (candles[j].high > candles[i].high) isHigh = false;
      if (candles[j].low < candles[i].low) isLow = false;
    }
    if (!isHigh && !isLow) continue;
    const type = isHigh ? 'high' : 'low';
    const px = type === 'high' ? candles[i].high : candles[i].low;
    // Proeminência clássica: distância ao extremo oposto dos dois lados.
    let baseL = type === 'high' ? Infinity : -Infinity, baseR = type === 'high' ? Infinity : -Infinity;
    for (let j = Math.max(0, i - L * 4); j < i; j++) baseL = type === 'high' ? Math.min(baseL, candles[j].low) : Math.max(baseL, candles[j].high);
    for (let j = i + 1; j <= Math.min(n - 1, i + L * 4); j++) baseR = type === 'high' ? Math.min(baseR, candles[j].low) : Math.max(baseR, candles[j].high);
    const base = type === 'high' ? Math.max(baseL, baseR) : Math.min(baseL, baseR);
    const prom = isFinite(base) ? Math.abs(px - base) : 0;
    // Deslocamento pós-pivô: até onde o preço foi na direção contrária depois dele.
    let disp = 0;
    for (let j = i + 1; j < n; j++) {
      if (type === 'high') { disp = Math.max(disp, px - candles[j].low); if (candles[j].high >= px) break; }
      else { disp = Math.max(disp, candles[j].high - px); if (candles[j].low <= px) break; }
    }
    out.push({ idx: i, time: candles[i].time, price: px, type, prom, dispAfter: disp, atr: atrAt(i), availIdx: i + L });
  }
  return out;
}
function srEpisodes(candles, z, atrArr) {
  const eps = [];
  let ep = null;
  const atrAt = i => (atrArr && atrArr[i]) || z.width || 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const touches = c.low <= z.top && c.high >= z.bottom;
    if (!ep) {
      if (touches) {
        const prev = i > 0 ? candles[i - 1].close : null;
        ep = { start: i, end: i, hi: c.high, lo: c.low, volSum: c.volume || 0, volN: 1,
               fromBelow: prev != null && prev < z.bottom, fromAbove: prev != null && prev > z.top };
      }
      continue;
    }
    ep.end = i; ep.hi = Math.max(ep.hi, c.high); ep.lo = Math.min(ep.lo, c.low);
    ep.volSum += c.volume || 0; ep.volN++;
    const closedAbove = c.close > z.top, closedBelow = c.close < z.bottom;
    if (!(closedAbove || closedBelow)) continue;
    const outDir = closedAbove ? 1 : -1;
    const atrE = atrAt(i) || 1;
    let exc = 0, excIdx = i;
    for (let j = i; j <= Math.min(candles.length - 1, i + 12); j++) {
      const e = outDir > 0 ? candles[j].high - z.top : z.bottom - candles[j].low;
      if (e > exc) { exc = e; excIdx = j; }
    }
    ep.outDir = outDir; ep.outIdx = i; ep.excIdx = excIdx; ep.dispAtr = exc / atrE;
    const penTop = (ep.hi - z.top) / atrE, penBot = (z.bottom - ep.lo) / atrE;
    ep.penTop = penTop; ep.penBot = penBot;
    ep.swept = (ep.fromBelow && penTop > 0.2) || (ep.fromAbove && penBot > 0.2);
    ep.rejectedClose = ep.swept; // varreu além da banda e o episódio encerrou de volta
    if (ep.fromBelow && outDir < 0) ep.kind = ep.dispAtr >= 0.75 ? 'REACTION' : 'WEAK';
    else if (ep.fromAbove && outDir > 0) ep.kind = ep.dispAtr >= 0.75 ? 'REACTION' : 'WEAK';
    else if (ep.fromBelow && outDir > 0) ep.kind = ep.dispAtr >= 1.0 ? 'BREAK' : 'WEAK';
    else if (ep.fromAbove && outDir < 0) ep.kind = ep.dispAtr >= 1.0 ? 'BREAK' : 'WEAK';
    else ep.kind = ep.dispAtr >= 0.75 ? (ep.rejectedClose ? 'REACTION' : 'BREAK') : 'WEAK';
    eps.push(ep); ep = null;
  }
  if (ep) { ep.outDir = 0; ep.outIdx = ep.end; ep.dispAtr = 0; ep.kind = 'OPEN'; ep.swept = false; ep.rejectedClose = false; eps.push(ep); }
  return eps;
}
function srVolumeProfile(candles, opts) {
  const o = Object.assign({ bars: 300, bins: 120, valuePct: 0.7 }, opts || {});
  const win = (candles || []).slice(-o.bars);
  if (win.length < 30) return null;
  let lo = Infinity, hi = -Infinity;
  win.forEach(c => { lo = Math.min(lo, c.low); hi = Math.max(hi, c.high); });
  if (!(hi > lo)) return null;
  const step = (hi - lo) / o.bins, vol = new Array(o.bins).fill(0);
  win.forEach(c => {
    const a = Math.max(0, Math.floor((c.low - lo) / step)), b = Math.min(o.bins - 1, Math.floor((c.high - lo) / step));
    const cnt = Math.max(1, b - a + 1), share = (c.volume || 0) / cnt;
    for (let k = a; k <= b; k++) vol[k] += share;
  });
  let poc = 0; for (let k = 1; k < o.bins; k++) if (vol[k] > vol[poc]) poc = k;
  const total = vol.reduce((x, y) => x + y, 0);
  let up = poc, dn = poc, acc = vol[poc];
  while (acc < o.valuePct * total && (up < o.bins - 1 || dn > 0)) {
    const vu = up < o.bins - 1 ? vol[up + 1] : -1, vd = dn > 0 ? vol[dn - 1] : -1;
    if (vu >= vd) { up++; acc += vol[up]; } else { dn--; acc += vol[dn]; }
  }
  const mean = total / o.bins;
  const nodes = [];
  for (let k = 0; k < o.bins; k++) nodes.push({ lo: lo + k * step, hi: lo + (k + 1) * step, vol: vol[k], ratio: mean > 0 ? vol[k] / mean : 0 });
  return {
    poc: lo + (poc + 0.5) * step, vah: lo + (up + 1) * step, val: lo + dn * step,
    nodes,
    hvns: nodes.filter(x => x.ratio >= 1.5), lvns: nodes.filter(x => x.ratio <= 0.5),
    bars: win.length,
  };
}
function srBuildZones(candles, opts) {
  const o = Object.assign({ L: 5, tf: '1h', minPromAtr: 0.8, minDispAtr: 1.0, tolAtr: 0.4, extAtr: 0.18, minWidthAtr: 0.3 }, opts || {});
  if (!candles || candles.length < Math.max(40, o.L * 8)) return [];
  const n = candles.length;
  const atrArr = atrSMA(candles, 14);
  const atrRef = srAtrRef(atrArr) || candles[n - 1].close * 0.003;
  const pivots = srPivots(candles, o.L, atrArr).filter(p => {
    const a = p.atr || atrRef;
    const promOk = p.prom >= o.minPromAtr * a;
    const dispOk = p.dispAfter >= o.minDispAtr * a || p.prom >= 1.6 * a;
    return promOk && dispOk;
  });
  if (!pivots.length) return [];
  const sorted = pivots.slice().sort((x, y) => x.price - y.price);
  const tol = o.tolAtr * atrRef;
  const clusters = [];
  let cur = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].price - sorted[i - 1].price <= tol) cur.push(sorted[i]);
    else { clusters.push(cur); cur = [sorted[i]]; }
  }
  clusters.push(cur);
  const zones = [];
  for (const cl of clusters) {
    const promMax = Math.max.apply(null, cl.map(p => p.prom));
    const singleBig = cl.length === 1 && promMax >= 2 * atrRef;
    if (cl.length < 2 && !singleBig) continue;
    let top = -Infinity, bottom = Infinity;
    cl.forEach(p => { top = Math.max(top, p.price); bottom = Math.min(bottom, p.price); });
    const ext = o.extAtr * atrRef;
    top += ext; bottom -= ext;
    const minW = o.minWidthAtr * atrRef, mid0 = (top + bottom) / 2;
    if (top - bottom < minW) { top = mid0 + minW / 2; bottom = mid0 - minW / 2; }
    const zone = { top, bottom, mid: (top + bottom) / 2, width: top - bottom, tf: o.tf, originTf: o.tf, tfs: [o.tf] };
    const eps = srEpisodes(candles, zone, atrArr);
    const reactions = eps.filter(e => e.kind === 'REACTION');
    const breaks = eps.filter(e => e.kind === 'BREAK');
    const lastClosed = eps.filter(e => e.kind !== 'OPEN').slice(-1)[0] || null;
    zone.broken = !!(lastClosed && lastClosed.kind === 'BREAK');
    // Inversão de polaridade: rompimento seguido de reação do outro lado segurando.
    zone.flipped = false;
    if (breaks.length) {
      const bIdx = eps.indexOf(breaks[breaks.length - 1]);
      if (eps.slice(bIdx + 1).some(e => e.kind === 'REACTION')) zone.flipped = true;
    }
    if (zone.flipped) zone.broken = false;
    const avgDisp = reactions.length ? reactions.reduce((s, e) => s + e.dispAtr, 0) / reactions.length : 0;
    let volRatio = 1;
    if (reactions.length) {
      const ratios = reactions.map(e => {
        let s = 0, cN = 0;
        for (let j = Math.max(0, e.outIdx - 50); j <= e.outIdx; j++) { s += candles[j].volume || 0; cN++; }
        const med = cN ? s / cN : 0;
        return med > 0 ? (e.volSum / Math.max(1, e.volN)) / med : 1;
      });
      volRatio = ratios.reduce((x, y) => x + y, 0) / ratios.length;
    }
    const lastR = reactions.length ? reactions[reactions.length - 1] : null;
    const barsSince = lastR ? n - 1 - lastR.outIdx : 9999;
    const rejFrac = reactions.length ? reactions.filter(e => e.rejectedClose).length / reactions.length : 0;
    let strength = 30 * (1 - Math.exp(-reactions.length / 2));
    strength += 20 * Math.min(1, avgDisp / 2);
    strength += 15 * Math.max(0, Math.min(1, (volRatio - 0.7) / 1.3));
    strength += barsSince <= 24 ? 15 : barsSince <= 72 ? 11 : barsSince <= 168 ? 7 : barsSince <= 336 ? 4 : 2;
    strength += 10 * Math.min(1, promMax / (3 * atrRef));
    strength += 10 * rejFrac;
    if (zone.broken) strength -= 25;
    if (zone.flipped) strength += 8;
    // Volume Profile: aceitação (sobrepõe HVN/POC) reforça; travessia rápida (LVN) enfraquece.
    if (o.profile) {
      const prof = o.profile;
      const overlap = x => x.hi >= zone.bottom && x.lo <= zone.top;
      if (Math.abs(prof.poc - zone.mid) <= zone.width || prof.hvns.some(overlap)) strength += 6;
      else if (prof.lvns.some(overlap) && !prof.hvns.some(overlap)) strength -= 6;
    }
    strength = Math.max(0, Math.min(100, Math.round(strength)));
    zone.strength = strength;
    zone.grade = strength >= 68 ? 'PLENA' : strength >= 48 ? 'FORTE' : strength >= 28 ? 'FRACA' : 'NEUTRA';
    zone.pivots = cl.map(p => ({ idx: p.idx, time: p.time, price: p.price, type: p.type, promAtr: +(p.prom / (p.atr || atrRef)).toFixed(2) }));
    zone.touches = cl.length;
    zone.reactions = reactions.length;
    zone.reactionList = reactions.map(e => ({ idx: e.outIdx, time: candles[e.outIdx].time, dispAtr: +e.dispAtr.toFixed(2), swept: !!e.swept, outDir: e.outDir }));
    zone.avgDispAtr = +avgDisp.toFixed(2);
    zone.volRatio = +volRatio.toFixed(2);
    zone.lastReactionIdx = lastR ? lastR.outIdx : null;
    zone.lastReactionTime = lastR ? candles[lastR.outIdx].time : null;
    zone.barsSinceReaction = barsSince >= 9999 ? null : barsSince;
    zone.promMaxAtr = +(promMax / atrRef).toFixed(2);
    zone.episodes = eps.length;
    zone.sweeps = eps.filter(e => e.swept && e.outDir !== 0).map(e => ({
      idx: e.outIdx, time: candles[e.outIdx].time, side: e.outDir > 0 ? 'SSL' : 'BSL', zoneMid: zone.mid,
    }));
    const lastClose = candles[n - 1].close;
    zone.state = lastClose > zone.top ? 'ACIMA' : lastClose < zone.bottom ? 'ABAIXO' : 'DENTRO';
    zone.roleNow = zone.state === 'DENTRO' ? 'DENTRO'
      : (zone.state === 'ACIMA' ? 'Resistência' : 'Suporte');
    if (zone.flipped) zone.roleNow = zone.state === 'ACIMA' ? 'Suporte' : zone.state === 'ABAIXO' ? 'Resistência' : 'DENTRO';
    zones.push(zone);
  }
  // Refinamento 15m (opcional): estreita a banda onde os pivôs menores concentram.
  if (o.candles15m && o.candles15m.length >= 100) {
    const p15 = srPivots(o.candles15m, 3, atrSMA(o.candles15m, 14));
    zones.forEach(z => {
      const inside = p15.filter(p => p.price >= z.bottom && p.price <= z.top);
      if (inside.length >= 3) {
        const px = inside.map(p => p.price).sort((x, y) => x - y);
        const lo2 = px[Math.floor(px.length * 0.25)], hi2 = px[Math.floor(px.length * 0.75)];
        if (hi2 > lo2) { z.bottom = Math.max(z.bottom, lo2); z.top = Math.min(z.top, hi2); z.mid = (z.top + z.bottom) / 2; z.width = z.top - z.bottom; z.refined15m = true; }
      }
    });
  }
  return zones.filter(z => z.strength >= 20).sort((a, b) => a.mid - b.mid);
}
function srMtfZones(candles1h, opts) {
  const o = opts || {};
  const profile = o.profile === undefined ? srVolumeProfile(candles1h, { bars: o.profileBars || 300 }) : o.profile;
  const base = srBuildZones(candles1h, { L: 5, tf: '1h', profile, candles15m: o.candles15m || null });
  const mergeFrom = (cs, L, tf, bonus) => {
    if (!cs || cs.length < 40) return;
    srBuildZones(cs, { L, tf }).forEach(hi => {
      if (hi.strength < 45) return;
      const w = Math.max(hi.width, 0.5 * (hi.width || 1));
      const hit = base.find(z => Math.abs(z.mid - hi.mid) <= Math.max(w, hi.width));
      if (hit) {
        if (!hit.tfs.includes(tf)) hit.tfs.push(tf);
        if (tf === '1d' || hit.originTf === '1h') hit.originTf = tf;
        hit.strength = Math.min(100, hit.strength + bonus);
        hit.grade = hit.strength >= 68 ? 'PLENA' : hit.strength >= 48 ? 'FORTE' : hit.strength >= 28 ? 'FRACA' : 'NEUTRA';
      } else {
        base.push(hi);
      }
    });
  };
  mergeFrom(btiAggregateCandles(candles1h, 4 * 3600000), 4, '4h', 5);
  mergeFrom(btiAggregateCandles(candles1h, 24 * 3600000), 3, '1d', 8);
  // dedupe final: mids muito próximos -> mantém a mais forte
  base.sort((a, b) => b.strength - a.strength);
  const kept = [];
  base.forEach(z => { if (!kept.some(k => Math.abs(k.mid - z.mid) < Math.max(k.width, z.width) * 0.5)) kept.push(z); });
  return kept.sort((a, b) => a.mid - b.mid);
}
function srConfluence2(zones, rangePx, dir, atr) {
  const none = { grade: 'NENHUMA', zone: null, distAtr: Infinity, distPct: Infinity, side: null, role: null, strength: 0 };
  if (!zones || !zones.length) return none;
  const price = rangePx && typeof rangePx === 'object' ? rangePx.hi : rangePx;
  const lo = rangePx && typeof rangePx === 'object' ? rangePx.lo : price;
  const hi = rangePx && typeof rangePx === 'object' ? rangePx.hi : price;
  const atrSafe = atr > 0 ? atr : price * 0.003;
  let best = null;
  zones.forEach(z => {
    const dist = hi < z.bottom ? z.bottom - hi : lo > z.top ? lo - z.top : 0;
    const side = dist === 0 ? 'dentro' : (z.bottom > hi ? 'acima' : 'abaixo');
    const cand = { zone: z, dist, side };
    if (!best || cand.dist < best.dist - 1e-9 ||
        (Math.abs(cand.dist - best.dist) <= 1e-9 && z.strength > best.zone.strength)) best = cand;
  });
  if (!best) return none;
  const distAtr = best.dist / atrSafe, st = best.zone.strength;
  let grade = 'NENHUMA';
  if (distAtr <= 0.5 && st >= 68) grade = 'PLENA';
  else if (distAtr <= 1.5 && st >= 48) grade = 'FORTE';
  else if (distAtr <= 3 && st >= 28 && distAtr > 1.5) grade = 'FRACA';
  else if (distAtr <= 3 && st >= 28) grade = 'FORTE';
  const zc = best.zone;
  let role = dir === 'SHORT' ? 'Resistência' : dir === 'LONG' ? 'Suporte' : (zc.mid >= price ? 'Resistência' : 'Suporte');
  if (zc.flipped) role = role === 'Resistência' ? 'Suporte' : 'Resistência';
  return { grade, zone: zc, distAtr, distPct: best.dist / price * 100, side: best.side, role, strength: st };
}
function srTargetZone2(zones, price, dir) {
  if (!zones || !zones.length) return null;
  const cand = zones.filter(z => dir === 'SHORT' ? z.mid < price : z.mid > price);
  if (!cand.length) return null;
  cand.sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price));
  const near = cand[0], d0 = Math.abs(near.mid - price);
  const pool = cand.filter(z => Math.abs(z.mid - price) <= d0 * 1.3);
  pool.sort((a, b) => b.strength - a.strength);
  return pool[0];
}
function srEqualExtremes(candles, opts) {
  const o = Object.assign({ L: 5, tolAtr: 0.15 }, opts || {});
  if (!candles || candles.length < 40) return [];
  const atrArr = atrSMA(candles, 14);
  const atrRef = srAtrRef(atrArr) || candles[candles.length - 1].close * 0.003;
  const piv = srPivots(candles, o.L, atrArr);
  const tol = o.tolAtr * atrRef, out = [];
  ['high', 'low'].forEach(type => {
    const arr = piv.filter(p => p.type === type);
    for (let i = 0; i < arr.length; i++) {
      const grp = [arr[i]];
      for (let j = i + 1; j < arr.length && Math.abs(arr[j].price - arr[i].price) <= tol; j++) grp.push(arr[j]);
      if (grp.length >= 2 && grp[grp.length - 1].idx - grp[0].idx >= 8) {
        out.push({ kind: type === 'high' ? 'EQUAL_HIGHS' : 'EQUAL_LOWS', level: grp.reduce((s, p) => s + p.price, 0) / grp.length, idxs: grp.map(p => p.idx), times: grp.map(p => p.time) });
        i += grp.length - 1;
      }
    }
  });
  return out;
}
// Comparador de sistemas de S/R (Parte 5): A legado · B pivôs+cluster ·
// C +volume/MTF · D +liquidez. Mesmos candles e mesmo executor BTI (modo D
// de timing); muda só o motor de zonas. Inclui recorte fora da 1ª metade.
function srCompareSystems(candles, opts) {
  const out = {};
  ['A', 'B', 'C', 'D'].forEach(m => {
    const bt = btiBacktest(candles, Object.assign({}, opts || {}, { srMode: m, execMode: (opts && opts.execMode) || 'D' }));
    out[m] = {
      setups: bt.setups, trades: bt.trades, metrics: bt.metrics,
      secondHalf: bt.secondHalf, shorts: bt.byDir.SHORT, longs: bt.byDir.LONG,
    };
  });
  return out;
}


// ---------------------------------------------------------------------------
// WYCKOFF — motor do Método Wyckoff (v25): reconstrução completa do app.
// Lê o mercado pelo modelo do Composite Man: acumulação/distribuição em
// trading ranges (fases A–E), eventos PS/SC/AR/ST/Spring/Teste/SOS/LPS e
// espelhos PSY/BC/AR/ST/UT/UTAD/SOW/LPSY, com confirmação causal (só candles
// fechados; pivô de fase C confirmado por teste; entrada só na Fase C
// testada ou na Fase D — nunca na Fase A). Limiares calibrados pela
// literatura Wyckoff e por scanners públicos (spread do clímax >=1,8xATR,
// volume relativo >=2,5 em cripto, fechamento do clímax a >=30% da altura,
// penetração de Spring/UTAD <=1xATR, teste em <=6 barras). Alvo por projeção
// da causa (altura do range — aproximação da contagem P&F clássica).
// ---------------------------------------------------------------------------
const WYCK_CFG = {
  climaxSpreadAtr: 1.8, climaxVolRel: 2.5, climaxCloseOff: 0.3,
  priorLegAtr: 3.0, priorLegBars: 40,
  arWindow: 15, arRetrace: 0.35,
  stNearEdgeAtr: 0.5, stVolVsClimax: 0.65, stDeepBreakAtr: 0.3,
  phaseAMaxBars: 30, phaseBMaxBars: 160, phaseCIdleBars: 30,
  breakMaxAtr: 1.0, springCloseBars: 3, testWindowBars: 6, testUndercutAtr: 0.25,
  sosVolRel: 1.3, sosSpreadAtr: 1.0, lpsVolVsSos: 0.8, lpsHoldFrac: 0.3,
  rangeMaxBars: 240, phaseEVisibleBars: 20,
};
function wyckVolAvg(candles, i, n) {
  let s = 0, cN = 0;
  for (let j = Math.max(0, i - (n || 20)); j < i; j++) { s += candles[j].volume || 0; cN++; }
  return cN ? s / cN : 0;
}
function wyckClimaxAt(candles, ind, i, dir) {
  // dir 'ACC' = selling climax; 'DIST' = buying climax. Só dados até i.
  const c = candles[i]; if (!c) return null;
  const atr = ind.atr[i] || 0; if (!(atr > 0)) return null;
  const spread = c.high - c.low;
  if (spread < WYCK_CFG.climaxSpreadAtr * atr) return null;
  const va = wyckVolAvg(candles, i, 20);
  const volRel = va > 0 ? (c.volume || 0) / va : 0;
  if (volRel < WYCK_CFG.climaxVolRel) return null;
  const closePos = spread > 0 ? (c.close - c.low) / spread : 0;
  if (dir === 'ACC' && closePos < WYCK_CFG.climaxCloseOff) return null;
  if (dir === 'DIST' && closePos > 1 - WYCK_CFG.climaxCloseOff) return null;
  const w0 = Math.max(0, i - WYCK_CFG.priorLegBars);
  let hi = -Infinity, lo = Infinity;
  for (let j = w0; j < i; j++) { hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low); }
  const atrMed = wyckAtrMed(ind.atr, i);
  if (dir === 'ACC') {
    if (!(hi - c.low >= WYCK_CFG.priorLegAtr * atrMed)) return null;
    if (c.low > lo + 0.25 * atr) return null;
  } else {
    if (!(c.high - lo >= WYCK_CFG.priorLegAtr * atrMed)) return null;
    if (c.high < hi - 0.25 * atr) return null;
  }
  return { idx: i, time: c.time, volRel: +volRel.toFixed(2), spreadAtr: +(spread / atr).toFixed(2), closePos: +closePos.toFixed(3) };
}
function wyckAtrMed(atrArr, i) {
  const w = (atrArr || []).slice(Math.max(0, i - 49), i + 1).filter(v => v != null && v > 0).sort((x, y) => x - y);
  return w.length ? w[Math.floor(w.length / 2)] : 0;
}
// Máquina de estados Wyckoff sobre candles fechados. opts: {entryMode:'C'|'D'|'CD', withOutcome, feePct, rr}
// Retorna {setups, state} — state = retrato do range ativo no último candle.
function wyckMachine(candles, opts) {
  const o = Object.assign({ entryMode: 'D', withOutcome: true, feePct: 0.14, rr: 2 }, opts || {});
  const n = candles.length;
  const setups = [];
  const springs = []; // ciclo de vida de TODOS os Springs/UTADs (Hunter + calibração)
  if (!candles || n < 90) return { setups, state: null, springs };
  const ind = extremeIndicators(candles);
  const volRelAt = i => { const va = wyckVolAvg(candles, i, 20); return va > 0 ? (candles[i].volume || 0) / va : 0; };
  let st = null; // estado do range ativo
  let lastRange = null; // ultimo range encerrado (contexto REACC/REDIST)
  const ctxOf = (side, climax) => {
    if (!lastRange) return 'BASE';
    const c0 = candles[climax.idx];
    if (side === 'ACC' && lastRange.side === 'ACC' && lastRange.top != null && c0.low > lastRange.top * 0.98) return 'REACC';
    if (side === 'DIST' && lastRange.side === 'DIST' && lastRange.bot != null && c0.high < lastRange.bot * 1.02) return 'REDIST';
    return 'BASE';
  };
  const newRange = (side, climax) => ({
    context: ctxOf(side, climax),
    side, id: side + ':' + climax.idx, climaxIdx: climax.idx, climaxTime: climax.time,
    climaxVolRel: climax.volRel, top: null, bot: null, arIdx: null, stIdx: null,
    phase: 'A', events: [{ type: side === 'ACC' ? 'SC' : 'BC', idx: climax.idx, time: climax.time, price: side === 'ACC' ? candles[climax.idx].low : candles[climax.idx].high, volRel: climax.volRel }],
    spring: null, sos: null, trigged: false, phaseEIdx: null, barsInPhase: 0, testCount: 0,
    volDry: 0,
  });
  const ev = (type, i, price) => st.events.push({ type, idx: i, time: candles[i].time, price: +price.toFixed(2), volRel: +volRelAt(i).toFixed(2) });
  // Encerra o range: spring ainda não testado vira registro INVALIDADO (ciclo completo)
  const killRange = i => {
    if (st && st.spring && !st.spring.tested && !st.spring.failed && st.spring.rec) {
      st.spring.rec.failedIdx = i; st.spring.rec.failReason = 'range encerrado sem teste';
    }
    if (st) lastRange = { side: st.side, top: st.top, bot: st.bot };
    st = null;
  };
  const emitSetup = (kind, i, entry, stopRaw, targetRaw) => {
    const dir = st.side === 'ACC' ? 'LONG' : 'SHORT';
    const sign = dir === 'LONG' ? 1 : -1;
    const atr = ind.atr[i] || entry * 0.01;
    let stop = stopRaw;
    const minRisk = 0.75 * atr;
    if (Math.abs(entry - stop) < minRisk) stop = entry - sign * minRisk;
    const height = Math.abs(st.top - st.bot);
    let target = targetRaw;
    if (target == null || Math.abs(target - entry) / Math.abs(entry - stop) < 1.5) {
      const measured = dir === 'LONG' ? st.top + height : st.bot - height;
      target = Math.abs(measured - entry) / Math.abs(entry - stop) >= 1.5 ? measured : entry + sign * (o.rr || 2) * Math.abs(entry - stop);
    }
    const setup = {
      dir, side: st.side, kind, rangeId: st.id, confirmIdx: i, time: candles[i].time,
      entry: +entry.toFixed(2), stop: +stop.toFixed(2), target: +target.toFixed(2),
      rr: +((Math.abs(target - entry) / Math.abs(entry - stop)) || 0).toFixed(3),
      top: st.top, bot: st.bot, height: +height.toFixed(2),
      phase: st.phase, mode: kind, status: 'ATIVO', filled: true, fillIdx: i, triggerKind: kind,
      events: st.events.map(e => e.type).join('>'),
    };
    if (o.withOutcome) {
      const oc = wyckOutcome(candles, setup);
      Object.assign(setup, oc);
      setup.r = oc.exitPrice != null ? btiTradeR(setup, oc.exitPrice, o.feePct) : null;
    }
    setups.push(setup);
    st.trigged = true;
    return setup;
  };
  for (let i = 40; i < n; i++) {
    const c = candles[i], atr = ind.atr[i] || 0;
    if (!st) {
      const sc = wyckClimaxAt(candles, ind, i, 'ACC');
      if (sc) { st = newRange('ACC', sc); continue; }
      const bc = wyckClimaxAt(candles, ind, i, 'DIST');
      if (bc) { st = newRange('DIST', bc); continue; }
      continue;
    }
    st.barsInPhase++;
    const acc = st.side === 'ACC';
    const heightNow = st.top != null && st.bot != null ? st.top - st.bot : null;
    // timeouts de fase
    if (st.phase === 'A' && st.arIdx != null && st.stIdx == null && i - st.arIdx > WYCK_CFG.phaseAMaxBars + WYCK_CFG.arWindow) { killRange(i); continue; }
    if (st.phase === 'B' && st.barsInPhase > WYCK_CFG.phaseBMaxBars) { killRange(i); continue; }
    if (st.phase === 'C' && !st.spring && st.barsInPhase > WYCK_CFG.phaseBMaxBars + WYCK_CFG.phaseCIdleBars) { killRange(i); continue; }
    if (i - st.climaxIdx > WYCK_CFG.rangeMaxBars + 60) { killRange(i); continue; }
    // AR: janela de 15 barras após o clímax define a borda oposta
    if (st.arIdx == null) {
      if (i - st.climaxIdx <= WYCK_CFG.arWindow) {
        if (acc) { st.bot = candles[st.climaxIdx].low; st.top = Math.max(st.top || -Infinity, c.high); }
        else { st.top = candles[st.climaxIdx].high; st.bot = Math.min(st.bot == null ? Infinity : st.bot, c.low); }
        if (i - st.climaxIdx === WYCK_CFG.arWindow || i === n - 1) {
          const leg = acc ? (Math.max.apply(null, candles.slice(Math.max(0, st.climaxIdx - 40), st.climaxIdx).map(k => k.high)) - st.bot)
                          : (st.top - Math.min.apply(null, candles.slice(Math.max(0, st.climaxIdx - 40), st.climaxIdx).map(k => k.low)));
          const retraced = acc ? st.top - st.bot : st.top - st.bot;
          if (leg > 0 && retraced >= WYCK_CFG.arRetrace * leg) {
            st.arIdx = i;
            ev('AR', i, acc ? st.top : st.bot);
          } else { killRange(i); continue; }
        }
        continue;
      } else { killRange(i); continue; }
    }
    const H = heightNow;
    // invalidação estrutural: fechamento além da borda do clímax por >1 ATR
    if (acc && c.close < st.bot - 1.0 * atr && !st.spring) { killRange(i); continue; }
    if (!acc && c.close > st.top + 1.0 * atr && !st.spring) { killRange(i); continue; }
    // ST (fim da Fase A)
    if (st.phase === 'A' && st.stIdx == null && st.arIdx != null) {
      const nearBot = acc ? (c.low <= st.bot + WYCK_CFG.stNearEdgeAtr * atr && c.close >= st.bot - 0.25 * atr)
                          : (c.high >= st.top - WYCK_CFG.stNearEdgeAtr * atr && c.close <= st.top + 0.25 * atr);
      const deepBreak = acc ? c.close < st.bot - WYCK_CFG.stDeepBreakAtr * atr : c.close > st.top + WYCK_CFG.stDeepBreakAtr * atr;
      if (nearBot && volRelAt(i) <= Math.max(1.5, WYCK_CFG.stVolVsClimax * st.climaxVolRel)) {
        st.stIdx = i; st.phase = 'B'; st.barsInPhase = 0;
        ev('ST', i, acc ? c.low : c.high);
        continue;
      }
      if (deepBreak && i - st.arIdx > 3) { killRange(i); continue; }
    }
    // SPRING (ACC) / UTAD (DIST) — Fase C: penetração <=1 ATR, fecha de volta em <=3 barras
    if ((st.phase === 'B' || st.phase === 'C') && !st.spring) {
      const pen = acc ? st.bot - c.low : c.high - st.top;
      if (pen > 0 && pen <= WYCK_CFG.breakMaxAtr * atr) {
        // procura o fechamento de volta dentro de até springCloseBars
        for (let j = i; j <= Math.min(n - 1, i + WYCK_CFG.springCloseBars); j++) {
          const cj = candles[j];
          const backIn = acc ? cj.close >= st.bot : cj.close <= st.top;
          if (backIn) {
            const vr = Math.max.apply(null, candles.slice(i, j + 1).map((k2, ix) => volRelAt(i + ix)));
            const type = vr < 1.0 ? 1 : vr <= 1.5 ? 2 : 3;
            const extreme0 = acc ? Math.min.apply(null, candles.slice(i, j + 1).map(k2 => k2.low)) : Math.max.apply(null, candles.slice(i, j + 1).map(k2 => k2.high));
            const rec = {
              id: st.id + ':' + i, rangeId: st.id, side: st.side, penetrationIdx: i, confirmIdx: j,
              time: candles[j].time, extreme: +extreme0.toFixed(2), volRel: +vr.toFixed(2), type,
              penAtr: +((pen / (ind.atr[i] || 1))).toFixed(3), closeBackBars: j - i,
              barsSinceClimax: i - st.climaxIdx, rangeTop: st.top, rangeBot: st.bot,
              testedIdx: null, failedIdx: null, failReason: null, strengthIdx: null,
              context: st.context || 'BASE', subtype: wyckSpringSubtype(pen / (ind.atr[i] || 1), vr),
            };
            springs.push(rec);
            st.spring = { idx: i, confirmIdx: j, extreme: extreme0, volRel: +vr.toFixed(2), type, tested: false, failed: false, rec };
            st.phase = 'C'; st.barsInPhase = 0;
            ev(acc ? 'SPRING' : (i - st.climaxIdx >= 30 ? 'UTAD' : 'UT'), i, acc ? st.spring.extreme : st.spring.extreme);
            // Tipo 1: entrada imediata no fechamento de volta (Fase C agressiva)
            if (type === 1 && (o.entryMode === 'C' || o.entryMode === 'CD') && !st.trigged && j === i) {
              emitSetup(acc ? 'SPRING_T1' : 'UTAD_T1', j, cj.close, acc ? st.spring.extreme - 0.25 * atr : st.spring.extreme + 0.25 * atr, null);
            }
            break;
          }
          const deeper = acc ? cj.low < st.bot - WYCK_CFG.breakMaxAtr * atr : cj.high > st.top + WYCK_CFG.breakMaxAtr * atr;
          if (deeper) break;
        }
      }
    }
    // TESTE do Spring/UTAD (<=6 barras, sem undercut) — gatilho de Fase C
    // Modalidade A (antecipada): entrada no fechamento do candle que retornou à faixa
    // (tipos 1-2). Classe de RISCO ALTO — a UI a marca como preliminar, nunca validada.
    if (st.spring && !st.spring.aDone && i >= st.spring.confirmIdx) {
      st.spring.aDone = true;
      if ((o.entryMode === 'A' || o.entryMode === 'ACD') && !st.trigged && st.spring.type <= 2) {
        emitSetup(acc ? 'SPRING_A' : 'UTAD_A', i, c.close, acc ? st.spring.extreme - 0.25 * atr : st.spring.extreme + 0.25 * atr, null);
      }
    }
    if (st.spring && !st.spring.tested && !st.spring.failed) {
      const since = i - st.spring.confirmIdx;
      const undercut = acc ? c.close < st.spring.extreme - WYCK_CFG.testUndercutAtr * atr : c.close > st.spring.extreme + WYCK_CFG.testUndercutAtr * atr;
      if (undercut && since >= 1) { if (st.spring.rec) { st.spring.rec.failedIdx = i; st.spring.rec.failReason = 'undercut'; } st.spring.failed = true; st.spring = null; if (st.phase === 'C') st.phase = 'B'; }
      else if (since >= 1 && since <= WYCK_CFG.testWindowBars) {
        const backToEdge = acc ? (c.low >= st.spring.extreme - 0.1 * atr && c.low <= st.bot + 0.75 * atr && c.close >= st.bot - 0.25 * atr)
                               : (c.high <= st.spring.extreme + 0.1 * atr && c.high >= st.top - 0.75 * atr && c.close <= st.top + 0.25 * atr);
        const volOk = volRelAt(i) < st.spring.volRel;
        if (backToEdge && volOk) {
          st.spring.tested = true;
          if (st.spring.rec) st.spring.rec.testedIdx = i;
          ev(acc ? 'TEST' : 'UTEST', i, acc ? c.low : c.high);
          if ((o.entryMode === 'C' || o.entryMode === 'CD') && !st.trigged) {
            emitSetup(acc ? 'SPRING_TEST' : 'UTAD_TEST', i, c.close, acc ? st.spring.extreme - 0.25 * atr : st.spring.extreme + 0.25 * atr, null);
          }
        } else if (since > WYCK_CFG.testWindowBars) { if (st.spring.rec) { st.spring.rec.failedIdx = i; st.spring.rec.failReason = 'sem teste na janela'; } st.spring = null; if (st.phase === 'C') st.phase = 'B'; }
      }
    }
    // SOS / SOW — Fase D
    if ((st.phase === 'C' || st.phase === 'B') && !st.sos) {
      const vr = volRelAt(i), spreadA = atr > 0 ? (c.high - c.low) / atr : 0;
      const sosNow = acc ? (c.close >= st.top && vr >= WYCK_CFG.sosVolRel && spreadA >= WYCK_CFG.sosSpreadAtr)
                         : (c.close <= st.bot && vr >= WYCK_CFG.sosVolRel && spreadA >= WYCK_CFG.sosSpreadAtr);
      if (sosNow) {
        if (st.spring && st.spring.rec && st.spring.rec.strengthIdx == null) st.spring.rec.strengthIdx = i;
        st.sos = { idx: i, volRel: vr };
        st.phase = 'D'; st.barsInPhase = 0;
        ev(acc ? 'SOS' : 'SOW', i, c.close);
      }
    }
    // LPS / LPSY — gatilho de Fase D (evento registrado sempre; emissão 1x por range).
    // Na Fase E o LPS é o reteste do creek após o JOC — continua sendo o gatilho D.
    if (st.sos && (st.phase === 'D' || st.phase === 'E')) {
      const vr = volRelAt(i);
      if (acc) {
        const holdZone = c.low >= st.top - WYCK_CFG.lpsHoldFrac * H && c.low > st.bot;
        const volOk = vr <= 1.2 && (c.volume || 0) <= WYCK_CFG.lpsVolVsSos * (candles[st.sos.idx].volume || 0);
        if (holdZone && volOk && c.close >= st.top - 0.1 * H && i > st.sos.idx && !st.lpsDone) {
          st.lpsDone = true;
          ev('LPS', i, c.low);
          if (!st.trigged && (o.entryMode === 'D' || o.entryMode === 'CD')) emitSetup('LPS', i, c.close, c.low - 0.25 * atr, null);
        }
      } else {
        if (st.lpsyHigh == null) st.lpsyHigh = -Infinity;
        st.lpsyHigh = Math.max(st.lpsyHigh, c.high);
        const spreadA = atr > 0 ? (c.high - c.low) / atr : 99;
        const weakRally = st.lpsyHigh <= st.top - 0.25 * H && spreadA <= 1.1 && vr <= 1.2;
        const rollOver = i > st.sos.idx && c.close <= st.bot + 0.5 * H && c.close < (candles[i - 1] ? candles[i - 1].close : c.close);
        if (weakRally && rollOver && st.lpsyHigh > st.bot && !st.lpsDone) {
          st.lpsDone = true;
          ev('LPSY', i, c.high);
          if (!st.trigged && (o.entryMode === 'D' || o.entryMode === 'CD')) emitSetup('LPSY', i, c.close, st.lpsyHigh + 0.25 * atr, null);
        }
      }
    }
    // Resolução da Fase E: após a janela visível, o range só morre quando o
    // rompimento NÃO se sustenta (fechamento de volta à faixa). Durante o
    // markup/markdown ele segue vivo (LPS em Fase E); no pullback morre e
    // libera o próximo clímax (REACC/REDIST).
    if (st.phase === 'E' && st.phaseEIdx != null && i - st.phaseEIdx > WYCK_CFG.phaseEVisibleBars) {
      const brokeNow = acc ? c.close > st.top + 0.5 * atr : c.close < st.bot - 0.5 * atr;
      if (!brokeNow) { killRange(i); continue; }
    }
    // Fase E: rompimento sustentado — nunca no próprio candle do SOS/SOW
    // (o SOS por definição fecha além da borda; o JOC é a sustentação depois dele)
    if ((st.phase === 'D' || st.phase === 'C') && (!st.sos || i > st.sos.idx)) {
      const broke = acc ? c.close > st.top + 0.5 * atr : c.close < st.bot - 0.5 * atr;
      if (broke) {
        if (st.phaseEIdx == null) { st.phaseEIdx = i; ev(acc ? 'JOC' : 'ICE', i, c.close); }
        st.phase = 'E';
      }
    }
  }
  // Ciclo de vida Hunter de um registro de spring (strings do brief §4)
  const springLife = rec => {
    if (!rec) return null;
    if (rec.failedIdx != null) return 'INVALIDADO';
    if (rec.strengthIdx != null) return 'CONFIRMADO · COM FORÇA';
    if (rec.testedIdx != null) return 'CONFIRMADO';
    return 'IDENTIFICADO · AGUARDA TESTE';
  };
  let fin = null;
  if (st) {
    const lastClose = candles[n - 1].close, lastAtr = ind.atr[n - 1] || 0;
    const accF = st.side === 'ACC';
    // Vigia (potencial): fase B/C com o fechamento a <=0,75xATR da borda, ainda sem spring
    let springWatch = null;
    if (!st.spring && (st.phase === 'B' || st.phase === 'C') && st.top != null && st.bot != null && lastAtr > 0) {
      const distAtr = accF ? (lastClose - st.bot) / lastAtr : (st.top - lastClose) / lastAtr;
      if (distAtr > -0.25 && distAtr <= 0.75) springWatch = { distAtr: +distAtr.toFixed(2), edge: accF ? 'SUPORTE' : 'RESISTÊNCIA', edgePrice: accF ? st.bot : st.top };
    }
    const activeRec = st.spring ? st.spring.rec : null;
    const lastRec = springs.length ? springs[springs.length - 1] : null;
    fin = {
      side: st.side, id: st.id, phase: st.phase, context: st.context || 'BASE', top: st.top, bot: st.bot,
      height: st.top != null && st.bot != null ? +(st.top - st.bot).toFixed(2) : null,
      climaxIdx: st.climaxIdx, climaxTime: st.climaxTime, bars: n - st.climaxIdx,
      events: st.events, springType: st.spring ? st.spring.type : null,
      springState: st.spring ? (st.spring.tested ? 'testado' : st.spring.failed ? 'falhou' : 'aguarda teste') : null,
      spring: st.spring ? { idx: st.spring.idx, confirmIdx: st.spring.confirmIdx, extreme: +st.spring.extreme.toFixed(2), volRel: st.spring.volRel, type: st.spring.type, tested: st.spring.tested, life: springLife(activeRec), rec: activeRec } : null,
      springWatch,
      lastSpring: lastRec && lastRec.rangeId === st.id && !st.spring ? { life: springLife(lastRec), rec: lastRec } : null,
      sos: st.sos ? { idx: st.sos.idx, time: candles[st.sos.idx].time, volRel: +st.sos.volRel.toFixed(2) } : null,
      lpsDone: !!st.lpsDone,
      trigged: st.trigged,
    };
  }
  return { setups, state: fin, springs };
}
function wyckOutcome(candles, setup) {
  const long = setup.dir === 'LONG';
  const riskF = Math.abs(setup.entry - setup.stop) || 1;
  let maeR = 0, mfeR = 0;
  for (let j = setup.fillIdx + 1; j < candles.length; j++) {
    const k = candles[j];
    if (long) { maeR = Math.max(maeR, (setup.entry - k.low) / riskF); mfeR = Math.max(mfeR, (k.high - setup.entry) / riskF); }
    else { maeR = Math.max(maeR, (k.high - setup.entry) / riskF); mfeR = Math.max(mfeR, (setup.entry - k.low) / riskF); }
    const slHit = long ? k.low <= setup.stop : k.high >= setup.stop;
    const tpHit = long ? k.high >= setup.target : k.low <= setup.target;
    if (slHit) return { status: 'PREJUIZO', exitPrice: setup.stop, exitTime: k.time, exitIdx: j, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) };
    if (tpHit) return { status: 'LUCRO', exitPrice: setup.target, exitTime: k.time, exitIdx: j, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) };
  }
  return { status: 'ATIVO', exitPrice: null, exitTime: null, exitIdx: candles.length - 1, maeR: +maeR.toFixed(4), mfeR: +mfeR.toFixed(4) };
}
function wyckBacktest(candles, opts) {
  const m = wyckMachine(candles, opts || {});
  const closed = m.setups.filter(s2 => s2.status === 'LUCRO' || s2.status === 'PREJUIZO');
  const byDir = {}, byKind = {};
  ['LONG', 'SHORT'].forEach(d => { byDir[d] = btiMetrics(closed.filter(t => t.dir === d)); });
  [...new Set(closed.map(t => t.kind))].forEach(k => { byKind[k] = btiMetrics(closed.filter(t => t.kind === k)); });
  const half = Math.floor(closed.length / 2);
  return {
    setups: m.setups.length, trades: closed.length, metrics: btiMetrics(closed),
    byDir, byKind, firstHalf: btiMetrics(closed.slice(0, half)), secondHalf: btiMetrics(closed.slice(half)),
    detail: closed.slice(-60).map(t => ({
      time: new Date(t.time).toISOString(), dir: t.dir, kind: t.kind, entry: t.entry, stop: t.stop, target: t.target,
      rr: t.rr, outcome: t.status, r: t.r, maeR: t.maeR, mfeR: t.mfeR,
    })),
  };
}
// Comparador de modalidades: A (antecipada no fechamento do Spring) × C (teste) × D (LPS/LPSY) × CD.
function wyckCompare(candles, opts) {
  const out = {};
  ['A', 'C', 'D', 'CD'].forEach(m => {
    const bt = wyckBacktest(candles, Object.assign({}, opts || {}, { entryMode: m }));
    out[m] = { setups: bt.setups, trades: bt.trades, metrics: bt.metrics, byKind: bt.byKind, secondHalf: bt.secondHalf };
  });
  return out;
}
// Leitura do Composite Man (narrativa causal do estado atual).
function wyckNarrative(state, price) {
  if (!state) return 'Sem trading range Wyckoff ativo no histórico recente. O Composite Man não está trabalhando numa causa agora — sem causa construída, não há efeito para operar. Aguarde um clímax (volume extremo + spread largo) após uma pernada.';
  const acc = state.side === 'ACC';
  const nome = acc ? 'acumulação' : 'distribuição';
  const evNames = state.events.map(e => e.type).join(' → ');
  let txt = `Trading range de ${nome} ativo (topo $${fmtNum(state.top)} · fundo $${fmtNum(state.bot)} · causa de ${state.bars} barras). Sequência até aqui: ${evNames}. `;
  const phaseTxt = {
    A: acc ? 'Fase A — a queda foi estancada pelo clímax de vendas; o Composite Man absorveu o pânico. Nada a operar ainda: os limites só acabaram de aparecer.'
          : 'Fase A — a alta foi estancada pelo clímax de compras; o Composite Man vendeu para o público eufórico. Nada a operar ainda.',
    B: acc ? 'Fase B — construindo a causa: o preço oscila no range enquanto o volume dos testes no fundo seca (esforço sem resultado em queda = oferta esgotando).'
          : 'Fase B — construindo a causa: o preço oscila no range; upthrusts acima do topo são vendidos na hora. Observe o volume dos testes secando.',
    C: (state.springState === 'aguarda teste')
          ? 'Fase C — teste final da oferta (Spring/UTAD): a quebra falsa coletou os stops. A entrada só vale se o teste segurar com volume menor.'
          : 'Fase C — o teste final confirmou que não há oferta/demanda restante contra a direção da causa. Risco menor, stop óbvio além do extremo.',
    D: acc ? 'Fase D — a demanda assumiu (SOS): o preço sobe ao creek com volume. A melhor entrada é o LPS, o retorno ao antigo topo como suporte.'
          : 'Fase D — a oferta assumiu (SOW): o gelo rompeu com volume. Entradas curtas em rallies fracos (LPSY), parando acima do topo do rally.',
    E: acc ? 'Fase E — markup: o preço deixou o range e o Composite Man marca o preço para cima. Pullbacks que seguram acima do topo são continuação.'
          : 'Fase E — markdown: o gelo rompeu e a oferta controla. Rallies fracos até o gelo são continuação da distribuição.',
  };
  txt += phaseTxt[state.phase] || '';
  if (state.springType) txt += ` Spring/UTAD tipo ${state.springType} por volume.`;
  return txt;
}
function fmtNum(v) { return v == null ? '—' : Math.round(v).toLocaleString('pt-BR'); }


// ---------------------------------------------------------------------------
// WYCKOFF HUNTER (v26) — Scanner MTF, Spring Hunter e Trade Intelligence.
// Três motores independentes sobre a máquina causal acima:
//  1) wyckMtfScan      — radar multitemporal + score de confluência (contexto,
//                         NÃO probabilidade).
//  2) wyckHunterPlan   — ciclo de vida do Spring/UTAD e planos por modalidade:
//                         A antecipada (preliminar, risco alto), B confirmada
//                         (teste ok) e C conservadora (LPS/LPSY). TP1/TP2/TP3.
//  3) wyckSpringCalibration — calibração histórica dos Springs (buckets por
//                         tipo/penetração/volume), treino 70% × teste 30%
//                         SEM vazamento temporal. Nada aqui é promessa.
// ---------------------------------------------------------------------------
const WYCK_TF_MIN = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '6h': 360, '8h': 480, '12h': 720, '1d': 1440, '3d': 4320, '1w': 10080, '1M': 43200 };
function wyckSpringLife(rec) {
  if (!rec) return null;
  if (rec.failedIdx != null) return 'INVALIDADO';
  if (rec.strengthIdx != null) return 'CONFIRMADO · COM FORÇA';
  if (rec.testedIdx != null) return 'CONFIRMADO';
  return 'IDENTIFICADO · AGUARDA TESTE';
}
// Qualidade causal do Spring (0-100): regras sobre o que era observável no
// momento do evento. É um score de contexto — NÃO é probabilidade.
function wyckSpringQuality(rec) {
  if (!rec) return null;
  let s = 50;
  if (rec.penAtr <= 0.35) s += 15; else if (rec.penAtr <= 0.7) s += 8;
  if (rec.volRel >= 0.8 && rec.volRel <= 1.3) s += 12; else if (rec.volRel < 0.8) s += 6; else if (rec.volRel > 1.5) s -= 8;
  if (rec.type === 1) s += 8;
  if (rec.closeBackBars === 0) s += 6;
  if (rec.testedIdx != null) s += 12;
  if (rec.strengthIdx != null) s += 8;
  return Math.max(0, Math.min(100, Math.round(s)));
}
function wyckSpringBucketKey(rec) {
  const pen = rec.penAtr <= 0.35 ? 'pen≤0,35' : rec.penAtr <= 0.7 ? 'pen≤0,7' : 'pen>0,7';
  const vol = rec.volRel < 1 ? 'vol<1' : rec.volRel <= 1.5 ? 'vol1-1,5' : 'vol>1,5';
  return 'Tipo ' + rec.type + ' · ' + pen + ' · ' + vol;
}
// Dimensionamento por risco (paper): quantidade, nocional, margem e alertas.
function wyckSizePosition(balance, riskPct, entry, stop, leverage) {
  const bal = +balance > 0 ? +balance : 1000;
  const rp = +riskPct > 0 ? +riskPct : 1;
  const lev = Math.max(1, +leverage || 1);
  const riskUsd = bal * rp / 100;
  const dist = Math.abs(entry - stop) || 1;
  const qty = riskUsd / dist;
  const notional = qty * entry;
  const margin = notional / lev;
  const stopDistPct = dist / entry * 100;
  const warnings = [];
  if (stopDistPct > 2.5) warnings.push('STOP DISTANTE (' + stopDistPct.toFixed(2) + '%): considere não operar — uma oportunidade perdida custa menos que uma operação ruim');
  if (margin > bal) warnings.push('Margem necessária (US$ ' + margin.toFixed(0) + ') excede o saldo — reduza o tamanho ou opere menor');
  if (lev > 10) warnings.push('Alavancagem alta (' + lev + 'x): a liquidação fica perto do stop');
  return { riskUsd: +riskUsd.toFixed(2), qty: +qty.toFixed(6), notional: +notional.toFixed(2), margin: +margin.toFixed(2), leverage: lev, stopDistPct: +stopDistPct.toFixed(2), warnings };
}
// Níveis TP1/TP2/TP3: TP1 = 1ª barreira (zona S/R v2 ou borda oposta),
// TP2 = 2/3 do movimento medido, TP3 = projeção completa da causa.
function wyckLevels(dir, entry, stop, stW, zones) {
  const long = dir === 'LONG', sign = long ? 1 : -1;
  const risk = Math.abs(entry - stop) || 1;
  const H = Math.abs((stW.top || 0) - (stW.bot || 0));
  let tp3 = long ? stW.top + H : stW.bot - H;
  if (!(Math.abs(tp3 - entry) / risk >= 1.5)) tp3 = entry + sign * 2 * risk;
  let tp1 = null;
  if (zones && zones.length) {
    const cand = zones.filter(z => long ? z.mid > entry : z.mid < entry)
      .sort((x, y) => long ? x.mid - y.mid : y.mid - x.mid)[0];
    if (cand) tp1 = long ? cand.bottom : cand.top;
  }
  const bad1 = tp1 == null || (long ? (tp1 <= entry || tp1 >= tp3) : (tp1 >= entry || tp1 <= tp3));
  if (bad1) tp1 = long ? stW.top : stW.bot;
  if (long ? (tp1 <= entry || tp1 >= tp3) : (tp1 >= entry || tp1 <= tp3)) tp1 = entry + sign * 0.38 * Math.abs(tp3 - entry);
  let tp2 = entry + sign * 0.66 * Math.abs(tp3 - entry);
  if (long ? tp2 <= tp1 : tp2 >= tp1) tp2 = (tp1 + tp3) / 2;
  const rr = t => +((Math.abs(t - entry) / risk)).toFixed(2);
  return { entry: +entry.toFixed(2), stop: +stop.toFixed(2), tp1: +tp1.toFixed(2), tp2: +tp2.toFixed(2), tp3: +tp3.toFixed(2), rr1: rr(tp1), rr2: rr(tp2), rr3: rr(tp3), risk: +risk.toFixed(2) };
}
// Plano Hunter do range ATIVO (1 timeframe estrutural). Modalidades:
//  A antecipada  — fechamento do candle de retorno do Spring (PRELIMINAR).
//  B confirmada  — teste bem-sucedido (VALIDADA) ou aguardando teste.
//  C conservadora— LPS/LPSY após SOS/SOW (VALIDADA) ou aguardando.
// Linha amarela no gráfico só para VALIDADA; A é sempre preliminar/tracejada.
function wyckHunterPlan(candles, opts) {
  const o = opts || {};
  const plan = { status: 'SEM SETUP OPERACIONAL', side: null, phase: null, dir: null, spring: null, springWatch: null, quality: null, modalities: {}, justification: [], invalidation: '', sizing: null, calibration: null, state: null, setups: [] };
  if (!candles || candles.length < 90) { plan.invalidation = 'Histórico insuficiente para a estrutura (mínimo de 90 candles fechados).'; return plan; }
  const m = wyckMachine(candles, { entryMode: 'CD', withOutcome: true, feePct: o.feePct });
  const st = m.state;
  plan.state = st; plan.setups = m.setups;
  if (!st) { plan.invalidation = 'Sem trading range Wyckoff ativo: nenhuma causa construída, nenhuma operação. Isto NÃO é um sinal — é o sistema dizendo que não há setup.'; return plan; }
  const ind = extremeIndicators(candles);
  const acc = st.side === 'ACC', dir = acc ? 'LONG' : 'SHORT', sign = acc ? 1 : -1;
  plan.side = st.side; plan.phase = st.phase; plan.dir = dir; plan.springWatch = st.springWatch;
  const atrAt = i => ind.atr[i] || candles[i].close * 0.01;
  const minRiskStop = (entry, stopRaw, i) => {
    const mr = 0.75 * atrAt(i);
    return Math.abs(entry - stopRaw) < mr ? entry - sign * mr : stopRaw;
  };
  const rec = st.spring ? st.spring.rec : (st.lastSpring ? st.lastSpring.rec : null);
  const life = rec ? wyckSpringLife(rec) : (st.springWatch ? 'POTENCIAL' : null);
  plan.spring = rec ? { life, type: rec.type, volRel: rec.volRel, penAtr: rec.penAtr, extreme: rec.extreme, confirmIdx: rec.confirmIdx, testedIdx: rec.testedIdx, failedIdx: rec.failedIdx, failReason: rec.failReason } : null;
  plan.quality = rec ? wyckSpringQuality(rec) : null;
  plan.justification.push('Estrutura de ' + (acc ? 'acumulação' : 'distribuição') + ' · Fase ' + st.phase + ' · ' + st.bars + ' barras de causa' + (st.top != null ? ' (range $' + fmtNum(st.bot) + '–$' + fmtNum(st.top) + ')' : '') + '.');
  if (rec) {
    plan.justification.push((acc ? 'Spring: varredura abaixo do suporte' : 'UTAD: varredura acima da resistência') + ' com penetração de ' + rec.penAtr + '×ATR' +
      (rec.closeBackBars === 0 ? ' e retorno à faixa no mesmo candle' : ' e retorno à faixa em ' + rec.closeBackBars + ' barra(s)') +
      '; volume relativo ' + rec.volRel + '× (tipo ' + rec.type + ').');
    if (rec.testedIdx != null) plan.justification.push('Teste bem-sucedido ' + (rec.testedIdx - rec.confirmIdx) + ' barra(s) após o retorno, sem nova penetração profunda e com volume menor.');
    if (rec.strengthIdx != null) plan.justification.push('SOS/SOW confirmado após o evento — a demanda/oferta assumiu a estrutura.');
  } else if (st.springWatch) {
    plan.justification.push('Preço a ' + st.springWatch.distAtr + '×ATR da borda de ' + st.springWatch.edge.toLowerCase() + ' — zona de possível Spring/UTAD em formação (ainda não é sinal).');
  }
  const setupBC = kinds => m.setups.filter(s2 => s2.rangeId === st.id && kinds.includes(s2.kind)).pop() || null;
  // --- Modalidade A (antecipada) ---
  const modA = { label: 'A · Antecipada (fechamento do Spring)', status: '—', levels: null, note: 'Sem Spring identificado.' };
  if (rec && rec.failedIdx == null) {
    const entryA = candles[rec.confirmIdx].close;
    const stopA = minRiskStop(entryA, acc ? rec.extreme - 0.25 * atrAt(rec.confirmIdx) : rec.extreme + 0.25 * atrAt(rec.confirmIdx), rec.confirmIdx);
    modA.levels = wyckLevels(dir, entryA, stopA, st, o.zones);
    if (rec.type === 3) { modA.status = 'NÃO LIBERADA'; modA.note = 'Shakeout tipo 3 (volume >1,5×): exige teste antes de qualquer entrada.'; modA.levels = null; }
    else if (rec.testedIdx != null) { modA.status = 'EXPIRADA'; modA.note = 'O teste já ocorreu — a janela antecipada passou; use a modalidade B.'; }
    else { modA.status = 'PRELIMINAR · RISCO ALTO'; modA.note = 'Entrada no retorno à faixa, ANTES do teste. Classe preliminar — nunca validada automaticamente.'; }
  } else if (rec && rec.failedIdx != null) { modA.status = 'INVALIDADO'; modA.note = 'Spring invalidado (' + rec.failReason + ').'; }
  plan.modalities.A = modA;
  // --- Modalidade B (confirmada: teste) ---
  const modB = { label: 'B · Confirmada (teste do Spring/UTAD)', status: '—', levels: null, note: 'Sem Spring no range.' };
  const sB = setupBC(['SPRING_TEST', 'UTAD_TEST', 'SPRING_T1', 'UTAD_T1']);
  if (sB) {
    modB.status = 'VALIDADA'; modB.note = 'Gatilho de Fase C executado em ' + new Date(sB.time).toLocaleString('pt-BR') + ' · resultado atual: ' + sB.status + '.';
    modB.levels = wyckLevels(dir, sB.entry, sB.stop, st, o.zones);
    modB.levels.tp3 = sB.target; modB.levels.rr3 = +((Math.abs(sB.target - sB.entry) / Math.abs(sB.entry - sB.stop))).toFixed(2);
  } else if (rec && rec.failedIdx == null && rec.testedIdx == null) {
    const entryRef = acc ? st.bot : st.top;
    const stopRef = minRiskStop(entryRef, acc ? rec.extreme - 0.25 * atrAt(rec.confirmIdx) : rec.extreme + 0.25 * atrAt(rec.confirmIdx), rec.confirmIdx);
    modB.status = 'EM FORMAÇÃO'; modB.note = 'Aguardando teste da zona em até 6 barras, sem undercut e com volume menor. Níveis projetados a partir da borda.';
    modB.levels = wyckLevels(dir, entryRef, stopRef, st, o.zones);
  } else if (rec && rec.failedIdx != null) { modB.status = 'INVALIDADO'; modB.note = 'Spring falhou (' + rec.failReason + ').'; }
  plan.modalities.B = modB;
  // --- Modalidade C (conservadora: LPS/LPSY) ---
  const modC = { label: 'C · Conservadora (LPS/LPSY)', status: '—', levels: null, note: 'Aguardando SOS/SOW (Fase D).' };
  const sC = setupBC(['LPS', 'LPSY']);
  if (sC) {
    modC.status = 'VALIDADA'; modC.note = 'LPS/LPSY executado · resultado atual: ' + sC.status + '.';
    modC.levels = wyckLevels(dir, sC.entry, sC.stop, st, o.zones);
    modC.levels.tp3 = sC.target; modC.levels.rr3 = +((Math.abs(sC.target - sC.entry) / Math.abs(sC.entry - sC.stop))).toFixed(2);
  } else if (st.lpsDone) {
    const evL = st.events.filter(x => x.type === 'LPS' || x.type === 'LPSY').pop();
    if (evL) {
      const entryL = candles[evL.idx].close;
      const stopL = minRiskStop(entryL, acc ? candles[evL.idx].low - 0.25 * atrAt(evL.idx) : candles[evL.idx].high + 0.25 * atrAt(evL.idx), evL.idx);
      modC.levels = wyckLevels(dir, entryL, stopL, st, o.zones);
      const oc = wyckOutcome(candles, { dir, entry: modC.levels.entry, stop: modC.levels.stop, target: modC.levels.tp3, fillIdx: evL.idx });
      modC.status = 'VALIDADA'; modC.note = 'LPS/LPSY executado (confirmação histórica — o 1º gatilho deste range foi a modalidade B) · desfecho: ' + oc.status + '.';
    }
  } else if (st.sos) {
    const entryRef = acc ? st.top : st.bot;
    const stopRef = minRiskStop(entryRef, acc ? entryRef - 0.3 * atrAt(st.sos.idx) : entryRef + 0.3 * atrAt(st.sos.idx), st.sos.idx);
    modC.status = 'AGUARDANDO LPS'; modC.note = 'SOS/SOW já ocorreu — falta o retorno à zona (LPS/LPSY) com volume baixo. Níveis projetados.';
    modC.levels = wyckLevels(dir, entryRef, stopRef, st, o.zones);
  }
  plan.modalities.C = modC;
  // --- status geral + invalidação + sizing ---
  if (modB.status === 'VALIDADA' || modC.status === 'VALIDADA') plan.status = 'OPORTUNIDADE VALIDADA';
  else if (rec && rec.failedIdx == null) plan.status = 'EM FORMAÇÃO — AGUARDANDO TESTE';
  else if (st.springWatch) plan.status = 'SPRING POTENCIAL EM APROXIMAÇÃO';
  else plan.status = 'SEM SETUP OPERACIONAL';
  const invExtreme = rec ? rec.extreme : (acc ? st.bot : st.top);
  plan.invalidation = (acc
    ? 'Fechamento abaixo de $' + fmtNum(invExtreme - 0.25 * atrAt(Math.max(0, candles.length - 1))) + ' (além da invalidação do Spring), novo fechamento >1×ATR abaixo do fundo do range, ou retorno sem teste na janela de 6 barras.'
    : 'Fechamento acima de $' + fmtNum(invExtreme + 0.25 * atrAt(Math.max(0, candles.length - 1))) + ' (além da invalidação do UTAD), novo fechamento >1×ATR acima do topo do range, ou retorno sem teste na janela de 6 barras.');
  const primary = modB.status === 'VALIDADA' ? modB : (modC.status === 'VALIDADA' ? modC : null);
  if (primary && primary.levels && o.balance != null) {
    plan.sizing = wyckSizePosition(o.balance, o.riskPct, primary.levels.entry, primary.levels.stop, o.leverage);
    plan.modalities.primary = primary.label;
  }
  if (o.calibration && rec && o.calibration.train) {
    const k = wyckSpringBucketKey(rec);
    const tr = o.calibration.train[k] || null, te = o.calibration.test ? o.calibration.test[k] : null;
    plan.calibration = { bucket: k, train: tr, test: te, n: o.calibration.n };
    if (tr && tr.n >= 8) plan.justification.push('Calibração histórica deste tipo de Spring (treino, n=' + tr.n + '): acerto ' + tr.winrate + '% · PF ' + tr.profitFactor + ' · expectativa ' + tr.expectancyR + 'R. Não é promessa — é a taxa observada no passado carregado.');
  }
  if (o.facts) plan.justification = plan.justification.concat(o.facts);
  return plan;
}
// Calibração causal de Springs: buckets por tipo/penetração/volume, split
// temporal 70/30 (treino × teste fora da amostra). Retorna taxas observadas.
function wyckSpringCalibration(candles, opts) {
  const m = wyckMachine(candles, { entryMode: 'C', withOutcome: true, feePct: (opts || {}).feePct });
  const joined = [];
  m.springs.forEach(rec => {
    if (rec.testedIdx == null) return;
    const s = m.setups.find(x => x.rangeId === rec.rangeId && x.confirmIdx === rec.testedIdx && (x.status === 'LUCRO' || x.status === 'PREJUIZO'));
    if (s) joined.push({ rec, setup: s });
  });
  const cut = Math.floor(joined.length * 0.7);
  const agg = arr => {
    const by = {};
    arr.forEach(j => { const k = wyckSpringBucketKey(j.rec); (by[k] = by[k] || []).push(j.setup); });
    const out = {};
    Object.keys(by).forEach(k => { out[k] = btiMetrics(by[k]); });
    return out;
  };
  const wrap = arr => btiMetrics(arr.map(j => j.setup));
  return { n: joined.length, cutoffIdx: cut, train: agg(joined.slice(0, cut)), test: agg(joined.slice(cut)), overallTrain: wrap(joined.slice(0, cut)), overallTest: wrap(joined.slice(cut)) };
}
// Scanner multitemporal: radar por TF + resposta "qual é a estrutura
// predominante" + alinhamentos + score de confluência (contexto, não
// probabilidade). opts: {hunter (plano 1h), liquidityScore (0-10)}.
function wyckMtfScan(seriesByTf, opts) {
  const o = opts || {};
  const rows = [];
  Object.keys(seriesByTf || {}).forEach(tf => {
    const cs = seriesByTf[tf];
    const base = { tf, minutes: WYCK_TF_MIN[tf] || 60, cond: 'SEM DADOS', side: null, phase: null, springLife: null, springVolRel: null, springType: null, lastEvent: null, bars: 0, trend: 'NEUTRO', top: null, bot: null, time: 0, lastOp: null, opsActive: 0 };
    if (!cs || cs.length < 90) { rows.push(base); return; }
    let trend = 'NEUTRO';
    try { const rg = btiRegime(cs, extremeIndicators(cs), cs.length - 1); if (rg) trend = rg.regime === 'UPTREND' ? 'ALTA' : rg.regime === 'DOWNTREND' ? 'BAIXA' : 'NEUTRO'; } catch (e) {}
    const m = wyckMachine(cs, { entryMode: 'CD', withOutcome: false });
    const st = m.state;
    let cond = trend === 'ALTA' ? 'TENDÊNCIA DE ALTA' : trend === 'BAIXA' ? 'TENDÊNCIA DE BAIXA' : 'NEUTRO';
    let springLife = null;
    if (st) {
      cond = (st.side === 'ACC' ? 'ACUMULAÇÃO' : 'DISTRIBUIÇÃO') + ' · FASE ' + st.phase;
      if (st.spring) { springLife = st.spring.life; base.springVolRel = st.spring.volRel; base.springType = st.spring.type; }
      else if (st.lastSpring) springLife = st.lastSpring.life;
      else if (st.springWatch) springLife = 'POTENCIAL';
    }
    const lastEv = st && st.events.length ? st.events[st.events.length - 1] : null;
    let lastOp = null, opsActive = 0;
    if (o.withOps) {
      try {
        const oo = wyckSpringOps(cs, { _m: m });
        const act = oo.ops.filter(x => x.status === 'ATIVO');
        opsActive = act.length;
        lastOp = act.length ? act[act.length - 1] : (oo.ops.length ? oo.ops[oo.ops.length - 1] : null);
      } catch (e2) {}
    }
    rows.push(Object.assign(base, { cond, side: st ? st.side : null, phase: st ? st.phase : null, springLife, lastEvent: lastEv ? lastEv.type : null, bars: st ? st.bars : 0, trend, top: st ? st.top : null, bot: st ? st.bot : null, time: cs[cs.length - 1].time, lastOp, opsActive }));
  });
  let wAcc = 0, wDist = 0, wUp = 0, wDown = 0, wTot = 0;
  rows.forEach(r => { const w = Math.min(r.minutes, 1440); wTot += w; if (r.side === 'ACC') wAcc += w; else if (r.side === 'DIST') wDist += w; if (r.trend === 'ALTA') wUp += w; else if (r.trend === 'BAIXA') wDown += w; });
  const predominant = wAcc > 0 && wAcc >= wDist ? 'ACUMULAÇÃO' : wDist > wAcc ? 'DISTRIBUIÇÃO' : wUp >= wDown && wUp > 0 ? 'TENDÊNCIA DE ALTA' : wDown > 0 ? 'TENDÊNCIA DE BAIXA' : 'INDEFINIDA';
  const higherAcc = rows.some(r => r.minutes >= 60 && r.side === 'ACC' && (r.phase === 'B' || r.phase === 'C'));
  const higherDist = rows.some(r => r.minutes >= 60 && r.side === 'DIST' && (r.phase === 'B' || r.phase === 'C'));
  const lowerSpringLong = rows.some(r => r.minutes <= 15 && r.side === 'ACC' && r.springLife && r.springLife.indexOf('CONFIRMADO') === 0);
  const lowerSpringShort = rows.some(r => r.minutes <= 15 && r.side === 'DIST' && r.springLife && r.springLife.indexOf('CONFIRMADO') === 0);
  const alignedSpring = (higherAcc && lowerSpringLong) || (higherDist && lowerSpringShort);
  const byMinutesDesc = rows.slice().sort((x, y) => y.minutes - x.minutes);
  const bestSpringRow = byMinutesDesc.find(r => r.springLife && r.springLife.indexOf('CONFIRMADO') === 0) ||
    byMinutesDesc.find(r => r.springLife === 'IDENTIFICADO · AGUARDA TESTE') ||
    byMinutesDesc.find(r => r.springLife === 'POTENCIAL') || null;
  const conflict = !!bestSpringRow && ((bestSpringRow.side === 'ACC' && predominant === 'DISTRIBUIÇÃO') || (bestSpringRow.side === 'DIST' && predominant === 'ACUMULAÇÃO'));
  // Score de confluência (0-100) — contexto ponderado, NÃO probabilidade.
  const parts = { contexto: 0, spring: 0, volume: 0, liquidez: 0, confirmação: 0, alinhamento: 0, rr: 0 };
  if (wTot > 0) parts.contexto = Math.round(25 * Math.max(wAcc, wDist, wUp, wDown) / wTot);
  if (bestSpringRow && bestSpringRow.springLife) {
    const L = bestSpringRow.springLife;
    parts.spring = L.indexOf('COM FORÇA') >= 0 ? 25 : L.indexOf('CONFIRMADO') === 0 ? 21 : L === 'IDENTIFICADO · AGUARDA TESTE' ? 13 : L === 'POTENCIAL' ? 6 : 0;
    parts.confirmação = L.indexOf('COM FORÇA') >= 0 ? 15 : L.indexOf('CONFIRMADO') === 0 ? 12 : L === 'IDENTIFICADO · AGUARDA TESTE' ? 6 : L === 'POTENCIAL' ? 2 : 0;
    const vr = bestSpringRow.springVolRel;
    parts.volume = vr == null ? 6 : (vr >= 0.8 && vr <= 1.3 ? 15 : vr < 0.8 ? 10 : vr <= 1.5 ? 12 : 6);
  }
  parts.liquidez = o.liquidityScore != null ? Math.max(0, Math.min(10, Math.round(o.liquidityScore))) : 5;
  if (alignedSpring) parts.alinhamento = 5; else if (higherAcc || higherDist || lowerSpringLong || lowerSpringShort) parts.alinhamento = 2;
  if (o.hunter && o.hunter.modalities) {
    const prim = o.hunter.modalities[o.hunter.modalities.primary ? (o.hunter.modalities.primary.indexOf('B') === 0 ? 'B' : 'C') : null] ||
      o.hunter.modalities.B || o.hunter.modalities.C;
    if (prim && prim.levels) parts.rr = prim.levels.rr3 >= 3 ? 5 : prim.levels.rr3 >= 2 ? 3 : 1;
  }
  const total = Math.min(100, Object.values(parts).reduce((s2, v) => s2 + v, 0));
  return {
    rows, predominant, weights: { acc: wAcc, dist: wDist, up: wUp, down: wDown, total: wTot },
    higherAcc, higherDist, lowerSpringLong, lowerSpringShort, alignedSpring, conflict,
    bestSpring: bestSpringRow ? { tf: bestSpringRow.tf, life: bestSpringRow.springLife, side: bestSpringRow.side } : null,
    score: { total, parts },
  };
}
// --- Liquidez observável (dados públicos Binance; nada é inferido aqui) ---
// CVD pelo fluxo taker das velas: delta = 2×takerBuy − volume (proxy honesto
// do fluxo agressor; o CVD tick-a-tick exigiria aggTrades).
function wyckTakerCvd(candles, lookback) {
  if (!candles || !candles.length) return null;
  const lb = Math.min(lookback || 100, candles.length);
  let cum = 0, buyVol = 0, sellVol = 0, ok = false;
  for (let i = candles.length - lb; i < candles.length; i++) {
    const tb = candles[i].takerBuy;
    if (tb == null || !isFinite(tb)) continue;
    ok = true;
    const v = candles[i].volume || 0;
    cum += 2 * tb - v; buyVol += tb; sellVol += Math.max(0, v - tb);
  }
  if (!ok) return null;
  return { bars: lb, delta: +cum.toFixed(2), buyVol: +buyVol.toFixed(2), sellVol: +sellVol.toFixed(2), buyShare: (buyVol + sellVol) > 0 ? +(100 * buyVol / (buyVol + sellVol)).toFixed(1) : null };
}
function wyckOiContext(hist) {
  if (!hist || hist.length < 2) return null;
  const tOf = h => h.timestamp != null ? h.timestamp : h.time;
  const last = hist[hist.length - 1], t1 = tOf(last);
  const ago = ms => { let best = hist[0]; hist.forEach(h => { if (Math.abs(tOf(h) - (t1 - ms)) < Math.abs(tOf(best) - (t1 - ms))) best = h; }); return best; };
  const chg = h0 => h0 && +h0.sumOpenInterest > 0 ? +(((+last.sumOpenInterest / +h0.sumOpenInterest) - 1) * 100).toFixed(2) : null;
  return { now: +last.sumOpenInterest, time: t1, change24hPct: chg(ago(24 * 3600000)), change7dPct: chg(ago(7 * 24 * 3600000)), bars: hist.length };
}
function wyckFundingContext(hist) {
  if (!hist || !hist.length) return null;
  const rates = hist.map(h => +h.fundingRate).filter(isFinite);
  if (!rates.length) return null;
  const last = rates[rates.length - 1];
  let streak = 0;
  if (last !== 0) for (let i = rates.length - 1; i >= 0 && Math.sign(rates[i]) === Math.sign(last); i--) streak++;
  const sorted = rates.slice().sort((a, b) => a - b);
  return { last: +(last * 100).toFixed(4), min: +(sorted[0] * 100).toFixed(4), max: +(sorted[sorted.length - 1] * 100).toFixed(4), streak, pctRank: +(100 * rates.filter(r => r < last).length / rates.length).toFixed(0), n: rates.length };
}
function wyckLsContext(hist) {
  if (!hist || !hist.length) return null;
  const last = hist[hist.length - 1];
  const la = +last.longAccount || 0, sa = +last.shortAccount || 0;
  return { longPct: +(la * 100).toFixed(1), shortPct: +(sa * 100).toFixed(1), ratio: sa > 0 ? +(la / sa).toFixed(2) : null, time: last.timestamp };
}


// ---------------------------------------------------------------------------
// SPRING OPS (v28) — operações derivadas de Springs/UTADs em TODAS as
// variações de estrutura: range clássico (BASE), re-acumulação/re-distribuição
// (range novo acima/abaixo do anterior) e Springs AVULSOS fora de range
// (varredura de pivô relevante com retorno — o "DT/spring" marcado à mão no
// gráfico de referência). Subtipos por profundidade: WICK (≤0,35×ATR),
// CLÁSSICO (≤0,7×ATR), SHAKEOUT (>0,7×ATR). Tudo causal: pivôs só são
// conhecidos após L barras; entrada só no fechamento de retorno/teste.
// ---------------------------------------------------------------------------
function wyckSpringSubtype(penAtr, volRel) {
  if (!(penAtr >= 0)) return 'CLÁSSICO';
  if (penAtr <= 0.35) return 'WICK';
  if (penAtr > 0.7) return 'SHAKEOUT';
  return 'CLÁSSICO';
}
// Springs/UTADs avulsos: varredura de pivô (fundo/topo de swing, L=3 causal)
// com penetração ≤1×ATR e fechamento de volta em ≤3 barras, após pernada
// prévia ≥1,5×ATR. Gera operação espelhando a lógica da máquina (stop além
// da extrema, alvos pela pernada projetada).
function wyckLooseSprings(candles, opts) {
  const o = Object.assign({ pivotL: 3, maxPenAtr: 1.0, closeBackBars: 3, minLegAtr: 1.5, feePct: 0.14 }, opts || {});
  const ops = [];
  const n = candles ? candles.length : 0;
  if (!candles || n < 90) return ops;
  const ind = extremeIndicators(candles);
  const volRelAt = i => { const va = wyckVolAvg(candles, i, 20); return va > 0 ? (candles[i].volume || 0) / va : 0; };
  const pivots = [];
  for (let p = o.pivotL; p < n - o.pivotL; p++) {
    let isLo = true, isHi = true;
    for (let j = p - o.pivotL; j <= p + o.pivotL && (isLo || isHi); j++) {
      if (candles[j].low < candles[p].low) isLo = false;
      if (candles[j].high > candles[p].high) isHi = false;
    }
    if (isLo) pivots.push({ idx: p, price: candles[p].low, kind: 'LO' });
    else if (isHi) pivots.push({ idx: p, price: candles[p].high, kind: 'HI' });
  }
  const usedTill = { LO: -99, HI: -99 };
  pivots.forEach(pv => {
    const knownAt = pv.idx + o.pivotL;
    const dir = pv.kind === 'LO' ? 'LONG' : 'SHORT';
    const sign = dir === 'LONG' ? 1 : -1;
    for (let i = knownAt + 1; i < n; i++) {
      if (i - usedTill[pv.kind] < 10) break;
      const c = candles[i], atr = ind.atr[i] || 0;
      if (!(atr > 0)) continue;
      const pen = dir === 'LONG' ? pv.price - c.low : c.high - pv.price;
      if (!(pen > 0 && pen <= o.maxPenAtr * atr)) continue;
      const w0 = Math.max(0, pv.idx - 30);
      let far = dir === 'LONG' ? -Infinity : Infinity;
      for (let j = w0; j <= pv.idx; j++) far = dir === 'LONG' ? Math.max(far, candles[j].high) : Math.min(far, candles[j].low);
      const leg = dir === 'LONG' ? far - pv.price : pv.price - far;
      const atrMed = wyckAtrMed(ind.atr, pv.idx) || atr;
      if (!(leg >= o.minLegAtr * atrMed)) continue;
      let confIdx = -1;
      for (let j = i; j <= Math.min(n - 1, i + o.closeBackBars); j++) {
        const back = dir === 'LONG' ? candles[j].close >= pv.price : candles[j].close <= pv.price;
        if (back) { confIdx = j; break; }
        const deeper = dir === 'LONG' ? candles[j].low < pv.price - o.maxPenAtr * atr : candles[j].high > pv.price + o.maxPenAtr * atr;
        if (deeper) break;
      }
      if (confIdx < 0) continue;
      const extreme = dir === 'LONG'
        ? Math.min.apply(null, candles.slice(i, confIdx + 1).map(k => k.low))
        : Math.max.apply(null, candles.slice(i, confIdx + 1).map(k => k.high));
      const vr = Math.max.apply(null, candles.slice(i, confIdx + 1).map((k2, ix) => volRelAt(i + ix)));
      const penAtr = (dir === 'LONG' ? pv.price - extreme : extreme - pv.price) / atr;
      usedTill[pv.kind] = i;
      const entry0 = candles[confIdx].close;
      let stop0 = dir === 'LONG' ? extreme - 0.25 * atr : extreme + 0.25 * atr;
      const mr = 0.75 * atr;
      if (Math.abs(entry0 - stop0) < mr) stop0 = entry0 - sign * mr;
      const risk = Math.abs(entry0 - stop0) || 1;
      let tp3 = dir === 'LONG' ? extreme + leg : extreme - leg;
      if (!(Math.abs(tp3 - entry0) / risk >= 1.5)) tp3 = entry0 + sign * 2 * risk;
      let tp1 = far;
      if (dir === 'LONG' ? (tp1 <= entry0 || tp1 >= tp3) : (tp1 >= entry0 || tp1 <= tp3)) tp1 = entry0 + sign * 0.38 * Math.abs(tp3 - entry0);
      let tp2 = entry0 + sign * 0.66 * Math.abs(tp3 - entry0);
      if (dir === 'LONG' ? tp2 <= tp1 : tp2 >= tp1) tp2 = (tp1 + tp3) / 2;
      const setup = {
        dir, kind: dir === 'LONG' ? 'SPRING_AVULSO' : 'UTAD_AVULSO',
        entry: +entry0.toFixed(2), stop: +stop0.toFixed(2), target: +tp3.toFixed(2),
        fillIdx: confIdx, confirmIdx: confIdx, time: candles[confIdx].time,
      };
      const oc = wyckOutcome(candles, setup);
      ops.push({
        kind: setup.kind, springKind: dir === 'LONG' ? 'SPRING' : 'UTAD', dir,
        structure: 'AVULSO', subtype: wyckSpringSubtype(penAtr, vr), modality: 'B',
        pivotIdx: pv.idx, confirmIdx: confIdx, confirmTime: candles[confIdx].time, entryIdx: confIdx,
        time: setup.time, extreme: +extreme.toFixed(2), penAtr: +penAtr.toFixed(3), volRel: +vr.toFixed(2),
        entry: setup.entry, stop: setup.stop, tp1: +tp1.toFixed(2), tp2: +tp2.toFixed(2), tp3: +tp3.toFixed(2),
        rr1: +(Math.abs(tp1 - entry0) / risk).toFixed(2), rr2: +(Math.abs(tp2 - entry0) / risk).toFixed(2), rr3: +(Math.abs(tp3 - entry0) / risk).toFixed(2),
        status: oc.status, r: oc.exitPrice != null ? btiTradeR(setup, oc.exitPrice, o.feePct) : null,
        maeR: oc.maeR, mfeR: oc.mfeR, exitIdx: oc.exitIdx, life: oc.status === 'INVALIDADO' ? 'INVALIDADO' : 'CONFIRMADO',
      });
      break; // um spring por pivô
    }
  });
  return ops.sort((x, y) => x.time - y.time);
}
// Todas as operações de Spring/UTAD da série: springs de range (BASE/REACC/
// REDIST, modalidades A/B conforme o ciclo) + avulsos. Ordenadas no tempo.
function wyckSpringOps(candles, opts) {
  const o = opts || {};
  const out = { ops: [], springs: [], state: null };
  if (!candles || candles.length < 90) return out;
  const m = o._m || wyckMachine(candles, { entryMode: 'CD', withOutcome: false, feePct: o.feePct });
  out.state = m.state;
  out.springs = m.springs || [];
  const ind = extremeIndicators(candles);
  const atrAt = i => ind.atr[i] || candles[i].close * 0.01;
  out.springs.forEach(rec => {
    const acc = rec.side === 'ACC', dir = acc ? 'LONG' : 'SHORT', sign = acc ? 1 : -1;
    const tested = rec.testedIdx != null;
    const entryIdx = tested ? rec.testedIdx : rec.confirmIdx;
    const entry0 = candles[entryIdx].close;
    let stop0 = acc ? rec.extreme - 0.25 * atrAt(entryIdx) : rec.extreme + 0.25 * atrAt(entryIdx);
    const mr = 0.75 * atrAt(entryIdx);
    if (Math.abs(entry0 - stop0) < mr) stop0 = entry0 - sign * mr;
    const lv = wyckLevels(dir, entry0, stop0, { top: rec.rangeTop, bot: rec.rangeBot }, o.zones);
    const setup = { dir, entry: lv.entry, stop: lv.stop, target: lv.tp3, fillIdx: entryIdx };
    const oc = rec.failedIdx != null
      ? { status: 'INVALIDADO', exitPrice: null, maeR: null, mfeR: null, exitIdx: entryIdx }
      : wyckOutcome(candles, setup);
    out.ops.push({
      kind: tested ? (acc ? 'SPRING_TEST' : 'UTAD_TEST') : (acc ? 'SPRING_A' : 'UTAD_A'),
      springKind: acc ? 'SPRING' : 'UTAD', dir,
      structure: rec.context === 'REACC' ? 'REACC' : rec.context === 'REDIST' ? 'REDIST' : 'RANGE',
      subtype: rec.subtype || wyckSpringSubtype(rec.penAtr, rec.volRel),
      modality: tested ? 'B' : 'A',
      confirmIdx: rec.confirmIdx, confirmTime: candles[rec.confirmIdx].time, entryIdx,
      time: candles[entryIdx].time, extreme: rec.extreme, penAtr: rec.penAtr, volRel: rec.volRel,
      entry: lv.entry, stop: lv.stop, tp1: lv.tp1, tp2: lv.tp2, tp3: lv.tp3, rr1: lv.rr1, rr2: lv.rr2, rr3: lv.rr3,
      status: oc.status, r: oc.exitPrice != null ? btiTradeR(setup, oc.exitPrice, o.feePct) : null,
      maeR: oc.maeR, mfeR: oc.mfeR, exitIdx: oc.exitIdx, life: wyckSpringLife(rec),
    });
  });
  out.ops = out.ops.concat(wyckLooseSprings(candles, o));
  out.ops.sort((x, y) => x.time - y.time);
  return out;
}

// Exporta para testes em Node (inofensivo no navegador).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fetchKlines, fetchTicker24h, analyze, riskCalculator, detectTrend,
    macd, vwap, ema, rsi, atr, bollinger,
    COLH, buildLadder, stepQty, ret24h,
    atrSMA, FLUSH_CFG, detectFlushes, latestFlushPattern,
    EXTREMO_CFG, extremeIndicators, extremeAt, detectExtremeEvents,
    detectSRZones, srConfluence, srTargetZone, topContextAt, confirmTop,
    btiTrendSeries, btiAggregateCandles, btiRegime, btiScoreSetup, btiPlan,
    btiSetupOutcome, btiTradeR, btiFindSetups, btiMetrics, btiBacktest, btiCompareTiming,
    srPivots, srEpisodes, srBuildZones, srVolumeProfile, srMtfZones, srConfluence2, srTargetZone2, srEqualExtremes, srCompareSystems,
    WYCK_CFG, wyckMachine, wyckBacktest, wyckCompare, wyckNarrative, wyckClimaxAt,
    WYCK_TF_MIN, wyckSpringLife, wyckSpringQuality, wyckSpringBucketKey, wyckSizePosition, wyckLevels, wyckHunterPlan, wyckMtfScan, wyckSpringCalibration, wyckTakerCvd, wyckOiContext, wyckFundingContext, wyckLsContext,
    wyckSpringSubtype, wyckLooseSprings, wyckSpringOps,
  };
}
