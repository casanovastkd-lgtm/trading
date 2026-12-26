/*
 * engine.js — BTC Institutional Vision (Web, sem IA)
 * Análise 100% em código (sem IA). Roda no navegador e busca BTCUSDT na Binance.
 * Port fiel da lógica de analysis_engine.py (SMC + indicadores clássicos).
 */

// --------------------------------------------------------------------------
// Coleta de dados (Binance pública — CORS liberado)
// --------------------------------------------------------------------------
async function fetchKlines(tf, limit) {
  // Tenta o endpoint principal e, se falhar, o espelho público de dados da Binance.
  const bases = ['https://api.binance.com', 'https://data-api.binance.vision'];
  let lastErr = null;
  for (const base of bases) {
    try {
      const url = `${base}/api/v3/klines?symbol=BTCUSDT&interval=${tf}&limit=${limit}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const raw = await res.json();
      return raw.map(k => ({
        time: k[0],
        open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
      }));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Falha ao buscar dados da Binance');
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
  // Mitigação: preço retorna e preenche o gap.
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
  // Mitigação: varredura do POI (preço retorna e "consome" o bloco).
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
// POI
// --------------------------------------------------------------------------
function findPoi(candles, trend, maxDistPct = 0.03) {
  const price = candles[candles.length - 1].close;
  const cands = [];
  candles.forEach((c, idx) => {
    if (c.ob && !c.obMit) {
      if (trend === 'ALTA' && c.ob === 1 && c.obTop < price)
        cands.push({ direction: 'LONG', kind: 'Order Block', index: idx, entry: c.obBottom, top: c.obTop, bottom: c.obBottom });
      else if (trend === 'BAIXA' && c.ob === -1 && c.obBottom > price)
        cands.push({ direction: 'SHORT', kind: 'Order Block', index: idx, entry: c.obTop, top: c.obTop, bottom: c.obBottom });
    }
    if (c.fvg && !c.fvgMit) {
      if (trend === 'ALTA' && c.fvg === 1 && c.fvgTop < price)
        cands.push({ direction: 'LONG', kind: 'FVG', index: idx, entry: c.fvgBottom, top: c.fvgTop, bottom: c.fvgBottom });
      else if (trend === 'BAIXA' && c.fvg === -1 && c.fvgBottom > price)
        cands.push({ direction: 'SHORT', kind: 'FVG', index: idx, entry: c.fvgTop, top: c.fvgTop, bottom: c.fvgBottom });
    }
  });
  if (!cands.length) return null;
  const near = cands.filter(c => Math.abs(c.entry - price) / price <= maxDistPct);
  const pool = near.length ? near : cands;
  pool.sort((a, b) =>
    (a.kind === 'Order Block' ? 0 : 1) - (b.kind === 'Order Block' ? 0 : 1) || a.index - b.index);
  return pool[pool.length - 1];
}

// --------------------------------------------------------------------------
// Alvo (próxima liquidez/estrutura) e estrutura recente
// --------------------------------------------------------------------------
function findTarget(candles, dir, entry) {
  let best = null;
  candles.forEach(c => {
    if (dir === 'LONG' && c.liq === 1 && c.liqLevel > entry) best = best == null ? c.liqLevel : Math.min(best, c.liqLevel);
    if (dir === 'SHORT' && c.liq === -1 && c.liqLevel < entry) best = best == null ? c.liqLevel : Math.max(best, c.liqLevel);
    if (dir === 'LONG' && c.shl === 1 && c.shlLevel > entry) best = best == null ? c.shlLevel : Math.min(best, c.shlLevel);
    if (dir === 'SHORT' && c.shl === -1 && c.shlLevel < entry) best = best == null ? c.shlLevel : Math.max(best, c.shlLevel);
  });
  return best;
}

function latestStructure(candles, window = 60) {
  const start = Math.max(0, candles.length - window);
  for (let i = candles.length - 1; i >= start; i--) {
    if (candles[i].structDir) return candles[i].structDir;
  }
  return null;
}

// --------------------------------------------------------------------------
// Plano de trade + filtro de qualidade
// --------------------------------------------------------------------------
function buildPlan(candles, trend, poi) {
  const last = candles[candles.length - 1];
  const price = last.close, atr = last.atr, rsi = last.rsi;

  if (!poi) {
    return { valid: false, direction: 'NONE',
      boleta: 'AGUARDAR — Sem POI válido (Order Block/FVG) próximo ao preço na direção da tendência.' };
  }
  const dir = poi.direction, entry = poi.entry;
  if (dir === 'LONG' && entry >= price)
    return { valid: false, direction: 'NONE', boleta: 'AGUARDAR — Preço já está acima do POI de compra (sem pullback).' };
  if (dir === 'SHORT' && entry <= price)
    return { valid: false, direction: 'NONE', boleta: 'AGUARDAR — Preço já está abaixo do POI de venda (sem pullback).' };

  let sl, risk, tp1;
  if (dir === 'LONG') { sl = poi.top + atr * 0.5; risk = sl - entry; tp1 = entry + risk; }
  else { sl = poi.bottom - atr * 0.5; risk = entry - sl; tp1 = entry - risk; }

  const target = findTarget(candles, dir, entry);
  let tp2, rr;
  if (target != null) {
    tp2 = target;
    rr = Math.abs(tp2 - entry) / risk;
    if (rr < 2) { tp2 = entry + (dir === 'LONG' ? risk * 2 : -risk * 2); rr = 2; }
  } else {
    tp2 = entry + (dir === 'LONG' ? risk * 2 : -risk * 2); rr = 2;
  }

  const struct = latestStructure(candles);
  const notes = [];
  if (!((struct === 1 && dir === 'LONG') || (struct === -1 && dir === 'SHORT')))
    notes.push('Sem BOS/CHoCH recente na direção do trade — confluência de estrutura fraca.');
  if (dir === 'LONG' && rsi > 75) notes.push(`RSI alto (${rsi.toFixed(0)}) — possível exaustão compradora.`);
  if (dir === 'SHORT' && rsi < 25) notes.push(`RSI baixo (${rsi.toFixed(0)}) — possível exaustão vendedora.`);

  if (rr < 2)
    return { valid: false, direction: 'NONE', boleta: `AGUARDAR — RR ${rr.toFixed(2)} < 1:2. Setup não compensa o risco.` };

  const rPct = risk / entry;
  const lev = rPct < 0.003 ? '10x – 20x' : rPct < 0.006 ? '5x – 10x' : '5x';
  return {
    valid: true, direction: dir, order_type: 'Limite', entry, sl, tp1, tp2,
    rr: +rr.toFixed(2), leverage: lev, poi_kind: poi.kind, notes,
  };
}

// --------------------------------------------------------------------------
// Calculadora de risco
// --------------------------------------------------------------------------
function riskCalculator(balance, riskPct, entry, sl) {
  const riskUsdt = balance * riskPct / 100;
  const perUnit = Math.abs(entry - sl);
  if (perUnit <= 0) return { riskUsdt: 0, sizeBtc: 0, notional: 0, leverage: 0 };
  const sizeBtc = riskUsdt / perUnit;
  const notional = sizeBtc * entry;
  const leverage = notional / balance;
  return { riskUsdt, sizeBtc, notional, leverage };
}

// --------------------------------------------------------------------------
// Orquestração
// --------------------------------------------------------------------------
function analyze(candles, tf = '15m', swing = 5) {
  const close = candles.map(c => c.close);
  const emaArr = ema(close, 50);
  const rsiArr = rsi(close, 14);
  const atrArr = atr(candles, 14);
  candles.forEach((c, i) => {
    c.ema = emaArr[i]; c.rsi = rsiArr[i]; c.atr = atrArr[i];
    c.shl = c.shl || 0; c.fvg = c.fvg || 0; c.ob = c.ob || 0; c.liq = c.liq || 0;
  });
  computeSwing(candles, swing);
  computeFVG(candles);
  computeOB(candles);
  computeLiquidity(candles);
  computeStructure(candles);

  const trend = detectTrend(candles);
  const poi = findPoi(candles, trend);
  const plan = buildPlan(candles, trend, poi);
  const last = candles[candles.length - 1];
  const meta = {
    tf, limit: candles.length,
    last_close: last.close, rsi: last.rsi, ema50: last.ema, atr: last.atr,
    trend, updated: new Date().toLocaleString('pt-BR'),
  };
  return { candles, trend, poi, plan, meta, ema: emaArr, rsi: rsiArr };
}

// Exporta para testes em Node (inofensivo no navegador).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { fetchKlines, analyze, riskCalculator, detectTrend, buildPlan, findPoi };
}
