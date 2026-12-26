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
- **Alertas:** vigília contínua + notificação (toast, som e navegador) quando
  a Colheitadeira arma um ciclo, preenche uma camada ou encerra o ciclo.
- **📒 Diário de ciclos:** registra cada ciclo do gatilho ao desfecho, com
  médio preenchido, PnL estimado e a razão **colheitas : disjuntores**
  (métrica-mestra da estratégia) em localStorage.
- **Calculadora de risco completa:** tamanho, notional, alavancagem, margem e
  preço de liquidação estimado. Boleta copiável para a corretora.
- **Correção importante:** o stop loss estrutural fica do lado correto (além
  da zona do POI + 0,5×ATR) e a entrada é no meio da zona (50% — consequent
  encroachment).

- **🚜 COLHEITADEIRA (auditor de decisão, zero clique):** reversão à média em
  extremos de **1h** no BTC perpétuo. Dois gatilhos em candle **fechado** (mesma
  escada/economia): **(1) EXTREMO** — RSI14 ≤18 + fechamento abaixo da
  Bollinger(20, 2,6σ) = LONG (compra o pânico); RSI ≥82 + acima da superior =
  SHORT; **(2) TOPO&FLUSH / FUNDO&RECOVERY** (padrão “foto”: **venda** da
  euforia no candle de clímax após pernada impulsiva — e o espelho, compra do
  pânico no fundo; corpo ≥1,2% e ≥1,6×ATR fechando na extrema, com limiares
  relaxados quando o RSI está extremo ≥75/≤25, nova extrema de 12 candles e
  RSI em spike/crash — dispara no fechamento do candle de clímax, antes da
  queda/recuperação completar). O card “Leitura do
  movimento” classifica o padrão ao vivo (pernada → flush → recuperação) e os
  flushes históricos são marcados no gráfico. O app arma o **FAÇA ISSO** com a
  escada retrocarregada (C1 base 10% · C2 −1,5% 17,5% · C3 −3,5% 27,5% · C4 −6%
  45% da margem do ciclo, isolada 5x, quantidades no step 0,001) + disjuntor
  STOP-MARKET a ±8,5% da base; o operador posiciona uma vez e confirma, e o app
  **audita fills pelo toque de preço**, mantém médio/PnL e emite a diretiva
  ("aguardando C3…" → "FECHAR TUDO no toque da EMA20"). Saídas: toque na
  **EMA20(1h)** (ganho mín +0,05% s/ médio), **trailing** de overshoot
  (+1,2% → recuo de 0,8%), disjuntor e **time stop de 72h**. Travas de
  reentrada: histerese RSI 40/60, cooldown 6h pós-disjuntor, guarda diária
  −8% e bloqueio de cascata (|24h| > 12%). A métrica-mestra exibida de forma
  contínua: **colheitas : disjuntores** (a tese vive acima de 4:1). O SMC do
  gráfico (OB/FVG/BOS, score, multi-TF) continua como camada de *análise
  auxiliar* do operador — a recomendação de trade é só da Colheitadeira.
  Botão **⛶ Expandir** (ou dois cliques) para tela cheia.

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
