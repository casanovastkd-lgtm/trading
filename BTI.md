# BTC Trade Intelligence — documentação técnica

Transformação do BTC Institutional Vision em plataforma pessoal de inteligência
operacional para futuros de BTCUSDT: um "TradingView particular" com gráfico ao
vivo da Binance, motor de confluência multi-timeframe e plano automático de
operação (entrada / stop / alvo) **somente quando existe configuração validada**.
Sem validade, o estado correto é **AGUARDANDO OPORTUNIDADE — NÃO OPERAR**.

> Ferramenta educacional de análise. Não executa ordens, não usa chaves privadas
> e não constitui recomendação financeira.

## 1. Auditoria do app anterior (inventário real do código)

| Componente | Onde | Fórmula / regra |
|---|---|---|
| RSI 14 | `engine.js rsi()` | Wilder |
| Bollinger | `bollinger()` | SMA20 ± 2,6σ (configurável) |
| EMA20 / EMA50 | `ema()` | exponencial clássica |
| MACD | `macd()` | 12/26/9, histograma |
| ATR | `atrSMA()` | SMA14 do True Range |
| VWAP | `vwap()` | ancorado no dia |
| SMC visual | `computeSwing/FVG/OB/Liquidez/Estrutura` | pivôs 5/5, FVG, order blocks, liquidez, BOS/CHoCH |
| Extremômetro | `extremeIndicators/extremeAt` | score 0–100/lado: RSI 30 + Bollinger 24 + stretch EMA20 16 + pernada 36h 12 + clímax 10 + MACD exausto 6 + volume 8 = 100; gatilho: score ≥70 + RSI ≥75/≤25 + (BB ou z≥2,2 ou stretch ≥1,2%) |
| Zonas S/R | `detectSRZones/srConfluence/srTargetZone` | clusters de swing (300 velas, ≥2 toques, tol. 0,5×ATR): PLENA ≤0,5×ATR / FORTE ≤1,5×ATR armam; stop estrutural além da banda +0,5×ATR; alvo = zona oposta |
| Contexto | `topContextAt` | divergências RSI (30) e MACD (20/10), sweep+rejeição na zona (25), clímax (15), pernada 36h (até 10) |
| Confirmação | `confirmTop` | Forte: fechamento além do meio do clímax ou fakeout; Fraca: corpo de rejeição (exige contexto ≥50) |
| Tendência (legada) | `detectTrend` | HH/HL = ALTA, LH/LL = BAIXA, senão RANGE (pivôs) |
| Estratégia legada | COLHEITADEIRA (escada C1–C4, disjuntor ±8,5%, trailing, guardas) | **Não é a estratégia deste produto** — permanece no código como referência/testes, mas a interface BTI a oculta (ver §6) |

**Não existia no app anterior** (registrado para não fingir reaproveitamento):
indicadores on-chain, Fear & Greed, Stochastic, ADX, funding rate, open interest
ou qualquer fonte externa além da Binance. O que se reaproveita de verdade é o
motor de indicadores acima; a camada de interpretação operacional é nova.

## 2. Arquitetura BTI (`engine.js`, funções `bti*`)

### 2.1 Regime de mercado 1h — `btiRegime(candles, ind, idx)`
- **Tendência**: preço vs EMA20 + inclinação da EMA20 (8 barras) + retorno 36h
  → `UPTREND` / `DOWNTREND` / `RANGE`.
- **Volatilidade**: ATR14 vs sua média de 50 → `EXPANSION` (≥1,25×),
  `COMPRESSION` (≤0,8×) ou `NORMAL`.
- **Exaustão bruta**: |stretch vs EMA20| e retorno da pernada (o contexto fino
  fica no `topContextAt` reaproveitado).

### 2.2 Hierarquia multi-TF
1D = direção predominante · 4H = estrutura · 1H = confirmação/preparação.
No navegador, as tendências históricas 4H/1D vêm de agregação dos candles 1h
(`btiAggregateCandles` + `btiTrendSeries`), e a tendência *atual* exibida no
painel vem do `detectTrend` legado sobre as séries reais 1h/4h/1d já buscadas.
15m/5m/1m são timeframes **de gráfico** (visualização); o refinamento de entrada
nesses TFs é trabalho futuro (§7) — a decisão continua no fechamento 1h.

