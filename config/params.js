/**
 * config/params.js
 * Parámetros globales deterministas para Hyperliquid L1.
 * REGLA ESTRICTA: SOLO MAINNET. TESTNET ESTRICTAMENTE PROHIBIDO.
 */

const rawNetwork = (process.env.HL_NETWORK || 'mainnet').trim().toLowerCase();
if (rawNetwork !== 'mainnet') {
  throw new Error(
    `[FAIL-CLOSED] HL_NETWORK="${rawNetwork}" prohibido. Este motor opera EXCLUSIVAMENTE en Hyperliquid L1 MAINNET.`
  );
}

const rawMode = (process.env.MODE || 'PAPER').trim().toUpperCase();
if (rawMode !== 'PAPER' && rawMode !== 'LIVE') {
  throw new Error(
    `[FAIL-CLOSED] MODE="${rawMode}" inválido. Use exclusivamente "PAPER" o "LIVE".`
  );
}

function envNum(key, fallback) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(key, fallback) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return raw.trim().toLowerCase() === 'true';
}

// VACÍO = escáner dinámico automático (Top 54 perpetuos de Mainnet por volumen/tendencia/RSI)
const explicitSymbols = (process.env.HL_SYMBOLS || '')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const params = {
  mode: rawMode, // 'PAPER' | 'LIVE'
  network: 'mainnet', // Bloqueado permanentemente a mainnet

  endpoints: Object.freeze({
    infoUrl: 'https://api.hyperliquid.xyz/info',
    exchangeUrl: 'https://api.hyperliquid.xyz/exchange',
    wsUrl: 'wss://api.hyperliquid.xyz/ws',
    phantomSource: 'a', // 'a' = Mainnet obligatorio en Hyperliquid EIP-712
    hyperliquidChain: 'Mainnet',
    signatureChainIdHex: '0xa4b1',
    signatureChainId: 42161,
    l1DomainChainId: 1337,
  }),

  scanner: {
    enabled: explicitSymbols.length === 0,
    topN: Math.max(10, Math.min(80, Math.floor(envNum('HL_SCANNER_TOP_N', 54)))),
    refreshMs: Math.max(15_000, envNum('HL_SCANNER_REFRESH_MS', 60_000)),
    activeStreamLimit: 12, // Suscripciones WS simultáneas de tape/l2Book rotadas desde el top 54
    minDayVolumeUsd: envNum('HL_MIN_DAY_VOLUME_USD', 500_000),
    btcLock: false, // CERO candado de BTC: cada token se evalúa por mérito propio
  },

  market: {
    symbols: explicitSymbols, // vacío = poblado dinámicamente por core/scanner.js
    interval: process.env.HL_INTERVAL || '5m',
    candleHistoryCount: 180,
    leverage: Math.max(1, Math.floor(envNum('HL_LEVERAGE', 5))),
    isCross: envBool('HL_IS_CROSS', false), // Isolated por defecto
  },

  phases: {
    phase1Tape: {
      enabled: envBool('PHASE1_ENABLED', true), // Fase 1: disparo en vivo sobre tape/ballenas + trailing rápido
      whaleMinNotionalUsd: Math.max(1000, envNum('PHASE1_WHALE_MIN_USD', 15_000)),
      minDeltaRatio: envNum('PHASE1_MIN_DELTA_RATIO', 0.65), // 65% flujo agresivo mismo lado
      minWindowPrints: 6,
      windowMs: 60_000,
      trailActivateBps: Math.max(5, envNum('PHASE1_TRAIL_ACTIVATE_BPS', 25)),
      trailBps: Math.max(5, envNum('PHASE1_TRAIL_BPS', 18)),
      stopBps: Math.max(10, envNum('PHASE1_STOP_BPS', 35)),
      cooldownMs: 3 * 60_000,
    },
    phase2Pullback: {
      enabled: envBool('PHASE2_ENABLED', true), // Fase 2: pullback confirmado aparte con R:R
      takeProfitRR: Math.max(0.5, envNum('HL_TAKE_PROFIT_RR', 2.0)),
    },
  },

  triggers: {
    // 6 gatillos independientes (cero candado por BTC)
    sweepLow: true, // Barrida mín (LONG)
    sweepHigh: true, // Barrida máx (SHORT)
    fakeoutUp: true, // Ruptura falsa ↑ (SHORT)
    fakeoutDown: true, // Ruptura falsa ↓ (LONG)
    supportBounce: true, // Rebote soporte (LONG)
    resistanceReject: true, // Rechazo resistencia (SHORT)
    whaleFilterEnabled: envBool('WHALE_FILTER_ENABLED', true),
    btcLock: false,
  },

  risk: {
    baseRiskUsd: Math.max(1, envNum('BASE_RISK_USD', 10)),
    maxDailyLossUsd: Math.max(1, envNum('MAX_DAILY_LOSS_USD', 50)),
    minOrderNotionalUsd: 10, // Mínimo nocional nativo de Hyperliquid perps ($10 USDC)
    maxWeight: 2.0,
    minWeight: 0.25,
    minTradesForBoost: 25,
    takeProfitRR: Math.max(0.5, envNum('HL_TAKE_PROFIT_RR', 2.0)),
    maxConcurrentPerSymbol: 1,
    stopLossCooldownMs: envNum('SL_COOLDOWN_MS', 15 * 60 * 1000),
  },

  guards: {
    maxLatencyMs: Math.max(50, envNum('MAX_LATENCY_MS', 400)),
    maxSpreadBps: Math.max(0.5, envNum('MAX_SPREAD_BPS', 8)),
    maxSlippageBps: Math.max(1, envNum('HL_MAX_SLIPPAGE_BPS', 15)),
    pingIntervalMs: 30_000,
    stablePongsRequired: 2,
    reconnectBaseMs: 1_500,
    reconnectMaxMs: 30_000,
  },

  sweep: {
    minWickRatio: 0.45,
  },

  levels: {
    swingLookback: 3,
    maxSwingsPerSide: 6,
    consumedCooldownMs: envNum('LEVEL_COOLDOWN_MS', 60 * 60 * 1000),
    touchToleranceBps: 8,
  },

  regime: {
    adxPeriod: 14,
    atrPeriod: 14,
    adxTrendThreshold: 25,
    atrChaosPct: 1.8,
  },
};

export function assertMainnetUrl(url) {
  const parsed = new URL(url);
  if (parsed.hostname !== 'api.hyperliquid.xyz') {
    throw new Error(
      `[FAIL-CLOSED] Host "${parsed.hostname}" bloqueado. Solo se permite api.hyperliquid.xyz (Mainnet).`
    );
  }
  return url;
}

export function getPublicParams() {
  return {
    mode: params.mode,
    network: params.network,
    endpoints: {
      infoUrl: params.endpoints.infoUrl,
      exchangeUrl: params.endpoints.exchangeUrl,
      wsUrl: params.endpoints.wsUrl,
    },
    scanner: { ...params.scanner },
    market: { ...params.market },
    phases: {
      phase1Tape: { ...params.phases.phase1Tape },
      phase2Pullback: { ...params.phases.phase2Pullback },
    },
    triggers: { ...params.triggers },
    risk: { ...params.risk },
    guards: { ...params.guards },
    sweep: { ...params.sweep },
    levels: { ...params.levels },
    regime: { ...params.regime },
  };
}

export default params;
