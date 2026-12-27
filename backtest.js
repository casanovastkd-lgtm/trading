#!/usr/bin/env node
/*
 * backtest.js — backtest histórico do Caçador de Extremos (BTC/USDT 1h)
 *
 * Reusa o MESMO núcleo do app (engine.js): Extremômetro no fechamento,
 * escada retrocarregada, guardas (histerese/cooldown/cascata/diária) e
 * saídas (disjuntor, toque EMA20, trailing, time stop 72h).
 *
 * Uso:
 *   node backtest.js --csv klines1h.csv [--margin 200] [--banca 1000]
 *                    [--fee-entry 0.02 --fee-exit 0.05] [--funding-8h 0]
 *                    [--sens] [--json out.json]
 *   node backtest.js --from 2020-01-01 --to 2026-01-01   (busca na Binance: perp, fallback spot)
 *
 * CSV esperado: time(ms),open,high,low,close,volume (cabeçalho opcional).
 * Convenções conservadoras: dentro da mesma vela, ordem = fills -> disjuntor ->
 * trailing -> EMA20; saída na EMA20 pelo valor da EMA20 da vela do toque.
 */
const fs = require('fs');
const E = require('./engine.js');

const H = 3600000;

function parseArgs(argv) {
  const o = { margin: 200, banca: 1000, feeEntry: 0.02, feeExit: 0.05, funding8h: 0, sens: false, json: null, csv: null, from: '2020-01-01', to: null, symbol: 'BTCUSDT' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = () => parseFloat(argv[++i]);
    if (a === '--csv') o.csv = argv[++i];
    else if (a === '--from') o.from = argv[++i];
    else if (a === '--to') o.to = argv[++i];
    else if (a === '--symbol') o.symbol = argv[++i];
    else if (a === '--margin') o.margin = num();
    else if (a === '--banca') o.banca = num();
    else if (a === '--fee-entry') o.feeEntry = num();
    else if (a === '--fee-exit') o.feeExit = num();
    else if (a === '--funding-8h') o.funding8h = num();
    else if (a === '--json') o.json = argv[++i];
    else if (a === '--sens') o.sens = true;
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n/, '')); process.exit(0); }
  }
  return o;
}

