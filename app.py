"""
app.py — BTC Institutional Vision (Web, sem IA)
Interface Streamlit (tema escuro estilo Binance Futures).
"""

from __future__ import annotations

import pandas as pd
import plotly.graph_objects as go
from plotly.subplots import make_subplots
import streamlit as st

import analysis_engine as ae

# --------------------------------------------------------------------------
# Configuração da página
# --------------------------------------------------------------------------
st.set_page_config(
    page_title="BTC Institutional Vision (Web, sem IA)",
    page_icon="📈",
    layout="wide",
    initial_sidebar_state="expanded",
)

# CSS estilo Binance (amarelo #F0B90B, fundo #0b0e11)
BINANCE_YELLOW = "#F0B90B"
GREEN = "#0ecb81"
RED = "#f6465d"
BG = "#0b0e11"
CARD = "#161a1e"
BORDER = "#2b3139"

st.markdown(
    f"""
    <style>
    html, body, [class*="css"]  {{ background-color: {BG}; }}
    .stApp {{ background-color: {BG}; color: #eaecef; }}
    .bin-title {{ color: {BINANCE_YELLOW}; font-weight: 800; letter-spacing: .5px; }}
    .card {{
        background:{CARD}; border:1px solid {BORDER}; border-radius:10px;
        padding:16px 18px; margin-bottom:14px;
    }}
    .label {{ color:#848e9c; font-size:12px; text-transform:uppercase; letter-spacing:.5px; }}
    .value {{ font-size:20px; font-weight:700; font-family: 'SF Mono', Consolas, monospace; }}
    .boleta-grid {{ display:grid; grid-template-columns:repeat(4,1fr); gap:10px; }}
    .badge {{
        display:inline-block; padding:4px 10px; border-radius:6px; font-weight:700;
        font-size:13px;
    }}
    .badge-long  {{ background:rgba(14,203,129,.15); color:{GREEN}; border:1px solid {GREEN}; }}
    .badge-short {{ background:rgba(246,70,93,.15); color:{RED}; border:1px solid {RED}; }}
    .badge-wait  {{ background:rgba(240,185,11,.12); color:{BINANCE_YELLOW}; border:1px solid {BINANCE_YELLOW}; }}
    .badge-range {{ background:rgba(132,142,156,.15); color:#848e9c; border:1px solid #848e9c; }}
    .mono {{ font-family:'SF Mono', Consolas, monospace; }}
    .wait-box {{
        background:rgba(240,185,11,.08); border:1px solid {BINANCE_YELLOW};
        border-radius:10px; padding:18px; color:{BINANCE_YELLOW}; font-weight:600; font-size:15px;
    }}
    </style>
    """,
    unsafe_allow_html=True,
)

# --------------------------------------------------------------------------
# Helpers de UI
# --------------------------------------------------------------------------
TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h"]
PALETTE = {"long": GREEN, "short": RED}


def fmt(v: float, dec: int = 1) -> str:
    return f"{v:,.{dec}f}"


@st.cache_data(ttl=60, show_spinner=False)
def fetch_candles(tf: str, limit: int) -> pd.DataFrame:
    """Cache do fetch (60s) para não bater na API a cada rerun."""
    return ae.get_candles(tf, limit)


