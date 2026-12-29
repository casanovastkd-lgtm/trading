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

## 11. Auditoria S/R e anti-repetição (v24) — relatório final

### 11.1 Por que as vendas SHORT se repetiam nos mesmos pontos (causas reais, no código)

Auditado o caminho completo INDICADORES → SETUP → CONFIRMAÇÃO → ENTRADA → DESENHO. Causas:

1. **Sem memória de zona no scan (`btiFindSetups`) — causa principal.** Após um setup encerrar
   (lucro, prejuízo ou cancelamento pré-gatilho), o scan retomava em `exitIdx+1` sem registrar
   que aquela região já fora operada. Como o gatilho do Extremômetro é **condição de nível**
   (RSI ≥75 + score ≥70 + proximidade da Bollinger), enquanto o preço orbita a mesma resistência
   ele dispara candle após candle.
2. **Rearme infinito do candidato.** Novo extremo na mesma direção **substituía** o candidato
   sem limite — preço "moendo" a resistência gerava candidato novo indefinidamente.
3. **Motor antigo premiava repetição.** `detectSRZones` graduava força por `toques×10`: a zona
   mais orbitada vencia sempre a confluência, e a janela deslizante de 300 barras reproduzia
   o mesmo cluster (mid praticamente idêntico) a cada candidato — entradas no mesmo ponto.
4. **Duas fontes de zona divergentes (o desenho ≠ decisão).** O gráfico desenhava
   `detectSRZones(ref1hNow.candles)` — série `analyze()` do TF em tela **incluindo o candle em
   formação** (podia repintar intrabar) — enquanto o BTI decidia sobre `btiClean` (1000 velas,
   só fechadas) com zonas recalculadas no instante de cada candidato. Zonas vistas ≠ zonas usadas.
5. **Journal incompleto.** Só o **último** setup era registrado a cada refresh; setups repetidos
   na mesma zona entravam como registros distintos (dedupe só por tempo+direção).
6. Linhas do gráfico eram removidas/recriadas a cada render (sem acúmulo) — mas redesenhadas a
   partir das zonas divergentes do item 4, até 18 linhas (6 zonas × top/bottom/mid).

### 11.2 Correções aplicadas

- **Anti-repetição estrutural no scan:** zona operada (mesma direção, banda sobreposta **ou**
  mids a ≤2,5×ATR **ou** entrada a <1,25×ATR) fica bloqueada; libera só após cooldown
  (48 barras pós-saída) **e** deslocamento de fechamento para fora da banda ≥1,5×ATR
  (nova disputa real) — lucro rumo ao alvo **não** libera. Tentativa bloqueada vira rejeição
  registrada com o motivo, não sinal. **Prova causal em teste:** mesma série, dois ataques à
  mesma resistência → cooldown ligado: 1 SHORT (63797) + rejeição "anti-repetição:";
  cooldown desligado: 2 SHORTs (63797 e 64034) — reprodução exata do defeito.
- **Rearmes limitados** (máx. 2 substituições do candidato).
- **Fonte única de zonas:** gráfico e decisão usam o mesmo motor v2 sobre candles **fechados**
  (`btiClean`), calculado 1× por candle fechado e cacheado. Refinamento 15m opcional sobre
  candles 15m fechados buscados periodicamente.
- **Journal registra todos os setups novos**, com zona/força/origem/sweep de cada um.

### 11.3 Novo motor de S/R (`sr*` no engine.js)

- **Pivôs confirmados:** fractal L=5 (1h) / 4 (4h) / 3 (1d); só existe em `idx+L` (sem repaint —
  teste de prefixo prova estabilidade). Relevância: proeminência ≥0,8×ATR **e** deslocamento
  pós-pivô ≥1×ATR — oscilação miúda nunca vira zona.
- **Clustering:** pivôs agrupados com tolerância 0,4×ATRmed; banda = [mín−0,18×ATR, máx+0,18×ATR],
  largura mínima 0,3×ATR — largura segue a volatilidade, sem % fixo.
- **Força (0–100) por comportamento, não por toques:** episódios de disputa (reações distintas
  separadas por fechamento fora da banda; toques agrupados no mesmo episódio contam 1) +
  deslocamento médio pós-reação + volume das reações vs. mediana + recência + proeminência +
  rejeições com close de volta; rompimento sem reação pune (−25), inversão confirmada premia.
- **Volume Profile real** (volume por candle da Binance): POC/VAH/VAL (área 70%) e HVN/LVN —
  zona sobre POC/HVN ganha força; zona em LVN (travessia rápida) perde.
- **MTF:** zonas 4h/1d agregadas das 1h fundem com as de 1h (bônus +5/+8 e `originTf`
  prioritário) ou entram como macro autônomas; dedupe final por proximidade.
- **Polaridade:** rompimento (close além da banda com deslocamento ≥1×ATR) + reação posterior
  segurando do outro lado = `flipped` (resistência→suporte), nunca por um toque momentâneo.
- **Liquidez:** equal highs/lows (`srEqualExtremes`), sweeps por zona (episódios que varrem
  além da banda e fecham de volta = captura BSL/SSL), falsos rompimentos distinguidos de
  rompimento legítimo pela classe do episódio (REACTION × BREAK × WEAK).

