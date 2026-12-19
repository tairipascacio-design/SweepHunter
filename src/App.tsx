import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Pause, Play, Bell } from 'lucide-react';
import { EngineState, JournalTrade } from './types/trading';
import { CandleChart } from './components/CandleChart';
import { PipelinePanel } from './components/PipelinePanel';
import { AgentPanel } from './components/AgentPanel';
import { ScannerTriggersPanel } from './components/ScannerTriggersPanel';
import { AlertsView } from './components/AlertsView';
import { ToastStack } from './components/ToastStack';
import {
  AppNotification,
  NotificationPrefs,
  categorizeEventType,
  formatAlertCopy,
  loadNotificationHistory,
  loadNotificationPrefs,
  playAlertChime,
  saveNotificationHistory,
  saveNotificationPrefs,
  triggerBrowserNotification,
} from './utils/notifications';

type TabKey = 'overview' | 'positions' | 'regimes' | 'journal' | 'alerts';

function fmtUsd(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = signed && val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toFixed(2)}`;
}

function fmtPx(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (val >= 10000) return val.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (val >= 100) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return val.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4 });
}

const EDITION_BANNER = '/src/assets/images/deco_obsidian_brass_1797700815634.jpg';

export default function App() {
  const [tab, setTab] = useState<TabKey>('overview');
  const [state, setState] = useState<EngineState | null>(null);
  const [trades, setTrades] = useState<JournalTrade[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [regimeFilter, setRegimeFilter] = useState<string>('ALL');
  const [journalQuery, setJournalQuery] = useState<string>('');
  const [bannerBroken, setBannerBroken] = useState(false);

  // Estado personalizado de notificaciones
  const [prefs, setPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs());
  const [history, setHistory] = useState<AppNotification[]>(() => loadNotificationHistory());
  const [toasts, setToasts] = useState<AppNotification[]>([]);

  const seenEventKeysRef = useRef<Set<string>>(new Set());
  const initializedEventsRef = useRef(false);
  const lastAlertByTypeRef = useRef<Map<string, number>>(new Map());
  const prevKillSwitchRef = useRef(false);
  const prevOrphanCountRef = useRef(0);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const updatePrefs = useCallback((next: NotificationPrefs) => {
    setPrefs(next);
    saveNotificationPrefs(next);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dispatchNotification = useCallback(
    (
      eventType: string,
      symbol: string,
      rawMessage: string,
      { bypassCooldown = false, bypassEnabled = false } = {}
    ) => {
      const currentPrefs = prefsRef.current;
      if (!bypassEnabled && !currentPrefs.enabled) return;

      const { category, severity } = categorizeEventType(eventType);
      if (!bypassEnabled && !currentPrefs.categories[category]) return;

      const now = Date.now();
      if (!bypassCooldown && currentPrefs.cooldownSec > 0) {
        const lastTs = lastAlertByTypeRef.current.get(`${eventType}:${symbol}`) || 0;
        if (now - lastTs < currentPrefs.cooldownSec * 1000) return;
      }
      lastAlertByTypeRef.current.set(`${eventType}:${symbol}`, now);

      const copy = formatAlertCopy(eventType, symbol, rawMessage, currentPrefs.tone);
      const item: AppNotification = {
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        ts: now,
        category,
        severity,
        symbol,
        eventType,
        title: copy.title,
        body: copy.body,
        read: false,
      };

      setHistory((prev) => {
        const next = [item, ...prev].slice(0, 80);
        saveNotificationHistory(next);
        return next;
      });

      if (currentPrefs.toastEnabled || bypassEnabled) {
        setToasts((prev) => [item, ...prev].slice(0, 4));
        if (currentPrefs.autoDismissSec > 0) {
          window.setTimeout(() => {
            setToasts((prev) => prev.filter((t) => t.id !== item.id));
          }, currentPrefs.autoDismissSec * 1000);
        }
      }

      if (currentPrefs.soundEnabled) {
        playAlertChime(currentPrefs.chime, severity);
      }

      if (currentPrefs.browserEnabled) {
        triggerBrowserNotification(item.title, item.body);
      }
    },
    []
  );

  const handleSendTestAlert = useCallback(() => {
    dispatchNotification('TEST_ALERT', state?.activeSymbol || 'BTC', 'Prueba de alerta en vivo', {
      bypassCooldown: true,
      bypassEnabled: true,
    });
  }, [dispatchNotification, state?.activeSymbol]);

  const fetchState = useCallback(
    async (sym?: string) => {
      try {
        const qs = sym ? `?symbol=${encodeURIComponent(sym)}` : '';
        const res = await fetch(`/api/state${qs}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as EngineState;
        setState(data);
        setError(null);

        // Detectar nuevos eventos reales del motor sin duplicar el backlog inicial
        const events = Array.isArray(data.recentEvents) ? data.recentEvents : [];
        if (!initializedEventsRef.current) {
          for (const e of events) {
            seenEventKeysRef.current.add(`${e.ts}:${e.type}:${e.symbol}:${e.message}`);
          }
          initializedEventsRef.current = true;
          prevKillSwitchRef.current = Boolean(data.killSwitchTriggered);
          prevOrphanCountRef.current = data.reconcile?.orphanedPositions?.length || 0;
        } else {
          for (const e of [...events].reverse()) {
            const key = `${e.ts}:${e.type}:${e.symbol}:${e.message}`;
            if (seenEventKeysRef.current.has(key)) continue;
            seenEventKeysRef.current.add(key);
            if (e.type !== 'RECONCILE') {
              dispatchNotification(e.type, e.symbol, e.message);
            }
          }

          if (data.killSwitchTriggered && !prevKillSwitchRef.current) {
            dispatchNotification(
              'KILL_SWITCH',
              data.activeSymbol,
              `PnL diario ${fmtUsd(data.dailyPnl, true)} alcanzó tope -${fmtUsd(data.params.risk.maxDailyLossUsd)}`
            );
          }
          prevKillSwitchRef.current = Boolean(data.killSwitchTriggered);

          const orphans = data.reconcile?.orphanedPositions || [];
          if (orphans.length > prevOrphanCountRef.current) {
            dispatchNotification(
              'ORPHAN_POSITION',
              orphans[0].coin,
              `${orphans.length} posición(es) abierta(s) sin SL/TP reduceOnly.`
            );
          }
          prevOrphanCountRef.current = orphans.length;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error conectando con el motor');
      }
    },
    [dispatchNotification]
  );

  const fetchTrades = useCallback(async () => {
    try {
      const res = await fetch('/api/trades');
      if (!res.ok) return;
      const data = (await res.json()) as { trades: JournalTrade[] };
      setTrades(Array.isArray(data.trades) ? data.trades : []);
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    fetchState();
    fetchTrades();
    const id = window.setInterval(() => {
      fetchState(state?.activeSymbol);
      if (tab === 'journal') fetchTrades();
    }, 2000);
    return () => window.clearInterval(id);
  }, [fetchState, fetchTrades, state?.activeSymbol, tab]);

  const handleReconcile = async () => {
    setReconciling(true);
    try {
      await fetch('/api/engine/reconcile', { method: 'POST' });
      await fetchState(state?.activeSymbol);
    } finally {
      setReconciling(false);
    }
  };

  const handleTogglePause = async () => {
    if (!state) return;
    await fetch('/api/engine/pause', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: !state.paused }),
    });
    await fetchState(state.activeSymbol);
  };

  const handleSymbolChange = async (symbol: string, interval?: string) => {
    setSwitching(true);
    try {
      const res = await fetch('/api/engine/symbol', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol, interval: interval || state?.params.market.interval || '5m' }),
      });
      if (res.ok) {
        const next = (await res.json()) as EngineState;
        setState(next);
      }
    } finally {
      setSwitching(false);
    }
  };

  const handleRefreshAgent = async () => {
    await fetch('/api/agent-status');
    await fetchState(state?.activeSymbol);
  };

  const handleToggleTrigger = async (key: string, value: boolean) => {
    await fetch('/api/engine/triggers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [key]: value }),
    });
    await fetchState(state?.activeSymbol);
  };

  const handleTogglePhase = async (patch: { phase1Enabled?: boolean; phase2Enabled?: boolean }) => {
    await fetch('/api/engine/phases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await fetchState(state?.activeSymbol);
  };

  const handleRescan = async () => {
    await fetch('/api/engine/scan', { method: 'POST' });
    await fetchState(state?.activeSymbol);
  };

  const handleMarkAllRead = () => {
    setHistory((prev) => {
      const next = prev.map((h) => ({ ...h, read: true }));
      saveNotificationHistory(next);
      return next;
    });
  };

  const handleClearHistory = () => {
    setHistory([]);
    saveNotificationHistory([]);
  };

  const handleDismissHistoryOne = (id: string) => {
    setHistory((prev) => {
      const next = prev.filter((h) => h.id !== id);
      saveNotificationHistory(next);
      return next;
    });
  };

  const unreadCount = useMemo(() => history.filter((h) => !h.read).length, [history]);

  const filteredTrades = useMemo(() => {
    return trades.filter((t) => {
      if (regimeFilter !== 'ALL' && t.regime !== regimeFilter) return false;
      if (journalQuery.trim()) {
        const q = journalQuery.trim().toLowerCase();
        const hay = `${t.symbol || ''} ${t.setup} ${t.regime} ${t.date}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [trades, regimeFilter, journalQuery]);

  const currentSymbol = state?.activeSymbol || 'BTC';
  const currentInterval = state?.params.market.interval || '5m';
  const midPrice = state?.book
    ? (state.book.bestBid + state.book.bestAsk) / 2
    : state?.candles?.[state.candles.length - 1]?.close;

  return (
    <div className="min-h-screen bg-[#090807] text-[#F4EFE4] flex flex-col">
      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        onOpenAlerts={() => setTab('alerts')}
      />

      {/* Top Bar Contract: exactamente 3 zonas en una sola fila */}
      <header className="border-b border-[#272219] bg-[#090807]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-4">
          <button
            onClick={() => setTab('overview')}
            className="font-display text-2xl font-semibold tracking-wide text-[#F4EFE4] whitespace-nowrap shrink-0 cursor-pointer"
          >
            HL Sweep
          </button>

          <nav className="flex items-center gap-6 text-sm" aria-label="Navegación principal">
            {(
              [
                { id: 'overview', label: 'Overview' },
                { id: 'positions', label: 'Positions' },
                { id: 'regimes', label: 'Regimes' },
                { id: 'journal', label: 'Journal' },
                { id: 'alerts', label: unreadCount > 0 ? `Alerts · ${unreadCount}` : 'Alerts' },
              ] as Array<{ id: TabKey; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setTab(item.id);
                  if (item.id === 'journal') fetchTrades();
                }}
                className={`whitespace-nowrap shrink-0 border-b py-1 text-sm font-medium transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'border-[#C8A252] text-[#F4EFE4]'
                    : 'border-transparent text-[#8F8776] hover:text-[#E8E1D3]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            onClick={handleReconcile}
            disabled={reconciling}
            className="inline-flex items-center gap-2 bg-[#C8A252] px-4 py-2 text-xs font-semibold text-[#090807] transition-colors hover:bg-[#E2C275] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reconciling ? 'animate-spin' : ''}`} />
            Reconcile
          </button>
        </div>
        <div className="deco-rule" />
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-6 py-6 space-y-6">
        {error && (
          <div className="border border-[#C74A4A]/50 bg-[#2A1414]/60 px-4 py-3 text-xs text-[#F0A4A4]">
            Error de comunicación con el motor local: {error}
          </div>
        )}

        {/* Cabecera Edición Limitada Obsidian & Brass */}
        <section className="relative overflow-hidden border border-[#2D261B] bg-gradient-to-br from-[#17130D] via-[#0F0D0A] to-[#090807]">
          {!bannerBroken && (
            <img
              src={EDITION_BANNER}
              alt="Textura arquitectónica obsidiana y latón edición limitada"
              referrerPolicy="no-referrer"
              onError={() => setBannerBroken(true)}
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
            />
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090807]/95 via-[#090807]/78 to-[#090807]/50" />

          <div className="relative flex flex-wrap items-end justify-between gap-6 px-6 py-5">
            <div className="max-w-2xl">
              <p className="text-xs text-[#C8A252]">
                Edición Limitada 01/01 · Obsidian &amp; Brass · Hyperliquid L1 Mainnet
              </p>
              <h1 className="font-display mt-1 text-3xl font-semibold leading-tight text-[#F4EFE4] [text-wrap:balance] sm:text-4xl">
                the world is yours w
              </h1>
              <p className="mt-1.5 text-xs text-[#B8B09E]">
                {state?.params.mode || 'PAPER'} · Testnet bloqueado · Notificaciones tono{' '}
                {prefs.tone === 'scarface' ? 'Tony Montana' : prefs.tone === 'ejecutivo' ? 'Ejecutivo' : 'Cuantitativo'} ·{' '}
                {state?.ws.connected
                  ? state.ws.stable
                    ? 'WS estable'
                    : `Estabilizando (${state.ws.consecutiveGoodPongs}/${state.ws.stablePongsRequired})`
                  : 'WS reconectando'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={handleSendTestAlert}
                className="inline-flex items-center gap-2 border border-[#C8A252]/55 bg-[#090807]/75 px-3.5 py-2 text-xs font-medium text-[#E2C275] transition-colors hover:border-[#E2C275] hover:bg-[#17130D] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Bell className="h-3.5 w-3.5" />
                Probar alerta
              </button>
              <button
                onClick={handleTogglePause}
                className="inline-flex items-center gap-2 border border-[#3D3424] bg-[#090807]/75 px-3.5 py-2 text-xs font-medium text-[#E8E1D3] transition-colors hover:border-[#C8A252]/60 hover:text-[#F4EFE4] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {state?.paused ? (
                  <Play className="h-3.5 w-3.5 text-[#55B88E]" />
                ) : (
                  <Pause className="h-3.5 w-3.5 text-[#E0A951]" />
                )}
                {state?.paused ? 'Reanudar evaluación' : 'Pausar entradas'}
              </button>
            </div>
          </div>
        </section>

        {/* Selector de símbolo e intervalo */}
        <section className="flex flex-wrap items-center justify-between gap-4 border-b border-[#272219] pb-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1 border border-[#272219] bg-[#11100E] p-0.5">
              {(state?.symbols || ['BTC', 'ETH', 'SOL']).map((sym) => (
                <button
                  key={sym}
                  disabled={switching}
                  onClick={() => handleSymbolChange(sym)}
                  className={`px-3 py-1.5 font-mono-num text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    sym === currentSymbol
                      ? 'bg-[#262118] text-[#E2C275]'
                      : 'text-[#8F8776] hover:text-[#F4EFE4]'
                  }`}
                >
                  {sym}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 border border-[#272219] bg-[#11100E] p-0.5">
              {['1m', '5m', '15m', '1h'].map((iv) => (
                <button
                  key={iv}
                  disabled={switching}
                  onClick={() => handleSymbolChange(currentSymbol, iv)}
                  className={`px-2.5 py-1.5 font-mono-num text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    iv === currentInterval
                      ? 'bg-[#262118] text-[#E2C275]'
                      : 'text-[#8F8776] hover:text-[#F4EFE4]'
                  }`}
                >
                  {iv}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs text-[#8F8776]">
            <span>
              Alertas: <strong className="font-medium text-[#E8E1D3]">{prefs.enabled ? 'Activas' : 'Pausadas'}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Audio: <strong className="font-medium text-[#E8E1D3]">{prefs.soundEnabled ? prefs.chime : 'Mute'}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <button
              onClick={() => setTab('alerts')}
              className="text-[#C8A252] underline-offset-2 hover:text-[#E2C275] hover:underline cursor-pointer"
            >
              Personalizar
            </button>
          </div>
        </section>

        {/* Strip KPI de 4 columnas */}
        <section className="deco-panel grid grid-cols-1 divide-y divide-[#272219] sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
          <div className="px-5 py-4">
            <p className="text-xs text-[#A89F8D]">{currentSymbol}-PERP · Spread</p>
            <p className="font-mono-num mt-1.5 text-2xl font-semibold text-[#F4EFE4]">{fmtPx(midPrice)}</p>
            <p className="font-mono-num mt-1 text-xs text-[#7A7161]">
              {state?.liveGuard.spreadBps !== null && state?.liveGuard.spreadBps !== undefined
                ? `${state.liveGuard.spreadBps.toFixed(2)} bps / máx ${state.params.guards.maxSpreadBps} bps`
                : 'Esperando libro L2 Mainnet'}
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#A89F8D]">Latencia RTT (ping/pong)</p>
            <p
              className={`font-mono-num mt-1.5 text-2xl font-semibold ${
                state?.ws.rttMs !== null &&
                state?.ws.rttMs !== undefined &&
                state.ws.rttMs <= state.params.guards.maxLatencyMs
                  ? 'text-[#55B88E]'
                  : 'text-[#E0A951]'
              }`}
            >
              {state?.ws.rttMs !== null && state?.ws.rttMs !== undefined ? `${state.ws.rttMs} ms` : '—'}
            </p>
            <p className="font-mono-num mt-1 text-xs text-[#7A7161]">
              Tope fail-closed {state?.params.guards.maxLatencyMs ?? 400} ms
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#A89F8D]">PnL diario neto ({state?.today || 'hoy'})</p>
            <p
              className={`font-mono-num mt-1.5 text-2xl font-semibold ${
                (state?.dailyPnl ?? 0) < 0 ? 'text-[#DF6767]' : 'text-[#F4EFE4]'
              }`}
            >
              {fmtUsd(state?.dailyPnl ?? 0, true)}
            </p>
            <p className="font-mono-num mt-1 text-xs text-[#7A7161]">
              Kill-switch: -{fmtUsd(state?.params.risk.maxDailyLossUsd ?? 50)}
              {state?.killSwitchTriggered ? ' · BLOQUEADO' : ''}
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#A89F8D]">Régimen clasificado</p>
            <p
              className={`font-display mt-1 text-3xl font-semibold tracking-wide ${
                state?.regime === 'RANGO'
                  ? 'text-[#55B88E]'
                  : state?.regime === 'IMPULSO'
                    ? 'text-[#E2C275]'
                    : 'text-[#DF6767]'
              }`}
            >
              {state?.regime || '—'}
            </p>
            <p className="font-mono-num mt-0.5 text-xs text-[#7A7161]">
              ADX {state?.indicators.ok ? state.indicators.adx : '—'} · ATR%{' '}
              {state?.indicators.ok ? `${state.indicators.atrPct}%` : '—'}
            </p>
          </div>
        </section>

        {/* OVERVIEW */}
        {tab === 'overview' && (
          <>
            <section className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <CandleChart
                  candles={state?.candles || []}
                  levels={state?.levels || []}
                  symbol={currentSymbol}
                  interval={currentInterval}
                  lastBid={state?.book?.bestBid}
                />
              </div>
              <div className="lg:col-span-4">
                {state ? (
                  <PipelinePanel state={state} />
                ) : (
                  <div className="deco-panel h-[360px] p-4 text-xs text-[#A89F8D]">
                    Inicializando pipeline…
                  </div>
                )}
              </div>
            </section>

            <AgentPanel
              agentStatus={state?.agentStatus || null}
              mode={state?.params.mode || 'PAPER'}
              onRefresh={handleRefreshAgent}
            />

            {state && (
              <ScannerTriggersPanel
                state={state}
                onSelectSymbol={(sym) => handleSymbolChange(sym)}
                onToggleTrigger={handleToggleTrigger}
                onTogglePhase={handleTogglePhase}
                onRescan={handleRescan}
              />
            )}

            <section className="deco-panel">
              <div className="flex items-center justify-between border-b border-[#272219] px-5 py-3">
                <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
                  Eventos recientes del motor
                </h2>
                <span className="font-mono-num text-xs text-[#8F8776]">
                  {state?.assetMeta
                    ? `Asset #${state.assetMeta.assetIndex} · szDecimals ${state.assetMeta.szDecimals}`
                    : 'Meta Mainnet'}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#272219] text-[#A89F8D]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Hora</th>
                      <th className="px-5 py-2.5 font-medium">Tipo</th>
                      <th className="px-5 py-2.5 font-medium">Símbolo</th>
                      <th className="px-5 py-2.5 font-medium">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#272219]/65">
                    {state?.recentEvents?.length ? (
                      state.recentEvents.slice(0, 12).map((evt, i) => (
                        <tr key={`${evt.ts}-${i}`} className="hover:bg-[#191611]">
                          <td className="font-mono-num px-5 py-2.5 text-[#7A7161] whitespace-nowrap">
                            {new Date(evt.ts).toLocaleTimeString('es-ES')}
                          </td>
                          <td className="font-mono-num px-5 py-2.5 text-[#E2C275] whitespace-nowrap">{evt.type}</td>
                          <td className="font-mono-num px-5 py-2.5 text-[#D8D0C0] whitespace-nowrap">{evt.symbol}</td>
                          <td className="px-5 py-2.5 text-[#D8D0C0]">{evt.message}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4} className="px-5 py-6 text-center text-[#7A7161]">
                          Sin eventos registrados todavía.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        {/* POSITIONS */}
        {tab === 'positions' && (
          <div className="space-y-6">
            <section className="deco-panel">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#272219] px-5 py-3.5">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
                    Posiciones sincronizadas
                  </h2>
                  <p className="mt-0.5 text-xs text-[#A89F8D]">
                    {state?.reconcile?.reason || 'Pendiente de reconciliación con clearinghouseState en Mainnet'}
                  </p>
                </div>
                <div className="font-mono-num flex items-center gap-4 text-xs text-[#A89F8D]">
                  <span>Equity: {fmtUsd(state?.reconcile?.accountValueUsd)}</span>
                  <span aria-hidden="true">·</span>
                  <span>Margen usado: {fmtUsd(state?.reconcile?.totalMarginUsedUsd)}</span>
                  <span aria-hidden="true">·</span>
                  <span>Retirable: {fmtUsd(state?.reconcile?.withdrawableUsd)}</span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#272219] text-[#A89F8D]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Símbolo</th>
                      <th className="px-5 py-2.5 font-medium">Lado</th>
                      <th className="px-5 py-2.5 text-right font-medium">Cantidad</th>
                      <th className="px-5 py-2.5 text-right font-medium">Entrada</th>
                      <th className="px-5 py-2.5 text-right font-medium">SL / TP</th>
                      <th className="px-5 py-2.5 text-right font-medium">uPnL</th>
                      <th className="px-5 py-2.5 text-right font-medium">Origen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#272219]/65">
                    {state?.reconcile?.positions?.length ? (
                      state.reconcile.positions.map((pos, idx) => (
                        <tr key={`${pos.coin}-${idx}`} className="hover:bg-[#191611]">
                          <td className="font-mono-num px-5 py-3 font-medium text-[#F4EFE4]">{pos.coin}</td>
                          <td
                            className={`font-mono-num px-5 py-3 font-semibold ${
                              pos.direction === 'LONG' ? 'text-[#55B88E]' : 'text-[#DF6767]'
                            }`}
                          >
                            {pos.direction}
                          </td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{pos.qty}</td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">
                            {fmtPx(pos.entryPx ?? pos.entryPrice)}
                          </td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#A89F8D]">
                            {fmtPx(pos.stopPrice)} / {fmtPx(pos.takeProfitPrice)}
                          </td>
                          <td
                            className={`font-mono-num px-5 py-3 text-right ${
                              (pos.unrealizedPnl ?? 0) >= 0 ? 'text-[#55B88E]' : 'text-[#DF6767]'
                            }`}
                          >
                            {fmtUsd(pos.unrealizedPnl, true)}
                          </td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#8F8776]">{pos.source || '—'}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="px-5 py-8 text-center text-[#8F8776]">
                          No hay posiciones activas en {state?.params.mode || 'PAPER'}. Concurrencia máxima: 1 por símbolo.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="deco-panel">
              <div className="border-b border-[#272219] px-5 py-3.5">
                <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
                  Órdenes abiertas (SL/TP reduceOnly)
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#272219] text-[#A89F8D]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Símbolo</th>
                      <th className="px-5 py-2.5 font-medium">Tipo</th>
                      <th className="px-5 py-2.5 text-right font-medium">Trigger / Límite</th>
                      <th className="px-5 py-2.5 text-right font-medium">Tamaño</th>
                      <th className="px-5 py-2.5 text-right font-medium">ReduceOnly</th>
                      <th className="px-5 py-2.5 font-medium">CLOID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#272219]/65">
                    {state?.reconcile?.openOrders?.length ? (
                      state.reconcile.openOrders.map((o, idx) => (
                        <tr key={`${o.cloid || o.oid || idx}`} className="hover:bg-[#191611]">
                          <td className="font-mono-num px-5 py-3 text-[#F4EFE4]">{o.coin}</td>
                          <td className="px-5 py-3 text-[#D8D0C0]">{o.kind || o.orderType || 'Trigger'}</td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">
                            {fmtPx(o.triggerPx ?? o.limitPx)}
                          </td>
                          <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{o.sz ?? '—'}</td>
                          <td className="px-5 py-3 text-right text-[#D8D0C0]">{o.reduceOnly ? 'Sí' : 'No'}</td>
                          <td className="font-mono-num px-5 py-3 text-[#7A7161]">
                            {o.cloid ? `${o.cloid.slice(0, 12)}…` : '—'}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={6} className="px-5 py-8 text-center text-[#8F8776]">
                          Sin órdenes abiertas pendientes de reconciliar.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* REGIMES */}
        {tab === 'regimes' && (
          <section className="deco-panel">
            <div className="border-b border-[#272219] px-5 py-3.5">
              <h2 className="font-display text-xl font-semibold text-[#F4EFE4]">
                Calibración estadística por setup y régimen
              </h2>
              <p className="mt-0.5 text-xs text-[#A89F8D]">
                Calculado exclusivamente sobre PnL neto real (pnlBruto - fees - funding - slippage). Warmup &lt;{' '}
                {state?.params.risk.minTradesForBoost ?? 25} trades · Rango peso [{state?.params.risk.minWeight ?? 0.25}x –{' '}
                {state?.params.risk.maxWeight ?? 2.0}x].
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#272219] text-[#A89F8D]">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Bucket (setup:regime)</th>
                    <th className="px-5 py-2.5 font-medium">Estado</th>
                    <th className="px-5 py-2.5 text-right font-medium">Trades</th>
                    <th className="px-5 py-2.5 text-right font-medium">Winrate</th>
                    <th className="px-5 py-2.5 text-right font-medium">EV</th>
                    <th className="px-5 py-2.5 text-right font-medium">PF</th>
                    <th className="px-5 py-2.5 text-right font-medium">t-stat</th>
                    <th className="px-5 py-2.5 text-right font-medium">Max DD</th>
                    <th className="px-5 py-2.5 text-right font-medium">PnL neto</th>
                    <th className="px-5 py-2.5 text-right font-medium">Peso</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#272219]/65">
                  {(state?.scorer || []).map((row) => (
                    <tr key={row.key} className="hover:bg-[#191611]">
                      <td className="font-mono-num px-5 py-3 font-medium text-[#F4EFE4]">{row.key}</td>
                      <td
                        className={`font-mono-num px-5 py-3 font-semibold ${
                          row.status === 'BOOSTED'
                            ? 'text-[#55B88E]'
                            : row.status === 'CAPPED'
                              ? 'text-[#E0A951]'
                              : 'text-[#A89F8D]'
                        }`}
                      >
                        {row.status}
                      </td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{row.trades}</td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">
                        {(row.winRate * 100).toFixed(1)}%
                      </td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{fmtUsd(row.ev, true)}</td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{row.profitFactor.toFixed(2)}</td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#E8E1D3]">{row.tStat.toFixed(2)}</td>
                      <td className="font-mono-num px-5 py-3 text-right text-[#DF6767]">{fmtUsd(row.maxDrawdown)}</td>
                      <td
                        className={`font-mono-num px-5 py-3 text-right font-medium ${
                          row.cumPnl > 0 ? 'text-[#55B88E]' : row.cumPnl < 0 ? 'text-[#DF6767]' : 'text-[#D8D0C0]'
                        }`}
                      >
                        {fmtUsd(row.cumPnl, true)}
                      </td>
                      <td className="font-mono-num px-5 py-3 text-right font-semibold text-[#E2C275]">
                        {row.weight.toFixed(2)}x
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* JOURNAL */}
        {tab === 'journal' && (
          <section className="deco-panel">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#272219] px-5 py-3.5">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#F4EFE4]">
                  Historial en disco (storage/trades.jsonl)
                </h2>
                <p className="mt-0.5 text-xs text-[#A89F8D]">
                  {filteredTrades.length} de {trades.length} trades cerrados
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1 border border-[#272219] bg-[#0B0A08] p-0.5">
                  {['ALL', 'RANGO', 'IMPULSO', 'CAOS'].map((r) => (
                    <button
                      key={r}
                      onClick={() => setRegimeFilter(r)}
                      className={`px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        regimeFilter === r ? 'bg-[#262118] text-[#E2C275]' : 'text-[#8F8776] hover:text-[#F4EFE4]'
                      }`}
                    >
                      {r === 'ALL' ? 'Todos' : r}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  value={journalQuery}
                  onChange={(e) => setJournalQuery(e.target.value)}
                  placeholder="Filtrar símbolo o setup…"
                  className="border border-[#272219] bg-[#0B0A08] px-3 py-1.5 text-xs text-[#F4EFE4] placeholder:text-[#7A7161] focus:border-[#C8A252] focus:outline-none"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#272219] text-[#A89F8D]">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Fecha</th>
                    <th className="px-5 py-2.5 font-medium">Setup / Régimen</th>
                    <th className="px-5 py-2.5 font-medium">Símbolo</th>
                    <th className="px-5 py-2.5 text-right font-medium">Bruto</th>
                    <th className="px-5 py-2.5 text-right font-medium">Fees</th>
                    <th className="px-5 py-2.5 text-right font-medium">Funding</th>
                    <th className="px-5 py-2.5 text-right font-medium">Slippage</th>
                    <th className="px-5 py-2.5 text-right font-medium">PnL neto</th>
                    <th className="px-5 py-2.5 text-right font-medium">Latencia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#272219]/65">
                  {filteredTrades.length > 0 ? (
                    filteredTrades.map((t, i) => (
                      <tr key={`${t.ts}-${i}`} className="hover:bg-[#191611]">
                        <td className="font-mono-num px-5 py-3 text-[#7A7161] whitespace-nowrap">{t.date}</td>
                        <td className="font-mono-num px-5 py-3 text-[#E8E1D3] whitespace-nowrap">
                          {t.setup}:{t.regime}
                        </td>
                        <td className="font-mono-num px-5 py-3 text-[#D8D0C0]">{t.symbol || '—'}</td>
                        <td className="font-mono-num px-5 py-3 text-right text-[#D8D0C0]">{fmtUsd(t.pnlBruto, true)}</td>
                        <td className="font-mono-num px-5 py-3 text-right text-[#8F8776]">{fmtUsd(t.fees)}</td>
                        <td className="font-mono-num px-5 py-3 text-right text-[#8F8776]">{fmtUsd(t.funding)}</td>
                        <td className="font-mono-num px-5 py-3 text-right text-[#8F8776]">{fmtUsd(t.slippage)}</td>
                        <td
                          className={`font-mono-num px-5 py-3 text-right font-semibold ${
                            t.pnlNeto >= 0 ? 'text-[#55B88E]' : 'text-[#DF6767]'
                          }`}
                        >
                          {fmtUsd(t.pnlNeto, true)}
                        </td>
                        <td className="font-mono-num px-5 py-3 text-right text-[#8F8776]">
                          {t.latencyMs !== null && t.latencyMs !== undefined ? `${t.latencyMs}ms` : '—'}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="px-5 py-10 text-center text-[#8F8776]">
                        Sin trades cerrados en <code className="font-mono-num text-[#E2C275]">storage/trades.jsonl</code> todavía. Cada cierre real o simulado reconstruye el calibrador al instante.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ALERTS */}
        {tab === 'alerts' && (
          <AlertsView
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            history={history}
            onMarkAllRead={handleMarkAllRead}
            onClearHistory={handleClearHistory}
            onDismissOne={handleDismissHistoryOne}
            onSendTest={handleSendTestAlert}
          />
        )}
      </main>

      {/* Marca de agua en texto plano `tug777` (sin cajas, sin bordes, sin fondos) */}
      <footer className="mx-auto flex w-full max-w-[1440px] items-center justify-between px-6 py-4 text-xs text-[#7A7161]">
        <span>Hyperliquid L1 Mainnet · Edición Obsidian &amp; Brass · Fail-closed</span>
        <span aria-label="Marca de agua" className="select-none text-xs tracking-wide text-[#7A7161]">
          tug777
        </span>
      </footer>
    </div>
  );
}