def make_chart(result: dict) -> go.Figure:
    df = result["df"].tail(160).reset_index(drop=True)
    plan = result["plan"]

    fig = make_subplots(
        rows=2, cols=1, shared_xaxes=True, row_heights=[0.78, 0.22],
        vertical_spacing=0.03,
    )

    # Candlestick
    fig.add_trace(
        go.Candlestick(
            x=df["time"], open=df["open"], high=df["high"], low=df["low"],
            close=df["close"], name="BTC/USDT", increasing_line_color=GREEN,
            decreasing_line_color=RED, showlegend=False,
        ), row=1, col=1,
    )

    # EMA50
    fig.add_trace(
        go.Scatter(x=df["time"], y=df["ema50"], name="EMA50",
                   line=dict(color=BINANCE_YELLOW, width=1.3), showlegend=True),
        row=1, col=1,
    )

    # Order Blocks (apenas não mitigados, recentes)
    ob = df[df["ob_OB"].notna()]
    shown_ob = 0
    for _, r in ob.iterrows():
        if shown_ob >= 6:
            break
        mit = r["ob_MitigatedIndex"]
        end = int(mit) if pd.notna(mit) and mit <= len(df) - 1 else len(df) - 1
        end = min(end, len(df) - 1)
        color = GREEN if r["ob_OB"] == 1 else RED
        fig.add_shape(type="rect", xref="x", yref="y",
                      x0=df["time"].iloc[int(r.name)], x1=df["time"].iloc[end],
                      y0=r["ob_Bottom"], y1=r["ob_Top"],
                      line=dict(color=color, width=1),
                      fillcolor=color, opacity=0.18, row=1, col=1)

    # FVGs (não mitigados, recentes)
    fvg = df[df["fvg_FVG"].notna()]
    shown_f = 0
    for _, r in fvg.iterrows():
        if shown_f >= 8:
            break
        mit = r["fvg_MitigatedIndex"]
        end = int(mit) if pd.notna(mit) and mit <= len(df) - 1 else len(df) - 1
        end = min(end, len(df) - 1)
        color = GREEN if r["fvg_FVG"] == 1 else RED
        fig.add_shape(type="rect", xref="x", yref="y",
                      x0=df["time"].iloc[int(r.name)], x1=df["time"].iloc[end],
                      y0=r["fvg_Bottom"], y1=r["fvg_Top"],
                      line=dict(color=color, width=0.8, dash="dot"),
                      fillcolor=color, opacity=0.10, row=1, col=1)

    # Liquidez
    for _, r in df[df["liq_Liquidity"].notna()].iterrows():
        color = GREEN if r["liq_Liquidity"] == 1 else RED
        fig.add_hline(y=r["liq_Level"], line=dict(color=color, width=0.8, dash="dash"),
                      opacity=0.4, row=1, col=1)

    # Linhas do plano (entrada / SL / TP)
    if plan.valid:
        lines = [
            ("Entrada", plan.entry, BINANCE_YELLOW),
            ("SL", plan.sl, RED),
            ("TP1", plan.tp1, "#9b84f2"),
            ("TP2", plan.tp2, GREEN),
        ]
        for name, lvl, color in lines:
            fig.add_hline(y=lvl, line=dict(color=color, width=1.2),
                          annotation_text=name, annotation_font_color=color,
                          annotation_bgcolor=BG, row=1, col=1)

    # RSI
    fig.add_trace(
        go.Scatter(x=df["time"], y=df["rsi"], name="RSI", fill="tozeroy",
                   line=dict(color="#9b84f2", width=1.2), showlegend=False),
        row=2, col=1,
    )
    fig.add_hline(y=70, line=dict(color=RED, width=0.6, dash="dot"), row=2, col=1)
    fig.add_hline(y=30, line=dict(color=GREEN, width=0.6, dash="dot"), row=2, col=1)

    fig.update_layout(
        template="plotly_dark", plot_bgcolor=BG, paper_bgcolor=BG,
        font=dict(color="#eaecef", size=11), margin=dict(l=10, r=10, t=10, b=10),
        xaxis_rangeslider_visible=False, legend=dict(orientation="h", y=1.02, x=0),
        height=560,
    )
    fig.update_yaxes(gridcolor="#1c2127", row=1, col=1)
    fig.update_yaxes(gridcolor="#1c2127", row=2, col=1)
    return fig


# --------------------------------------------------------------------------
# Layout
# --------------------------------------------------------------------------
st.markdown(
    '<h1 class="bin-title">📈 BTC Institutional Vision</h1>'
    '<div style="color:#848e9c;margin-bottom:6px;">Smart Money Concepts puro em código — '
    'sem IA, sem custo (ccxt + smartmoneyconcepts)</div>',
    unsafe_allow_html=True,
)

# Sidebar
with st.sidebar:
    st.markdown("### ⚙️ Configuração")
    tf = st.selectbox("Timeframe", TIMEFRAMES, index=2)
    limit = st.slider("Velas (histórico)", 150, 500, 300, step=50)
    swing = st.slider("Swing length (SMC)", 3, 12, 5)
    st.divider()
    st.markdown("### 🧮 Calculadora de Risco")
    balance = st.number_input("Banca (USDT)", min_value=10.0, value=1000.0, step=50.0)
    risk_pct = st.number_input("Risco por trade (%)", min_value=0.1, max_value=10.0,
                               value=1.0, step=0.1)
    st.divider()
    analyze_btn = st.button("🔍 Analisar BTC/USDT", use_container_width=True, type="primary")

# Inicialização
if "result" not in st.session_state:
    st.session_state.result = None
if "error" not in st.session_state:
    st.session_state.error = None
if "demo" not in st.session_state:
    st.session_state.demo = False

if analyze_btn or st.session_state.result is None:
    try:
        with st.spinner("Baixando velas e calculando SMC…"):
            try:
                df = fetch_candles(tf, limit)
                demo = False
            except Exception:  # noqa: BLE001
                # Fallback: dados sintéticos para o app continuar funcional
                # (ex.: sandbox sem rede ou rate-limit da Binance).
                df = ae.synthetic_candles(tf, limit)
                demo = True
            result = ae.analyze_df(df, tf=tf, swing_length=swing)
        st.session_state.result = result
        st.session_state.demo = demo
        st.session_state.error = None
    except Exception as e:  # noqa: BLE001
        st.session_state.error = (
            "Não foi possível gerar a análise.\nDetalhe: {e}"
        )