### 11.4 Integração com as operações (Parte 6)

Estados que o app agora distingue: **zona identificada** (preço dentro de zona FORTE/PLENA →
painel diz "região de interesse, NÃO é sinal") → **oportunidade em formação** (Extremômetro em
zona) → **captura de liquidez** (etapa LIQUIDEZ no pipeline; modo D exige sweep, rejeição de
contexto ou zona ≥65) → **rejeição confirmada** (candle de rejeição) → **estrutura** (gatilho
B/Bm/C da v23) → **entrada validada** (linha amarela só aqui). Força e origem (TF) da zona
entram no score; alvo usa a zona oposta mais forte (`srTargetZone2`); stop continua estrutural
(além da banda + margem de ATR).

### 11.5 Visual (Parte 4)

No máximo ~5 zonas (2 acima + 2 abaixo + a que contém o preço), só FORTE/PLENA: bandas finas
pontilhadas verde/vermelho discretos, rótulo no meio com papel·TF·força (`RESIST·4H·72`),
rompida em cinza (`ROMPIDA`), invertida sinalizada (`INVERSÃO`). Sem dezenas de retângulos.

### 11.6 Comparação A/B/C/D e evidências

Painel de resultados: `S/R A→D` (legado → pivôs+cluster → +volume/MTF → +liquidez) com ops,
PF, expectancy e MAE de cada sistema, armados sobre os mesmos candles no navegador do usuário.
Honestidade de dados (inalterada desde a v21): **este ambiente não alcança a Binance**; nenhum
número histórico real é afirmado aqui. O que está provado por testes executados (13 suítes):
causalidade dos pivôs, clustering, força por reação > força por toque sem deslocamento,
POC/VAH/VAL, polaridade por rompimento+reteste, equal highs, sweep como reação, e a prova
causal da anti-repetição (toggle do cooldown liga/desliga a repetição 63797→64034).

### 11.7 Limitações restantes

- 15m é refinamento opcional (banda) — a decisão continua ancorada no 1h; 4h/1d são agregados
  das 1h carregadas (1000 velas ≈ 41 dias de 1d): zonas macro de longo prazo precisam de mais
  histórico carregado no navegador.
- Critérios de relevância (0,8×ATR etc.) e o raio de anti-repetição (2,5×ATR / cooldown 48) são
  parâmetros iniciais calibráveis pelo comparador A→D ao vivo.
- O ciclo legado "Colheitadeira" (UI oculta) mantém o motor antigo internamente; tudo que o
  usuário vê e opera usa o motor v2.

---

## 12. Wyckoff — nova camada de leitura do Composite Man (v25)

### 12.1 O que é

Camada nova e independente sobre os mesmos candles 1h **fechados** da Binance: uma máquina
de estados que lê trading ranges nos termos do método de Wyckoff — oferta/demanda, causa×efeito
(a altura do range projeta o movimento) e esforço×resultado (volume contra spread). O painel
mostra, em linguagem direta, o que o "Composite Man" está fazendo: fase A–E da acumulação ou
da distribuição onde o preço está agora.

Sequência implementada (causal — evento só existe depois do candle que o confirma):

- **Acumulação:** PS → **SC** (clímax de vendas) → **AR** (rally automático define o topo) →
  **ST** (secondary test) → Fase B (testes com volume secando) → **Spring** (fura o fundo e
  fecha de volta) → **Teste** → **SOS** (sinal de força) → **LPS** (último ponto de suporte) →
  **JOC** (salto sobre o creek, Fase E).
- **Distribuição (espelho):** PSY → **BC** → **AR** → **ST** → **UTAD** → **Teste** → **SOW** →
  **LPSY** → **ICE** (rompimento do gelo, Fase E).

Clímax exige spread ≥1,8×ATR(14), volume ≥2,5× a média de 20, fechamento longe da mínima
(≥30% acima dela na acumulação), pernada prévia ≥3×ATR em 40 barras e proximidade do extremo
recente — esforço extremo com resultado. O Spring/UTAD penetra no máximo 1×ATR e fecha de
volta dentro do range; o teste válido ocorre em até 6 barras, sem nova penetração profunda
e com volume menor que o do Spring. SOS/SOW exigem fechamento além da borda com volume
≥1,3× e spread ≥1×ATR (proxy causal de "fechamento em base diária" adaptado ao 1h).

### 12.2 Entradas: Fase C × Fase D (comparadas, não misturadas)

- **Modo C:** entrada no **teste bem-sucedido do Spring/UTAD** (ou imediata no Spring tipo 1 —
  volume abaixo da média). É a entrada de maior risco/retorno do método.
- **Modo D:** entrada no **LPS/LPSY** após o SOS/SOW — confirmação maior, entrada mais cara.
- **Modo CD:** o primeiro dos dois gatilhos vence (um setup por range).

Parâmetros de plano: stop além da mínima do Spring / máxima do UTAD / mínima do LPS /
máxima do rally LPSY, com amortecedor de 0,25×ATR e risco mínimo de 0,75×ATR; alvo = movimento
medido (borda oposta ± altura do range), com fallback de 2R se a relação risco/retorno ficar
abaixo de 1,5. **Fase A nunca gera entrada** — é só contexto, como manda o método. No gráfico,
as bordas do range aparecem tracejadas (âmbar acumulação, roxo distribuição), os eventos do
range ativo são marcados por nome, e a linha **amarela de entrada só aparece com setup ATIVO**
(após o gatilho confirmado) — nunca na Fase A/B.

