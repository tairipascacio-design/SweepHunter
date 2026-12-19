export type TradingMode = 'PAPER' | 'LIVE';
export type Regime = 'RANGO' | 'IMPULSO' | 'CAOS';

export interface Candle {
  openTime: number;
  closeTime: number;
  symbol: string;
  interval: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
}

export interface LiquidityLevel {
  id: string;
  symbol: string;
  kind: 'PDH' | 'PDL' | 'SWING_HIGH' | 'SWING_LOW';
  side: 'HIGH' | 'LOW';
  price: number;
  formedAt: number;
  status: 'ACTIVE' | 'CONSUMED';
  cooldownRemainingMs: number;
  cooldownUntil: number | null;
}

export interface ScorerRow {
  key: string;
  setup: string;
  regime: Regime;
  trades: number;
  status: 'WARMUP' | 'CAPPED' | 'BOOSTED';
  weight: number;
  cumPnl: number;
  winRate: number;
  ev: number;
  profitFactor: number;
  tStat: number;
  maxDrawdown: number;
}

export interface StageState {
  status: 'PENDING' | 'PASS' | 'SKIP' | 'BLOCK';
  detail: string;
}

export interface PipelineEvaluation {
  symbol: string;
  action: string;
  reason: string;
  ts: number;
  stages: Record<string, StageState>;
}

export interface AgentStatus {
  network: string;
  mode: TradingMode;
  masterConfigured: boolean;
  masterMasked: string | null;
  agentConfigured: boolean;
  agentMasked: string | null;
  agentValid: boolean;
  authorizedOnMainnet: boolean;
  agentName: string | null;
  validUntil: number | null;
  agentsCount: number;
  checkedAt: number;
  reason: string | null;
}

export interface PositionRow {
  coin: string;
  direction: 'LONG' | 'SHORT';
  qty: number;
  entryPrice?: number;
  entryPx?: number;
  stopPrice?: number;
  takeProfitPrice?: number;
  unrealizedPnl?: number;
  liquidationPx?: number | null;
  leverage?: number | null;
  marginType?: string | null;
  source?: string;
}

export interface OpenOrderRow {
  oid?: number;
  cloid?: string | null;
  coin: string;
  side?: string;
  limitPx?: number;
  triggerPx?: number | null;
  sz?: number;
  reduceOnly?: boolean;
  orderType?: string;
  kind?: string;
  isTrigger?: boolean;
  timestamp?: number;
}

export interface EngineState {
  params: {
    mode: TradingMode;
    network: string;
    endpoints: {
      infoUrl: string;
      exchangeUrl: string;
      wsUrl: string;
    };
    scanner?: {
      enabled: boolean;
      topN: number;
      refreshMs: number;
      btcLock: boolean;
    };
    market: {
      symbols: string[];
      interval: string;
      leverage: number;
      isCross: boolean;
    };
    phases?: {
      phase1Tape: {
        enabled: boolean;
        whaleMinNotionalUsd: number;
        minDeltaRatio: number;
        trailActivateBps: number;
        trailBps: number;
        stopBps: number;
      };
      phase2Pullback: {
        enabled: boolean;
        takeProfitRR: number;
      };
    };
    triggers?: {
      sweepLow: boolean;
      sweepHigh: boolean;
      fakeoutUp: boolean;
      fakeoutDown: boolean;
      supportBounce: boolean;
      resistanceReject: boolean;
      whaleFilterEnabled: boolean;
      btcLock: boolean;
    };
    risk: {
      baseRiskUsd: number;
      maxDailyLossUsd: number;
      minOrderNotionalUsd: number;
      maxWeight: number;
      minWeight: number;
      minTradesForBoost: number;
      takeProfitRR: number;
      stopLossCooldownMs: number;
    };
    guards: {
      maxLatencyMs: number;
      maxSpreadBps: number;
      maxSlippageBps: number;
      pingIntervalMs: number;
      stablePongsRequired: number;
    };
    sweep: {
      minWickRatio: number;
    };
    regime: {
      adxTrendThreshold: number;
      atrChaosPct: number;
    };
  };
  paused: boolean;
  started: boolean;
  activeSymbol: string;
  symbols: string[];
  tape?: {
    printsCount: number;
    totalUsd: number;
    buyUsd: number;
    sellUsd: number;
    buyRatio: number;
    sellRatio: number;
    whaleCount: number;
    whaleBuyUsd: number;
    whaleSellUsd: number;
    whaleBias: 'LONG' | 'SHORT' | 'NEUTRAL';
    lastPrice: number | null;
  };
  scanner?: {
    mode: 'MANUAL' | 'AUTO_DYNAMIC';
    targetCount: number;
    totalScanned: number;
    lastScanAt: number;
    btcLock: boolean;
    tokens: Array<{
      symbol: string;
      assetIndex: number;
      szDecimals: number;
      maxLeverage: number;
      markPx: number;
      changePct: number;
      dayNtlVlm: number;
      openInterestUsd: number;
      fundingBps: number;
      trend: 'ALCISTA' | 'BAJISTA' | 'LATERAL';
      rsi: number | null;
      score: number;
    }>;
  };
  assetMeta: {
    name: string;
    assetIndex: number;
    szDecimals: number;
    maxLeverage: number;
    onlyIsolated: boolean;
  } | null;
  ws: {
    url: string;
    connected: boolean;
    stable: boolean;
    rttMs: number | null;
    lastPongAt: number | null;
    consecutiveGoodPongs: number;
    stablePongsRequired: number;
    reconnectAttempts: number;
  };
  book: {
    symbol: string;
    bestBid: number;
    bestAsk: number;
    bidSz: number;
    askSz: number;
    serverTs: number;
    receivedAt: number;
  } | null;
  liveGuard: {
    ok: boolean;
    reason: string;
    latencyMs: number | null;
    rttMs: number | null;
    spreadBps: number | null;
    mid?: number;
  };
  indicators: {
    ok: boolean;
    adx: number;
    atr: number;
    atrPct: number;
    plusDi: number;
    minusDi: number;
  };
  regime: Regime;
  levels: LiquidityLevel[];
  candles: Candle[];
  lastPipeline: PipelineEvaluation | null;
  dailyPnl: number;
  today: string;
  killSwitchTriggered: boolean;
  scorer: ScorerRow[];
  risk: {
    activePositions: PositionRow[];
    cooldowns: Record<string, number>;
    leverageApplied: Record<string, { leverage: number; isCross: boolean; appliedAt: number }>;
  };
  reconcile: {
    ok: boolean;
    syncedFromExchange: boolean;
    reason: string;
    accountValueUsd: number | null;
    totalMarginUsedUsd: number | null;
    withdrawableUsd: number | null;
    positions: PositionRow[];
    openOrders: OpenOrderRow[];
    orphanedPositions: PositionRow[];
    reconciledAt: number;
  } | null;
  agentStatus: AgentStatus | null;
  tradesCount: number;
  recentEvents: Array<{
    ts: number;
    type: string;
    symbol: string;
    message: string;
  }>;
}

export interface JournalTrade {
  date: string;
  ts: number;
  mode?: string;
  symbol?: string;
  setup: string;
  regime: Regime;
  direction?: string;
  entryPrice?: number | null;
  exitPrice?: number | null;
  qty?: number | null;
  pnlBruto: number;
  fees: number;
  funding: number;
  slippage: number;
  pnlNeto: number;
  latencyMs?: number | null;
}
