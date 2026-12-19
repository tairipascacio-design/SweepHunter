import { EngineState } from '../types/trading';

interface PipelinePanelProps {
  state: EngineState;
}

const STAGE_ORDER: Array<{ key: string; label: string }> = [
  { key: 'latencyGuard', label: '01. Guardia de latencia y spread' },
  { key: 'regime', label: '02. Clasificador de régimen' },
  { key: 'levels', label: '03. Niveles de liquidez' },
  { key: 'sweepDetector', label: '04. Detector de barrida' },
  { key: 'scorer', label: '05. Calibrador estadístico' },
  { key: 'riskGuard', label: '06. Control de concurrencia' },
  { key: 'sizing', label: '07. Sizing y kill-switch' },
  { key: 'broker', label: '08. Ejecución Hyperliquid L1' },
  { key: 'journal', label: '09. Persistencia trades.jsonl' },
];

function statusLabel(status: string): { text: string; cls: string } {
  switch (status) {
    case 'PASS':
      return { text: 'PASS', cls: 'text-[#55B88E]' };
    case 'BLOCK':
      return { text: 'BLOCK', cls: 'text-[#DF6767]' };
    case 'SKIP':
      return { text: 'SKIP', cls: 'text-[#E0A951]' };
    default:
      return { text: 'WAIT', cls: 'text-[#7A7161]' };
  }
}

export function PipelinePanel({ state }: PipelinePanelProps) {
  const last = state.lastPipeline;
  const activeLevels = state.levels.filter((l) => l.status === 'ACTIVE').length;
  const consumedLevels = state.levels.filter((l) => l.status === 'CONSUMED').length;

  const fallbackStages: Record<string, { status: string; detail: string }> = {
    latencyGuard: {
      status: state.liveGuard.ok ? 'PASS' : 'BLOCK',
      detail: state.liveGuard.ok
        ? `RTT ${state.liveGuard.latencyMs ?? '—'}ms · Spread ${state.liveGuard.spreadBps ?? '—'}bps`
        : state.liveGuard.reason,
    },
    regime: {
      status: state.indicators.ok ? 'PASS' : 'WAIT',
      detail: state.indicators.ok
        ? `${state.regime} · ADX ${state.indicators.adx} · ATR% ${state.indicators.atrPct}%`
        : 'Esperando velas cerradas',
    },
    levels: {
      status: activeLevels > 0 ? 'PASS' : 'WAIT',
      detail: `${activeLevels} activos · ${consumedLevels} consumed`,
    },
    sweepDetector: { status: 'WAIT', detail: `Wick mínimo ${(state.params.sweep.minWickRatio * 100).toFixed(0)}%` },
    scorer: { status: 'WAIT', detail: `Warmup < ${state.params.risk.minTradesForBoost} trades` },
    riskGuard: {
      status: state.risk.activePositions.some((p) => p.coin === state.activeSymbol) ? 'BLOCK' : 'PASS',
      detail: state.risk.activePositions.some((p) => p.coin === state.activeSymbol)
        ? `Posición abierta en ${state.activeSymbol}`
        : 'Máx 1 por símbolo · libre',
    },
    sizing: {
      status: state.killSwitchTriggered ? 'BLOCK' : 'PASS',
      detail: state.killSwitchTriggered
        ? 'Kill-switch diario activado'
        : `Base $${state.params.risk.baseRiskUsd} · Mín $${state.params.risk.minOrderNotionalUsd}`,
    },
    broker: { status: 'WAIT', detail: `${state.params.mode} · IOC + SL/TP reduceOnly` },
    journal: { status: 'WAIT', detail: `${state.tradesCount} trades registrados` },
  };

  return (
    <div className="deco-panel flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[#272219] px-4 py-3">
        <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">Pipeline fail-closed</h2>
        <span className="font-mono-num text-[11px] text-[#A89F8D]">
          {last ? `${last.action} · ${new Date(last.ts).toLocaleTimeString('es-ES')}` : 'En espera de cierre'}
        </span>
      </div>

      <div className="divide-y divide-[#272219]/75">
        {STAGE_ORDER.map(({ key, label }) => {
          const st = last?.stages?.[key] || fallbackStages[key];
          const badge = statusLabel(st.status);
          return (
            <div key={key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
              <div className="min-w-0">
                <p className="truncate font-medium text-[#E8E1D3]">{label}</p>
                <p className="truncate font-mono-num text-[11px] text-[#7A7161]">{st.detail || '—'}</p>
              </div>
              <span className={`font-mono-num shrink-0 text-[11px] font-semibold ${badge.cls}`}>
                {badge.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