### 12.3 Comparador e honestidade de dados

O painel traz o comparador **C → D → CD** sobre o mesmo histórico (ops, PF, expectancy em R,
MAE médio), junto à linha `Wyckoff C→D→CD` nos resultados do sistema. Os três modos rodam a
mesma máquina causal com custos de 0,14% por operação; nenhum número é afirmado sem o
histórico carregado no navegador do usuário (este ambiente não alcança a Binance).

### 12.4 Evidências executadas

Duas suítes novas, ambas verdes junto das 14 anteriores:

- `tests/test_wyckoff.js` (22 verificações): fixtures sintéticas completas de acumulação e
  distribuição (SC/BC→AR→ST→Spring/UTAD→Teste→SOS/SOW→LPS/LPSY→markup/markdown), planos
  coerentes por modo, causalidade por prefixo (nenhum evento/setup do futuro), zero setups sem
  clímax, backtest e comparador.
- `tests/test_wyckoff_app.js` (15 verificações): simulação de navegador com init real —
  painel (fase, narrativa, cadeia de eventos, comparador), bordas e marcadores no gráfico,
  regra da linha amarela e clique real dos botões C/D/CD trocando o gatilho SPRING_TEST→LPS.

### 12.5 Limitações conhecidas

- Um setup por range (anti-repetição estrutural); retestes múltiplos na Fase C são ignorados
  após o primeiro gatilho — deliberação de disciplina, revisável pelo comparador.
- O "fechamento em base diária" do SOS clássico é aproximado por fechamento 1h além da borda
  com volume/spread — proxy documentado, não certeza.
- Ranges que expiram (Fase B > 160 barras, range > 240, sem AR/ST dentro das janelas) são
  descartados silenciosamente: o método só opera causa confirmada.

---

## 13. WYCKOFF HUNTER AI (v26) — arquitetura dos três motores

### 13.1 Arquitetura e contratos

O sistema é dividido em três motores independentes que se comunicam apenas por dados
(contratos estáveis em `engine.js`, todos causais sobre candles **fechados**):

1. **WYCKOFF SCANNER** — `wyckMachine` (v25) + `wyckMtfScan`: roda a máquina de estados
   em **15 timeframes** dos futuros Binance (1m…1M) e devolve o **RADAR WYCKOFF**
   (condição por TF: acumulação/distribuição × fase, vida do Spring/UTAD, último evento,
   tendência), a estrutura predominante (voto ponderado pelo tamanho do TF), o
   alinhamento hierárquico (Spring em TF menor dentro de acumulação maior) e o
   **Wyckoff Confluence Score** (0–100: contexto 25 + spring 25 + volume 15 +
   liquidez 10 + confirmação 15 + alinhamento 5 + RR 5). O score é um **score de
   contexto ponderado — não é probabilidade**.
2. **SPRING HUNTER** — ciclo de vida completo de cada Spring/UTAD
   (POTENCIAL → IDENTIFICADO → CONFIRMADO → COM FORÇA, ou INVALIDADO), com features
   causais registradas (penetração em ×ATR, volume relativo, tipo 1/2/3, barras até o
   retorno/teste). O estado POTENCIAL é apenas aproximação da borda (≤0,75×ATR) em
   fase B/C — **não é sinal**. O módulo inverso (UPTHRUST HUNTER) é o mesmo motor no
   espelho de distribuição.
3. **TRADE INTELLIGENCE** — `wyckHunterPlan` transforma o padrão em plano por
   modalidade: **A** antecipada (fechamento do retorno; PRELIMINAR, risco alto,
   tracejada no gráfico — nunca linha amarela), **B** confirmada (teste bem-sucedido)
   e **C** conservadora (LPS/LPSY após SOS/SOW). Níveis: stop na invalidação
   estrutural (+0,25×ATR, risco mínimo 0,75×ATR), TP1 = 1ª barreira (zona S/R v2 ou
   borda oposta), TP2 = 2/3 do movimento medido, TP3 = projeção completa da causa.
   Sizing por risco (`wyckSizePosition`: quantidade, nocional, margem pela
   alavancagem, alertas de stop distante/margem). Sem critérios → **SEM SETUP
   OPERACIONAL**, explicitamente.

Backtest do Hunter: `wyckCompare` agora compara **A × C × D × CD** por modalidade
(custos de 0,14%), e `wyckSpringCalibration` calibra Springs históricos por bucket
(tipo × penetração × volume) com split temporal **70% treino × 30% teste fora da
amostra** — a "confiança" exibida é a taxa observada no passado carregado, com o n
sempre visível. Nenhum número é afirmado sem o histórico real no navegador.

### 13.2 Fontes de dados (públicas, sem chave)

