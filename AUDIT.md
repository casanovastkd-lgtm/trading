# 🔍 Auditoria completa do app — 2026-12-26

Escopo: `engine.js` (949 linhas), `app.js` (1.599), `index.html`, `styles.css`, workflow de deploy.
Método: leitura integral do código, mapa de chamadas função a função, testes existentes
(19/19 núcleo + regressões) e medições de performance em Node.

**Veredito geral:** a mecânica atual (Extremômetro + Colheitadeira) é sólida e bem testada,
mas o app carrega **~1/4 de código legado morto** do antigo auditor SMC, **testes fora do
repositório**, um **deploy que publica a branch de trabalho** e **3 bugs reais** (um confirmado
por teste). Nenhum problema é estrutural: tudo é limpeza + 2 correções pequenas + 1 backtest.

---

## ✅ O que está BOM

| Aspecto | Evidência |
|---|---|
| Arquitetura simples e segura | 100% estático, sem backend, sem chaves de API, sem execução de ordens — risco operacional mínimo |
| Decisão correta por construção | Só candle 1h **fechado**; identidade estável; fonte única da recomendação (sem ciclo → Extremômetro; com ciclo → ciclo) em qualquer TF do gráfico |
| Extremômetro auditável | 7 componentes com pts/máx exibidos na tela — o usuário (e o auditor) veem *por que* o score é 94 |
| Guardas completas | Histerese 40/60, cooldown 6h, guarda diária −8%, cascata 24h >12%, time stop 72h, disjuntor ±8,5% |
| Indicadores corretos | RSI Wilder, Bollinger populacional (convenção TV), ATR Wilder, VWAP com reset diário UTC, MACD padrão |
| Resiliência de rede | `fetchJsonTimeout` 8s com `AbortController` + endpoint reserva; erro **visível** na tela; `$` null-safe; failsafe de init |
| Degradação graciosa | Sem CDN do gráfico → painéis continuam; sem dados de 1 TF → hoje trava (ver P1-3), mas o padrão de degradação existe |
| Mecânica testada | Escada/fills/EMA20/trailing/disjuntor/guardas: 19/19 em teste sintético; regressões flush/topo/simulação verdes |
| Performance | ~31 ms de CPU por ciclo completo de `load()` (12× `analyze` de 300 candles); `detectExtremeEvents` ≈ 6 ms |
| Foco | BTC-only de ponta a ponta (dados, diário, prefs) |

---

## 🔴 O que está RUIM (bugs e riscos, por severidade)

### P1 — corrigir primeiro

1. **Ciclo descartado RESSUSITA após reload na mesma hora** *(bug confirmado por teste)*
   `colheitaCycle` decide "vela nova" comparando com `state.auditEpochs`, que é **só em memória**.
   Descartou → Ctrl+F5 → o mesmo fechamento extremo arma de novo (a epoch "sumiu").
   Correção: persistir o último fechamento tratado (ex.: `guards.lastHandledEpoch`) no `localStorage`.
2. **Deploy publica a branch de trabalho**: o workflow dispara em `push` para `main` **e**
   `arena/d7f06154-trading`. Qualquer commit intermediário (mesmo quebrado) vai ao ar antes do merge.
   Correção: deploy só na `main` + job de testes como gate antes do deploy.
3. **Falha de 1 timeframe derruba o auditor inteiro**: em `load()`, se o TF em tela falhar,
   o `throw` acontece **antes** de `colheitaCycle()` — a auditoria de ciclo (fills/disjuntor)
   para de rodar naquele ciclo mesmo com o 1h OK. Correção: rodar o núcleo 1h primeiro e
   degradar o TF em tela por último (mostrar "gráfico indisponível" sem travar a decisão).

### P2 — importante

4. **Dados são do mercado spot, mas a UI vende "perpétuo"**: `fetchKlines` usa
   `api.binance.com/api/v3` (spot) e o ticker 24h spot, enquanto boleta/card falam
   "BTC/USDT PERP isolada 5x". A diferença spot×perp costuma ser <0,1%, mas o
   FAÇA ISSO deveria nascer do preço do perp. Correção: migrar para
   `fapi.binance.com/fapi/v1/klines` (+ `premiumIndex` se quiser o mark) ou rotular como referência spot.
5. **Nenhuma evidência histórica dos limiares**: score ≥70, RSI 75/25, escada, SL 8,5% etc.
   foram calibrados em séries sintéticas. Não há backtest no repo. Para uma ferramenta de
   trading, este é o maior gap profissional (ver sugestões).
6. **Duas "bancas" que podem divergir**: a guarda diária usa o campo *Banca* da calculadora
   (padrão 1000), enquanto o ciclo usa *Margem do ciclo* (padrão 200) — dois knobs sem relação.
   Se a banca real for outra, a guarda de −8% está mal calibrada em silêncio.
7. **Multi-abas divergem**: `loadColheita()` cacheia `state.colh` e não há listener de
   `storage` — duas abas auditando ao mesmo tempo sobrescrevem uma à outra.
