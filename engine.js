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
  const bases = ['https://api.binance.com', 'https://data-api.binance.vision'];
  let lastErr = null;
  for (const base of bases) {
    try {
      const raw = await fetchJsonTimeout(`${base}/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`);
      return raw.map(k => ({
        time: k[0],
        open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
      }));
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Falha ao buscar klines da Binance');
}

async function fetchTicker24h(symbol) {
  const bases = ['https://api.binance.com', 'https://data-api.binance.vision'];
  let lastErr = null;
  for (const base of bases) {
    try {
      const t = await fetchJsonTimeout(`${base}/api/v3/ticker/24hr?symbol=${symbol}`);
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
// POI — entrada no meio da zona (consequent encroachment, 50%)
// --------------------------------------------------------------------------
function findPoi(candles, trend) {
  const n = candles.length;
  const last = candles[n - 1];
  const price = last.close;
  const atr = last.atr || price * 0.003;
  const cands = [];

  // Estado da zona em relação ao preço AGORA:
  //  - 'inside': preço dentro da zona (momento de entrada imediata)
  //  - 'ahead' : preço ainda não chegou (aguardando pullback)
  //  - 'reacted': preço já tocou a zona nas últimas 40 velas e já reagiu/saiu (momento passou)
  //  - 'passed' : preço já atravessou a zona (consumida)
  function zoneState(idx, top, bottom, dirSign) {
    if (price >= bottom && price <= top) return 'inside';
    let lastInside = -1;
    for (let k = idx + 1; k < n; k++) {
      if (candles[k].low <= top && candles[k].high >= bottom) lastInside = k;
    }
    const beyond = dirSign === 1 ? price > top + 0.5 * atr : price < bottom - 0.5 * atr;
    if (lastInside >= 0 && n - 1 - lastInside < 40 && beyond) return 'reacted';
    if (dirSign === 1 ? price < bottom : price > top) return 'passed';
    return 'ahead';
  }

  function push(kind, dir, dirSign, idx, top, bottom) {
    const st = zoneState(idx, top, bottom, dirSign);
    if (st === 'reacted' || st === 'passed') return; // zona gasta: o momento já passou
    const distZone = st === 'inside' ? 0 : Math.abs(price - (dirSign === 1 ? top : bottom));
    cands.push({
      direction: dir, kind, index: idx, state: st, distZone,
      entry: (top + bottom) / 2, top, bottom,
    });
  }

  candles.forEach((c, idx) => {
    if (c.ob && !c.obMit) {
      if (trend === 'ALTA' && c.ob === 1) push('Order Block', 'LONG', 1, idx, c.obTop, c.obBottom);
      else if (trend === 'BAIXA' && c.ob === -1) push('Order Block', 'SHORT', -1, idx, c.obTop, c.obBottom);
    }
    if (c.fvg && !c.fvgMit) {
      if (trend === 'ALTA' && c.fvg === 1) push('FVG', 'LONG', 1, idx, c.fvgTop, c.fvgBottom);
      else if (trend === 'BAIXA' && c.fvg === -1) push('FVG', 'SHORT', -1, idx, c.fvgTop, c.fvgBottom);
    }
  });

  if (!cands.length) return null;
  // Zona mais próxima do preço atual (dentro da zona = distância zero);
  // desempate: Order Block antes de FVG; depois, a mais recente.
  cands.sort((a, b) =>
    a.distZone - b.distZone ||
    (a.kind === 'Order Block' ? 0 : 1) - (b.kind === 'Order Block' ? 0 : 1) ||
    b.index - a.index);
  return cands[0];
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
// Plano de trade + filtro de qualidade (RR ≥ 1:2 obrigatório)
// SL estrutural: além da zona do POI + colchão de 0,5×ATR (lado correto!)
// --------------------------------------------------------------------------
function buildPlan(candles, trend, poi) {
  const last = candles[candles.length - 1];
  const price = last.close, atr = last.atr, rsi = last.rsi;

  if (!poi) {
    return { valid: false, direction: 'NONE',
      boleta: 'AGUARDAR — Sem POI ativo (Order Blocks/FVG já consumidos, atravessados ou distantes).' };
  }
  const dir = poi.direction;
  const inZone = price >= poi.bottom && price <= poi.top;
  let mode, entry;

  if (inZone) {
    // Preço DENTRO da zona agora → entrada imediata a mercado, no preço atual.
    mode = 'NOW'; entry = price;
  } else if (dir === 'LONG') {
    if (price < poi.bottom)
      return { valid: false, direction: 'NONE', boleta: 'AGUARDAR — POI de compra já foi atravessado (o momento passou).' };
    mode = 'LIMIT'; entry = poi.entry;
    const distPct = (price - entry) / price * 100;
    if (price - entry > Math.max(3 * atr, price * 0.02))
      return { valid: false, direction: 'NONE', boleta: `AGUARDAR — POI de compra a ${distPct.toFixed(2)}% do preço atual (distante demais para uma ordem limite útil).` };
  } else {
    if (price > poi.top)
      return { valid: false, direction: 'NONE', boleta: 'AGUARDAR — POI de venda já foi atravessado (o momento passou).' };
    mode = 'LIMIT'; entry = poi.entry;
    const distPct = (entry - price) / price * 100;
    if (entry - price > Math.max(3 * atr, price * 0.02))
      return { valid: false, direction: 'NONE', boleta: `AGUARDAR — POI de venda a ${distPct.toFixed(2)}% do preço atual (distante demais para uma ordem limite útil).` };
  }

  let sl, risk, tp1;
  if (dir === 'LONG') { sl = poi.bottom - atr * 0.5; risk = entry - sl; tp1 = entry + risk; }
  else { sl = poi.top + atr * 0.5; risk = sl - entry; tp1 = entry - risk; }
  if (risk <= 0)
    return { valid: false, direction: 'NONE', boleta: 'AGUARDAR — Zona de interesse inválida (risco zero).' };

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
  const distPct = Math.abs(entry - price) / price * 100;
  return {
    valid: true, direction: dir, order_type: mode === 'NOW' ? 'Mercado' : 'Limite',
    mode, distPct: +distPct.toFixed(2),
    entry, sl, tp1, tp2,
    rr: +rr.toFixed(2), leverage: lev, poi_kind: poi.kind, notes,
  };
}

// --------------------------------------------------------------------------
// Score de confluência (0–100) — qualidade do setup em itens auditáveis
// --------------------------------------------------------------------------
function scoreSetup(res, multi) {
  const { candles, trend, poi, plan } = res;
  const last = candles[candles.length - 1];
  const price = last.close;
  const items = [];
  const structDir = latestStructure(candles, 40);
  const distPoi = poi ? Math.abs(poi.entry - price) / price : null;

  if (!plan.valid) {
    items.push({ label: trend === 'ALTA' ? 'Tendência de alta definida' : trend === 'BAIXA' ? 'Tendência de baixa definida' : 'Tendência indefinida (RANGE)', ok: trend !== 'RANGE' });
    items.push({ label: poi ? `POI (${poi.kind}) a ${(distPoi * 100).toFixed(2)}% do preço` : 'Sem POI ativo (zonas já consumidas ou distantes)', ok: !!poi && distPoi <= 0.03 });
    items.push({ label: 'BOS/CHoCH recente alinhado ao POI', ok: !!poi && ((poi.direction === 'LONG' && structDir === 1) || (poi.direction === 'SHORT' && structDir === -1)) });
    items.push({ label: 'Setup completo com RR ≥ 1:2', ok: false });
    return { valid: false, score: 0, grade: '—', items };
  }

  const dir = plan.direction, s = dir === 'LONG' ? 1 : -1;
  let raw = 0; const MAX = 110;
  const add = (label, pts, max, ok) => { raw += pts; items.push({ label, ok, pts, max }); };

  const structOk = structDir === s;
  add(structOk ? 'BOS/CHoCH recente na direção do trade' : 'Sem BOS/CHoCH recente na direção (estrutura fraca)', structOk ? 25 : 0, 25, structOk);

  let htfOk = 0, htfTot = 0;
  (multi || []).forEach(m => {
    if (m.trend === 'ALTA' || m.trend === 'BAIXA') {
      htfTot++;
      if ((dir === 'LONG' && m.trend === 'ALTA') || (dir === 'SHORT' && m.trend === 'BAIXA')) htfOk++;
    }
  });
  const htfPts = htfTot ? Math.round(20 * htfOk / htfTot) : 0;
  add(htfTot ? `Confluência HTF: ${htfOk}/${htfTot} timeframes maiores alinhados` : 'Confluência HTF indisponível', htfPts, 20, htfTot > 0 && htfOk === htfTot);

  const dPct = distPoi == null ? 1 : distPoi;
  const poiPts = dPct <= 0.002 ? 15 : dPct <= 0.005 ? 10 : dPct <= 0.01 ? 5 : 0;
  add(`POI a ${(dPct * 100).toFixed(2)}% do preço atual`, poiPts, 15, poiPts >= 10);

  const r = last.rsi, rsiOk = r != null && r >= 35 && r <= 65;
  add(`RSI ${r != null ? r.toFixed(0) : '—'} em zona de pullback (35–65)`, rsiOk ? 10 : 0, 10, rsiOk);

  const mh = last.macdHist, macdOk = mh != null && s * mh > 0;
  add(`MACD: histograma ${mh == null ? '—' : mh >= 0 ? 'positivo' : 'negativo'}`, macdOk ? 10 : 0, 10, macdOk);

  const vwOk = last.vwap != null && ((dir === 'LONG' && price > last.vwap) || (dir === 'SHORT' && price < last.vwap));
  add(dir === 'LONG' ? 'Preço acima da VWAP (viés comprador)' : 'Preço abaixo da VWAP (viés vendedor)', vwOk ? 10 : 0, 10, vwOk);

  const rrPts = plan.rr >= 3 ? 10 : plan.rr >= 2.4 ? 6 : 3;
  add(`Risk/Reward 1:${plan.rr.toFixed(2)} até o alvo institucional`, rrPts, 10, plan.rr >= 2.4);

  const swept = candles.slice(-25).some(c => c.liq === -s);
  add('Sweep de liquidez recente contra o trade', swept ? 10 : 0, 10, swept);

  const score = Math.max(0, Math.min(100, Math.round(raw / MAX * 100)));
  const grade = score >= 85 ? 'A+' : score >= 70 ? 'A' : score >= 55 ? 'B' : score >= 40 ? 'C' : 'D';
  return { valid: true, score, grade, items, raw, max: MAX };
}

// --------------------------------------------------------------------------
// Multi-timeframe: tendência dos tempos gráficos maiores
// --------------------------------------------------------------------------
async function multiTfAnalysis(symbol, swing = 5, tfs = ['1h', '4h', '1d']) {
  return Promise.all(tfs.map(async tf => {
    try {
      const c = await fetchKlines(symbol, tf, 300);
      const r = analyze(c, tf, swing);
      return { tf, trend: r.trend, lastClose: r.meta.last_close };
    } catch (e) {
      return { tf, trend: '—', lastClose: null };
    }
  }));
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
    last_close: last.close, rsi: last.rsi, ema50: last.ema, ema20: last.ema20, atr: last.atr,
    bbUpper: last.bbUpper, bbLower: last.bbLower, bbMid: last.bbMid,
    macdHist: last.macdHist, vwap: last.vwap,
    trend, updated: new Date().toLocaleString('pt-BR'),
  };
  return { candles, trend, poi, plan, meta, ema: emaArr, ema20: ema20Arr, bb: bbArr, rsi: rsiArr, macd: m, vwap: vwArr };
}

// --------------------------------------------------------------------------
// Decisão automática: varre os timeframes e escolhe o MELHOR próximo trade.
// Entrada: mapa { tf: resultadoDeAnalyze }. Saída: { chosen, candidates, nearestMiss }.
// --------------------------------------------------------------------------
function pickNextTrade(byTf, symbol) {
  const LADDER = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
  const DECISION_TFS = ['5m', '15m', '30m', '1h', '4h'];
  const candidates = [];
  for (const tf of DECISION_TFS) {
    const r = byTf && byTf[tf];
    if (!r || !r.plan || !r.plan.valid) continue;
    const higher = LADDER.slice(LADDER.indexOf(tf) + 1)
      .map(t => byTf[t]).filter(Boolean)
      .map(x => ({ tf: x.meta.tf, trend: x.trend }));
    const sc = scoreSetup(r, higher);
    candidates.push({
      tf, trend: r.trend, plan: r.plan, poi: r.poi, res: r,
      score: sc.score, grade: sc.grade, scoreItems: sc.items,
      mode: r.plan.mode, distPct: r.plan.distPct, rr: r.plan.rr,
    });
  }
  // Ranking: maior score; desempate: AGORA > PROGRAMADA; mais perto; maior RR.
  candidates.sort((a, b) =>
    b.score - a.score ||
    (a.mode === 'NOW' ? 0 : 1) - (b.mode === 'NOW' ? 0 : 1) ||
    a.distPct - b.distPct ||
    b.rr - a.rr);
  let nearestMiss = null;
  if (!candidates.length && byTf) {
    let bestD = Infinity;
    for (const tf of DECISION_TFS) {
      const r = byTf[tf];
      if (r && r.poi) {
        const d = Math.abs(r.poi.entry - r.meta.last_close) / r.meta.last_close;
        if (d < bestD) { bestD = d; nearestMiss = { tf, kind: r.poi.kind, distPct: d * 100, boleta: r.plan.boleta }; }
      }
    }
  }
  return { symbol, chosen: candidates[0] || null, candidates, nearestMiss };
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
function colheitaSignal(res) {
  if (!res || !res.meta) return null;
  const m = res.meta;
  if (m.rsi == null || m.bbLower == null || m.bbUpper == null) return null;
  const base = { rsi: m.rsi, close: m.last_close, bbLower: m.bbLower, bbUpper: m.bbUpper, ema20: m.ema20 };
  if (m.rsi <= COLH.RSI_LONG && m.last_close < m.bbLower) return { dir: 'LONG', ...base };
  if (m.rsi >= COLH.RSI_SHORT && m.last_close > m.bbUpper) return { dir: 'SHORT', ...base };
  return null;
}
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
function flushSignal(res) {
  if (!res || !res.candles) return null;
  const p = latestFlushPattern(res.candles);
  if (!p || !p.fresh) return null;
  return {
    dir: p.dir === 'DOWN' ? 'LONG' : 'SHORT', close: p.close, rsi: p.rsi,
    source: 'FLUSH', legPct: p.legPct, flushPct: p.flushPct, pattern: p,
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
function extremeSignal(res) {
  if (!res || !res.candles || res.candles.length < 40) return null;
  const candles = res.candles;
  const e = extremeAt(candles, extremeIndicators(candles), candles.length - 1);
  if (!e) return null;
  if (e.triggerOB) return { dir: 'SHORT', close: e.close, rsi: e.rsi, source: 'EXTREMO', side: 'OB', score: e.scoreOB, items: e.itemsOB, z: e.z, stretchPct: e.stretchUpPct };
  if (e.triggerOS) return { dir: 'LONG', close: e.close, rsi: e.rsi, source: 'EXTREMO', side: 'OS', score: e.scoreOS, items: e.itemsOS, z: e.z, stretchPct: e.stretchDnPct };
  return null;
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

// Exporta para testes em Node (inofensivo no navegador).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fetchKlines, fetchTicker24h, analyze, riskCalculator, detectTrend, buildPlan, findPoi,
    macd, vwap, scoreSetup, multiTfAnalysis, pickNextTrade, ema, rsi, atr,
    bollinger, COLH, colheitaSignal, buildLadder, stepQty, ret24h,
    atrSMA, FLUSH_CFG, detectFlushes, latestFlushPattern, flushSignal,
    EXTREMO_CFG, extremeIndicators, extremeAt, extremeSignal, detectExtremeEvents,
  };
}