| Dado | Fonte | Natureza |
|---|---|---|
| Klines 15 TFs (+ fluxo taker p/ CVD) | `GET /fapi/v1/klines` | observado |
| Open Interest (histórico 1h) | `GET /futures/data/openInterestHist` | observado |
| Funding rate (histórico) | `GET /fapi/v1/fundingRate` | observado |
| Long/Short ratio (contas) | `GET /futures/data/globalLongShortAccountRatio` | observado |
| Liquidações forçadas | stream público `!forceOrder@arr` (janela móvel 15m) | observado |
| Livro de ordens (±0,5%) | `GET /fapi/v1/depth` (snapshot) | observado |

O CVD é o **proxy taker agregado das velas** (Δ = 2×takerBuy − volume), não o tick a
tick de `aggTrades`. Toda leitura sobre "instituições absorvendo" aparece rotulada
como **inferência**; fatos observados (OI caindo, funding extremo, fluxo agressor)
são exibidos como fatos. Em degradação de rede, cada célula vira `—` sem travar o
terminal.

### 13.3 Alertas

Transições do ciclo do Spring disparam toast + notificação do navegador + som e,
opcionalmente, **POST para o webhook configurado pelo usuário** (sua ponte para
Telegram/n8n/etc. — o app não finge enviar Telegram sem uma ponte real). Dedup
persistido em `localStorage` por range+estado: o mesmo evento nunca alerta duas
vezes. Sem webhook configurado, os alertas ficam só na interface (honestidade de
escopo, não limitação oculta).

### 13.4 O que foi deliberadamente NÃO construído (e por quê)

- **Execução de ordens / chaves**: proibido por desenho — paper trading apenas;
  arquitetura preparada (planos/sizing desacoplados da máquina).
- **"IA generativa decidindo"**: rejeitada pelo próprio brief §6/§15. As decisões são
  regras matemáticas auditáveis; o aprendizado é a calibração causal por buckets
  com validação fora da amostra (sem vazamento temporal, sem overfitting disfarçado).
- **Telegram/e-mail nativos e push**: exigem servidor — substituídos pelo webhook
  configurável + Notification API do navegador.
- **Heatmap de liquidez histórico e CVD tick-a-tick**: exigem ingestão contínua de
  `aggTrades`/book ticker — fora do escopo estático/front-end; o snapshot de book e
  o CVD taker cobrem a leitura de desequilíbrio sem fingir histórico.

### 13.5 Evidências executadas

Duas suítes novas verdes junto das 15 anteriores (17 arquivos no total):

- `tests/test_hunter.js` (28 verificações): modalidade A isolada, ciclo de vida
  (confirmado/com força/invalidado por undercut), plano com TP1<2<3 e sizing com
  alerta de stop distante, scan MTF (predominância, alinhamento, score = soma das
  partes), calibração causal e helpers puros de liquidez.
- `tests/test_hunter_app.js` (19 verificações): simulação de navegador com clique
  real no scan (15 linhas do radar), painel Hunter (stepper, modalidades, TPs),
  degradação graciosa da liquidez sem rede, webhook persistido/testado e regressão
  dos modos v25.

---

## 14. Spring-first ao vivo (v28) — o gráfico como superfície principal

### 14.1 O que mudou

O gráfico do TF em tela vira a superfície principal de identificação de operações de
Spring, em todas as variações de estrutura e nos 15 timeframes:

- **Overlay de operações (`wyckSpringOps`)**: toda operação derivada de Spring/UTAD da
  série do TF em tela é desenhada — marcadores nomeados por subtipo/status no histórico
  (verde = TP atingido, âmbar = ativa, vermelho = stop/invalidada) e, para a operação
  ATIVA, linhas de entrada/stop/TP1/TP2/TP3/extrema no próprio gráfico. Modalidade A
  (preliminar) aparece tracejada em cinza; B/avulsa confirmada ganha a linha amarela.
- **Variações de estrutura**: além do range clássico (BASE), a máquina agora classifica
  o contexto do range — **REACC** (nova acumulação acima do topo do range anterior) e
  **REDIST** (espelho) — e detecta **Springs avulsos** fora de range
  (`wyckLooseSprings`): varredura do pivô de swing (L=3, conhecido só após a confirmação
  causal) com penetração ≤1×ATR e fechamento de volta, após pernada prévia. O espelho
  UTAD avulso é simétrico. Subtipos por profundidade: **WICK** (≤0,35×ATR), **CLÁSSICO**
  (≤0,7×ATR), **SHAKEOUT** (>0,7×ATR).
- **Correção da resolução da Fase E**: o range só encerra após a janela visível **sem
  sustentação do rompimento** (fechamento de volta). Antes, a resolução só era avaliada
  em barras de rompimento e ranges viravam zumbis no pullback — o que escondia o
  segundo clímax (REACC). Durante markup/markdown o range segue vivo (LPS em Fase E).
- **Vigia em tempo real**: a cada tick do WebSocket, a vela em formação é comparada à
  borda do range do TF — varredura intra-candle com preço já de volta exibe o selo
  "SPRING/UTAD EM FORMAÇÃO — aguardando o fechamento" no cabeçalho do gráfico. É
  observação ao vivo, **não** gatilho: a operação só nasce no fechamento (regra causal
  inalterada). No fechamento do candle, as ops do TF são recalculadas automaticamente.
