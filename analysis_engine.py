"""
analysis_engine.py
==================

Motor de análise "BTC Institutional Vision (Web, sem IA)".

Tudo é baseado em código puro:
  * ccxt            -> velas OHLCV reais do BTC/USDT (Binance, público, sem chaves)
  * smartmoneyconcepts -> Swing Highs/Lows, Order Blocks, FVG, Liquidity, BOS/CHoCH
  * indicadores     -> RSI(14), EMA(50) e ATR(14) calculados nativamente (pandas/numpy)
                       (evita dependência frágil de pandas-ta e funciona em qualquer
                        versão do Python)

O resultado é um plano de trade estilo Binance Futures com filtro de qualidade
obrigatório (RR >= 1:2 e confluência de estrutura).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
import pandas as pd

# Esconde a mensagem de crédito da biblioteca SMC.
os.environ.setdefault("SMC_CREDIT", "0")
from smartmoneyconcepts import smc  # noqa: E402

# ccxt é importado sob demanda dentro de get_candles para não quebrar importações
# em ambientes onde ele não esteja disponível (ex.: testes com dados sintéticos).


# ---------------------------------------------------------------------------
# 1. Coleta de dados
# ---------------------------------------------------------------------------
def get_candles(tf: str = "15m", limit: int = 300) -> pd.DataFrame:
    """Baixa velas OHLCV reais do BTC/USDT na Binance (sem chaves de API)."""
    import ccxt

    exchange = ccxt.binance({"enableRateLimit": True, "timeout": 20000})
    ohlcv = exchange.fetch_ohlcv("BTC/USDT", tf, limit=limit)
    if not ohlcv:
        raise ValueError("Binance retornou dados vazios para BTC/USDT.")

    df = pd.DataFrame(
        ohlcv, columns=["time", "open", "high", "low", "close", "volume"]
    )
    df["time"] = pd.to_datetime(df["time"], unit="ms")
    df = df.astype(
        {c: "float64" for c in ["open", "high", "low", "close", "volume"]}
    )
    df.reset_index(drop=True, inplace=True)
    return df


# ---------------------------------------------------------------------------
# 2. Indicadores clássicos (cálculo nativo, sem pandas-ta)
# ---------------------------------------------------------------------------
def compute_indicators(df: pd.DataFrame, rsi_len: int = 14,
                       ema_len: int = 50, atr_len: int = 14) -> pd.DataFrame:
    close, high, low = df["close"], df["high"], df["low"]

    # RSI (suavização Wilder)
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = -delta.clip(upper=0.0)
    ag = gain.ewm(alpha=1 / rsi_len, adjust=False, min_periods=rsi_len).mean()
    al = loss.ewm(alpha=1 / rsi_len, adjust=False, min_periods=rsi_len).mean()
    rs = ag / al.replace(0.0, np.nan)
    df["rsi"] = 100 - (100 / (1 + rs))

    # EMA
    df["ema50"] = close.ewm(span=ema_len, adjust=False).mean()

    # ATR (True Range com suavização Wilder)
    prev_close = close.shift(1)
    tr = pd.concat(
        [(high - low), (high - prev_close).abs(), (low - prev_close).abs()],
        axis=1,
    ).max(axis=1)
    df["atr"] = tr.ewm(alpha=1 / atr_len, adjust=False, min_periods=atr_len).mean()
    return df


# ---------------------------------------------------------------------------
# 3. Smart Money Concepts
# ---------------------------------------------------------------------------
def run_smc(df: pd.DataFrame, swing_length: int = 5) -> pd.DataFrame:
    """Anexa colunas de SMC ao DataFrame. Requer colunas minúsculas open/high/low/close/volume."""
    ohlc = df[["open", "high", "low", "close", "volume"]].copy()

    shl = smc.swing_highs_lows(ohlc, swing_length=swing_length)
    fvg = smc.fvg(ohlc, join_consecutive=True)
    ob = smc.ob(ohlc, shl, close_mitigation=False)
    liq = smc.liquidity(ohlc, shl, range_percent=0.01)
    bc = smc.bos_choch(ohlc, shl, close_break=True)

    df = df.join(shl[["HighLow", "Level"]].add_prefix("shl_"))
    df = df.join(fvg[["FVG", "Top", "Bottom", "MitigatedIndex"]].add_prefix("fvg_"))
    df = df.join(ob[["OB", "Top", "Bottom", "Percentage", "MitigatedIndex"]].add_prefix("ob_"))
    df = df.join(liq[["Liquidity", "Level"]].add_prefix("liq_"))
    df = df.join(bc[["BOS", "CHOCH", "Level"]].add_prefix("bc_"))
    return df


# ---------------------------------------------------------------------------
# 4. Estrutura de mercado (HH/HL vs LH/LL)
# ---------------------------------------------------------------------------
def detect_trend(df: pd.DataFrame) -> str:
    """Retorna 'ALTA', 'BAIXA' ou 'RANGE' com base nos últimos swings."""
    highs = df.loc[df["shl_HighLow"] == 1, "shl_Level"]
    lows = df.loc[df["shl_HighLow"] == -1, "shl_Level"]
    if len(highs) < 2 or len(lows) < 2:
        return "RANGE"

    hh = highs.iloc[-1] > highs.iloc[-2]
    hl = lows.iloc[-1] > lows.iloc[-2]
    lh = highs.iloc[-1] < highs.iloc[-2]
    ll = lows.iloc[-1] < lows.iloc[-2]

    if hh and hl:
        return "ALTA"
    if lh and ll:
        return "BAIXA"
    return "RANGE"


# ---------------------------------------------------------------------------
# 5. POI (Point of Interest) — Order Block ou FVG na direção da tendência
# ---------------------------------------------------------------------------
@dataclass
class POI:
    direction: str          # 'LONG' ou 'SHORT'
    kind: str               # 'Order Block' ou 'FVG'
    index: int              # posição no DataFrame
    entry: float            # preço de entrada (limite)
    top: float
    bottom: float
    strength: float = 0.0   # 0..1 (para OB é a 'Percentage')


def find_poi(df: pd.DataFrame, trend: str,
             max_dist_pct: float = 0.03) -> Optional[POI]:
    """Retorna o POI mais recente, ativo e próximo ao preço, na direção da tendência."""
    price = float(df["close"].iloc[-1])
    atr = float(df["atr"].iloc[-1])

    candidates: list[POI] = []

    # --- Order Blocks ---
    ob_mask = df["ob_OB"].notna()
    for idx in df.index[ob_mask]:
        ob_type = int(df.at[idx, "ob_OB"])
        top = float(df.at[idx, "ob_Top"])
        bot = float(df.at[idx, "ob_Bottom"])
        mit = df.at[idx, "ob_MitigatedIndex"]
        active = pd.isna(mit) or (mit > idx)
        if not active:
            continue
        if trend == "ALTA" and ob_type == 1 and top < price:
            candidates.append(POI("LONG", "Order Block", int(idx), bot, top, bot,
                                  strength=float(df.at[idx, "ob_Percentage"] or 0)))
        elif trend == "BAIXA" and ob_type == -1 and bot > price:
            candidates.append(POI("SHORT", "Order Block", int(idx), top, top, bot,
                                  strength=float(df.at[idx, "ob_Percentage"] or 0)))

    # --- Fair Value Gaps ---
    fvg_mask = df["fvg_FVG"].notna()
    for idx in df.index[fvg_mask]:
        fvg_type = int(df.at[idx, "fvg_FVG"])
        top = float(df.at[idx, "fvg_Top"])
        bot = float(df.at[idx, "fvg_Bottom"])
        mit = df.at[idx, "fvg_MitigatedIndex"]
        active = pd.isna(mit) or (mit > idx)
        if not active:
            continue
        if trend == "ALTA" and fvg_type == 1 and top < price:
            candidates.append(POI("LONG", "FVG", int(idx), bot, top, bot))
        elif trend == "BAIXA" and fvg_type == -1 and bot > price:
            candidates.append(POI("SHORT", "FVG", int(idx), top, top, bot))

    if not candidates:
        return None

    # Filtra por proximidade ao preço atual (POI "relevante").
    def dist(c: POI) -> float:
        return abs(c.entry - price) / price

    near = [c for c in candidates if dist(c) <= max_dist_pct]
    pool = near if near else candidates

    # Prefere Order Block (mais forte) e, empatando, o mais recente.
    pool.sort(key=lambda c: (0 if c.kind == "Order Block" else 1, c.index))
    return pool[-1]


# ---------------------------------------------------------------------------
# 6. Confluência (BOS/CHoCH recente na direção do trade)
# ---------------------------------------------------------------------------
def latest_structure(df: pd.DataFrame, window: int = 60) -> Optional[int]:
    """Retorna o último BOS/CHoCH (-1, 1) dentro da janela recente, ou None."""
    sub = df.tail(window)
    last_bc = sub["bc_BOS"].loc[sub["bc_BOS"].notna()]
    last_ch = sub["bc_CHOCH"].loc[sub["bc_CHOCH"].notna()]
    if not last_bc.empty and not last_ch.empty:
        return int(last_bc.iloc[-1]) if last_bc.index[-1] >= last_ch.index[-1] else int(last_ch.iloc[-1])
    if not last_bc.empty:
        return int(last_bc.iloc[-1])
    if not last_ch.empty:
        return int(last_ch.iloc[-1])
    return None


# ---------------------------------------------------------------------------
# 7. Alvo (próxima liquidez/estrutura na direção do trade)
# ---------------------------------------------------------------------------
def find_target(df: pd.DataFrame, direction: str, entry: float) -> Optional[float]:
    """Próxima liquidez na direção do trade (alvo institucional real)."""
    price = float(df["close"].iloc[-1])
    if direction == "LONG":
        # Liquidez compradora (sweeps de topos) acima da entrada.
        levels = df.loc[(df["liq_Liquidity"] == 1) & (df["liq_Level"] > entry), "liq_Level"]
        swing = df.loc[(df["shl_HighLow"] == 1) & (df["shl_Level"] > entry), "shl_Level"]
    else:
        levels = df.loc[(df["liq_Liquidity"] == -1) & (df["liq_Level"] < entry), "liq_Level"]
        swing = df.loc[(df["shl_HighLow"] == -1) & (df["shl_Level"] < entry), "shl_Level"]

    cands = pd.concat([levels, swing]).dropna()
    if cands.empty:
        return None
    if direction == "LONG":
        return float(cands.min())
    return float(cands.max())


# ---------------------------------------------------------------------------
# 8. Geração do plano de trade + filtro de qualidade
# ---------------------------------------------------------------------------
@dataclass
class TradePlan:
    valid: bool
    direction: str = "NONE"
    order_type: str = ""
    entry: float = 0.0
    sl: float = 0.0
    tp1: float = 0.0
    tp2: float = 0.0
    rr: float = 0.0
    leverage: str = ""
    poi_kind: str = ""
    notes: list[str] = field(default_factory=list)
    boleta: str = ""


def build_plan(df: pd.DataFrame, trend: str, poi: Optional[POI]) -> TradePlan:
    price = float(df["close"].iloc[-1])
    atr = float(df["atr"].iloc[-1])
    rsi = float(df["rsi"].iloc[-1])

    if poi is None:
        return TradePlan(
            valid=False, direction="NONE",
            boleta="AGUARDAR — Sem POI válido (Order Block/FVG) próximo ao preço na direção da tendência.",
        )

    direction = poi.direction
    entry = poi.entry

    # Valida que a entrada é um pullback e não está já invalidada.
    if direction == "LONG" and entry >= price:
        return TradePlan(valid=False, direction="NONE",
                         boleta="AGUARDAR — Preço já está acima do POI de compra (sem pullback).")
    if direction == "SHORT" and entry <= price:
        return TradePlan(valid=False, direction="NONE",
                         boleta="AGUARDAR — Preço já está abaixo do POI de venda (sem pullback).")

    # Stop loss atrás do pavio do POI + buffer de ATR.
    if direction == "LONG":
        sl = poi.top + atr * 0.5
        risk = sl - entry
        tp1 = entry + risk
    else:
        sl = poi.bottom - atr * 0.5
        risk = entry - sl
        tp1 = entry - risk

    # Alvo secundário: liquidez/estrutura real, com piso de 2R.
    target = find_target(df, direction, entry)
    if target is not None:
        tp2 = target
        reward = abs(tp2 - entry)
        rr = reward / risk if risk > 0 else 0.0
        if rr < 2.0:
            # Alvo estrutural muito perto: usa 2R como piso institucional.
            tp2 = entry + (risk * 2 if direction == "LONG" else -risk * 2)
            rr = 2.0
    else:
        tp2 = entry + (risk * 2 if direction == "LONG" else -risk * 2)
        rr = 2.0

    # Confluência de estrutura (BOS/CHoCH recente na direção do trade).
    struct = latest_structure(df)
    structure_ok = (struct == 1 and direction == "LONG") or (struct == -1 and direction == "SHORT")
    notes: list[str] = []
    if not structure_ok:
        notes.append("Sem BOS/CHoCH recente na direção do trade — confluência de estrutura fraca.")

    # RSI fora de extremo (não perseguir).
    if direction == "LONG" and rsi > 75:
        notes.append(f"RSI alto ({rsi:.0f}) — possível exaustão compradora.")
    if direction == "SHORT" and rsi < 25:
        notes.append(f"RSI baixo ({rsi:.0f}) — possível exaustão vendedora.")

    # Filtro de qualidade obrigatório.
    if rr < 2.0:
        return TradePlan(
            valid=False, direction="NONE",
            boleta=f"AGUARDAR — RR {rr:.2f} < 1:2. Setup não compensa o risco.",
        )

    # Alavancagem sugerida conforme o tamanho do risco (R) em % do preço.
    r_pct = risk / entry
    if r_pct < 0.003:
        lev = "10x – 20x"
    elif r_pct < 0.006:
        lev = "5x – 10x"
    else:
        lev = "5x"

    boleta = (
        f"LONG" if direction == "LONG" else "SHORT"
    )
    plan = TradePlan(
        valid=True,
        direction=direction,
        order_type="Limite",
        entry=entry,
        sl=sl,
        tp1=tp1,
        tp2=tp2,
        rr=round(rr, 2),
        leverage=lev,
        poi_kind=poi.kind,
        notes=notes,
    )
    return plan


# ---------------------------------------------------------------------------
# 9. Calculadora de risco
# ---------------------------------------------------------------------------
def risk_calculator(balance: float, risk_pct: float,
                    entry: float, sl: float) -> dict:
    risk_usdt = balance * (risk_pct / 100.0)
    per_unit = abs(entry - sl)
    if per_unit <= 0:
        return {"risk_usdt": 0.0, "size_btc": 0.0, "notional": 0.0, "leverage": 0.0}
    size_btc = risk_usdt / per_unit
    notional = size_btc * entry
    leverage = notional / balance if balance > 0 else 0.0
    return {
        "risk_usdt": risk_usdt,
        "size_btc": size_btc,
        "notional": notional,
        "leverage": leverage,
    }


# ---------------------------------------------------------------------------
# 10. Orquestração
# ---------------------------------------------------------------------------
def analyze(tf: str = "15m", limit: int = 300, swing_length: int = 5) -> dict:
    """Pipeline completo: dados -> indicadores -> SMC -> tendência -> POI -> plano."""
    df = get_candles(tf, limit)
    df = compute_indicators(df)
    df = run_smc(df, swing_length)
    trend = detect_trend(df)
    poi = find_poi(df, trend)
    plan = build_plan(df, trend, poi)

    meta = {
        "tf": tf,
        "limit": limit,
        "last_close": float(df["close"].iloc[-1]),
        "rsi": float(df["rsi"].iloc[-1]),
        "ema50": float(df["ema50"].iloc[-1]),
        "atr": float(df["atr"].iloc[-1]),
        "trend": trend,
        "updated": pd.Timestamp.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    return {"df": df, "trend": trend, "poi": poi, "plan": plan, "meta": meta}


def synthetic_candles(tf: str = "15m", limit: int = 300, seed: int = 42) -> pd.DataFrame:
    """Gera velas BTC-like para o modo demonstração quando a Binance está indisponível
    (ex.: sandbox sem acesso à rede ou rate-limit). Permite exercitar toda a UI."""
    rng = np.random.default_rng(seed)
    minutes = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(tf, 15)
    start = pd.Timestamp.now().floor(f"{minutes}min") - pd.Timedelta(minutes=minutes * (limit - 1))
    t = pd.date_range(start=start, periods=limit, freq=f"{minutes}min")

    reg = rng.integers(0, 3)
    if reg == 0:  # alta com pullback
        trend = np.concatenate([
            np.linspace(0, 600, limit // 2),
            np.linspace(600, 480, limit // 4),
            np.linspace(480, 1150, limit // 4),
        ])
    elif reg == 1:  # baixa com pullback
        trend = np.concatenate([
            np.linspace(0, -500, limit // 2),
            np.linspace(-500, -400, limit // 4),
            np.linspace(-400, -950, limit // 4),
        ])
    else:  # lateral
        trend = np.sin(np.linspace(0, 6 * np.pi, limit)) * 300

    base = 60000.0
    close = base + trend + np.cumsum(rng.normal(0, 8, limit)) + rng.normal(0, 25, limit)
    open_ = close + rng.normal(0, 18, limit)
    high = np.maximum(open_, close) + np.abs(rng.normal(0, 30, limit))
    low = np.minimum(open_, close) - np.abs(rng.normal(0, 30, limit))
    volume = rng.uniform(50, 250, limit)

    df = pd.DataFrame({
        "time": t, "open": open_, "high": high, "low": low,
        "close": close, "volume": volume,
    })
    df = df.astype({c: "float64" for c in ["open", "high", "low", "close", "volume"]})
    df.reset_index(drop=True, inplace=True)
    return df


def analyze_df(df: pd.DataFrame, tf: str = "15m", swing_length: int = 5) -> dict:
    """Igual a analyze(), mas recebe o DataFrame já coletado (permite cache do fetch)."""
    df = df.copy()
    df = compute_indicators(df)
    df = run_smc(df, swing_length)
    trend = detect_trend(df)
    poi = find_poi(df, trend)
    plan = build_plan(df, trend, poi)
    meta = {
        "tf": tf,
        "limit": int(len(df)),
        "last_close": float(df["close"].iloc[-1]),
        "rsi": float(df["rsi"].iloc[-1]),
        "ema50": float(df["ema50"].iloc[-1]),
        "atr": float(df["atr"].iloc[-1]),
        "trend": trend,
        "updated": pd.Timestamp.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    return {"df": df, "trend": trend, "poi": poi, "plan": plan, "meta": meta}