result = st.session_state.result
error = st.session_state.error

if error:
    st.error(error)
elif result is None:
    st.info("Clique em **Analisar BTC/USDT** para gerar o plano de trade.")
else:
    meta = result["meta"]
    trend = result["trend"]
    plan = result["plan"]
    poi = result["poi"]

    # ---- Cabeçalho: preço + tendência + indicadores ----
    c1, c2, c3, c4, c5 = st.columns(5)
    with c1:
        st.markdown('<div class="label">Último Preço</div>', unsafe_allow_html=True)
        st.markdown(f'<div class="value mono">${fmt(meta["last_close"])}</div>',
                    unsafe_allow_html=True)
    with c2:
        cls = {"ALTA": "badge-long", "BAIXA": "badge-short", "RANGE": "badge-range"}[trend]
        label = {"ALTA": "ALTA ↑", "BAIXA": "BAIXA ↓", "RANGE": "RANGE →"}[trend]
        st.markdown('<div class="label">Estrutura</div>', unsafe_allow_html=True)
        st.markdown(f'<span class="badge {cls}">{label}</span>', unsafe_allow_html=True)
    with c3:
        st.markdown('<div class="label">RSI (14)</div>', unsafe_allow_html=True)
        st.markdown(f'<div class="value mono">{meta["rsi"]:.1f}</div>', unsafe_allow_html=True)
    with c4:
        st.markdown('<div class="label">EMA50</div>', unsafe_allow_html=True)
        st.markdown(f'<div class="value mono">${fmt(meta["ema50"])}</div>', unsafe_allow_html=True)
    with c5:
        st.markdown('<div class="label">ATR (14)</div>', unsafe_allow_html=True)
        st.markdown(f'<div class="value mono">${fmt(meta["atr"])}</div>', unsafe_allow_html=True)

    st.caption(f"Timeframe {meta['tf']} · {meta['limit']} velas · atualizado {meta['updated']}")
    if st.session_state.demo:
        st.warning(
            "⚠️ **Modo demonstração:** não foi possível acessar a Binance (sem rede ou "
            "rate-limit). Exibindo dados sintéticos para fins de visualização."
        )

    # ---- Gráfico ----
    st.plotly_chart(make_chart(result), use_container_width=True)

    # ---- Boleta ----
    if plan.valid:
        cls = "badge-long" if plan.direction == "LONG" else "badge-short"
        st.markdown(
            f'<div class="card"><div style="display:flex;justify-content:space-between;'
            f'align-items:center;margin-bottom:10px;">'
            f'<span class="badge {cls}">{plan.direction}</span>'
            f'<span class="label">Ordem {plan.order_type} · {plan.poi_kind} · Alavancagem {plan.leverage}</span>'
            f'</div>'
            f'<div class="boleta-grid">'
            f'<div><div class="label">Entrada (Limite)</div><div class="value mono">${fmt(plan.entry)}</div></div>'
            f'<div><div class="label">Stop Loss</div><div class="value mono" style="color:{RED}">${fmt(plan.sl)}</div></div>'
            f'<div><div class="label">Take Profit 1</div><div class="value mono" style="color:#9b84f2">${fmt(plan.tp1)}</div></div>'
            f'<div><div class="label">Take Profit 2</div><div class="value mono" style="color:{GREEN}">${fmt(plan.tp2)}</div></div>'
            f'</div>'
            f'<div style="margin-top:12px;"><div class="label">Risk/Reward (TP2)</div>'
            f'<div class="value mono" style="color:{BINANCE_YELLOW}">1:{fmt(plan.rr,2)}</div></div>'
            f'</div>',
            unsafe_allow_html=True,
        )
        if plan.notes:
            for n in plan.notes:
                st.warning(n)
    else:
        st.markdown(
            f'<div class="wait-box">⏳ {plan.boleta}</div>', unsafe_allow_html=True
        )

    # ---- Calculadora de risco ----
    st.markdown("### 🧮 Calculadora de Risco")
    if plan.valid:
        rc = ae.risk_calculator(balance, risk_pct, plan.entry, plan.sl)
        r1, r2, r3, r4 = st.columns(4)
        r1.metric("Risco (USDT)", f"${rc['risk_usdt']:.2f}")
        r2.metric("Tamanho (BTC)", f"{rc['size_btc']:.5f}")
        r3.metric("Notional (USDT)", f"${rc['notional']:.2f}")
        r4.metric("Alavancagem", f"{rc['leverage']:.1f}x")
        st.caption(
            "Valores ilustrativos. O tamanho de posição assume fill na entrada e SL exato. "
            "Não é recomendação de investimento."
        )
    else:
        st.info("Sem setup válido no momento — a calculadora aparece quando houver boleta.")

    st.divider()
    st.caption(
        "⚠️ Conteúdo educacional. Trading envolve risco de perda. "
        "Este app não é recomendação financeira."
    )