### 2.3 Score de confluência — `btiScoreSetup(p)` (0–100, **não é probabilidade**)
Pesos contextuais (no RANGE, os pesos de tendência caem e o de S/R sobe):
S/R PLENA +25 / FORTE +18 · contexto da pernada ×0,25 (máx. 25) · Extremômetro
×0,15 (máx. 15) · alinhamento 1D/4H/1H (+10/+10/+5 ou −10/−6/−5) · virada de
momentum MACD +8/−4 · volume do clímax +6/+8 · exaustão (stretch ≥1,2%) +6 ·
qualidade do R:R +3/+5.

**Bloqueios (veto, independem do score)**: sem zona PLENA/FORTE · contra a
tendência diária sem PLENA+contexto ≥60 · reversão contra o 1H com contexto
<50 · R:R <1,5. Faixas: <40 NENHUMA · 40–59 FRACA · 60–74 EM_DESENVOLVIMENTO ·
75–84 INTERESSANTE · ≥85 ALTA_CONFLUENCIA. **Só ≥75 e sem bloqueios emite sinal.**

### 2.4 Plano estrutural — `btiPlan`
- **Entrada**: fechamento do candle 1h de confirmação (base real).
- **Stop**: além da zona de origem (+0,5×ATR de margem) com distância mínima
  de 0,75×ATR (invalidação técnica + folga de volatilidade).
- **Alvo**: meio da zona oposta se resultar R:R ≥1,5; senão múltiplo R
  configurável (padrão 2R). A escolha não é "o maior alvo": é a primeira
  região estrutural que paga ≥1,5R (discussão no §5).
- Distâncias % de risco/alvo e R:R são exibidas no painel e nas linhas.

### 2.5 Ciclo de vida — `btiSetupOutcome`
`AGUARDANDO` (não tocou a entrada) → `ATIVO` (tocou) → `LUCRO` (alvo) /
`PREJUIZO` (stop); `CANCELADO` se invalidar antes da entrada ou vencer a
validade (padrão 48h). Conservador intrabarra: invalidação antes do toque na
mesma vela cancela; SL antes do TP na mesma vela. Um sinal por vez; candidatos
expiram em 12 barras ou retração >3,5% (mesma regra do motor anterior);
mercado em cascata (|24h| >12%) não emite.

### 2.6 Backtest e calibração — `btiBacktest`
Sobre candles 1h **reais da Binance** carregados pelo navegador (1000 velas,
só fechadas; sem look-ahead: decisão no fechamento, fills por toque intrabarra
depois da confirmação). Custos: 0,10% round-trip de taxas + 0,04% de slippage
parametrizáveis, descontados em R. Métricas: win rate, profit factor,
expectancy (R), ganhos/perdas médios, drawdown máximo (R), Sharpe e Sortino
**por trade**, recortes LONG/SHORT e por regime, calibração por faixa de score
(**só exibida como "probabilidade histórica" com n≥10**), desempenho da 1ª vs
2ª metade do período (validação fora da primeira metade) e buy&hold do período.

## 3. Debate entre os agentes (síntese das decisões)

- **Quant vs Trader (alvo)**: o Trader queria o maior R:R; venceu a regra
  estrutural "primeira zona que paga ≥1,5R, senão 2R" — alvo na zona oposta é
  onde há realização plausível, e R:R maior sem zona vira múltiplo R honesto.
- **Auditor vs todos (score×probabilidade)**: score **não** é apresentado como
  % de lucro. A calibração por faixa só aparece com amostra ≥10 e vem do
  backtest, não da fórmula.
- **Especialista em Indicadores vs Quant (S/R)**: S/R com veto (PLENA/FORTE)
  ficou acima de qualquer soma de indicadores — divergência sem região perde
  força, como no motor anterior.
- **Engenharia (tempo real)**: WebSocket da Binance para o candle em formação
  (gráfico/preço) + REST polling para decisões (só em candle fechado). WS não
  decide nada — só atualiza tela. Reconexão automática com backoff de 3s.