8. **Diário sem exportação**: só existe "Limpar". Limpar o cache do navegador apaga o histórico
   de ciclos para sempre. Falta **exportar CSV/JSON**.
9. **Testes fora do repo**: toda a suíte vive em `/tmp`. Um push na `main` publica sem rodar
   nenhum teste. (Já houve incidente de versão/cache justamente por isso.)
10. **Sem backoff em outage**: a cada 20 s, com a Binance fora, são até ~16 requisições/tab
    (7 alvos × 2 bases). Falta backoff exponencial com jitter.

### P3 — polimento

11. Countdown "fecha em" é do **TF em tela**, não do 1h da decisão (confunde a leitura).
12. `<title>`/meta do `index.html` ainda vendem "Terminal SMC / auditor multi-timeframe".
13. `analyze()` muta os candles e a série "fechada" compartilha objetos com a completa —
    flags SMC da última vela podem vazar entre as séries (só afeta visualização).
14. `renderTiles` troca o `#tTrend` via `outerHTML` a cada render — funciona, mas é frágil.
15. Textos residuais: diário vazio ainda fala "gatilho duplo (RSI + banda)".
16. Sem SRI nos scripts de CDN, sem CSP, sem `<noscript>`.
17. CSS morto (~9 classes: `btn-primary`, `ctl`, `dec-cands`, `mode-dot`… + pills de outcomes legados).

---

## 🗺️ Mapa de funções — útil, questionável, morto

### Núcleo ÚTIL — manter (o produto)
- **Engine:** `extremeIndicators`/`extremeAt`/`detectExtremeEvents` (Extremômetro) ·
  `detectFlushes`/`latestFlushPattern` (contexto 📸) · `buildLadder`/`stepQty`/`ret24h`/`COLH` ·
  indicadores (`ema`, `rsi`, `atr`, `atrSMA`, `macd`, `vwap`, `bollinger`) · `fetchJsonTimeout` (+backs)
- **App:** toda a camada Colheitadeira (`loadColheita`…`colheitaCycle`, `confirm/discard`,
  `ordersText/Rows`, `nextDirective`, `guardStatus`, `cyclePnl` e afins) · renders
  (`renderVerdict`, `renderAuditor`, `renderBoleta`, `renderJournal`, `renderTicker/Tiles/Multi/Struct/Risk`) ·
  gráfico (`loadLW`, `initChart`, `updateChart`, `drawTradeOverlay`) · `load`, `restartAuto`, `copyPlan`, expandir/prefs/alertas

### ÚTIL como apoio visual — manter, mas saber o custo
- SMC do gráfico (`computeSwing/FVG/OB/Liquidity/Structure`, overlays) e card de estruturas:
  é a *análise auxiliar* combinada com o usuário — não participa da decisão. Custa a maior
  parte dos ~31 ms/refresh. Aceitável.
- Card multi-TF (1h/4h/1d) e tiles: contexto barato e legível. Manter.

### QUESTIONÁVEL — custo sem retorno hoje
- **Busca 15m/30m a cada 20 s** (+ `analyze` full e fechado): só alimentava o auditor morto.
  Cortar economiza ~40% das requisições e metade dos `analyze`.
- **`scoreSetup` computado em todo `load()`**: o resultado é descartado (`renderBoleta` ignora).
- **Calculadora standalone sem ciclo**: útil, mas hoje ancorada no 1h é redundante com o card
  do ciclo quando ele existe; manter apenas como simulação declarada.

### MORTO — remover (~600 linhas, ~23% do código)
- **App (~310 linhas):** bloco do auditor v6 inteiro — `auditCycle`, `commitCall`,
  `eligibleCall`, `rankCmp`, `incumbentStatus`, `evaluateEntry`, `evaluateJournalMulti`,
  `notifyAudit`, `notifyOutcome`, `zoneKeyOf`, `incZoneKey`, `candKey`, `sig5`,
  `loadStreak/saveStreak` (só se chamam entre si; `auditCycle` **nunca é chamado** no `load()`),
  mais `planToText` e `incumbentAsPlan` (0 chamadas).
- **Engine (~190 linhas):** `pickNextTrade` (só o auditor morto chamava), `multiTfAnalysis`
  (0 chamadas), `colheitaSignal` (gatilho antigo substituído pelo Extremômetro),
  `flushSignal`/`extremeSignal` (wrappers não usados pelo app), e a cadeia
  `buildPlan`/`findPoi`/`findTarget`/`latestStructure`/`scoreSetup` (o plano SMC não é mais
  exibido em lugar nenhum — e o `buildPlan` legado **fabrica RR 2** quando o alvo real dá <2,
  em vez de rejeitar o setup: perigoso se religado).
