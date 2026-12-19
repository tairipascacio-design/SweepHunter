import { useState } from 'react';
import { RefreshCw, Copy, Check } from 'lucide-react';
import { AgentStatus } from '../types/trading';

interface AgentPanelProps {
  agentStatus: AgentStatus | null;
  mode: string;
  onRefresh: () => Promise<void>;
}

const START_CMD = 'MODE=PAPER HL_NETWORK=mainnet node index.js';

export function AgentPanel({ agentStatus, mode, onRefresh }: AgentPanelProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(START_CMD);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // noop
    }
  };

  return (
    <div className="deco-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#272219] px-5 py-3.5">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#F4EFE4]">
            API Wallet (Agent) · Hyperliquid Mainnet
          </h2>
          <p className="mt-0.5 text-xs text-[#A89F8D]">
            Autonomía en perpetuos sin permisos de retiro. Las llaves residen únicamente en{' '}
            <code className="font-mono-num text-[#E2C275]">.env</code> del servidor.
          </p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-2 border border-[#3D3424] px-3 py-1.5 text-xs font-medium text-[#E8E1D3] transition-colors hover:border-[#C8A252] hover:text-[#F4EFE4] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Verificar en Mainnet
        </button>
      </div>

      <div className="grid grid-cols-1 divide-y divide-[#272219] md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="px-5 py-4 text-xs">
          <p className="text-[#A89F8D]">Cuenta maestra (HL_ACCOUNT_ADDRESS)</p>
          <p className="font-mono-num mt-1.5 text-sm font-medium text-[#F4EFE4]">
            {agentStatus?.masterConfigured ? agentStatus.masterMasked : 'No configurada'}
          </p>
          <p className="mt-1 text-[#7A7161]">Se usa para clearinghouseState y openOrders</p>
        </div>

        <div className="px-5 py-4 text-xs">
          <p className="text-[#A89F8D]">API Wallet (Agent)</p>
          <p className="font-mono-num mt-1.5 text-sm font-medium text-[#F4EFE4]">
            {agentStatus?.agentConfigured ? agentStatus.agentMasked : 'No configurada'}
          </p>
          <p className="mt-1 text-[#7A7161]">
            {agentStatus?.authorizedOnMainnet
              ? `Autorizada (${agentStatus.agentName || 'active'})`
              : agentStatus?.reason || `Modo actual: ${mode} (solo lectura en Mainnet)`}
          </p>
        </div>

        <div className="px-5 py-4 text-xs">
          <p className="text-[#A89F8D]">Arranque standalone (solo Mainnet)</p>
          <div className="mt-1.5 flex items-center justify-between gap-2 border border-[#272219] bg-[#090807] px-3 py-2">
            <code className="font-mono-num truncate text-[11px] text-[#E2C275]">{START_CMD}</code>
            <button
              onClick={handleCopy}
              className="shrink-0 text-[#8F8776] transition-colors hover:text-[#F4EFE4] cursor-pointer"
              aria-label="Copiar comando de arranque"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#55B88E]" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
          <p className="mt-1 text-[#7A7161]">Testnet bloqueado por código (fail-closed)</p>
        </div>
      </div>
    </div>
  );
}
