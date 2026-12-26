/*
 * app.js — BTC Institutional Vision (Web, sem IA)
 * Interface (tema escuro Binance) + gráfico Plotly + boleta + calculadora de risco.
 */
const TF = ['1m', '5m', '15m', '30m', '1h', '4h'];
const YELLOW = '#F0B90B', GREEN = '#0ecb81', RED = '#f6465d', PURPLE = '#9b84f2';

const state = { tf: '15m', limit: 300, swing: 5, candles: [], result: null };
const $ = id => document.getElementById(id);

function fmt(v, d = 2) {
  if (v == null || isNaN(v)) return '—';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

async function load() {
  setStatus('Buscando cotação na Binance…', false);
  $('analyzeBtn').disabled = true;
  try {
    const candles = await fetchKlines(state.tf, state.limit);
    state.candles = candles;
    const res = analyze(candles, state.tf, state.swing);
    state.result = res;
    render(res);
    setStatus('', false);
  } catch (e) {
    setStatus('Não foi possível obter dados da Binance: ' + e.message, true);
  } finally {
    $('analyzeBtn').disabled = false;
  }
}

function setStatus(msg, isError) {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status' + (isError ? ' error' : '');
}

function render(res) {
  const m = res.meta;
  $('price').textContent = '$' + fmt(m.last_close);
  const tEl = $('trend');
  tEl.className = 'badge ' + (res.trend === 'ALTA' ? 'badge-long' : res.trend === 'BAIXA' ? 'badge-short' : 'badge-range');
  tEl.textContent = res.trend === 'ALTA' ? 'ALTA ↑' : res.trend === 'BAIXA' ? 'BAIXA ↓' : 'RANGE →';
  $('rsi').textContent = fmt(m.rsi, 1);
  $('ema').textContent = '$' + fmt(m.ema50);
  $('atr').textContent = '$' + fmt(m.atr);
  $('meta').textContent = `Timeframe ${m.tf} · ${m.limit} velas · ${m.updated}`;
  drawChart(res);
  drawBoleta(res);
  drawRisk(res);
}

function drawChart(res) {
  if (typeof Plotly === 'undefined') {
    $('chart').innerHTML = '<div class="label">Não foi possível carregar o gráfico (CDN do Plotly indisponível). Verifique sua conexão e recarregue a página.</div>';
    return;
  }
  const c = res.candles;
  const x = c.map(k => k.time);
  const candleTrace = {
    type: 'candlestick', x,
    open: c.map(k => k.open), high: c.map(k => k.high),
    low: c.map(k => k.low), close: c.map(k => k.close),
    name: 'BTCUSDT', increasing: { line: { color: GREEN } },
    decreasing: { line: { color: RED } }, showlegend: false,
  };
  const emaTrace = { type: 'scatter', mode: 'lines', x, y: res.ema, name: 'EMA50',
    line: { color: YELLOW, width: 1.3 }, showlegend: true };
  const rsiTrace = { type: 'scatter', mode: 'lines', x, y: res.rsi, name: 'RSI', yaxis: 'y2',
    line: { color: PURPLE, width: 1.2 }, showlegend: false };

  const shapes = [], annotations = [];
  const xmin = x[0], xmax = x[x.length - 1];

  let obCount = 0;
  for (let i = 0; i < c.length && obCount < 6; i++) {
    if (c[i].ob && !c[i].obMit) {
      const color = c[i].ob === 1 ? GREEN : RED;
      shapes.push({ type: 'rect', xref: 'x', yref: 'y', x0: x[i], x1: xmax,
        y0: c[i].obBottom, y1: c[i].obTop, line: { color, width: 1 }, fillcolor: color, opacity: 0.16 });
      obCount++;
    }
  }
  let fvgCount = 0;
  for (let i = 0; i < c.length && fvgCount < 8; i++) {
    if (c[i].fvg && !c[i].fvgMit) {
      const color = c[i].fvg === 1 ? GREEN : RED;
      shapes.push({ type: 'rect', xref: 'x', yref: 'y', x0: x[i], x1: xmax,
        y0: c[i].fvgBottom, y1: c[i].fvgTop, line: { color, width: 0.8, dash: 'dot' },
        fillcolor: color, opacity: 0.10 });
      fvgCount++;
    }
  }
  c.forEach(k => {
    if (k.liq) {
      const color = k.liq === 1 ? GREEN : RED;
      shapes.push({ type: 'line', xref: 'x', yref: 'y', x0: xmin, x1: xmax,
        y0: k.liqLevel, y1: k.liqLevel, line: { color, width: 0.8, dash: 'dash' }, opacity: 0.4 });
    }
  });
  if (res.plan.valid) {
    const lines = [['Entrada', res.plan.entry, YELLOW], ['SL', res.plan.sl, RED],
      ['TP1', res.plan.tp1, PURPLE], ['TP2', res.plan.tp2, GREEN]];
    lines.forEach(([name, lvl, color]) => {
      shapes.push({ type: 'line', xref: 'x', yref: 'y', x0: xmin, x1: xmax,
        y0: lvl, y1: lvl, line: { color, width: 1.2 } });
      annotations.push({ x: xmax, y: lvl, xref: 'x', yref: 'y', text: name,
        showarrow: false, xanchor: 'left', font: { color, size: 11 }, bgcolor: '#0b0e11' });
    });
  }
  [{ y: 70, color: RED }, { y: 30, color: GREEN }].forEach(r => {
    shapes.push({ type: 'line', xref: 'x', yref: 'y2', x0: xmin, x1: xmax,
      y0: r.y, y1: r.y, line: { color: r.color, width: 0.6, dash: 'dot' } });
  });

  const layout = {
    paper_bgcolor: '#0b0e11', plot_bgcolor: '#0b0e11', font: { color: '#eaecef', size: 11 },
    margin: { l: 10, r: 10, t: 10, b: 10 },
    xaxis: { gridcolor: '#1c2127', rangeslider: { visible: false }, type: 'date' },
    yaxis: { domain: [0.30, 1], gridcolor: '#1c2127', title: 'Preço' },
    yaxis2: { domain: [0, 0.22], gridcolor: '#1c2127', title: 'RSI', range: [0, 100] },
    showlegend: true, legend: { orientation: 'h', y: 1.02, x: 0 },
    shapes, annotations, height: 560,
  };
  Plotly.newPlot('chart', [candleTrace, emaTrace, rsiTrace], layout, { responsive: true, displayModeBar: false });
}

function drawBoleta(res) {
  const p = res.plan;
  const el = $('boleta');
  if (p.valid) {
    const cls = p.direction === 'LONG' ? 'badge-long' : 'badge-short';
    const notes = (p.notes || []).map(n => `<div class="warn">⚠️ ${n}</div>`).join('');
    el.innerHTML =
      `<div class="card">
        <div class="boleta-head">
          <span class="badge ${cls}">${p.direction}</span>
          <span class="label">Ordem ${p.order_type} · ${p.poi_kind} · Alavancagem ${p.leverage}</span>
        </div>
        <div class="boleta-grid">
          <div><div class="label">Entrada (Limite)</div><div class="value mono">$${fmt(p.entry)}</div></div>
          <div><div class="label">Stop Loss</div><div class="value mono" style="color:${RED}">$${fmt(p.sl)}</div></div>
          <div><div class="label">Take Profit 1</div><div class="value mono" style="color:${PURPLE}">$${fmt(p.tp1)}</div></div>
          <div><div class="label">Take Profit 2</div><div class="value mono" style="color:${GREEN}">$${fmt(p.tp2)}</div></div>
        </div>
        <div class="rr"><div class="label">Risk/Reward (TP2)</div>
          <div class="value mono" style="color:${YELLOW}">1:${fmt(p.rr, 2)}</div></div>
      </div>${notes}`;
  } else {
    el.innerHTML = `<div class="wait-box">⏳ ${p.boleta}</div>`;
  }
}

function drawRisk(res) {
  const bal = +$('balance').value, rp = +$('risk').value;
  const el = $('riskOut');
  if (res && res.plan && res.plan.valid) {
    const rc = riskCalculator(bal, rp, res.plan.entry, res.plan.sl);
    el.innerHTML =
      `<div class="metric"><div class="label">Risco (USDT)</div><div class="value mono">$${fmt(rc.riskUsdt, 2)}</div></div>
       <div class="metric"><div class="label">Tamanho (BTC)</div><div class="value mono">${fmt(rc.sizeBtc, 5)}</div></div>
       <div class="metric"><div class="label">Notional (USDT)</div><div class="value mono">$${fmt(rc.notional, 2)}</div></div>
       <div class="metric"><div class="label">Alavancagem</div><div class="value mono">${fmt(rc.leverage, 1)}x</div></div>`;
  } else {
    el.innerHTML = `<div class="label">Sem setup válido — a calculadora aparece com a boleta.</div>`;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const tfSel = $('tf');
  TF.forEach(t => {
    const o = document.createElement('option');
    o.value = t; o.textContent = t; if (t === state.tf) o.selected = true;
    tfSel.appendChild(o);
  });
  tfSel.addEventListener('change', e => { state.tf = e.target.value; load(); });
  $('swing').addEventListener('input', e => { state.swing = +e.target.value; $('swingVal').textContent = e.target.value; });
  $('swing').addEventListener('change', () => load());
  $('analyzeBtn').addEventListener('click', load);
  $('balance').addEventListener('input', () => drawRisk(state.result));
  $('risk').addEventListener('input', () => drawRisk(state.result));
  load();
});