- **Dados/complementos:** journal SMC legado (`JR_KEY`/`STREAK_KEY` órfãos no `localStorage`
  do usuário), constantes `MIN_SCORE`/`UPGRADE_MARGIN`/`CONFIRM_EPOCHS`/`LIMIT_TTL`,
  CSS morto listado no P3-17.

> Observação: os testes antigos em `/tmp` exercitam esse bloco morto. Ao removê-lo,
> os testes migram junto (suíte do núcleo fica; testes do auditor v6 são arquivados).

---

## 📐 Sugestões profissionais (priorizadas)

### Curto prazo — dias, alto retorno
1. **Persistir a epoch tratada** (corrige o P1-1) · **deploy só na main + CI com testes**
   (mover `/tmp/test_*.js` → `tests/` no repo; job `node --check` + suíte antes do Pages).
2. **Modo enxuto de dados**: buscar só 1h (full+fechado), 4h, 1d e TF em tela; `analyze`
   fechado só no 1h; remover `scoreSetup` do `load()`. (−40% requisições, −50% CPU)
3. **Deletar o legado** (~600 linhas) numa PR só de remoção, com a suíte verde antes/depois.
4. **Countdown da decisão** ("fecha 1h em mm:ss") + title/meta novos.

### Médio prazo — a parte que vira ferramenta séria
5. **Backtest histórico real** (o item nº 1 em valor): baixar klines 1h de 2020→hoje,
   simular Extremômetro + escada + 4 guardas com fees (maker/taker) e funding, e publicar
   o relatório: nº de ciclos, razão colheita:disjuntor, expectancy em R$/ciclo, drawdown,
   e **sensibilidade** dos limiares (score 60/70/80; SL 6/8,5/11%). Transforma palpite em estatística.
6. **Migrar para dados do perp** (`fapi` klines; avaliar mark price no gatilho) — o FAÇA ISSO
   passa a nascer do mesmo preço da corretora.
7. **Unificar banca**: margem do ciclo como % da banca (um knob só, guarda diária coerente).
8. **Exportar diário (CSV/JSON)** + aviso multi-abas (listener `storage` recarrega o estado).
9. **Backoff exponencial** quando a Binance falhar (para de martelar a cada 20 s).

### Contínuo — operação
10. Painel de métricas da estratégia no próprio diário: expectancy/ciclo, winrate por contexto
    (TOPO📸 × FUNDO, por faixa de score) — a tese se julga com esses números, não com achismo.
11. Reconciliação manual: botão "marcar fill/cancelar camada" para quando o app divergir da
    corretora (hoje a divergência é silenciosa).
12. Calibração por regime: stretch primário em ATR (hoje % absoluto + piso em ATR) e filtro
    de regime de volatilidade além da cascata de 24h.
13. Polimento: SRI nos CDNs, `<noscript>`, `aria-pressed` nos TFs, foco visível, PWA offline.

---

## Conclusão

O produto atual está **correto no essencial** (decisão, guardas, transparência) e **sujo no
acessório** (legado morto, testes fora do repo, deploy permissivo). A ordem de ataque:
**P1-1 → CI+deploy → remoção do legado → backtest**. Com o backtest, o app deixa de ser um
terminal bem-feito e vira uma estratégia com evidência — que é o que o usuário realmente quer.

---

## ✅ Correções aplicadas (2026-12-26, `?v=16`)

- **P1-1** Epoch do fechamento persistida (`guards.lastHandledEpoch`) — descartado não ressuscita após reload (`tests/test_rearm.js`).
- **P1-2** Deploy só na `main`; CI novo (`.github/workflows/ci.yml`) roda sintaxe + todas as suítes em `tests/`.
- **P1-3** `load()` degrada por partes: núcleo 1h roda antes de cobrar o TF em tela (fallback p/ 1h com aviso).
- **P2-4** Dados perp primeiro (`fapi.binance.com` klines/ticker), spot como reserva.
- **P2-5** Backtest histórico (`backtest.js`) com fees, funding opcional e sensibilidade score×SL.
- **P2-6** Margem padrão = 20% da banca quando não salva; **P2-7** listener `storage` (multi-abas).
- **P2-8** Exportar diário CSV (`⬇ CSV`). **P2-9** Testes no repo. **P2-10** Backoff exponencial (20s→300s).
- **P3** Countdown da decisão (1h), title/meta novos, CSP + SRI (unpkg) + `<noscript>`, `aria-pressed`,
  reset de flags no `analyze`, fim do `outerHTML` nos tiles, CSS morto removido.
- **Limpeza**: ~600 linhas do legado removidas (auditor v6, `planToText`, `pickNextTrade`, `buildPlan`/
  `scoreSetup`/`findPoi`, wrappers de sinal, constantes mortas) + modo enxuto de dados (sem 15m/30m;
  `analyze` fechado só no 1h). `test_v6`/`test_flush_app` arquivados (cobriam o legado / semântica superada).
- Ficou para depois (proposital): PWA offline e reconciliação automática com a corretora (exige chave — fora do princípio estático/sem-chaves).