- **UX/UI**: gráfico dominante; painéis compactos à direita (mercado,
  oportunidade, confluência, resultados). Linhas do plano só quando há sinal
  validado ativo/aguardando — e somem no encerramento.
- **Auditor (retrocesso honesto)**: o resumo antigo "dia de operação" foi
  removido; a versão anterior da Colheitadeira continua no código, oculta na
  interface, porque os testes dela protegem o motor reaproveitado.

## 4. Interface

- **Gráfico profissional** (Lightweight Charts): BTCUSDT perpétuo da Binance
  Futures (fallback spot), WebSocket `kline` por timeframe selecionado
  (1m–1d no gráfico), volume, crosshair, zoom/pan, indicadores ligáveis
  (SMC/EMA/VWAP/BB/EMA20/S/R) e linhas de preço do plano:
  **amarela = ENTRADA, vermelha = STOP, verde = ALVO**, com preço no título.
- **Status do mercado**: preço (WS), variação 24h, regime 1h, tendência
  1D/4H, volatilidade (regime + ATR%), conexão (WS/REST).
- **Oportunidade atual**: estado em linguagem direta, score/faixa, entrada,
  stop, alvo, R:R, distâncias %, validade restante.
- **Confluência**: fatores a favor/contra, alinhamento 1D/4H/1H e bloqueios
  explícitos — o app explica por que está fora quando está fora.
- **Resultados**: métricas do backtest ao vivo sobre o histórico real
  carregado + calibração da faixa do sinal atual.
- Layout responsivo (gráfico em cima, painéis abaixo em telas estreitas).

## 5. Segurança e limites operacionais

- Sem chaves, sem execução de ordens; só endpoints públicos.
- Um sinal por vez; deduplicação por horário do sinal; journal local
  (`bti_journal_v1`, máx. 100 registros) com todos os sinais validados.
- Decisões apenas em candle 1h fechado; a vela em formação só mexe o gráfico.
- **Limitações conhecidas (v1)**: spread/funding não são lidos em tempo real
  (o custo entra como parâmetro fixo no backtest); refinamento de entrada em
  15m/5m não implementado; walk-forward completo com refit de parâmetros e
  seleção de R:R por expectancy histórica são próximos passos (hoje: validação
  por metades do período); backtest mostrado no painel usa as 1000 velas 1h
  mais recentes (~41 dias) — janelas maiores exigem fetch paginado.

## 6. O que foi removido/oculto da interface

Extremômetro visual antigo, boleta da Colheitadeira, auditor de escada e
diário de ciclos reversos foram **ocultos** (`hideLegacyBTI`) — o código
permanece no repositório e nas suítes de teste porque o motor (indicadores,
S/R, contexto, confirmação) é reaproveitado pela camada BTI. Reexibir é uma
mudança de uma linha quando se quiser.

## 7. Próximos passos sugeridos (ordem de valor)

1. Walk-forward com seleção de R:R por expectancy fora da amostra.
2. Janela de backtest maior (fetch paginado 1h/15m da Binance).
3. Refinamento de entrada em 15m (toque/reteste na zona de entrada) com
   cancelamento se não confirmar.
4. Custo dinâmico: funding rate atual + spread estimado do book (REST público).
5. Alertas do navegador para sinal validado/cancelado/encerrado (já há toast
   quando os alertas estão ligados).

## 8. Testes

- `tests/test_bti.js`: regime, score/bloqueios, plano, ciclo de vida, métricas
  e backtest ponta a ponta sobre fixture sintética.
- As 11 suítes anteriores do motor continuam verdes (o motor foi preservado).
- O backtest de produção roda **no navegador do usuário** sobre candles reais
  da Binance; no sandbox/CI não há acesso à Binance, por isso não há números
  de backtest "de exemplo" neste documento — o painel Resultados os calcula
  localmente a partir dos dados reais.

## 9. Reformulação total (v2) — o que mudou e por quê

Auditoria visual da v1: glows decorativos, fileira de tiles redundantes com o
painel de mercado, chip do gráfico disputando atenção com a decisão e BOS/CHoCH
marcando o gráfico inteiro (poluição). A v2 reconstrói a experiência mantendo
o motor quantitativo:

