# 📈 BTC Institutional Vision (Web, sem IA)

App web de análise de **BTC/USDT (Binance)** usando **Smart Money Concepts (SMC)
puro em código** — sem nenhum modelo de linguagem, sem chave de API e sem custo.

🌐 **Como roda:** site **estático** no GitHub Pages (igual ao `BTC-ACUMULA`). O
navegador busca as velas reais diretamente da Binance pública
(`GET /api/v3/klines`, com CORS liberado) — **não há backend**, então o site
mostra dados reais assim que você o abre, em qualquer dispositivo.

> ⚠️ Conteúdo educacional. Trading de cripto envolve risco de perda. Isto não é
> recomendação financeira e o app nunca executa ordens.

---

## ✨ O que ele faz

- **Estrutura de mercado:** Swing Highs/Lows, BOS/CHoCH, Order Blocks, FVG e
  Liquidez (sweeps) — implementados em JavaScript puro (`engine.js`).
- **Indicadores clássicos:** RSI(14), EMA50 e ATR(14) nativos (sem dependências).
- **Detecção de tendência** (ALTA / BAIXA / RANGE) e do **POI** (Order Block ou
  FVG ativo, não mitigado e próximo ao preço, na direção da tendência).
- **Boleta estilo Binance Futures:** entrada limite no POI, stop loss estrutural,
  TP1 parcial e **TP2 no alvo institucional** (próxima liquidez/estrutura), com
  **filtro obrigatório de Risk/Reward ≥ 1:2**.
- **Calculadora de risco:** risco em USDT, tamanho em BTC, notional e alavancagem
  a partir da sua banca e % de risco por trade.
- Sem setup válido → exibe **AGUARDAR** (sem forçar trade).
- Gráfico candlestick com EMA50, zonas de OB/FVG, linhas de liquidez, RSI embaixo
  e marcação de Entrada/SL/TP1/TP2 quando há plano válido.

## 🖥️ Terminal profissional (v2)

- **Gráfico estilo TradingView** (Lightweight Charts): candles, volume, EMA50,
  VWAP, painéis de RSI e MACD, marcadores de BOS/CHoCH/OB/FVG e linhas de
  Entrada/SL/TP1/TP2 — com zoom/pan e crosshair magnético.
- **Score de confluência 0–100 (A+ a D)** com checklist auditável por setup
  (estrutura, HTF, distância do POI, RSI, MACD, VWAP, RR, sweep).
- **Modos de entrada claros e acionáveis:** `AGORA` (preço dentro da zona →
  a mercado), `PROGRAMADA` (ordem limite no POI, só se estiver perto) ou
  `AGUARDAR` (zona já consumida/atravessada ou distante demais). Zonas que o
  preço já tocou e reagiu são descartadas — nada de "momento que já passou".
- **Confluência multi-timeframe** automática (1h/4h/1d).
- **Foco BTC/USDT:** somente o gráfico BTC/USDT consta e é analisado (ticker 24h ao vivo) — sem seletor de outros ativos.
- **Alertas:** auto-atualização configurável + notificação (toast, som e
  navegador) quando surge um setup válido com RR ≥ 1:2.
- **📒 Diário de sinais:** registra os setups, acompanha TP1/TP2/SL nas velas
  seguintes e mostra **win rate e R médio reais** da estratégia (localStorage).
- **Calculadora de risco completa:** tamanho, notional, alavancagem, margem e
  preço de liquidação estimado. Boleta copiável para a corretora.
- **Correção importante:** o stop loss estrutural fica do lado correto (além
  da zona do POI + 0,5×ATR) e a entrada é no meio da zona (50% — consequent
  encroachment).

- **🛡️ Auditor autônomo (zero clique):** a cada 20s (padrão) o app varre
  **somente o BTC/USDT × 15m/30m/1h/4h**, ranqueia por score e só "fala" quando um
  cenário atinge o mínimo de qualidade (score ≥ 60). Estabilidade
  inteligente (sem "congelar"): as decisões usam **só velas fechadas** —
  nunca o tick intra-vela —, ordens limite exigem **confirmação em 2
  fechamentos da mesma zona**, a identidade do setup é a **zona** (OB/FVG),
  não o preço, e a chamada só termina por desfecho, invalidação estrutural
  (virada de tendência) ou expiração programada da ordem limite. O gráfico
  plota **somente a chamada cometida** (zonas de gain/stop + entrada/TP1/TP2),
  nunca o plano instantâneo do TF em tela. Botão **⛶ Expandir** (ou dois
  cliques) para tela cheia.

## 🚀 Deploy (GitHub Pages — grátis, 1 clique)

O workflow `.github/workflows/deploy.yml` publica automaticamente a cada push
para `main` (e para esta branch). Só falta **ativar uma vez** no repositório:

1. No GitHub, abra **Settings → Pages** do repositório.
2. Em **Build and deployment → Source**, escolha **GitHub Actions**.
3. Pronto — o workflow roda e o site fica em:
   **`https://casanovastkd-lgtm.github.io/trading/`**

> Observação: a ativação do Pages exige permissão de administrador do repo, por
> isso é um clique manual seu (não foi possível fazer pela API deste ambiente).

## 💻 Rodar localmente

Qualquer servidor estático serve, por exemplo:

```bash
python3 -m http.server 8000
# abra http://localhost:8000 no navegador
```

## 📂 Estrutura

```
trading/
├── index.html          # Página (tema escuro Binance)
├── styles.css          # Estilos
├── engine.js           # SMC + RSI/EMA/ATR + tendência/POI/plano (roda no navegador)
├── app.js              # Interface: gráfico Plotly, boleta e calculadora de risco
├── .github/workflows/
│   └── deploy.yml      # Publica no GitHub Pages a cada push
├── analysis_engine.py  # (alternativa) mesma lógica em Python…
└── app.py              # …e a UI Streamlit correspondente, mantidas como referência
```

## 🧠 Melhorias em relação ao blueprint original

| Item | Blueprint | Esta versão |
|---|---|---|
| Dependências de indicadores | `pandas-ta` (frágil) | **RSI/EMA/ATR nativos** em JS e em Python |
| Import da lib SMC (Python) | `import smartmoneyconcepts as smc` (quebra) | **`from smartmoneyconcepts import smc`** (corrigido) |
| Alvo (TP2) | fixo em 2R (RR sempre 2) | **alvo institucional** na próxima liquidez/estrutura, com piso de 2R |
| POI | primeiro OB/FVG qualquer | **ativo, não mitigado e próximo ao preço** (relevância) |
| Confluência | apenas textual | **BOS/CHoCH recente na direção do trade** como gate real |
| Arquitetura | backend Streamlit | **site estático no GitHub Pages**, dados direto da Binance no navegador |

## 🔧 Testar a engine (Node)

```bash
node --check engine.js && node --check app.js
node -e "const {analyze}=require('./engine.js'); console.log('ok')"
```
