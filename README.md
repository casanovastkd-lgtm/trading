# 📈 BTC Institutional Vision (Web, sem IA)

App web em **Python + Streamlit** que analisa o par **BTC/USDT (Binance)** usando
**Smart Money Concepts (SMC) puro em código** — sem nenhum modelo de linguagem.
Ele baixa as velas reais via `ccxt`, calcula indicadores clássicos e estrutura
de mercado (Order Blocks, FVG, Liquidez, BOS/CHoCH) e devolve uma **boleta estilo
Binance Futures** com filtro de qualidade obrigatório (RR ≥ 1:2).

> Custo: **$0**. Deploy gratuito no Streamlit Community Cloud. Nenhuma chave de API.

---

## ✨ Melhorias em relação ao blueprint original

| Item | Blueprint | Esta versão |
|---|---|---|
| Cálculo de RSI/EMA/ATR | dependia de `pandas-ta` (frágil) | **cálculo nativo** com `pandas`/`numpy` (zero dependência problemática) |
| Import da lib SMC | `import smartmoneyconcepts as smc` (quebra) | **`from smartmoneyconcepts import smc`** (corrigido) |
| Alvo (TP2) | fixo em 2R (RR sempre 2) | **alvo institucional na próxima liquidez/estrutura**, com piso de 2R → RR real e significativo |
| POI | primeiro OB/FVG qualquer | **Order Block/FVG ativo, não mitigado e próximo ao preço** (relevância) |
| Confluência | apenas textual | **BOS/CHoCH recente na direção do trade** como gate real |
| Interface | básica | **tema escuro Binance**, candlestick + EMA50 + OB/FVG/Liquidez plotados, RSI embaixo |
| Resiliência | — | tratamento de erro de rede, cache de 60s no fetch, aviso "AGUARDAR" explícito |

---

## 🧱 Stack

- **Streamlit** — interface web (deploy gratuito)
- **ccxt** — OHLCV público do BTC/USDT (sem chaves)
- **smartmoneyconcepts** — Swing Highs/Lows, Order Blocks, FVG, Liquidity, BOS/CHoCH
- **pandas / numpy / plotly** — indicadores e gráficos (RSI, EMA50, ATR nativos)

## 📂 Estrutura

```
trading/
├── app.py              # Interface Streamlit (tema escuro Binance)
├── analysis_engine.py  # Coleta de dados + SMC + indicadores + geração do plano
├── requirements.txt    # Dependências pinadas
├── .streamlit/
│   └── config.toml     # Tema escuro
└── README.md
```

---

## 🚀 Como rodar localmente

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
streamlit run app.py
```

Abra http://localhost:8501. Escolha o timeframe, ajuste o risco e clique em
**Analisar BTC/USDT**.

> Observação: o app precisa de acesso à internet para buscar as velas na Binance.

---

## ☁️ Deploy (Streamlit Community Cloud — gratuito)

1. Faça push deste repositório para o GitHub.
2. Acesse **https://share.streamlit.io** → **New app**.
3. Selecione o repo `casanovastkd-lgtm/trading` e a branch deste app.
4. **Main file path:** `app.py`.
5. Nenhuma chave/secret necessária (`ccxt` é público).
6. Publica em `https://<seu-app>.streamlit.app`.

---

## 🧠 Metodologia

1. **Dados:** `ccxt.binance().fetch_ohlcv('BTC/USDT', tf, limit=300)`.
2. **Indicadores:** RSI(14), EMA(50), ATR(14) — usado para dimensionar o SL.
3. **Estrutura:** compara os últimos topos/fundos de swing → `ALTA` (HH/HL),
   `BAIXA` (LH/LL) ou `RANGE`.
4. **POI:** Order Block ou FVG **não mitigado**, na direção da tendência e
   próximo ao preço (pullback).
5. **Plano:**
   - Entrada no limite do POI (inferior p/ LONG, superior p/ SHORT).
   - SL atrás do pavio do POI + buffer de ATR.
   - TP1 = +1R; TP2 = próxima liquidez/estrutura (piso 2R).
   - RR = (TP2 − Entry) / Risco.
6. **Filtro de qualidade:** se `RR < 1:2` ou não houver POI/confluência válida,
   retorna explicitamente **"AGUARDAR — Sem setup claro no momento"**.

---

## ⚠️ Disclaimer

Conteúdo **educacional**. Trading de cripto envolve risco de perda. Este app **não**
é recomendação de investimento. Use por sua conta e risco.
