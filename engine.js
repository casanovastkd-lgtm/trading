/*
 * engine.js — WYCKOFF HUNTER AI
 * Motor causal de estrutura de Wyckoff (acumulação/distribuição, fases A–E,
 * Springs/UTADs), Hunter de Springs (ciclo de vida, qualidade causal, planos
 * TP1/TP2/TP3 com sizing), Spring Ops em tempo real, varredura MTF e
 * contexto de liquidez. Decisões somente sobre velas FECHADAS; dados
 * públicos da Binance. Análise/paper trading — sem ordens automáticas.
 */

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

// Indicadores mínimos do motor Wyckoff: ATR(14) por SMA dos TR + EMA20.
// Mesma matemática usada pelo motor desde a v25, sem RSI/BB/MACD.
// RSI(14) de Wilder — causal (usa somente candles <= i). Base das divergências.
function wyckRsi(candles, period) {
  const p = period || 14;
  const out = new Array(candles.length).fill(null);
  if (!candles || candles.length <= p) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= p; i++) {
    const d = candles[i].close - candles[i - 1].close;
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= p; loss /= p;
  out[p] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = p + 1; i < candles.length; i++) {
    const d = candles[i].close - candles[i - 1].close;
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    gain = (gain * (p - 1) + g) / p;
    loss = (loss * (p - 1) + l) / p;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

function wyckIndicators(candles) {
  const closes = candles.map(c => c.close);
  return {
    atr: atrSMA(candles, 14),
    ema20: ema(closes, 20),
    rsi: wyckRsi(candles, 14),
  };
}

function wyckRegime(candles, ind, idx) {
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

function wyckTradeR(setup, exitPrice, feePct) {
  const risk = Math.abs(setup.entry - setup.stop);
  if (!risk || exitPrice == null) return null;
  const sgn = setup.dir === 'LONG' ? 1 : -1;
  const grossR = sgn * (exitPrice - setup.entry) / risk;
  const costR = ((feePct == null ? 0.14 : feePct) / 100 * setup.entry) / risk;
  return +(grossR - costR).toFixed(4);
}

function wyckMetrics(trades) {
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
  const ind = wyckIndicators(candles);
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
      setup.r = oc.exitPrice != null ? wyckTradeR(setup, oc.exitPrice, o.feePct) : null;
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
  // Divergências RSI causais (pivôs confirmados) como confluência do Spring:
  // só contam se conhecidas até o teste (ou o retorno, se não testado).
  try {
    const divsAll = wyckRsiDivergences(candles);
    springs.forEach(rec => {
      const upTo = rec.testedIdx != null ? rec.testedIdx : rec.confirmIdx;
      const d = latestDivergence(divsAll, rec.side === 'ACC' ? 'LONG' : 'SHORT', rec.confirmIdx - 24, upTo);
      rec.rsiDiv = d ? d.kind : null;
      rec.rsiDivIdx = d ? d.knownAtIdx : null;
    });
  } catch (e) {}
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
  ['LONG', 'SHORT'].forEach(d => { byDir[d] = wyckMetrics(closed.filter(t => t.dir === d)); });
  [...new Set(closed.map(t => t.kind))].forEach(k => { byKind[k] = wyckMetrics(closed.filter(t => t.kind === k)); });
  const half = Math.floor(closed.length / 2);
  return {
    setups: m.setups.length, trades: closed.length, metrics: wyckMetrics(closed),
    byDir, byKind, firstHalf: wyckMetrics(closed.slice(0, half)), secondHalf: wyckMetrics(closed.slice(half)),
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
  if (rec.rsiDiv && rec.rsiDiv.indexOf('REGULAR') === 0) s += 10;
  else if (rec.rsiDiv && rec.rsiDiv.indexOf('OCULTA') === 0) s += 5;
  if (rec.rsiDivOpp) s -= 10; // divergência contrária ativa na janela (adoção V6.2): cautela
  if (rec.closeLoc != null) s += Math.round(Math.max(0, Math.min(1, (rec.closeLoc - 0.5) / 0.4)) * 10); // rejeição: fechamento na ponta favorável do candle de confirmação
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
  const ind = wyckIndicators(candles);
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
    if (rec.rsiDiv) plan.justification.push('Divergência RSI ' + rec.rsiDiv.toLowerCase().replace('_', ' ') + ' em pivôs confirmados até o teste — confluência causal, não gatilho isolado.');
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
    modB.status = 'EM FORMAÇÃO'; modB.note = 'Aguardando teste da zona em até 6 barras, sem undercut e com volume menor — entrada/stop/alvos aparecem só quando validar.';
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
  if (primary && primary.levels) {
    const raNow = Math.abs(primary.levels.entry - primary.levels.stop) / atrAt(candles.length - 1);
    if (raNow > 3) plan.justification.push('⚠️ Risco da modalidade principal acima de 3×ATR (' + raNow.toFixed(1) + '×ATR) — filtro de risco: trate como não operacional ou reduza a exposição.');
    if (primary.levels.rr1 != null && primary.levels.rr1 < 1) plan.justification.push('⚠️ Espaço até o primeiro alvo (borda oposta) abaixo de 1R (' + primary.levels.rr1 + 'R) — recompensa do TP1 curta perto do risco.');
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
    Object.keys(by).forEach(k => { out[k] = wyckMetrics(by[k]); });
    return out;
  };
  const wrap = arr => wyckMetrics(arr.map(j => j.setup));
  return { n: joined.length, cutoffIdx: cut, train: agg(joined.slice(0, cut)), test: agg(joined.slice(cut)), overallTrain: wrap(joined.slice(0, cut)), overallTest: wrap(joined.slice(cut)) };
}
// Scanner multitemporal: radar por TF + resposta "qual é a estrutura
// predominante" + alinhamentos + score de confluência (contexto, não
// probabilidade). opts: {hunter (plano do TF em tela), liquidityScore (0-10)}.
function wyckMtfScan(seriesByTf, opts) {
  const o = opts || {};
  const rows = [];
  Object.keys(seriesByTf || {}).forEach(tf => {
    const cs = seriesByTf[tf];
    const base = { tf, minutes: WYCK_TF_MIN[tf] || 60, cond: 'SEM DADOS', side: null, phase: null, springLife: null, springVolRel: null, springType: null, lastEvent: null, bars: 0, trend: 'NEUTRO', top: null, bot: null, time: 0, lastOp: null, opsActive: 0 };
    if (!cs || cs.length < 90) { rows.push(base); return; }
    let trend = 'NEUTRO';
    try { const rg = wyckRegime(cs, wyckIndicators(cs), cs.length - 1); if (rg) trend = rg.regime === 'UPTREND' ? 'ALTA' : rg.regime === 'DOWNTREND' ? 'BAIXA' : 'NEUTRO'; } catch (e) {}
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
        opsActive = oo.ops.filter(x => x.status === 'ATIVO').length; // <=1: disciplina de uma posição (v32)
        lastOp = oo.activeOp || (oo.ops.filter(x => x.status !== 'NAO_ASSUMIDA').pop() || null);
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
  const ind = wyckIndicators(candles);
  const volRelAt = i => { const va = wyckVolAvg(candles, i, 20); return va > 0 ? (candles[i].volume || 0) / va : 0; };
  const divsAll = wyckRsiDivergences(candles);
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
      const kConfL = candles[confIdx];
      const kRngL = (kConfL.high - kConfL.low) || 1;
      const closeLocL = dir === 'LONG' ? (kConfL.close - kConfL.low) / kRngL : (kConfL.high - kConfL.close) / kRngL;
      const divOppL = (latestDivergence(divsAll, dir === 'LONG' ? 'SHORT' : 'LONG', confIdx - 24, confIdx) || {}).kind || null;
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
        status: oc.status, r: oc.exitPrice != null ? wyckTradeR(setup, oc.exitPrice, o.feePct) : null,
        maeR: oc.maeR, mfeR: oc.mfeR, exitIdx: oc.exitIdx, life: oc.status === 'INVALIDADO' ? 'INVALIDADO' : 'CONFIRMADO',
        rsiDiv: (latestDivergence(divsAll, dir, confIdx - 24, confIdx) || {}).kind || null,
        rsiDivOpp: divOppL,
        closeLoc: +closeLocL.toFixed(2),
        rsiAt: ind.rsi[confIdx] != null ? +ind.rsi[confIdx].toFixed(1) : null,
        quality: wyckSpringQuality({ penAtr, volRel: vr, type: vr < 1.0 ? 1 : vr <= 1.5 ? 2 : 3, closeBackBars: confIdx - i, testedIdx: null, strengthIdx: null, rsiDiv: (latestDivergence(divsAll, dir, confIdx - 24, confIdx) || {}).kind || null, rsiDivOpp: divOppL, closeLoc: closeLocL }),
        riskAtr: +(risk / atr).toFixed(2), riskBlocked: (risk / atr) > 3,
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
  const out = { ops: [], springs: [], state: null, activeOp: null };
  if (!candles || candles.length < 90) return out;
  const m = o._m || wyckMachine(candles, { entryMode: 'CD', withOutcome: false, feePct: o.feePct });
  out.state = m.state;
  out.springs = m.springs || [];
  const ind = wyckIndicators(candles);
  const divsAllW = wyckRsiDivergences(candles);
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
    const kConfR = candles[rec.confirmIdx];
    const kRngR = kConfR ? ((kConfR.high - kConfR.low) || 1) : 1;
    const closeLocR = kConfR ? (acc ? (kConfR.close - kConfR.low) / kRngR : (kConfR.high - kConfR.close) / kRngR) : null;
    const divOppR = (latestDivergence(divsAllW, acc ? 'SHORT' : 'LONG', entryIdx - 24, entryIdx) || {}).kind || null;
    out.ops.push({
      kind: tested ? (acc ? 'SPRING_TEST' : 'UTAD_TEST') : (acc ? 'SPRING_A' : 'UTAD_A'),
      springKind: acc ? 'SPRING' : 'UTAD', dir,
      structure: rec.context === 'REACC' ? 'REACC' : rec.context === 'REDIST' ? 'REDIST' : 'RANGE',
      subtype: rec.subtype || wyckSpringSubtype(rec.penAtr, rec.volRel),
      modality: tested ? 'B' : 'A',
      confirmIdx: rec.confirmIdx, confirmTime: candles[rec.confirmIdx].time, entryIdx,
      time: candles[entryIdx].time, extreme: rec.extreme, penAtr: rec.penAtr, volRel: rec.volRel,
      entry: lv.entry, stop: lv.stop, tp1: lv.tp1, tp2: lv.tp2, tp3: lv.tp3, rr1: lv.rr1, rr2: lv.rr2, rr3: lv.rr3,
      status: oc.status, r: oc.exitPrice != null ? wyckTradeR(setup, oc.exitPrice, o.feePct) : null,
      maeR: oc.maeR, mfeR: oc.mfeR, exitIdx: oc.exitIdx, life: wyckSpringLife(rec),
      rsiDiv: rec.rsiDiv || null,
      rsiDivOpp: divOppR,
      closeLoc: closeLocR != null ? +closeLocR.toFixed(2) : null,
      quality: wyckSpringQuality(Object.assign({}, rec, { closeLoc: closeLocR, rsiDivOpp: divOppR })),
      rsiAt: ind.rsi[entryIdx] != null ? +ind.rsi[entryIdx].toFixed(1) : null,
      riskAtr: +(Math.abs(lv.entry - lv.stop) / atrAt(entryIdx)).toFixed(2), riskBlocked: (Math.abs(lv.entry - lv.stop) / atrAt(entryIdx)) > 3,
    });
  });
  out.ops = out.ops.concat(wyckLooseSprings(candles, o));
  // Canal adaptativo (V5.1): varreduras contra a regressão de 48 barras, com
  // limites congelados da barra anterior.
  out.ops = out.ops.concat(wyckChannelSprings(candles, o));
  // --- Disciplina de carteira (v32): UMA operação por vez por TF. ---
  // (a) Dedup entre motores: o mesmo evento físico visto por range, canal e
  //     avulso conta UMA vez (prioridade: range > canal > avulso).
  // (b) Expiração temporal: op ATIVA sem stop/TP3 em `lifeBars` barras vira
  //     EXPIRADA (saída no fechamento; nem W nem L) — posição morta não trava
  //     o livro para sempre nem fica "ativa" até o fim da série.
  // (c) Sobreposição: sinal que dispara com posição assumida ainda aberta
  //     vira NAO_ASSUMIDA (só jornal: fora do W/L, nunca ATIVA). INVALIDADO
  //     não ocupa a vaga. Resultado: no máximo 1 op ATIVA por TF.
  // (d) Portão de risco (V6.2 maxStop): stop >3×ATR recusa a operação —
  //     NAO_ASSUMIDA com blockReason, fora do W/L (substitui a anotação v30).
  const prioOf = op => op.structure === 'CANAL' ? 1 : op.structure === 'AVULSO' ? 2 : 0;
  const confOf = op => op.confirmIdx != null ? op.confirmIdx : op.entryIdx;
  const kept = [];
  out.ops.slice().sort((x, y) => (prioOf(x) - prioOf(y)) || (x.time - y.time)).forEach(op => {
    const dup = kept.some(x => x.dir === op.dir && (
      Math.abs(confOf(x) - confOf(op)) <= 3 ||
      (op.eventIdx != null && Math.abs(confOf(x) - op.eventIdx) <= 3) ||
      (x.eventIdx != null && Math.abs(confOf(op) - x.eventIdx) <= 3)));
    if (!dup) kept.push(op);
  });
  const lifeBars = o.lifeBars || 60;
  const nC = candles.length;
  kept.forEach(op => {
    if (op.status === 'ATIVO' && op.entryIdx != null && op.entryIdx + lifeBars < nC - 1) {
      op.status = 'EXPIRADA';
      op.exitIdx = op.entryIdx + lifeBars;
      op.exitPrice = candles[op.exitIdx].close;
      op.r = wyckTradeR({ dir: op.dir, entry: op.entry, stop: op.stop }, op.exitPrice, o.feePct != null ? o.feePct : 0.14);
    }
  });
  kept.sort((x, y) => ((x.entryIdx != null ? x.entryIdx : x.confirmIdx) - (y.entryIdx != null ? y.entryIdx : y.confirmIdx)) || (prioOf(x) - prioOf(y)));
  let busyUntil = -1, busyOp = null;
  kept.forEach(op => {
    if (op.status === 'INVALIDADO') return; // nunca foi posição: não ocupa nem bloqueia
    const eIdx = op.entryIdx != null ? op.entryIdx : op.confirmIdx;
    if (op.riskBlocked) { // stop >3×ATR: recusa registrada (não ocupa a vaga)
      op.rawStatus = op.status;
      op.status = 'NAO_ASSUMIDA';
      op.blockedBy = null;
      op.blockReason = 'risco >3×ATR recusado';
      return;
    }
    if (eIdx < busyUntil) {
      op.rawStatus = op.status;
      op.status = 'NAO_ASSUMIDA';
      op.blockedBy = busyOp ? busyOp.time : null;
      op.blockReason = 'posição já ocupada';
    } else {
      busyUntil = op.exitIdx != null ? op.exitIdx : nC - 1;
      busyOp = op;
    }
  });
  out.ops = kept;
  out.activeOp = out.ops.find(x => x.status === 'ATIVO') || null;
  return out;
}


// ---------------------------------------------------------------------------
// WYCKOFF HUNTER PRO (V5.1) — divergências RSI causais + canal adaptativo.
// Divergências usam pivôs L=4/R=4 CONFIRMADOS (conhecidos em pivô+4): nunca
// olham o futuro. São confluência — não gatilho isolado nem autorização.
// ---------------------------------------------------------------------------
function wyckRsiDivergences(candles, opts) {
  const o = Object.assign({ period: 14, left: 4, right: 4, maxBars: 60, minRsiDiff: 2 }, opts || {});
  const out = [];
  if (!candles || candles.length < 60) return out;
  const rsiArr = wyckRsi(candles, o.period);
  const lows = [], highs = [];
  for (let p = o.left; p < candles.length - o.right; p++) {
    if (rsiArr[p] == null) continue;
    let isLo = true, isHi = true;
    for (let j = p - o.left; j <= p + o.right && (isLo || isHi); j++) {
      if (candles[j].low < candles[p].low) isLo = false;
      if (candles[j].high > candles[p].high) isHi = false;
    }
    if (isLo) lows.push({ idx: p, price: candles[p].low, rsi: rsiArr[p] });
    else if (isHi) highs.push({ idx: p, price: candles[p].high, rsi: rsiArr[p] });
  }
  const emit = (kind, dir, a, b) => out.push({
    kind, dir, pivotIdx: b.idx, prevIdx: a.idx, knownAtIdx: b.idx + o.right,
    knownAtTime: candles[b.idx + o.right].time,
  });
  for (let i = 1; i < lows.length; i++) {
    const a = lows[i - 1], b = lows[i];
    if (b.idx - a.idx > o.maxBars) continue; // teto V6.2: pivôs distantes demais não formam divergência
    if (b.price < a.price && b.rsi - a.rsi > o.minRsiDiff) emit('REGULAR_ALTA', 'LONG', a, b);
    else if (b.price > a.price && a.rsi - b.rsi > o.minRsiDiff) emit('OCULTA_ALTA', 'LONG', a, b);
  }
  for (let i = 1; i < highs.length; i++) {
    const a = highs[i - 1], b = highs[i];
    if (b.idx - a.idx > o.maxBars) continue;
    if (b.price > a.price && a.rsi - b.rsi > o.minRsiDiff) emit('REGULAR_BAIXA', 'SHORT', a, b);
    else if (b.price < a.price && b.rsi - a.rsi > o.minRsiDiff) emit('OCULTA_BAIXA', 'SHORT', a, b);
  }
  return out.sort((x, y) => x.knownAtIdx - y.knownAtIdx);
}
function latestDivergence(divs, dir, fromIdx, toIdx) {
  let best = null;
  (divs || []).forEach(d => {
    if (d.dir === dir && d.knownAtIdx >= fromIdx && d.knownAtIdx <= toIdx) best = d;
  });
  return best;
}
// Canal adaptativo por regressão linear (V5.1): janela causal de `len` barras
// ANTERIORES a idx — a barra avaliada nunca define o próprio limite. Limites =
// reta ajustada no fim da janela ± desvio dos resíduos, com largura mínima
// total de 2×ATR. Validade estrutural (doc original): largura bruta entre
// 2×ATR e 14×ATR e >=2 contatos por limite em ±0,30×ATR. `classe` é apenas
// geometria da inclinação (HORIZONTAL/ASCENDENTE/DESCENDENTE/IRREGULAR) —
// não comprova fase Wyckoff. atrArr opcional: usa ATR[idx-1] como referência.
function wyckAdaptiveChannel(candles, idx, len, atrArr) {
  const W = len || 48;
  if (!candles || idx < W || idx > candles.length) return null;
  const fit = vals => {
    const n = vals.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let j = 0; j < n; j++) { sx += j; sy += vals[j]; sxx += j * j; sxy += j * vals[j]; }
    const den = n * sxx - sx * sx;
    const b = den ? (n * sxy - sx * sy) / den : 0;
    const a = (sy - b * sx) / n;
    let ss = 0;
    for (let j = 0; j < n; j++) { const r = vals[j] - (a + b * j); ss += r * r; }
    return { end: a + b * (n - 1), sd: Math.sqrt(ss / n), b };
  };
  const hi = [], lo = [];
  for (let j = idx - W; j < idx; j++) { hi.push(candles[j].high); lo.push(candles[j].low); }
  const fh = fit(hi), fl = fit(lo);
  const rawUpper = fh.end + fh.sd, rawLower = fl.end - fl.sd;
  let upper = rawUpper, lower = rawLower;
  const atrRef = atrArr && atrArr[idx - 1] > 0 ? atrArr[idx - 1] : null;
  if (atrRef) {
    const mid = (upper + lower) / 2, half = (upper - lower) / 2, minHalf = 1.0 * atrRef;
    if (half < minHalf) { upper = mid + minHalf; lower = mid - minHalf; }
  }
  let contactsLo = 0, contactsHi = 0, widthAtr = null, classe = 'IRREGULAR';
  if (atrRef) {
    widthAtr = +((rawUpper - rawLower) / atrRef).toFixed(2);
    for (let j = idx - W; j < idx; j++) {
      if (Math.abs(candles[j].low - lower) <= 0.30 * atrRef) contactsLo++;
      if (Math.abs(candles[j].high - upper) <= 0.30 * atrRef) contactsHi++;
    }
    const dUp = fh.b * W / atrRef, dLo = fl.b * W / atrRef;
    if (dUp * dLo < 0 && Math.abs(dUp - dLo) > 1.5) classe = 'IRREGULAR';
    else {
      const drift = (dUp + dLo) / 2;
      classe = drift > 0.75 ? 'ASCENDENTE' : drift < -0.75 ? 'DESCENDENTE' : 'HORIZONTAL';
    }
  }
  const valid = atrRef != null && widthAtr >= 2 && widthAtr <= 14 && contactsLo >= 2 && contactsHi >= 2;
  return { idx, upper: +upper.toFixed(2), lower: +lower.toFixed(2), upperFit: +fh.end.toFixed(2), lowerFit: +fl.end.toFixed(2), widthAtr, contactsLo, contactsHi, classe, valid };
}
// Springs/UTADs contra o canal adaptativo — fluxo V5.1 completo:
// estrutura válida -> varredura além do limite congelado (penetração entre
// 0,35×ATR e 1×ATR, fechamento de volta em ≤3 barras) -> TESTE em até 12
// barras (mínima acima da extrema do evento, aproximação do limite em
// 0,5×ATR, fechamento de volta, volume <120% da média de 20) -> confirmação
// em até 8 barras (fechamento além da extrema do candle de teste). Sem teste
// ou sem confirmação o evento expira sem operação. Stop além da extrema
// (buffer 0,25×ATR, piso 0,75×ATR); alvos pela altura do canal (fallback 2R).
function wyckChannelSprings(candles, opts) {
  const o = Object.assign({ len: 48, maxPenAtr: 1.0, minPenAtr: 0.35, closeBackBars: 3, testWindow: 12, confirmWindow: 8, feePct: 0.14 }, opts || {});
  const ops = [];
  const n = candles ? candles.length : 0;
  if (!candles || n < 90) return ops;
  const ind = wyckIndicators(candles);
  const divsAll = wyckRsiDivergences(candles);
  const volRelAt = i => { const va = wyckVolAvg(candles, i, 20); return va > 0 ? (candles[i].volume || 0) / va : 0; };
  const lastEvent = { LONG: -99, SHORT: -99 };
  for (let i = o.len; i < n; i++) {
    const atr = ind.atr[i] || 0;
    if (!(atr > 0)) continue;
    const ch = wyckAdaptiveChannel(candles, i, o.len, ind.atr);
    if (!ch || !ch.valid) continue;
    ['LONG', 'SHORT'].forEach(dir => {
      if (i - lastEvent[dir] < 12) return;
      const sign = dir === 'LONG' ? 1 : -1;
      const limit = dir === 'LONG' ? ch.lower : ch.upper;
      const c = candles[i];
      const pen = dir === 'LONG' ? limit - c.low : c.high - limit;
      if (!(pen > o.minPenAtr * atr && pen <= o.maxPenAtr * atr)) return;
      let confBackIdx = -1;
      for (let j = i; j <= Math.min(n - 1, i + o.closeBackBars); j++) {
        const back = dir === 'LONG' ? candles[j].close >= limit : candles[j].close <= limit;
        if (back) { confBackIdx = j; break; }
        const deeper = dir === 'LONG' ? candles[j].low < limit - o.maxPenAtr * atr : candles[j].high > limit + o.maxPenAtr * atr;
        if (deeper) break;
      }
      if (confBackIdx < 0) return;
      lastEvent[dir] = i;
      const extreme = dir === 'LONG'
        ? Math.min.apply(null, candles.slice(i, confBackIdx + 1).map(k => k.low))
        : Math.max.apply(null, candles.slice(i, confBackIdx + 1).map(k => k.high));
      const vr = Math.max.apply(null, candles.slice(i, confBackIdx + 1).map((k2, ix) => volRelAt(i + ix)));
      const penAtr = Math.abs(limit - extreme) / atr;
      // TESTE (até 12 barras do evento)
      let testIdx = -1;
      for (let t = confBackIdx + 1; t <= Math.min(n - 1, i + o.testWindow); t++) {
        const k = candles[t], aT = ind.atr[t] || atr;
        const higherLow = dir === 'LONG' ? k.low > extreme : k.high < extreme;
        const approach = dir === 'LONG' ? k.low <= limit + 0.5 * aT : k.high >= limit - 0.5 * aT;
        const backIn = dir === 'LONG' ? k.close >= limit : k.close <= limit;
        if (higherLow && approach && backIn && volRelAt(t) < 1.2) { testIdx = t; break; }
      }
      if (testIdx < 0) return; // sem teste na janela: evento expira
      // CONFIRMAÇÃO (até 8 barras): fechar além da extrema do candle de teste
      let confIdx = -1;
      for (let j = testIdx + 1; j <= Math.min(n - 1, testIdx + o.confirmWindow); j++) {
        const broke = dir === 'LONG' ? candles[j].close > candles[testIdx].high : candles[j].close < candles[testIdx].low;
        if (broke) { confIdx = j; break; }
      }
      if (confIdx < 0) return; // teste sem confirmação: expira
      const aE = ind.atr[confIdx] || atr;
      const entry0 = candles[confIdx].close;
      let stop0 = dir === 'LONG' ? extreme - 0.25 * aE : extreme + 0.25 * aE;
      const mr = 0.75 * aE;
      if (Math.abs(entry0 - stop0) < mr) stop0 = entry0 - sign * mr;
      const risk = Math.abs(entry0 - stop0) || 1;
      const height = Math.abs(ch.upper - ch.lower);
      let tp3 = dir === 'LONG' ? entry0 + height : entry0 - height;
      if (!(Math.abs(tp3 - entry0) / risk >= 1.5)) tp3 = entry0 + sign * 2 * risk;
      let tp1 = dir === 'LONG' ? ch.upper : ch.lower;
      if (dir === 'LONG' ? (tp1 <= entry0 || tp1 >= tp3) : (tp1 >= entry0 || tp1 <= tp3)) tp1 = entry0 + sign * 0.38 * Math.abs(tp3 - entry0);
      let tp2 = entry0 + sign * 0.66 * Math.abs(tp3 - entry0);
      if (dir === 'LONG' ? tp2 <= tp1 : tp2 >= tp1) tp2 = (tp1 + tp3) / 2;
      const divKind = (latestDivergence(divsAll, dir, confIdx - 24, confIdx) || {}).kind || null;
      const kConfC = candles[confIdx];
      const kRngC = (kConfC.high - kConfC.low) || 1;
      const closeLocC = dir === 'LONG' ? (kConfC.close - kConfC.low) / kRngC : (kConfC.high - kConfC.close) / kRngC;
      const divOppC = (latestDivergence(divsAll, dir === 'LONG' ? 'SHORT' : 'LONG', confIdx - 24, confIdx) || {}).kind || null;
      const chaseAtrC = dir === 'LONG' ? (entry0 - candles[testIdx].high) / aE : (candles[testIdx].low - entry0) / aE;
      const setup = {
        dir, kind: dir === 'LONG' ? 'SPRING_CANAL' : 'UTAD_CANAL',
        entry: +entry0.toFixed(2), stop: +stop0.toFixed(2), target: +tp3.toFixed(2),
        fillIdx: confIdx, confirmIdx: confIdx, time: candles[confIdx].time,
      };
      const oc = wyckOutcome(candles, setup);
      ops.push({
        kind: setup.kind, springKind: dir === 'LONG' ? 'SPRING' : 'UTAD', dir,
        structure: 'CANAL', subtype: wyckSpringSubtype(penAtr, vr), modality: 'B',
        eventIdx: i, testIdx, confirmIdx: confIdx, confirmTime: candles[confIdx].time, entryIdx: confIdx,
        time: setup.time, extreme: +extreme.toFixed(2), penAtr: +penAtr.toFixed(3), volRel: +vr.toFixed(2),
        canalLimite: +limit.toFixed(2),
        entry: setup.entry, stop: setup.stop, tp1: +tp1.toFixed(2), tp2: +tp2.toFixed(2), tp3: +tp3.toFixed(2),
        rr1: +(Math.abs(tp1 - entry0) / risk).toFixed(2), rr2: +(Math.abs(tp2 - entry0) / risk).toFixed(2), rr3: +(Math.abs(tp3 - entry0) / risk).toFixed(2),
        status: oc.status, r: oc.exitPrice != null ? wyckTradeR(setup, oc.exitPrice, o.feePct) : null,
        maeR: oc.maeR, mfeR: oc.mfeR, exitIdx: oc.exitIdx, life: oc.status === 'INVALIDADO' ? 'INVALIDADO' : 'CONFIRMADO',
        rsiDiv: divKind,
        rsiDivOpp: divOppC,
        closeLoc: +closeLocC.toFixed(2),
        chaseAtr: +chaseAtrC.toFixed(2),
        rsiAt: ind.rsi[confIdx] != null ? +ind.rsi[confIdx].toFixed(1) : null,
        quality: wyckSpringQuality({ penAtr, volRel: vr, type: vr < 1.0 ? 1 : vr <= 1.5 ? 2 : 3, closeBackBars: confBackIdx - i, testedIdx: testIdx, strengthIdx: null, rsiDiv: divKind, rsiDivOpp: divOppC, closeLoc: closeLocC }),
        riskAtr: +(risk / aE).toFixed(2), riskBlocked: (risk / aE) > 3,
      });
    });
  }
  return ops.sort((x, y) => x.time - y.time);
}
// Níveis provisórios (V6.2): sem faixa validada, a referência causal é o
// último pivô confirmado (L/R=4, conhecido em pivô+4) de cada lado; sem
// pivôs, extremos rolantes das últimas `lookback` barras fechadas. É VIGIA,
// não estrutura — largura mínima de 1×ATR e nunca substitui o range da máquina.
function wyckProvisionalLevels(candles, opts) {
  const o = Object.assign({ pivLen: 4, lookback: 24 }, opts || {});
  if (!candles || candles.length < 30) return null;
  const n = candles.length;
  const atr = wyckIndicators(candles).atr[n - 1] || 0;
  if (!(atr > 0)) return null;
  let hiP = null, loP = null, hiIdx = -1, loIdx = -1;
  for (let p = o.pivLen; p < n - o.pivLen; p++) {
    let isLo = true, isHi = true;
    for (let j = p - o.pivLen; j <= p + o.pivLen && (isLo || isHi); j++) {
      if (candles[j].low < candles[p].low) isLo = false;
      if (candles[j].high > candles[p].high) isHi = false;
    }
    if (isHi) { hiP = candles[p].high; hiIdx = p; }
    else if (isLo) { loP = candles[p].low; loIdx = p; }
  }
  let source = 'pivôs confirmados';
  if (hiP == null || loP == null) {
    const w = candles.slice(Math.max(0, n - 1 - o.lookback), n - 1);
    if (w.length < 5) return null;
    hiP = Math.max.apply(null, w.map(k => k.high)); hiIdx = Math.max(0, n - 1 - o.lookback);
    loP = Math.min.apply(null, w.map(k => k.low)); loIdx = Math.max(0, n - 1 - o.lookback);
    source = 'extremos rolantes';
  }
  if (!(hiP != null && loP != null && hiP > loP) || (hiP - loP) < 1.0 * atr) return null;
  return { high: +hiP.toFixed(2), low: +loP.toFixed(2), highIdx: hiIdx, lowIdx: loIdx, widthAtr: +((hiP - loP) / atr).toFixed(2), source };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fetchKlines, fetchTicker24h, ema, atrSMA, wyckIndicators,
    wyckRegime, wyckTradeR, wyckMetrics,
    WYCK_CFG, wyckMachine, wyckBacktest, wyckCompare, wyckNarrative, wyckClimaxAt,
    WYCK_TF_MIN, wyckSpringLife, wyckSpringQuality, wyckSpringBucketKey, wyckSizePosition, wyckLevels, wyckHunterPlan, wyckMtfScan, wyckSpringCalibration, wyckTakerCvd, wyckOiContext, wyckFundingContext, wyckLsContext,
    wyckSpringSubtype, wyckLooseSprings, wyckSpringOps, wyckRsi, wyckRsiDivergences, wyckAdaptiveChannel, wyckChannelSprings, wyckProvisionalLevels,
  };
}