- **Feed "Spring Ops ao vivo"**: última operação de Spring por TF (do scan com ops) +
  TF do gráfico, ordenado (ativas primeiro), com estrutura, subtipo, status, entrada →
  TP3 e R:R. Clique abre o TF e posiciona o gráfico no candle do evento.

### 14.2 Evidências executadas

Duas suítes novas verdes junto das 17 anteriores (19 arquivos):

- `tests/test_springops.js` (16 verificações): avulsos LONG/SHORT com pivô causal
  (lucro no deslocamento, TPs ordenados), subtipo WICK por penetração rasa, fusão
  range+avulso ordenada, op ATIVA logo após o teste (truncamento temporal), scan com
  `lastOp` por TF e fixture REACC completa (segundo range classificado e testado).
- `tests/test_springops_app.js` (14 verificações): simulação de navegador — operação
  ATIVA desenhada no gráfico (entrada amarela + TP1/2/3), marcador no histórico, vigia
  da vela em formação (SPRING/UTAD/null nos três casos), feed renderizado após scan real.

### 14.3 Limitações

- A vigia intra-candle usa apenas a borda do range do TF do gráfico; Springs avulsos
  em formação (contra pivô sem range) só aparecem no fechamento.
- O feed mostra a última operação por TF (15 linhas no máximo) — o histórico completo
  por TF está no overlay do gráfico daquele TF.
- REACC/REDIST exigem o range anterior resolvido na mesma série carregada (500–1000
  candles/TF): estruturas ancestrais fora da janela são classificadas como BASE.

## 15. v29 — Limpeza total: só Wyckoff Hunter + Spring Ops

Removidos todos os remanescentes do app antigo (Caçador de Extremos/Colheitadeira,
camada BTI de score/setup, SMC visual e S/R v2). O app passa a ter um único núcleo:

- **engine.js (2570 → 1015 linhas)**: restam fetch de dados, EMA20/ATR14
  (`wyckIndicators`, mesma matemática do antigo `extremeIndicators`), a máquina causal
  Wyckoff, o Spring Hunter, o Spring Ops, o radar MTF e os parsers de liquidez.
  `btiRegime/btiTradeR/btiMetrics` foram mantidos apenas como matemática interna
  renomeada (`wyckRegime/wyckTradeR/wyckMetrics`) porque o núcleo Wyckoff os reutiliza.
  Apagados: SMC (swing/FVG/OB/liquidez/estrutura), RSI/MACD/VWAP/Bollinger,
  `analyze`, Colheitadeira, Flush, Extremômetro, topo, S/R v1+v2 e todo o BTI.
- **app.js (2317 → 944 linhas)**: o motor roda sobre as velas FECHADAS do TF em tela
  (15 TFs), com stream de klines do TF para a vigia de Spring em formação e recarga no
  fechamento. Apagados: pipeline BTI, veredito/auditor/boleta/estrutura/risco/diário,
  canvas de overlay e séries RSI/MACD. Sem S/R, o TP1 do plano usa a borda oposta do
  range (fallback estrutural já existente no `wyckLevels`).
- **index.html/styles.css**: só header+gráfico+Wyckoff+Hunter+Radar+SpringOps+Liquidez;
  classes utilitárias `bti-*` renomeadas para `wy-*`.
- **Testes**: 13 arquivos legados e o CLI `backtest.js` do Caçador de Extremos apagados
  (também removido do CI). Restam 6 suítes — `test_wyckoff`, `test_hunter`,
  `test_springops` e seus espelhos de app — todas verdes, com comportamento idêntico
  ao da v28 (fixtures e asserções inalteradas).

## 16. v30 — Adoção da V5.1 (Wyckoff Hunter PRO) no motor web

A partir da documentação técnica V5.1 (Pine Script v6, BTCUSDT 1H), o que ela tem de
bom foi absorvido pelo motor web — sem portar o Pine (direção rejeitada pelo usuário) e
sem rebaixar o núcleo, que já é mais completo que a V5.1 (a própria V5.1 admite não
reconhecer fases A–E, SOS/SOW/LPS/LPSY, MTF efetivo nem liquidez real).

Adotado:
- **Divergências RSI causais** (`wyckRsiDivergences`): RSI(14) de Wilder + pivôs
  L=5/R=5 confirmados (conhecidos em pivô+5, nunca antes). Regular = +10 e oculta = +5
  na qualidade do Spring; anotadas nos springs da máquina, nos avulsos e no canal, e
  citadas na justificativa do plano. Confluência, não gatilho isolado.
- **Canal adaptativo por regressão** (`wyckAdaptiveChannel`): 48 barras anteriores,
  limites = reta ± desvio dos resíduos (meia-largura mínima 0,75×ATR). A barra avaliada
  nunca define o próprio limite (janela estritamente anterior, limite congelado no
  evento) — mesma correção causal que a V5.1 fez com `upper[1]/lower[1]`.
- **Springs/UTADs de canal** (`wyckChannelSprings`): varredura além do limite com
  penetração entre 0,35×ATR e 1×ATR (abaixo disso é só ruído contra o limite ±1σ) e
  fechamento de volta em ≤3 barras; stop além da extrema (buffer 0,25×ATR, piso
  0,75×ATR) e alvos pela altura do canal. Entram no Spring Ops com dedup: mesmo lado e
  confirmação em ±2 barras de op de range/avulso, a existente tem prioridade.
  Overlay "Canal adapt." no gráfico (desligado por padrão) desenha SUP/INF atuais.