function readCsv(path) {
  const lines = fs.readFileSync(path, 'utf8').split(/\r?\n/).filter(l => l.trim());
  const out = [];
  for (const line of lines) {
    const p = line.split(/[,\t;]/).map(x => x.trim());
    if (!p.length || /time/i.test(p[0])) continue;
    let t = Number(p[0]);
    if (!isFinite(t)) t = Date.parse(p[0]);
    if (t > 0 && t < 1e12) t *= 1000; // segundos -> ms
    const c = { time: t, open: +p[1], high: +p[2], low: +p[3], close: +p[4], volume: +(p[5] || 0) };
    if (isFinite(c.close) && c.close > 0) out.push(c);
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

async function fetchHistory(symbol, fromIso, toIso) {
  const from = Date.parse(fromIso);
  const to = toIso ? Date.parse(toIso) : Date.now();
  const bases = ['https://fapi.binance.com/fapi/v1/klines', 'https://api.binance.com/api/v3/klines', 'https://data-api.binance.vision/api/v3/klines'];
  let lastErr = null;
  for (const base of bases) {
    try {
      const out = [];
      for (let start = from; start < to; start += 1000 * H) {
        const url = `${base}?symbol=${symbol}&interval=1h&startTime=${start}&endTime=${to}&limit=1000`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const raw = await res.json();
        if (!raw.length) break;
        raw.forEach(k => out.push({ time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
        if (raw.length < 1000) break;
      }
      if (out.length > 100) return out;
      lastErr = new Error('poucos dados recebidos');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('falha ao baixar histórico');
}

function simulate(candles, opts) {
  const o = Object.assign({ margin: 200, banca: 1000, feeEntry: 0.02, feeExit: 0.05, funding8h: 0 }, opts || {});
  const ind = E.extremeIndicators(candles);
  const ema20 = ind.ema20;
  const COLH = E.COLH;
  const guards = { rearmLong: true, rearmShort: true, cooldownUntil: 0 };
  const dayPnl = new Map();
  const cycles = [];
  let blockedSR = 0;
  const dayKey = t => new Date(t).toISOString().slice(0, 10);

  const ret24 = i => (i >= 24 && candles[i - 24].close > 0) ? (candles[i].close / candles[i - 24].close - 1) * 100 : null;

  const filledOf = cyc => cyc.layers.filter(l => l.filled);
  const avgOf = cyc => { const f = filledOf(cyc); const q = f.reduce((a, l) => a + l.qty, 0); return q > 0 ? f.reduce((a, l) => a + l.qty * l.price, 0) / q : null; };
  const pnlOf = (cyc, exitPx, exitTime) => {
    const sgn = cyc.dir === 'LONG' ? 1 : -1;
    let gross = 0, notional = 0, entryFees = 0;
    filledOf(cyc).forEach(l => { gross += sgn * l.qty * (exitPx - l.price); notional += l.qty * l.price; entryFees += l.qty * l.price * o.feeEntry / 100; });
    const exitFees = notional * o.feeExit / 100;
    const heldH = Math.max(0, (exitTime - cyc.baseTime) / H);
    const funding = notional * (o.funding8h / 100) * (heldH / 8);
    return gross - entryFees - exitFees - funding;
  };

  let i = 80;
  let cand = null; // candidato a topo/fundo (estágio 1) — confirmação no estágio 2
  const guardBlocked = (dir, cnd) => {
    const r24 = ret24(i);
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
    const _zones = E.detectSRZones(_win);
    const _conf = E.srConfluence(_zones, cnd.close, dir, ind.atr[idx] || 0, { lo: cnd.low, hi: cnd.high });
    if (_conf.grade !== 'PLENA' && _conf.grade !== 'FORTE') { blockedSR++; return null; }
    const ctx = E.topContextAt(candles, ind, idx, dir, _zones);
    return { dir, idx, score, contextScore: ctx.score, conf: _conf, tz: E.srTargetZone(_zones, cnd.close, dir), atr: ind.atr[idx] || 0 };
  };
  while (i < candles.length) {
    const c = candles[i];
    const ex = E.extremeAt(candles, ind, i);
    const rsi = ind.rsi[i];
    // Histerese: rearma pelo RSI do fechamento
    if (rsi != null) {
      if (rsi >= COLH.REARM_LONG_RSI) guards.rearmLong = true;
      if (rsi <= COLH.REARM_SHORT_RSI) guards.rearmShort = true;
    }
    let trig = null;
    if (ex && ex.triggerOB) trig = { dir: 'SHORT', score: ex.scoreOB };
    else if (ex && ex.triggerOS) trig = { dir: 'LONG', score: ex.scoreOS };

    if (cand) { // expira: idade ou flush já passou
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
    const conf = E.confirmTop(cc, c, cand.dir);
    if (!conf.confirmed || (conf.strength !== 'Forte' && cand.contextScore < 50)) { i++; continue; }
    const sig = { dir: cand.dir, score: cand.score };
    if (guardBlocked(sig.dir, c)) { i++; continue; } // candidato segue vivo p/ próximo fechamento
    const _conf = cand.conf, _tz = cand.tz;
    const lad = E.buildLadder(c.close, sig.dir, o.margin);
    const cyc = {
      dir: sig.dir, score: sig.score, base: c.close, baseTime: c.time, baseIdx: i,
      layers: lad.layers.map(l => ({ ...l, filled: false })), sl: lad.sl,
      srGrade: _conf.grade, srMid: _conf.zone ? +_conf.zone.mid.toFixed(2) : null,
      srStop: _conf.zone ? +((sig.dir === 'SHORT' ? _conf.zone.top + 0.5 * cand.atr : _conf.zone.bottom - 0.5 * cand.atr)).toFixed(2) : null,
      topExtreme: +(cand.dir === 'SHORT' ? cc.high : cc.low).toFixed(2), contextScore: cand.contextScore,
      confirmStrength: conf.strength, confirmReason: conf.reason,
      srTargetMid: _tz ? +_tz.mid.toFixed(2) : null,
      trailActive: false, trailExtreme: null, outcome: null, exitPrice: null, exitTime: null, pnl: null,
    };
    const sgn = sig.dir === 'LONG' ? 1 : -1;

    let j = i + 1;
    for (; j < candles.length; j++) {
      const k = candles[j];
      // fills por toque (intrabar), como no app
      cyc.layers.forEach(l => {
        if (!l.filled && (sig.dir === 'LONG' ? k.low <= l.price : k.high >= l.price)) l.filled = true;
      });
      const avg = avgOf(cyc);
      const gainPct = avg != null ? sgn * (k.close - avg) / avg * 100 : null;
      const slHit = sig.dir === 'LONG' ? k.low <= cyc.sl : k.high >= cyc.sl;
      if (slHit && filledOf(cyc).length) { cyc.outcome = 'DISJUNTOR'; cyc.exitPrice = cyc.sl; break; }
      // trailing: ativa no overshoot, extrema intrabar, sai no recuo
      if (cyc.trailActive) {
        cyc.trailExtreme = sig.dir === 'LONG' ? Math.max(cyc.trailExtreme, k.high) : Math.min(cyc.trailExtreme, k.low);
        const trig = sig.dir === 'LONG' ? cyc.trailExtreme * (1 - COLH.TRAIL_OFF_PCT / 100) : cyc.trailExtreme * (1 + COLH.TRAIL_OFF_PCT / 100);
        if ((sig.dir === 'LONG' && k.low <= trig) || (sig.dir === 'SHORT' && k.high >= trig)) { cyc.outcome = 'TRAILING'; cyc.exitPrice = trig; break; }
      } else if (avg != null && gainPct != null) {
        const fav = sig.dir === 'LONG' ? k.high : k.low;
        const favGain = sgn * (fav - avg) / avg * 100;
        if (favGain >= COLH.TRAIL_ON_PCT) {
          cyc.trailActive = true; cyc.trailExtreme = fav;
          cyc.layers.forEach(l => { if (!l.filled) l.cancelled = true; });
        }
      }
      // toque na EMA20 com ganho mínimo
      const e20 = ema20[j];
      if (avg != null && e20 != null && gainPct != null && gainPct >= COLH.MIN_GAIN_PCT &&
          (sig.dir === 'LONG' ? k.high >= e20 : k.low <= e20)) {
        cyc.outcome = 'COLHEITA'; cyc.exitPrice = e20; break;
      }
      if (j - i > COLH.TIME_STOP_H) { cyc.outcome = 'TEMPO'; cyc.exitPrice = k.close; break; }
    }
    if (!cyc.outcome) { cyc.outcome = 'ABERTO'; cyc.exitPrice = candles[candles.length - 1].close; j = candles.length - 1; }
    cyc.exitTime = candles[j].time;
    if (filledOf(cyc).length) cyc.pnl = +pnlOf(cyc, cyc.exitPrice, cyc.exitTime).toFixed(2);
    else { cyc.pnl = 0; cyc.outcome = 'SEM-FILL'; }

    cycles.push(cyc);
    cand = null;
    if (sig.dir === 'LONG') guards.rearmLong = false; else guards.rearmShort = false;
    if (cyc.outcome === 'DISJUNTOR') guards.cooldownUntil = cyc.exitTime + COLH.COOLDOWN_H * H;
    if (cyc.pnl) dayPnl.set(dayKey(cyc.exitTime), (dayPnl.get(dayKey(cyc.exitTime)) || 0) + cyc.pnl);
    i = j + 1; // próximo ciclo só após o desfecho (um por vez, como no app)
  }

  // Resumo
  const closed = cycles.filter(c2 => c2.outcome !== 'ABERTO');
  const col = closed.filter(c2 => c2.outcome === 'COLHEITA' || c2.outcome === 'TRAILING').length;
  const dis = closed.filter(c2 => c2.outcome === 'DISJUNTOR').length;
  const totalPnl = +closed.reduce((a, c2) => a + (c2.pnl || 0), 0).toFixed(2);
  let equity = 0, peak = 0, maxDd = 0;
  closed.forEach(c2 => { equity += c2.pnl || 0; peak = Math.max(peak, equity); maxDd = Math.min(maxDd, equity - peak); });
  return {
    cycles: closed.length,
    outcomes: closed.reduce((acc, c2) => { acc[c2.outcome] = (acc[c2.outcome] || 0) + 1; return acc; }, {}),
    colheitas: col, disjuntores: dis,
    ratio: dis === 0 ? (col > 0 ? '∞' : '—') : +(col / dis).toFixed(2),
    totalPnl,
    expectancy: closed.length ? +(totalPnl / closed.length).toFixed(2) : 0,
    winrate: closed.length ? +((closed.filter(c2 => (c2.pnl || 0) > 0).length / closed.length) * 100).toFixed(1) : 0,
    maxDrawdown: +maxDd.toFixed(2),
    bloqueadosSR: blockedSR,
    avgDurationH: closed.length ? +((closed.reduce((a, c2) => a + (c2.exitTime - c2.baseTime) / H, 0) ) / closed.length).toFixed(1) : 0,
    detail: closed.map(c2 => ({
      time: new Date(c2.baseTime).toISOString(), dir: c2.dir, score: c2.score,
      base: +c2.base.toFixed(2), outcome: c2.outcome,
      exit: c2.exitPrice != null ? +c2.exitPrice.toFixed(2) : null,
      srGrade: c2.srGrade, srMid: c2.srMid, srStop: c2.srStop, srTargetMid: c2.srTargetMid,
      topExtreme: c2.topExtreme, context: c2.contextScore, confirm: c2.confirmStrength,
      pnl: c2.pnl, fills: c2.layers.filter(l => l.filled).length,
      durH: +((c2.exitTime - c2.baseTime) / H).toFixed(1),
    })),
  };
}

function fmtSummary(label, r) {
  return `${label} | ciclos ${r.cycles} | colheitas ${r.colheitas} | disjuntores ${r.disjuntores} | razão ${r.ratio} | PnL $${r.totalPnl} | expectancy $${r.expectancy}/ciclo | winrate ${r.winrate}% | DD $${r.maxDrawdown} | sem-confluência ${r.bloqueadosSR || 0} | ${JSON.stringify(r.outcomes)}`;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const candles = o.csv ? readCsv(o.csv) : await fetchHistory(o.symbol, o.from, o.to);
  console.log(`Candles 1h: ${candles.length} (${new Date(candles[0].time).toISOString()} -> ${new Date(candles[candles.length - 1].time).toISOString()})`);
  if (o.sens) {
    const baseScore = E.EXTREMO_CFG.TRIGGER_SCORE, baseSl = E.COLH.SL_PCT;
    for (const sc of [60, 70, 80]) {
      for (const sl of [6, 8.5, 11]) {
        E.EXTREMO_CFG.TRIGGER_SCORE = sc; E.COLH.SL_PCT = sl;
        console.log(fmtSummary(`score>=${sc} SL ${sl}%`, simulate(candles, o)));
      }
    }
    E.EXTREMO_CFG.TRIGGER_SCORE = baseScore; E.COLH.SL_PCT = baseSl;
    console.log('\n(Padrão do app = linha score>=70 SL 8.5%)');
    return;
  }
  const r = simulate(candles, o);
  console.log(fmtSummary('RESULTADO', r));
  if (o.json) { fs.writeFileSync(o.json, JSON.stringify(r, null, 2)); console.log('JSON em', o.json); }
  else r.detail.slice(0, 20).forEach(d => console.log(' ', d.time, d.dir, d.outcome, 'score', d.score, 'PnL', d.pnl));
}

if (typeof module !== 'undefined' && module.exports) module.exports = { simulate, readCsv, fetchHistory, parseArgs };
if (require.main === module) main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