- **Terminal limpo**: glows removidos, tiles ocultos, gráfico maior
  (`min(68vh, 680px)`) e trilho lateral só com decisão → justificativa →
  resultados → histórico. Hierarquia: gráfico > decisão > evidências > métricas.
- **Decisão central única**: LONG / SHORT / WAIT com a sequência do setup
  visível (CONTEXTO → REGIÃO S/R → GATILHO → CONFIRMAÇÃO → ENTRADA), cada etapa
  com seu estado — sem sinal, as etapas param onde a cadeia quebrou.
- **Camadas com relevância**: BOS/CHoCH só nas últimas 250 barras do gráfico;
  OB/FVG já eram só os 5 mais recentes não mitigados; liquidez, 3 níveis.
- **Dados com carimbo**: relógio de Brasília + countdown do fechamento 1h,
  "atualizado HH:MM:SS" a cada tick do WebSocket, conexão WS/REST explícita.
  Preço em tempo real (WS) é visual; decisões continuam só em candle fechado.
- **Histórico operacional (paper)**: journal com validados, **cancelados** e
  **rejeitados** (novo coletor `rejectedOut` no motor: tentativas confirmadas
  barradas por score/bloqueios, uma por candidata, com motivo), filtros por
  direção/estado e resumo paper (win/PF/expectancy/DD em R sobre os registros).
  Nada é apresentado como conta real.
- **Chip do gráfico determinístico da BTI**: sem sinal válido, lê
  AGUARDANDO OPORTUNIDADE — NÃO OPERAR (não mais o texto legado).
- **Resultados** ganham recorte por regime ao lado do LONG/SHORT.

## 10. Timing: separação previsão × execução (v23) — diagnóstico e correção das entradas prematuras

**O problema (diagnóstico estrutural).** No fluxo anterior, três coisas estavam fundidas numa
única etapa: (1) o Extremômetro/score **previa** uma reversão em zona de exaustão; (2) o candle de
"confirmação" (rejeição wick + close na direção oposta à do movimento) era aceito como prova de
reversão; (3) a entrada era liberada **no fechamento desse mesmo candle**. O defeito: rejeição
relativa ao candle de clímax **não é** reversão — é apenas "não fez nova máxima neste candle".
Em contexto de tendência forte (ex.: SHORT sinalizado com BTC ainda subindo), o preço pode
continuar subindo consideravelmente após o sinal e só cair depois: quem entrou na confirmação
cruzou o stop ou sofreu MAE grande no caminho. Simétrico para LONGs em fundos.

**Correção estrutural (separação obrigatória).** Agora o software tem duas camadas distintas:

1. **Identificação da oportunidade** (hipótese em zona): Extremômetro + score de confluência +
   candle de rejeição em zona S/R forte/plena. Isso produz `SETUP EM FORMAÇÃO` — **sem linha
   amarela de entrada** (apenas a zona preliminar tracejada cinza no gráfico).
2. **Confirmação de execução** (gatilho): o preço precisa **demonstrar** a reversão romp tensão
   da estrutura usando o candle de confirmação como referência — sem operar na previsão.

**Estados do ciclo de vida (v23):**

| Estado | Significado |
|---|---|
| `OBSERVANDO` | sem setup candidato validado (painel "AGUARDANDO OPORTUNIDADE") |
| `SETUP EM FORMAÇÃO` (`EM_FORMACAO`) | hipótese em zona S/R; plano provisório; **não operável** |
| `CONFIRMAÇÃO` | gatilho de execução satisfeito aguardando o preenchimento (reteste no modo C) |
| `ENTRADA VALIDADA` (`ATIVO`) | entrada executada; plano recalculado no gatilho; linha amarela |
| `CANCELADO` | invalidação pré-gatilho, expiração sem gatilho ou setup vencido sem toque |

**Mecanismos de execução comparados (backtest A×B×C×D, painel de resultados):**

