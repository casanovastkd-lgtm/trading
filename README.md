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

- **🎯 CAÇADOR DE EXTREMOS (auditor de decisão, zero clique):** objetivo único —
  pegar **picos de movimento e operar a reversão**. Um **Extremômetro**
  multi-indicador sobre o candle **fechado de 1h** soma: RSI14 extremo,
  fechamento além da Bollinger(20, 2,6σ)/z-score, stretch vs EMA20, pernada
  impulsiva de 36h, candle de clímax, MACD exausto e volume de clímax.
  **Sobrecompra ≥70 + RSI ≥75 → VENDA** (o trade da foto 📸); **sobrevenda
  ≥70 + RSI ≤25 → COMPRA**. O padrão flush/clímax (TOPO&FLUSH/FUNDO&RECOVERY)
  entra como contexto confirmado no ciclo. As decisões só armam com
  **confluência S/R**: zonas horizontais de suporte/resistência (clusters de
  swing tocados ≥2×) são plotadas no gráfico e o extremo precisa tocar uma
  delas (PLENA/FORTE ≤1,5×ATR) — o ciclo nasce com stop estrutural da zona e
  alvo na zona oposta, e o histórico marca só as entradas confluentes
  (VENDA/COMPRA); o card “Extremômetro” mostra os dois scores e os
  componentes ao vivo. **Em dois estágios** (nada de vender/comprar no
  primeiro extremo): o disparo vira **candidata a topo/fundo**, com o
  contexto da pernada calculado na hora (divergências de RSI/MACD,
  varredura+rejeição na zona, candle de clímax, pernada de 36h). Se a
  pernada esticar, a candidata acompanha a nova extrema; expira ao retrair
  >3,5% ou após 12 candles. O ciclo **arma só no fechamento de confirmação**
  (rejeição forte/fakeout — ou fraca com contexto ≥50), com a base no
  fechamento da confirmação e a **extrema exata** do movimento na boleta;
  até lá o veredito mostra “TOPO/FUNDO EM FORMAÇÃO — não opera ainda”, com
  o gatilho exato do fechamento. **Trocar o timeframe do gráfico não muda a
  recomendação**: veredito, card do ciclo, boleta e calculadora são fixos no
  fechamento de 1h (outros TFs são só leitura visual do gráfico). A mecânica
  de execução segue a da COLHEITADEIRA:
  escada retrocarregada (C1 base 10% · C2 ∓1,5% 17,5% · C3 ∓3,5% 27,5% · C4
  ∓6% 45% da margem do ciclo, isolada 5x, step 0,001) + disjuntor STOP-MARKET
  a ±8,5% da base; operador posiciona uma vez e confirma, e o app **audita
  fills pelo toque de preço**, mantém médio/PnL e emite a diretiva. Saídas:
  toque na **EMA20(1h)** (ganho mín +0,05% s/ médio), **trailing** de overshoot
  (+1,2% → recuo de 0,8%), disjuntor e **time stop de 72h**. Travas de
  reentrada: histerese RSI 40/60, cooldown 6h pós-disjuntor, guarda diária
  −8% e bloqueio de cascata (|24h| > 12%). Métrica-mestra: **colheitas :
  disjuntores** (>4:1). O SMC do gráfico (OB/FVG/BOS, score, multi-TF)
  continua como camada de *análise auxiliar* do operador. Botão **⛶ Expandir**
  (ou dois cliques) para tela cheia.

## 🧪 Testes e backtest

- **Testes automatizados** (`tests/`, Node puro, sem dependências): sintaxe + suítes do
  Extremômetro, Colheitadeira (escada/fills/saídas/guardas), flush/topo, regressão de
  "TF não muda a recomendação", rearm após reload e simulação de navegador.
  Rodam em CI a cada push/PR (`.github/workflows/ci.yml`). Local: `for t in tests/test_*.js; do node "$t"; done`
- **Backtest histórico** (`backtest.js`): simula Extremômetro + escada + guardas sobre
  klines 1h reais com fees (e funding opcional), imprime razão colheita:disjuntor,
  expectancy, drawdown e grade de sensibilidade:
  `node backtest.js --from 2020-01-01` (busca na Binance, perp com fallback spot)
  ou `node backtest.js --csv klines1h.csv --sens`.
- Auditoria de código completa em [`AUDIT.md`](AUDIT.md).

## 🚀 Deploy (GitHub Pages — só a partir da `main`, com CI verde)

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

## 🧭 BTC Trade Intelligence (produto atual)

O app foi reformulado: **BTC Trade Intelligence** — plataforma pessoal de
inteligência operacional sobre o gráfico BTCUSDT perpétuo da Binance (tempo
real via WebSocket), com motor de confluência multi-TF (1D/4H/1H) e regimes de
mercado que só desenha o plano (linhas amarela=entrada, vermelha=stop,
verde=alvo, com R:R e validade) quando existe sinal validado — fora isso, o
estado é **AGUARDANDO OPORTUNIDADE — NÃO OPERAR**. O painel de resultados roda
backtest ao vivo sobre as 1000 velas 1h reais carregadas (win rate, PF,
expectancy em R, drawdown, calibração por faixa de score). Auditoria completa
do motor anterior, arquitetura, debate técnico e limites: **[BTI.md](BTI.md)**.
As seções abaixo descrevem o produto anterior (Extremômetro/Colheitadeira),
cujo motor é reaproveitado pela camada BTI.

## 📈 Indicador Pine (TradingView)

`pine/btc_institutional_vision.pine` leva a mesma lógica do app para o
gráfico da TradingView: **decisão sempre no candle fechado de 1H** (o
timeframe do gráfico é só visual — sem repaint), Extremômetro → candidata a
topo/fundo (contexto + confluência S/R) → confirmação no ponto exato →
escada Colheitadeira com guardas. Plota as operações em **caixas estilo
foto** (verde = entrada→alvo na zona oposta, vermelho = entrada→disjuntor,
com histórico completo, tag de entrada, X de saída e tag TP no alvo
atingido), as zonas S/R atuais, a linha da extrema da candidata,
dashboard e alertas.

Para usar: TradingView → gráfico do BTCUSDT → **Pine Editor** → novo
indicador em branco → colar o código → **Adicionar ao gráfico**. As
divergências em relação ao app web (fills por barra de 1H, guarda diária em
% da margem) estão documentadas no cabeçalho do arquivo.
