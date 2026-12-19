/**
 * index.js
 * Orquestador principal 100% determinista y Fail-Closed para Hyperliquid L1 MAINNET.
 *
 * Incluye:
 *  - Escáner dinámico de hasta 54 perpetuos (HL_SYMBOLS vacío = auto Top 54 por volumen/tendencia/RSI).
 *  - Fase 1 EN VIVO sobre cinta/ballenas (`trades` WS) con trailing stop dinámico.
 *  - Fase 2 aparte sobre pullbacks/estructura en velas con los 6 gatillos independientes.
 *  - 6 switches (Barrida mín/máx, Ruptura falsa ↑/↓, Rebote soporte, Rechazo resistencia)
 *    con filtro de ballenas y CERO candado de BTC.
 *  - Sizing aislado (HL_LEVERAGE=5, HL_IS_CROSS=false) con blindaje >= $10 USDC incluso en parciales.
 */

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import params, { getPublicParams } from './config/params.js';
import { checkLatencyGuard } from './core/latencyGuard.js';
import { classifyRegime, computeRegimeIndicators } from './core/regime.js';
import { LiquidityLevels } from './core/levels.js';
import { detectLiquiditySweep } from './core/sweepDetector.js';
import { evaluateSixTriggers } from './core/triggers.js';
import { MarketScanner } from './core/scanner.js';
import { TapeEngine } from './core/tapeEngine.js';
import { StrategyScorer } from './core/scorer.js';
import { RiskGuard } from './core/riskGuard.js';
import { computeOrderSize } from './execution/sizing.js';
import { HyperliquidBroker } from './execution/broker.js';
import { reconcileExchangeState } from './execution/reconciler.js';
import { HyperliquidWsClient } from './execution/wsClient.js';
import { checkApiWalletStatus } from './execution/agent.js';
import { appendTrade, loadTrades, computeDailyPnl } from './storage/journal.js';