- **Filtro de risco 3×ATR**: toda op carrega `riskAtr`/`riskBlocked`; o feed marca
  "⚠️ risco >3×ATR" e o plano Hunter justifica quando a modalidade principal excede o
  teto. O stop-first na mesma barra (conservador, como na V5.1) já era a regra do
  `wyckOutcome`.

Desvios deliberados (o núcleo web já era superior):
- **Sem portão de score 65**: a autorização continua estrutural (teste/LPS validados);
  a qualidade 0–100 segue como contexto, não probabilidade — um corte rígido rejeitaria
  estruturas validadas por contexto fraco ou liberaria evento sem teste só por score.
- **Alvos estruturais, não 1R/2R/3R fixos**: TP1 = borda/zona, TP2 = 2/3 da causa,
  TP3 = projeção completa (fallback 2R) — mais Wyckoff que múltiplos fixos de R.

Evidências: `tests/test_pro_v51.js` (24 verificações: causalidade de RSI/divergência/
canal por prefixo, bônus de qualidade, spring de canal na fixture com dedup e
riskBlocked) e `tests/test_pro_app.js` (overlay de canal). Suíte total: 8 arquivos verdes.

## 17. v31 — Confronto com a documentação original V5.1

A documentação original (20 páginas, arquitetura em 6 motores) foi confrontada com a
V5.1 resumida e com o app. O núcleo web já superava a V5.1 nos itens que ela mesma lista
como "ainda não implementado" (fases A–E, SOS/SOW/LPS/LPSY, MTF, liquidez, esforço vs
resultado via volume relativo), então o ajuste desta versão é de **precisão de spec**,
não de escopo:

- **Validade estrutural do canal** (Motor 1): além da regressão de 48 barras, a
  estrutura só vale com largura bruta entre 2×ATR e 14×ATR e ≥2 contatos por limite
  em ±0,30×ATR. `classe` geométrica (HORIZONTAL/ASCENDENTE/DESCENDENTE/IRREGULAR)
  sai do canal — geometria, não fase Wyckoff. Springs de canal só disparam em
  estrutura válida (a fixture de amplitude 350, largura 1,89×ATR, é reprovada).
- **Test Engine completo no canal** (Motor 5 da original): evento (varredura +
  fechamento de volta) → teste em ≤12 barras (mínima acima da extrema do evento,
  aproximação do limite em 0,5×ATR, fechamento de volta dentro, volume <120% da
  média de 20) → confirmação em ≤8 barras (fechar além da extrema do candle de
  teste). Sem teste ou sem confirmação, expira sem operação — a op nasce só na
  confirmação, com `eventIdx`/`testIdx` registrados. Range (modalidades B/C) e
  avulsos de pivô mantêm seus gatilhos próprios; o dedup do Spring Ops passou a
  comparar também pelo `eventIdx` do canal.
- **RSI Intelligence na spec original**: sensibilidade de pivô 4 (era 5),
  validade da divergência de 24 barras nas anotações (era 25).
- **Motor 6 (histórico)**: toda op carrega `rsiAt` (RSI na entrada) e `quality`;
  o feed mostra "RSI xx · Q yy" por operação e um placar do histórico do TF em
  tela (total, W/L, ativas) com o aviso de que é simulação interna sem custos.
  WIN = op encerrada no TP3, LOSS = encerrada no stop (mesmas definições da original).

Mantidos os desvios da v30: sem portão rígido de score 65 (autorização estrutural,
score é contexto) e alvos estruturais em vez de 1R/2R/3R fixos. As marcações visuais
SPR/UT/T seguem o vocabulário Wyckoff já adotado no app (amarelo = validada), em vez
das cores do Pine (azul/laranja), para não quebrar a linguagem visual das v25–v28.

Evidências: `tests/test_pro_v51.js` estendido (validade/classe do canal, estrutura
inválida reprovada, fluxo evento→teste→confirmação com entrada além da máxima do
teste, dedup por evento, sensibilidade 4). Suíte: 8 arquivos verdes.

## 18. v32 — Uma operação por vez: fim das operações simultâneas

Problema relatado: o app indicava múltiplas operações ao mesmo tempo. Causas,
todas confirmadas em fixture (3 ATIVAS simultâneas, LONG+SHORT):

1. `wyckOutcome` não tinha expiração temporal — op que não batia stop nem TP3
   ficava ATIVA até o fim da série de 500 barras;
2. `wyckSpringOps` fundia range + avulso + canal sem disciplina de carteira:
   dedup só do canal (±2 barras), sem dedup range×avulso e sem regra de
   sobreposição — sinais sobrepostos (inclusive em direções opostas) viravam
   posições simultâneas;
3. o feed cross-TF listava a última op de cada TF (~15) com todas as ATIVAS no
   topo, e o placar contava "N ativas" — empilhagem visual de "operações".

Correção (disciplina de carteira no motor, em `wyckSpringOps`):