- **A (legado/imediato):** entrada no fechamento do candle de confirmação (comportamento v21/v22).
- **B (estrutural):** SHORT só após candle fechar **abaixo da mínima** do candle de confirmação
  (LONG simétrico: fecha acima da máxima) — MSS/CHoCH mínimo de 1 candle.
- **Bm (momentum):** close cruza a EMA20 na direção da troca + histograma MACD virando a favor.
- **C (reteste):** após o rompimento estrutural de B, entrada no reteste do nível do gatilho
  (janela de 24 candles); melhor preço, mais cancelamentos pré-preenchimento.
- **D (adaptativo, padrão):** volatilidade em EXPANSION → Bm (já está se movendo); demais
  regimes → B. Nenhum modo trata sinal isolado (RSI extremo, divergência, toque em banda) como
  entrada confirmada — esses fatores só *formam a hipótese*, nunca disparam sozinhos.

**Saúde pré-gatilho:** enquanto o gatilho não vem, o setup é monitorado: se o preço cruza a
**invalidação provisória** (stop estrutural da zona) antes do gatilho → `CANCELADO` por
invalidação pré-gatilho (a hipótese morreu; não se persegue). Se a janela de execução (36
candles padrão) expira sem gatilho → `CANCELADO` ("sem gatilho"). A excursão adversa
pré-gatilho é registrada (`maePrePct`) — é exatamente o custo de "entrar cedo" que o modo A pagaria.

**Recálculo do plano no gatilho:** entrada = fechamento do gatilho (B/Bm) ou nível retestado (C);
stop = além da zona + margem de ATR (mín. 0,75×ATR); alvo = zona oposta se dar RR ≥ 1,5, senão
múltiplo R configurado. Nada do plano provisório é reutilizado cegamente.

**Métricas de timing por operação:** `maeR`/`mfeR` (excursões adversa/favorável em R),
`maePrePct`, `triggerKind`, tempos de entrada/saída. Agregados no painel e no comparador
A→D (nº de operações, expectancy, MAE médio, PF) sobre **os mesmos setups validados** — só o
gatilho muda, portanto a comparação isola o efeito do timing.

**Resultados (evidência):**

- Suíte `test_bti.js`: ciclo de vida por modo (invalidação pré-gatilho, expiração sem gatilho,
  estado EM_FORMACAO sem entrada), exemplo sintético de entrada prematura SHORT (modo A entra e
  sofre MAE alto; modo B espera, entra no rompimento com MAE menor e preço melhor), métricas
  MAE/MFE e comparador A/B/C/D sobre setups idênticos. ✅ TODOS OK local; 12 suítes verdes.
- **Dados históricos reais continuam indisponíveis neste ambiente** (a sandbox não alcança a
  Binance; o backtest roda no navegador do usuário). Por honestidade: **nenhum número de
  "entradas prematuras eliminadas" é afirmado aqui** — o painel A→D mostra a comparação ao vivo
  nos dados do usuário, sem look-ahead (o gatilho usa só candles fechados; o preenchimento é no
  fechamento do candle do gatilho ou no toque intrabar do reteste, conforme o modo).
- A prova de que a separação funciona estruturalmente está no exemplo sintético testado: o modo
  B **não entra** enquanto o preço sobe contra a hipótese (vira `EM_FORMACAO`/aguarda), e só
  entra quando o fechamento rompe a mínima do candle de confirmação.

**Limitações restantes:** (1) os gatilhos B/Bm/C são mínimos (1 candle / EMA20+MACD / 1
reteste) — confirmações mais ricas (estrutura em timeframe menor, volume, VWAP) entram como
campos de score futuros, não como bloqueio binário prematuro; (2) a janela de execução (36
candles) e a janela de reteste (24) são parâmetros fixos; (3) fora da amostra só é possível
no navegador, com os dados carregados — o código não injeta dados externos; (4) a causa-raiz
"RSI/candle isolado ≠ reversão" está corrigida no gatilho, mas a hipótese continua nascendo de
sinais de exaustão — por design: ela só vira operação após confirmação de preço.

**Garantias mantidas:** score = contexto (não probabilidade); sem execução automática; sem
chaves; candle em formação nunca é gatilho; nada é operado sem entrada validada.