export function createTradingEngine({ customParams = params } = {}) {
  const scorer = new StrategyScorer({
    minTrades: customParams.risk.minTradesForBoost,
    maxWeight: customParams.risk.maxWeight,
    minWeight: customParams.risk.minWeight,
  });

  const levels = new LiquidityLevels({
    swingLookback: customParams.levels.swingLookback,
    maxSwingsPerSide: customParams.levels.maxSwingsPerSide,
    consumedCooldownMs: customParams.levels.consumedCooldownMs,
  });

  const riskGuard = new RiskGuard({
    maxConcurrentPerSymbol: customParams.risk.maxConcurrentPerSymbol,
    stopLossCooldownMs: customParams.risk.stopLossCooldownMs,
  });

  const scanner = new MarketScanner({
    topN: customParams.scanner.topN,
    minDayVolumeUsd: customParams.scanner.minDayVolumeUsd,
    explicitSymbols: customParams.market.symbols,
  });

  const tapeEngine = new TapeEngine(customParams.phases.phase1Tape);
  const broker = new HyperliquidBroker({ mode: customParams.mode });

  // Restaurar memoria histórica desde trades.jsonl
  let trades = loadTrades();
  let today = new Date().toISOString().slice(0, 10);
  let dailyPnl = computeDailyPnl(trades, today);
  for (const t of trades) {
    scorer.recordTrade(t);
  }

  let paused = false;
  let started = false;
  let scanTimer = null;
  let activeSymbol = customParams.market.symbols[0] || 'BTC';
  let watchedSymbols =
    customParams.market.symbols.length > 0 ? [...customParams.market.symbols] : ['BTC', 'ETH', 'SOL'];
  let lastReconcile = null;
  let lastAgentStatus = null;

  const books = new Map();
  const candlesBySymbol = new Map();
  const dailyCandlesBySymbol = new Map();
  const lastPipelineBySymbol = new Map();
  const recentEvents = [];

  function pushEvent(evt) {
    recentEvents.unshift({
      ts: Date.now(),
      ...evt,
    });
    if (recentEvents.length > 40) recentEvents.length = 40;
  }

  function refreshDailyReset() {
    const nowDay = new Date().toISOString().slice(0, 10);
    if (nowDay !== today) {
      today = nowDay;
      dailyPnl = computeDailyPnl(trades, today);
    }
  }

  /**
   * Fase 1 EN VIVO sobre tape/ballenas (no espera cierre de vela 5m).
   * Incluye actualización de trailing stop dinámico sobre posiciones abiertas de Fase 1.
   */
  async function handleLiveTradePrint(print) {
    const sym = print.symbol;
    tapeEngine.recordTrade(print);

    // Actualizar trailing stop dinámico de cualquier posición abierta de Fase 1
    const activePos = riskGuard.activePositions.get(sym);
    if (activePos && activePos.phase === 'PHASE1_TAPE') {
      const nextStop = tapeEngine.computeUpdatedTrailingStop(activePos, print.px);
      if (nextStop !== null) {
        activePos.stopPrice = Number(nextStop.toFixed(6));
        if (broker.mode === 'PAPER') {
          const pp = broker.paperPositions.get(sym);
          if (pp) pp.stopPrice = activePos.stopPrice;
        }
      }
      return;
    }

    if (paused || !customParams.phases.phase1Tape.enabled) return;

    const book = books.get(sym);
    if (!book) return;

    const phase1Hit = tapeEngine.evaluatePhase1(sym, {
      whaleFilterEnabled: customParams.triggers.whaleFilterEnabled,
    });
    if (!phase1Hit) return;

    await executeValidatedSignal({
      symbol: sym,
      phase: 'PHASE1_TAPE',
      signal: phase1Hit.signal,
      label: `Fase 1 Tape (${phase1Hit.direction})`,
      direction: phase1Hit.direction,
      entryPrice: phase1Hit.entryPrice,
      stopPrice: phase1Hit.stopPrice,
      trailing: phase1Hit.trailing,
      marketMeta: {
        serverTs: book.serverTs,
        rttMs: wsClient.rttMs,
        wsConnected: wsClient.connected,
        wsStable: wsClient.stable,
        bestBid: book.bestBid,
        bestAsk: book.bestAsk,
      },
    });
  }

  /**
   * Camino único de validación y ejecución fail-closed para Fase 1 (tape) y Fase 2 (pullback/6 gatillos).
   */
  async function executeValidatedSignal({
    symbol,
    phase,
    signal,
    label,
    direction,
    entryPrice,
    stopPrice,
    levelId = null,
    trailing = null,
    marketMeta,
    indicators = null,
    existingStages = null,
  }) {
    refreshDailyReset();
    const sym = String(symbol).toUpperCase();
    const stages = existingStages || {
      latencyGuard: { status: 'PENDING', detail: '' },
      regime: { status: 'PENDING', detail: '' },
      levels: { status: 'PASS', detail: phase === 'PHASE1_TAPE' ? 'Tape en vivo (sin espera de vela)' : '' },
      sweepDetector: { status: 'PASS', detail: `${label}` },
      scorer: { status: 'PENDING', detail: '' },
      riskGuard: { status: 'PENDING', detail: '' },
      sizing: { status: 'PENDING', detail: '' },
      broker: { status: 'PENDING', detail: '' },
      journal: { status: 'PENDING', detail: '' },
    };

    const finalize = (action, reason, extra = {}) => {
      const result = { symbol: sym, phase, action, reason, stages, ts: Date.now(), ...extra };
      lastPipelineBySymbol.set(sym, result);
      return result;
    };

    // 1. Guardia de latencia y spread (Fail-Closed)
    const guard = checkLatencyGuard({
      serverTs: marketMeta?.serverTs,
      rttMs: marketMeta?.rttMs ?? wsClient.rttMs,
      wsConnected: marketMeta?.wsConnected ?? wsClient.connected,
      wsStable: marketMeta?.wsStable ?? wsClient.stable,
      bestBid: marketMeta?.bestBid,
      bestAsk: marketMeta?.bestAsk,
      maxLatencyMs: customParams.guards.maxLatencyMs,
      maxSpreadBps: customParams.guards.maxSpreadBps,
    });
    if (!guard.ok) {
      stages.latencyGuard = { status: 'BLOCK', detail: guard.reason };
      return finalize('SKIP', guard.reason, { guard });
    }
    stages.latencyGuard = {
      status: 'PASS',
      detail: `RTT ${guard.latencyMs}ms · Spread ${guard.spreadBps}bps`,
    };

    // 2. Régimen
    const ind = indicators || computeRegimeIndicators(candlesBySymbol.get(sym) || [], customParams.regime);
    const regime = classifyRegime(ind, customParams.regime);
    stages.regime = {
      status: 'PASS',
      detail: `${regime} · ADX ${Number.isFinite(ind.adx) ? ind.adx : '—'} · ATR% ${
        Number.isFinite(ind.atrPct) ? ind.atrPct : '—'
      }%`,
    };

    // 3. Scorer estadístico
    const stats = scorer.evaluate(signal, regime);
    stages.scorer = {
      status: 'PASS',
      detail: `${stats.status} · ${stats.weight.toFixed(2)}x (${stats.trades} trades)`,
    };

    // 4. Concurrencia y cooldown post-SL (sin candado de BTC)
    const riskCheck = riskGuard.canOpenPosition(sym);
    if (!riskCheck.ok) {
      stages.riskGuard = { status: 'BLOCK', detail: riskCheck.reason };
      return finalize('SKIP', riskCheck.reason, { guard, regime, stats });
    }
    stages.riskGuard = { status: 'PASS', detail: 'Slot libre · sin candado BTC' };

    // 5. Sizing aislado con validación >= $10 USDC y parciales seguros
    const stopDist = Math.abs(entryPrice - stopPrice);
    const takeProfitPrice =
      phase === 'PHASE1_TAPE'
        ? direction === 'LONG'
          ? entryPrice * (1 + (customParams.phases.phase1Tape.trailActivateBps * 3) / 10_000)
          : entryPrice * (1 - (customParams.phases.phase1Tape.trailActivateBps * 3) / 10_000)
        : direction === 'LONG'
          ? entryPrice + stopDist * customParams.phases.phase2Pullback.takeProfitRR
          : entryPrice - stopDist * customParams.phases.phase2Pullback.takeProfitRR;

    let szDecimals = 4;
    try {
      szDecimals = broker.getAssetMeta(sym).szDecimals;
    } catch {
      stages.sizing = { status: 'BLOCK', detail: 'ASSET_META_MISSING' };
      return finalize('SKIP', 'ASSET_META_MISSING', { guard, regime, stats });
    }

    const sizing = computeOrderSize({
      entryPrice,
      stopPrice,
      weight: stats.weight,
      dailyPnl,
      riskCfg: customParams.risk,
      szDecimals,
      leverage: customParams.market.leverage,
      isCross: customParams.market.isCross,
      partialSplits: phase === 'PHASE1_TAPE' ? [1] : [0.5, 0.5],
    });
    if (!sizing.ok) {
      stages.sizing = { status: 'BLOCK', detail: sizing.reason };
      return finalize('SKIP', sizing.reason, { guard, regime, stats });
    }
    stages.sizing = {
      status: 'PASS',
      detail: `${sizing.qty} ${sym} ($${sizing.notionalUsd} · margen ${sizing.marginMode} $${sizing.requiredMarginUsd})`,
    };

    try {
      const execRes = await broker.placeOrderWithSlTp({
        symbol: sym,
        setup: signal,
        regime,
        direction,
        entryPrice,
        stopPrice,
        takeProfitPrice,
        qty: sizing.qty,
        weight: stats.weight,
        latencyMs: guard.latencyMs,
        maxSlippageBps: customParams.guards.maxSlippageBps,
      });

      if (levelId) {
        levels.markConsumed(sym, levelId);
      }

      riskGuard.registerPosition(sym, {
        coin: sym,
        phase,
        direction,
        qty: execRes.qty,
        entryPrice: execRes.entryPx,
        stopPrice: execRes.slPx,
        takeProfitPrice: execRes.tpPx,
        trailing,
        setup: signal,
        regime,
        weight: stats.weight,
        source: customParams.mode,
      });

      const action = customParams.mode === 'PAPER' ? 'PAPER_EXECUTED' : 'LIVE_EXECUTED';
      stages.broker = {
        status: 'PASS',
        detail: `${action} · ${phase === 'PHASE1_TAPE' ? 'Trailing activo' : 'SL/TP reduceOnly'}`,
      };
      stages.journal = {
        status: 'PENDING',
        detail: 'A la espera de cierre para registrar PnL neto',
      };

      pushEvent({
        type: action,
        symbol: sym,
        message: `[${phase === 'PHASE1_TAPE' ? 'F1-TAPE' : 'F2-PULLBACK'}] ${direction} ${execRes.qty} ${sym} @ ${execRes.entryPx} (${label}, ${stats.weight}x)`,
      });

      return finalize(action, 'OK', { order: execRes, stats, guard, regime, sizing });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stages.broker = { status: 'BLOCK', detail: msg };
      pushEvent({ type: 'ORDER_ERROR', symbol: sym, message: msg });
      return finalize('ERROR', msg, { guard, regime, stats, sizing });
    }
  }

  /**
   * Fase 2: Pipeline por cierre de vela con los 6 gatillos independientes + filtro de ballenas.
   */
  async function onMarketEvent({
    symbol = activeSymbol,
    candle,
    prevCandle = null,
    keyLevel = null,
    direction = null,
    marketMeta,
    indicators,
  }) {
    refreshDailyReset();
    const sym = String(symbol).toUpperCase();

    const stages = {
      latencyGuard: { status: 'PENDING', detail: '' },
      regime: { status: 'PENDING', detail: '' },
      levels: { status: 'PENDING', detail: '' },
      sweepDetector: { status: 'PENDING', detail: '' },
      scorer: { status: 'PENDING', detail: '' },
      riskGuard: { status: 'PENDING', detail: '' },
      sizing: { status: 'PENDING', detail: '' },
      broker: { status: 'PENDING', detail: '' },
      journal: { status: 'PENDING', detail: '' },
    };

    const finalize = (action, reason, extra = {}) => {
      const result = { symbol: sym, phase: 'PHASE2_PULLBACK', action, reason, stages, ts: Date.now(), ...extra };
      lastPipelineBySymbol.set(sym, result);
      return result;
    };

    if (paused) {
      stages.latencyGuard = { status: 'SKIP', detail: 'ENGINE_PAUSED' };
      return finalize('SKIP', 'ENGINE_PAUSED');
    }

    if (!customParams.phases.phase2Pullback.enabled && keyLevel === null) {
      stages.levels = { status: 'SKIP', detail: 'PHASE2_DISABLED' };
      return finalize('SKIP', 'PHASE2_DISABLED');
    }

    const guard = checkLatencyGuard({
      serverTs: marketMeta?.serverTs,
      rttMs: marketMeta?.rttMs ?? wsClient.rttMs,
      wsConnected: marketMeta?.wsConnected ?? wsClient.connected,
      wsStable: marketMeta?.wsStable ?? wsClient.stable,
      bestBid: marketMeta?.bestBid,
      bestAsk: marketMeta?.bestAsk,
      maxLatencyMs: customParams.guards.maxLatencyMs,
      maxSpreadBps: customParams.guards.maxSpreadBps,
    });
    if (!guard.ok) {
      stages.latencyGuard = { status: 'BLOCK', detail: guard.reason };
      return finalize('SKIP', guard.reason, { guard });
    }
    stages.latencyGuard = {
      status: 'PASS',
      detail: `RTT ${guard.latencyMs}ms · Spread ${guard.spreadBps}bps`,
    };

    const ind = indicators || computeRegimeIndicators(candlesBySymbol.get(sym) || [], customParams.regime);
    const regime = classifyRegime(ind, customParams.regime);
    stages.regime = {
      status: 'PASS',
      detail: `${regime} · ADX ${Number.isFinite(ind.adx) ? ind.adx : '—'} · ATR% ${
        Number.isFinite(ind.atrPct) ? ind.atrPct : '—'
      }%`,
    };

    let triggerHit = null;
    if (keyLevel !== null && direction !== null) {
      stages.levels = { status: 'PASS', detail: `Nivel manual ${keyLevel}` };
      const s = detectLiquiditySweep(candle, keyLevel, direction, customParams.sweep);
      if (s) {
        triggerHit = { ...s, label: s.signal, phase: 'PHASE2_PULLBACK', whaleCheck: 'MANUAL' };
      }
    } else {
      const activeLevels = levels.getActiveLevels(sym);
      if (activeLevels.length === 0) {
        stages.levels = { status: 'SKIP', detail: 'NO_ACTIVE_LEVELS' };
        return finalize('SKIP', 'NO_ACTIVE_LEVELS', { guard, regime, indicators: ind });
      }
      stages.levels = { status: 'PASS', detail: `${activeLevels.length} niveles activos` };

      const tapeMetrics = tapeEngine.getMetrics(sym);
      const evalRes = evaluateSixTriggers({
        candle,
        prevCandle,
        activeLevels,
        triggersCfg: customParams.triggers,
        sweepCfg: customParams.sweep,
        touchToleranceBps: customParams.levels.touchToleranceBps,
        tapeMetrics,
      });

      if (!evalRes.hit) {
        stages.sweepDetector = { status: 'SKIP', detail: evalRes.rejectedReason || 'NO_TRIGGER' };
        return finalize('SKIP', evalRes.rejectedReason || 'NO_TRIGGER', { guard, regime, indicators: ind });
      }
      triggerHit = evalRes.hit;
    }

    if (!triggerHit) {
      stages.sweepDetector = { status: 'SKIP', detail: 'NO_SWEEP' };
      return finalize('SKIP', 'NO_SWEEP', { guard, regime, indicators: ind });
    }

    stages.sweepDetector = {
      status: 'PASS',
      detail: `${triggerHit.label} · ${triggerHit.whaleCheck || 'OK'}`,
    };

    const entryPrice = candle.close;
    const stopPrice =
      triggerHit.direction === 'LONG'
        ? Math.min(candle.low, triggerHit.sweepExtreme ?? candle.low)
        : Math.max(candle.high, triggerHit.sweepExtreme ?? candle.high);

    return executeValidatedSignal({
      symbol: sym,
      phase: 'PHASE2_PULLBACK',
      signal: triggerHit.signal,
      label: triggerHit.label,
      direction: triggerHit.direction,
      entryPrice,
      stopPrice,
      levelId: triggerHit.levelId || null,
      marketMeta,
      indicators: ind,
      existingStages: stages,
    });
  }

  function onTradeClosed({
    symbol = activeSymbol,
    setup,
    regime,
    direction = 'LONG',
    entryPrice = null,
    exitPrice = null,
    qty = null,
    pnlBruto,
    fees = 0,
    funding = 0,
    slippage = 0,
    latencyMs = null,
    wasStopLoss = false,
  }) {
    refreshDailyReset();
    const pnlNeto = Number((Number(pnlBruto) - Number(fees) - Number(funding) - Number(slippage)).toFixed(6));
    const record = {
      date: new Date().toISOString().slice(0, 10),
      ts: Date.now(),
      mode: customParams.mode,
      symbol: String(symbol).toUpperCase(),
      setup,
      regime,
      direction,
      entryPrice,
      exitPrice,
      qty,
      pnlBruto: Number(pnlBruto),
      fees: Number(fees),
      funding: Number(funding),
      slippage: Number(slippage),
      pnlNeto,
      latencyMs,
    };

    appendTrade(record);
    trades.push(record);
    scorer.recordTrade(record);
    dailyPnl = Number((dailyPnl + pnlNeto).toFixed(4));
    riskGuard.clearPosition(symbol, { wasStopLoss });

    pushEvent({
      type: 'TRADE_CLOSED',
      symbol: record.symbol,
      message: `${setup}:${regime} PnL neto ${pnlNeto >= 0 ? '+' : ''}$${pnlNeto.toFixed(2)}`,
    });

    return { record, stats: scorer.evaluate(setup, regime), dailyPnl };
  }

  const wsClient = new HyperliquidWsClient({
    symbols: watchedSymbols,
    interval: customParams.market.interval,
    onBook: (book) => {
      books.set(book.symbol, book);
    },
    onTrade: (print) => {
      handleLiveTradePrint(print).catch(() => {});
    },
    onCandle: async (candle) => {
      const sym = candle.symbol;
      const arr = candlesBySymbol.get(sym) || [];
      const last = arr[arr.length - 1];

      let closedCandle = null;
      let prevClosed = null;
      if (last && candle.openTime > last.openTime) {
        closedCandle = last;
        prevClosed = arr.length >= 2 ? arr[arr.length - 2] : null;
        arr.push(candle);
        if (arr.length > customParams.market.candleHistoryCount) {
          arr.splice(0, arr.length - customParams.market.candleHistoryCount);
        }
      } else if (last && candle.openTime === last.openTime) {
        arr[arr.length - 1] = candle;
      } else {
        arr.push(candle);
      }
      candlesBySymbol.set(sym, arr);

      if (closedCandle) {
        const closedHistory = arr.slice(0, -1);
        scanner.updateRsiFromCandles(sym, closedHistory);
        levels.update(sym, {
          dailyCandles: dailyCandlesBySymbol.get(sym) || [],
          candles: closedHistory,
        });

        const book = books.get(sym);
        const indicators = computeRegimeIndicators(closedHistory, customParams.regime);

        if (book) {
          await onMarketEvent({
            symbol: sym,
            candle: closedCandle,
            prevCandle: prevClosed,
            marketMeta: {
              serverTs: book.serverTs,
              rttMs: wsClient.rttMs,
              wsConnected: wsClient.connected,
              wsStable: wsClient.stable,
              bestBid: book.bestBid,
              bestAsk: book.bestAsk,
            },
            indicators,
          });
        }
      }
    },
    onUserEvent: () => {
      reconcile().catch(() => {});
    },
    onReconnectStable: () => {
      pushEvent({
        type: 'WS_STABLE',
        symbol: activeSymbol,
        message: `Latencia estable (${wsClient.rttMs}ms). Reconciliando cuenta y reanudando evaluación.`,
      });
      reconcile().catch(() => {});
    },
    onStatusChange: (status) => {
      if (status.event === 'DISCONNECTED' || status.event === 'RECONNECTED') {
        pushEvent({
          type: `WS_${status.event}`,
          symbol: activeSymbol,
          message:
            status.event === 'DISCONNECTED'
              ? 'WebSocket desconectado — entradas pausadas (fail-closed).'
              : 'WebSocket reconectado — esperando pongs estables antes de operar.',
        });
      }
    },
  });

  async function hydrateSymbol(symbol, interval = customParams.market.interval) {
    const sym = String(symbol).toUpperCase();
    const [intraday, daily] = await Promise.all([
      broker.fetchCandles(sym, interval, customParams.market.candleHistoryCount),
      broker.fetchCandles(sym, '1d', 5),
    ]);
    candlesBySymbol.set(sym, intraday);
    dailyCandlesBySymbol.set(sym, daily);
    const closed = intraday.length > 1 ? intraday.slice(0, -1) : intraday;
    scanner.updateRsiFromCandles(sym, closed);
    levels.update(sym, { dailyCandles: daily, candles: closed });
  }

  async function runScanner() {
    const ranked = await scanner.scan({ infoUrl: customParams.endpoints.infoUrl });
    const topStream = ranked
      .slice(0, customParams.scanner.activeStreamLimit)
      .map((r) => r.symbol);
    if (topStream.length > 0) {
      if (!topStream.includes(activeSymbol)) {
        topStream.unshift(activeSymbol);
      }
      watchedSymbols = Array.from(new Set(topStream));
      wsClient.setSubscription({ symbols: watchedSymbols, interval: customParams.market.interval });
    }
    pushEvent({
      type: 'SCAN',
      symbol: activeSymbol,
      message: `Escáner dinámico actualizó ${ranked.length} tokens (Top ${customParams.scanner.topN}, sin candado BTC).`,
    });
    return scanner.getSnapshot();
  }

  async function reconcile() {
    lastReconcile = await reconcileExchangeState({
      broker,
      riskGuard,
      logger: (entry) =>
        pushEvent({
          type: entry.type,
          symbol: activeSymbol,
          message: entry.message,
        }),
    });
    return lastReconcile;
  }

  async function refreshAgentStatus() {
    lastAgentStatus = await checkApiWalletStatus();
    return lastAgentStatus;
  }

  async function start() {
    if (started) return;
    started = true;

    pushEvent({
      type: 'BOOT',
      symbol: activeSymbol,
      message: `Iniciando motor Hyperliquid L1 MAINNET en modo ${customParams.mode} (${
        customParams.scanner.enabled ? `Escáner Top ${customParams.scanner.topN}` : 'Lista manual'
      }).`,
    });

    try {
      await broker.loadMeta(true);
    } catch (err) {
      pushEvent({
        type: 'META_ERROR',
        symbol: activeSymbol,
        message: `Error cargando meta de Mainnet: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    // Escaneo inicial dinámico (54 tokens si HL_SYMBOLS está vacío)
    try {
      await runScanner();
      if (customParams.scanner.enabled && scanner.ranked.length > 0 && !customParams.market.symbols.length) {
        activeSymbol = scanner.ranked[0].symbol;
      }
    } catch (err) {
      pushEvent({
        type: 'SCAN_ERROR',
        symbol: activeSymbol,
        message: `Error escaneando perpetuos: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    await refreshAgentStatus();

    // Configurar leverage aislado e hidratar velas para los símbolos principales del stream
    const bootHydrate = watchedSymbols.slice(0, 6);
    for (const sym of bootHydrate) {
      try {
        await broker.updateLeverage(sym, customParams.market.leverage, customParams.market.isCross);
        riskGuard.markLeverageApplied(sym, customParams.market.leverage, customParams.market.isCross);
      } catch {
        // continuar sin bloquear lectura en PAPER
      }
      try {
        await hydrateSymbol(sym, customParams.market.interval);
      } catch {
        // ignorar fallo individual de vela
      }
    }

    await reconcile();
    wsClient.setSubscription({ symbols: watchedSymbols, interval: customParams.market.interval });
    wsClient.start();

    clearInterval(scanTimer);
    scanTimer = setInterval(() => {
      runScanner().catch(() => {});
    }, customParams.scanner.refreshMs);
  }

  async function setSymbolAndInterval(symbol, interval) {
    const sym = String(symbol || activeSymbol).toUpperCase();
    const iv = interval || customParams.market.interval;
    activeSymbol = sym;
    customParams.market.interval = iv;

    if (!watchedSymbols.includes(sym)) {
      watchedSymbols.unshift(sym);
    }

    try {
      await broker.loadMeta();
      await hydrateSymbol(sym, iv);
    } catch (err) {
      pushEvent({
        type: 'HYDRATE_ERROR',
        symbol: sym,
        message: `Error hidratando ${sym} (${iv}): ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    wsClient.setSubscription({ symbols: watchedSymbols, interval: iv });
    return getState(sym);
  }

  function setPaused(nextPaused) {
    paused = Boolean(nextPaused);
    pushEvent({
      type: paused ? 'PAUSED' : 'RESUMED',
      symbol: activeSymbol,
      message: paused
        ? 'Evaluación de nuevas entradas pausada manualmente.'
        : 'Evaluación de entradas reanudada bajo guardias fail-closed.',
    });
  }

  function updateTriggers(patch) {
    Object.assign(customParams.triggers, patch, { btcLock: false });
    pushEvent({
      type: 'TRIGGERS',
      symbol: activeSymbol,
      message: `Switches actualizados (candado BTC siempre OFF).`,
    });
    return { ...customParams.triggers };
  }

  function updatePhases(patch) {
    if (typeof patch.phase1Enabled === 'boolean') {
      customParams.phases.phase1Tape.enabled = patch.phase1Enabled;
      tapeEngine.cfg.enabled = patch.phase1Enabled;
    }
    if (typeof patch.phase2Enabled === 'boolean') {
      customParams.phases.phase2Pullback.enabled = patch.phase2Enabled;
    }
    pushEvent({
      type: 'PHASES',
      symbol: activeSymbol,
      message: `Fase 1 Tape: ${customParams.phases.phase1Tape.enabled ? 'ON' : 'OFF'} · Fase 2 Pullback: ${
        customParams.phases.phase2Pullback.enabled ? 'ON' : 'OFF'
      }`,
    });
    return {
      phase1Enabled: customParams.phases.phase1Tape.enabled,
      phase2Enabled: customParams.phases.phase2Pullback.enabled,
    };
  }

  function getState(requestedSymbol = activeSymbol) {
    refreshDailyReset();
    const sym = String(requestedSymbol || activeSymbol).toUpperCase();
    const candles = candlesBySymbol.get(sym) || [];
    const closedCandles = candles.length > 1 ? candles.slice(0, -1) : candles;
    const book = books.get(sym) || null;
    const indicators = computeRegimeIndicators(closedCandles, customParams.regime);
    const regime = indicators.ok ? classifyRegime(indicators, customParams.regime) : 'CAOS';
    const wsStatus = wsClient.getStatus();

    const liveGuard = checkLatencyGuard({
      serverTs: book?.serverTs ?? null,
      rttMs: wsStatus.rttMs,
      wsConnected: wsStatus.connected,
      wsStable: wsStatus.stable,
      bestBid: book?.bestBid ?? NaN,
      bestAsk: book?.bestAsk ?? NaN,
      maxLatencyMs: customParams.guards.maxLatencyMs,
      maxSpreadBps: customParams.guards.maxSpreadBps,
    });

    let assetMeta = null;
    try {
      assetMeta = broker.getAssetMeta(sym);
    } catch {
      assetMeta = null;
    }

    return {
      params: getPublicParams(),
      paused,
      started,
      activeSymbol: sym,
      symbols: watchedSymbols.slice(0, 12),
      assetMeta,
      ws: wsStatus,
      book,
      liveGuard,
      indicators,
      regime,
      levels: levels.getLevels(sym),
      candles: candles.slice(-90),
      lastPipeline: lastPipelineBySymbol.get(sym) || null,
      tape: tapeEngine.getMetrics(sym),
      scanner: scanner.getSnapshot(),
      dailyPnl,
      today,
      killSwitchTriggered: dailyPnl <= -customParams.risk.maxDailyLossUsd,
      scorer: scorer.getSnapshot(),
      risk: riskGuard.getState(),
      reconcile: lastReconcile,
      agentStatus: lastAgentStatus,
      tradesCount: trades.length,
      recentEvents,
    };
  }

  function getTrades() {
    return [...trades].reverse();
  }

  return {
    start,
    stop: () => {
      clearInterval(scanTimer);
      wsClient.stop();
    },
    onMarketEvent,
    onTradeClosed,
    runScanner,
    reconcile,
    refreshAgentStatus,
    setSymbolAndInterval,
    setPaused,
    updateTriggers,
    updatePhases,
    getState,
    getTrades,
    scorer,
    broker,
    riskGuard,
    levels,
    scanner,
    tapeEngine,
  };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const engine = createTradingEngine();
  engine.start().catch((err) => {
    console.error('[FAIL-CLOSED BOOT ERROR]', err);
    process.exit(1);
  });
  process.on('SIGINT', () => {
    engine.stop();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    engine.stop();
    process.exit(0);
  });
}