- **Dedup entre motores**: mesmo evento físico visto por range/canal/avulso
  conta uma vez (prioridade range > canal > avulso; mesma direção e
  confirmações a ≤3 barras, ou evento do canal a ≤3).
- **Expiração temporal**: op ATIVA sem stop/TP3 em `lifeBars` (default 60)
  barras vira `EXPIRADA` — saída no fechamento, R calculado, nem W nem L.
  Posição morta não trava o livro nem fica "ativa" para sempre.
- **Uma posição por vez por TF**: sinal que dispara com posição assumida ainda
  aberta vira `NAO_ASSUMIDA` (guarda `rawStatus`/`blockedBy`; só jornal, fora
  do W/L, nunca ATIVA). INVALIDADO não ocupa a vaga. Resultado estrutural:
  no máximo 1 op ATIVA por TF (`activeOp` no retorno; `opsActive <= 1` no scan;
  `lastOp` nunca é não-assumida).

Apresentação (app):

- Feed: uma única "operação em foco" com ênfase ativa (TF do gráfico; senão o
  maior TF). ATIVAS de outros TFs aparecem rebaixadas como "ATIVO · vigia"
  (contexto multi-TF, classe neutra). Placar mostra ativas (≤1), não-assumidas
  e expiradas com a explicação.
- Gráfico: marcadores ignoram não-assumidas (nunca foram posição); expiradas
  em cinza, não em vermelho de stop.
- Alerta do Hunter: com posição assumida em direção oposta no TF do gráfico,
  o sinal fica como contexto no painel, sem alerta contraditório simultâneo.

Escopo deliberado: a disciplina vale para o livro de operações ao vivo
(Spring Ops/feed/scan). O backtest da máquina (`wyckBacktest`, setups por
range) permanece inalterado — é outro instrumento (estatística de setups,
não livro de posições indicadas).

Evidências: fixture de sobreposição com 10 checks novos em
`tests/test_springops.js` (≤1 ATIVA, NAO_ASSUMIDA com rawStatus, dedup ≤3
barras, EXPIRADA com R, scan opsActive ≤1), invariante no `test_pro_v51.js` e
3 checks de UI no `test_springops_app.js` (≤1 `st-ativo`, linha de foco,
placar ≤1). Suíte: 8 arquivos verdes.

## 19. v33 — Absorção da lógica V6.2 (WYCKOFF HUNTER PRO Pine)

Confronto da V6.2 (Pine, estrutura por clusters de pivôs + motor visual de
tempo real) × app v32. Adotado o que é causal e precisável no nosso motor;
nada de repaint — toda decisão operacional continua sobre candle fechado.

Adotado:

- **Divergências com tetos**: distância máxima de 60 barras entre pivôs e
  margem mínima de RSI (>2) — divergência distante ou fraca não pontua.
- **Qualidade refinada**: −10 por divergência contrária ativa na janela de
  24 barras (`rsiDivOpp`) e bônus de até +10 pela rejeição do candle de
  confirmação (`closeLoc` direcional, 0,5→0 a 0,9→+10). Campos novos em
  todas as ops; defaults neutros preservam a escala anterior.
- **Portão de risco duro** (maxStop da V6.2): stop >3×ATR agora RECUSA a
  operação no livro — `NAO_ASSUMIDA` com `blockReason`, fora do W/L,
  substituindo a anotação pura da v30. No gráfico, a recusa aparece como ×.
  Perseguição pós-gatilho (`chaseAtr` >1×ATR, ops de canal) e espaço <1R
  até o TP1 viram avisos no feed/justificativa, não recusa.
- **Níveis provisórios** (`wyckProvisionalLevels`): sem faixa validada, o
  último pivô confirmado L4/R4 de cada lado (fallback: extremos rolantes de
  24 barras, largura mínima 1×ATR). Exibidos com "~" no painel Wyckoff e
  usados só como vigia — nunca como estrutura.
- **Vigilância ao vivo na vela aberta** (cadeia única no badge): evento sobre
  nível provisório, teste do Spring em formação e SOS/SOW em formação —
  sempre rotulados "aguarda fechamento", nunca sinal de entrada.
- **Placar de performance**: expectativa (R/op), fator de lucro e DD máximo
  em R calculados sobre as ops fechadas assumidas do TF em tela.

Mantido deliberadamente:

- Máquina causal A–E com SOS/SOW/LPS/LPSY e teste próprio (janela de 6
  barras, volume menor que o do evento) em vez do Test Engine de zona
  inclinada da V6.2 — o canal adaptativo já cobre inclinação por regressão,
  e o núcleo de fases é mais rico que a "fase hipótese" por priorMove.
- Sem plano projetado sem evento (Caso C da V6.2): sem Spring/UT confirmado
  não se desenham entrada/stop/alvos — só a referência provisória. Regra do
  app preservada (nada de expectativa sem causa).
- Alvos estruturais em vez de 1R/2R/3R com parciais/BE; custos já entram no
  cálculo de R via feePct. Score segue contexto causal, não probabilidade,
  sem portão rígido de score.

Evidências: checks novos de tetos de divergência, qualidade (penalidade/
bônus), chase do canal e causalidade dos provisórios em
`tests/test_pro_v51.js`; portão de risco >3×ATR com fixture dedicada em
`tests/test_springops.js`; vigilância ao vivo (unidades puras) e placar de
performance em `tests/test_springops_app.js`. Suíte: 8 arquivos verdes.

