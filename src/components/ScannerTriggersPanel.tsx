import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { EngineState } from '../types/trading';

interface ScannerTriggersPanelProps {
  state: EngineState;
  onSelectSymbol: (symbol: string) => Promise<void>;
  onToggleTrigger: (key: string, value: boolean) => Promise<void>;
  onTogglePhase: (patch: { phase1Enabled?: boolean; phase2Enabled?: boolean }) => Promise<void>;
  onRescan: () => Promise<void>;
}

const SIX_TRIGGERS = [
  { key: 'sweepLow', label: 'Barrida mín', side: 'LONG' },
  { key: 'sweepHigh', label: 'Barrida máx', side: 'SHORT' },
  { key: 'fakeoutUp', label: 'Ruptura falsa ↑', side: 'SHORT' },
  { key: 'fakeoutDown', label: 'Ruptura falsa ↓', side: 'LONG' },
  { key: 'supportBounce', label: 'Rebote soporte', side: 'LONG' },
  { key: 'resistanceReject', label: 'Rechazo resistencia', side: 'SHORT' },
] as const;

function fmtVol(usd: number): string {
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}K`;
  return `$${usd}`;
}

export function ScannerTriggersPanel({
  state,
  onSelectSymbol,
  onToggleTrigger,
  onTogglePhase,
  onRescan,
}: ScannerTriggersPanelProps) {
  const [scanning, setScanning] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const triggers = state.params.triggers;
  const phases = state.params.phases;
  const scanner = state.scanner;
  const tape = state.tape;

  const visibleTokens = scanner?.tokens
    ? showAll
      ? scanner.tokens
      : scanner.tokens.slice(0, 12)
    : [];

  const handleRescan = async () => {
    setScanning(true);
    try {
      await onRescan();
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Fases 1 y 2 + 6 Gatillos sin candado de BTC */}
      <section className="deco-panel">
        <div className="grid grid-cols-1 divide-y divide-[#272219] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Izquierda: Fase 1 Tape en vivo vs Fase 2 Pullback */}
          <div className="space-y-4 p-5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
                Fases de ejecución y Tape
              </h2>
              <span className="font-mono-num text-[11px] text-[#A89F8D]">
                Isolated {state.params.market.leverage}x · mín ${state.params.risk.minOrderNotionalUsd}
              </span>
            </div>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 cursor-pointer">
                <div>
                  <p className="font-semibold text-[#F4EFE4]">Fase 1 · Tape y ballenas (en vivo)</p>
                  <p className="font-mono-num mt-0.5 text-[11px] text-[#7A7161]">
                    Trailing +{phases?.phase1Tape.trailActivateBps ?? 25} / -{phases?.phase1Tape.trailBps ?? 18} bps · ballena ≥ ${((phases?.phase1Tape.whaleMinNotionalUsd ?? 15000) / 1000).toFixed(0)}K
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(phases?.phase1Tape.enabled)}
                  onChange={(e) => onTogglePhase({ phase1Enabled: e.target.checked })}
                  className="h-4 w-4 accent-[#C8A252]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 cursor-pointer">
                <div>
                  <p className="font-semibold text-[#F4EFE4]">Fase 2 · Pullback confirmado ({state.params.market.interval})</p>
                  <p className="font-mono-num mt-0.5 text-[11px] text-[#7A7161]">
                    R:R {phases?.phase2Pullback.takeProfitRR ?? state.params.risk.takeProfitRR} · parciales ≥ $10 USDC
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(phases?.phase2Pullback.enabled)}
                  onChange={(e) => onTogglePhase({ phase2Enabled: e.target.checked })}
                  className="h-4 w-4 accent-[#C8A252]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 divide-x divide-[#272219] border border-[#272219] bg-[#090807] text-center text-xs">
              <div className="py-2.5">
                <p className="text-[11px] text-[#7A7161]">Prints (60s)</p>
                <p className="font-mono-num mt-0.5 font-semibold text-[#F4EFE4]">{tape?.printsCount ?? 0}</p>
              </div>
              <div className="py-2.5">
                <p className="text-[11px] text-[#7A7161]">Compra %</p>
                <p className="font-mono-num mt-0.5 font-semibold text-[#E2C275]">
                  {tape ? `${(tape.buyRatio * 100).toFixed(0)}%` : '—'}
                </p>
              </div>
              <div className="py-2.5">
                <p className="text-[11px] text-[#7A7161]">Ballenas</p>
                <p className="font-mono-num mt-0.5 font-semibold text-[#F4EFE4]">
                  {tape?.whaleCount ?? 0} · {tape?.whaleBias || 'NEUTRAL'}
                </p>
              </div>
            </div>
          </div>

          {/* Derecha: Los 6 gatillos independientes + filtro ballenas + cero candado BTC */}
          <div className="p-5 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
                  6 gatillos independientes
                </h2>
                <p className="mt-0.5 text-xs text-[#8F8776]">
                  Candado BTC: <span className="font-semibold text-[#55B88E]">OFF</span> (ningún altcoin se bloquea por BTC)
                </p>
              </div>

              <label className="inline-flex items-center gap-2 border border-[#3D3424] bg-[#0B0A08] px-3 py-1.5 text-xs text-[#E8E1D3] cursor-pointer">
                <span>Filtro de ballenas</span>
                <input
                  type="checkbox"
                  checked={Boolean(triggers?.whaleFilterEnabled)}
                  onChange={(e) => onToggleTrigger('whaleFilterEnabled', e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#C8A252]"
                />
              </label>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {SIX_TRIGGERS.map((tr) => {
                const active = Boolean(triggers?.[tr.key]);
                return (
                  <button
                    key={tr.key}
                    onClick={() => onToggleTrigger(tr.key, !active)}
                    className={`flex items-center justify-between border px-3.5 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                      active
                        ? 'border-[#C8A252]/65 bg-[#C8A252]/10 text-[#F4EFE4]'
                        : 'border-[#272219] bg-[#0B0A08] text-[#7A7161] hover:border-[#3D3424]'
                    }`}
                  >
                    <div>
                      <p className="font-medium">{tr.label}</p>
                      <p className="font-mono-num text-[10px] text-[#8F8776]">{tr.side}</p>
                    </div>
                    <span className={`font-mono-num text-[11px] font-semibold ${active ? 'text-[#E2C275]' : 'text-[#5A5244]'}`}>
                      {active ? 'ON' : 'OFF'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Escáner dinámico Top 54 */}
      <section className="deco-panel">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#272219] px-5 py-3.5">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
              Escáner dinámico ({scanner?.totalScanned ?? 0} / {scanner?.targetCount ?? 54} tokens)
            </h2>
            <p className="mt-0.5 text-xs text-[#A89F8D]">
              {scanner?.mode === 'AUTO_DYNAMIC'
                ? 'Automático sobre metaAndAssetCtxs Mainnet por volumen 24h, tendencia y RSI'
                : 'Lista manual definida en HL_SYMBOLS'}{' '}
              · Sin candado BTC
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(scanner?.tokens?.length ?? 0) > 12 && (
              <button
                onClick={() => setShowAll((prev) => !prev)}
                className="border border-[#272219] px-3 py-1.5 text-xs text-[#C6BFA8] hover:border-[#C8A252]/60 hover:text-[#F4EFE4] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {showAll ? 'Ver top 12' : `Ver todos (${scanner?.tokens.length})`}
              </button>
            )}
            <button
              onClick={handleRescan}
              disabled={scanning}
              className="inline-flex items-center gap-2 border border-[#3D3424] px-3 py-1.5 text-xs font-medium text-[#E8E1D3] hover:border-[#C8A252] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              Escanear ahora
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#272219] text-[#A89F8D]">
              <tr>
                <th className="px-4 py-2.5 font-medium">#</th>
                <th className="px-4 py-2.5 font-medium">Token</th>
                <th className="px-4 py-2.5 text-right font-medium">Mark</th>
                <th className="px-4 py-2.5 text-right font-medium">24h %</th>
                <th className="px-4 py-2.5 font-medium">Tendencia</th>
                <th className="px-4 py-2.5 text-right font-medium">RSI</th>
                <th className="px-4 py-2.5 text-right font-medium">Volumen 24h</th>
                <th className="px-4 py-2.5 text-right font-medium">Funding</th>
                <th className="px-4 py-2.5 text-right font-medium">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#272219]/60">
              {visibleTokens.length > 0 ? (
                visibleTokens.map((tok, idx) => (
                  <tr
                    key={tok.symbol}
                    onClick={() => onSelectSymbol(tok.symbol)}
                    className={`cursor-pointer transition-colors hover:bg-[#191611] ${
                      tok.symbol === state.activeSymbol ? 'bg-[#C8A252]/[0.08]' : ''
                    }`}
                  >
                    <td className="font-mono-num px-4 py-2.5 text-[#7A7161]">{idx + 1}</td>
                    <td className="font-mono-num px-4 py-2.5 font-semibold text-[#F4EFE4]">{tok.symbol}</td>
                    <td className="font-mono-num px-4 py-2.5 text-right text-[#E8E1D3]">
                      {tok.markPx >= 100
                        ? tok.markPx.toLocaleString('en-US', { maximumFractionDigits: 2 })
                        : tok.markPx.toFixed(4)}
                    </td>
                    <td
                      className={`font-mono-num px-4 py-2.5 text-right font-medium ${
                        tok.changePct > 0 ? 'text-[#55B88E]' : tok.changePct < 0 ? 'text-[#DF6767]' : 'text-[#A89F8D]'
                      }`}
                    >
                      {tok.changePct > 0 ? '+' : ''}
                      {tok.changePct.toFixed(2)}%
                    </td>
                    <td className="px-4 py-2.5 text-[#D8D0C0]">{tok.trend}</td>
                    <td className="font-mono-num px-4 py-2.5 text-right text-[#D8D0C0]">
                      {tok.rsi !== null ? tok.rsi.toFixed(1) : '—'}
                    </td>
                    <td className="font-mono-num px-4 py-2.5 text-right text-[#D8D0C0]">{fmtVol(tok.dayNtlVlm)}</td>
                    <td className="font-mono-num px-4 py-2.5 text-right text-[#8F8776]">{tok.fundingBps.toFixed(2)} bps</td>
                    <td className="font-mono-num px-4 py-2.5 text-right font-semibold text-[#E2C275]">
                      {tok.score.toFixed(1)}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-[#7A7161]">
                    Escaneando perpetuos reales en Hyperliquid Mainnet…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