## 20. v34 — Bugfix: rótulo do TF no Spring Hunter

O status do Hunter exibia "· estrutura 1h" fixo em qualquer timeframe (a
operação mudava com o TF, o rótulo não). Causa: string hardcoded com '1h' em
`renderHunter` — resquício da época em que o plano era calculado só no 1h.
Correção: o rótulo usa `state.tf` (TF em tela), assim como os títulos de
alerta do Hunter (POTENCIAL/DETECTADO traziam "BTCUSDT 1h"; CONFIRMADO/COM
FORÇA nem traziam TF — agora trazem). O plano já era recalculado por TF;
era só o texto que mentia. Check de regressão em `test_hunter_app.js`
(troca o TF para 4h, re-renderiza e exige "estrutura 4h" sem "estrutura 1h").

## 21. v35 — Arbitragem de plotagem: uma única operação no gráfico

Estudo (sondas de leitura, janela deslizante de 300 barras espelhando o
`updateChart`): o gráfico plotava TRÊS sistemas independentes ao mesmo tempo
— máquina (último setup ATIVO), Hunter (TPs da validada / A preliminar) e
Spring Ops (operação ativa) — sem arbitragem entre eles. Em ciclos ACC/DIST
com falhas: ≥2 sistemas plotados em 20,8% das janelas e direções conflitantes
LONG+SHORT simultâneas em 4,8% (ex.: WYCKOFF+HUNTER LONG com SPRING OP UTAD
SHORT no mesmo gráfico). A disciplina v32 valia só dentro do livro do Spring
Ops. As trocas compra↔venda percebidas vinham da soma das cadências dos três
sistemas (cada um troca quando sua op resolve/expira e a próxima é do outro
lado), amplificadas pela janela deslizante de 300 barras, que recalcula o
livro retroativamente. Hipótese descartada por sonda: "ressurreição" de
setup resolvido é geometricamente impossível com janela deslizante.

Correção (arbitragem única de plotagem):

- **Uma operação plotada**: só a em foco do Spring Ops (`activeOp` do livro
  v32/v33 — já dedupada, com portão de risco e expiração) recebe linhas de
  entrada/stop/TP1–TP3 no gráfico. O chip do gráfico anuncia a operação em
  foco (kind, direção, entrada, TP3, R:R, validada/preliminar).
- **Máquina e Hunter viram contexto no gráfico**: mantidos bordas TOPO/FUNDO,
  linha INVAL SPRING/UTAD, marcadores de eventos e tudo nos painéis — sem
  linhas de operação duplicadas (acabaram o ALVO da máquina × TP3 do Hunter
  do mesmo trade e o A PRELIMINAR cinza concorrendo com a SPRING OP).
- **Janela de 300 → 500 barras** no TF em tela: menos troca retroativa por
  deslizamento (a op que bloqueava sai da janela mais tarde) e mesma base
  do scan MTF.
- Toggle renomeado para "Operação em foco" (o overlay Springs agora é a
  chave mestre das linhas de operação).

Efeito esperado: no máximo UMA operação no gráfico, em exatamente uma
direção; trocas só quando a operação em foco resolve/expira e a próxima
assumida do livro é do outro lado (comportamento correto e sequencial, não
simultâneo). O badge de vela em formação continua piscando por desenho
(é vigia intra-candle rotulada, não operação plotada).

Evidências: invariantes novas nos harnesses de UI (0 linhas "WYCKOFF ...";
exatamente 1 conjunto SPRING OP/A PRELIM quando há ATIVA; máx. 1 TP1
plotado; chip "Operação em foco"). Suíte: 8 arquivos verdes.

## 22. v36 — painel Wyckoff sem operação duplicada; modalidade expirada sem níveis

Relatos pós-v35: mesmo com o gráfico arbitrado, os painéis mostravam a mesma
operação duas vezes (Wyckoff `SPRING_TEST` com entrada/stop/alvo idênticos aos
da modalidade B `VALIDADA` do Hunter) e a modalidade A `EXPIRADA` seguia
exibindo entrada/stop/TP1–TP3 completos, parecendo um plano vigente.

- **Painel Wyckoff vira contexto puro** (remove o bloco Setup Wyckoff/
  Entrada/Stop/Target/RR/Estado — ids `wyKind`/`wyEntry`/`wyStop`/`wyTarget`/
  `wyRR`/`wyStatus`): fica a cadeia de eventos, o veredito do range e as
  estatísticas (setup CD, outcome, RR médio). Um setup antigo `ATIVO` de um
  range já resolvido não pode mais parecer operação corrente aqui.
- **Regra de exibição dos níveis do Hunter**: entrada/stop/alvos são
  renderizados apenas em modalidade acionável (`VALIDADA`/`PRELIMINAR`).
  `EXPIRADA`, `EM FORMAÇÃO` e `AGUARDANDO LPS` mostram somente status + nota
  — sem operação fantasma e sem "níveis projetados" invisíveis.
- A operação acionável aparece uma única vez: na modalidade do Hunter e,
  quando assumida, como operação em foco do Spring Ops no gráfico.
