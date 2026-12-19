/**
 * execution/agent.js
 * Soporte oficial de API Wallet (Agent) en Hyperliquid L1 MAINNET.
 *
 * IMPORTANTE (según documentación oficial de Hyperliquid):
 *  - Una API Wallet (Agent) es una llave Ethereum secundaria autorizada por la cuenta maestra
 *    exclusivamente para firmar acciones L1 de trading (orders, cancel, updateLeverage).
 *  - NO tiene permisos de retiro ni transferencias de fondos.
 *  - Para consultar clearinghouseState, openOrders o extraAgents SIEMPRE se usa la dirección
 *    MAESTRA (HL_ACCOUNT_ADDRESS), nunca la dirección del agent.
 */

import { Wallet, getAddress } from 'ethers';
import params, { assertMainnetUrl } from '../config/params.js';

export function maskAddress(addr) {
  if (!addr || typeof addr !== 'string' || addr.length < 10) return null;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/**
 * Deriva la dirección pública de la API Wallet desde HL_API_WALLET_PRIVATE_KEY
 * sin exponer jamás la llave privada.
 */
export function deriveAgentAddressFromEnv() {
  const pk = (process.env.HL_API_WALLET_PRIVATE_KEY || '').trim();
  if (!pk) return { configured: false, address: null, masked: null, valid: false };
  try {
    const normalized = pk.startsWith('0x') ? pk : `0x${pk}`;
    const wallet = new Wallet(normalized);
    return {
      configured: true,
      address: wallet.address,
      masked: maskAddress(wallet.address),
      valid: true,
    };
  } catch {
    return { configured: true, address: null, masked: null, valid: false };
  }
}

export function getMasterAddressFromEnv() {
  const raw = (process.env.HL_ACCOUNT_ADDRESS || '').trim();
  if (!raw || /^0x0+$/.test(raw)) {
    return { configured: false, address: null, masked: null, valid: false };
  }
  try {
    const address = getAddress(raw);
    return { configured: true, address, masked: maskAddress(address), valid: true };
  } catch {
    return { configured: true, address: null, masked: null, valid: false };
  }
}

/**
 * Consulta real en Hyperliquid Mainnet (/info { type: "extraAgents", user })
 * para verificar si la API Wallet configurada está aprobada y vigente.
 */
export async function checkApiWalletStatus() {
  const master = getMasterAddressFromEnv();
  const agent = deriveAgentAddressFromEnv();

  const base = {
    network: params.network,
    mode: params.mode,
    masterConfigured: master.configured && master.valid,
    masterMasked: master.masked,
    agentConfigured: agent.configured && agent.valid,
    agentMasked: agent.masked,
    agentValid: agent.valid,
    authorizedOnMainnet: false,
    agentName: null,
    validUntil: null,
    agentsCount: 0,
    checkedAt: Date.now(),
    reason: null,
  };

  if (!master.configured || !master.valid) {
    return { ...base, reason: 'HL_ACCOUNT_ADDRESS no configurada o inválida en .env' };
  }

  try {
    const url = assertMainnetUrl(params.endpoints.infoUrl);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'extraAgents', user: master.address }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return { ...base, reason: `Hyperliquid /info respondió HTTP ${res.status}` };
    }

    const list = await res.json();
    const agents = Array.isArray(list) ? list : [];
    base.agentsCount = agents.length;

    if (!agent.configured || !agent.valid) {
      return {
        ...base,
        reason: 'HL_API_WALLET_PRIVATE_KEY no configurada en .env (requerida para modo LIVE)',
      };
    }

    const match = agents.find(
      (a) => typeof a?.address === 'string' && a.address.toLowerCase() === agent.address.toLowerCase()
    );

    if (!match) {
      return {
        ...base,
        authorizedOnMainnet: false,
        reason: 'API Wallet NO autorizada en Hyperliquid Mainnet. Aprúebala en app.hyperliquid.xyz/API o vía approveAgent.',
      };
    }

    const now = Date.now();
    const validUntil = typeof match.validUntil === 'number' ? match.validUntil : null;
    const expired = validUntil !== null && validUntil <= now;

    return {
      ...base,
      authorizedOnMainnet: !expired,
      agentName: match.name || 'API Wallet',
      validUntil,
      reason: expired
        ? 'API Wallet expirada en Mainnet. Renueva la autorización.'
        : 'API Wallet autorizada y activa en Hyperliquid L1 Mainnet (sin permisos de retiro).',
    };
  } catch (err) {
    return {
      ...base,
      reason: `Error consultando extraAgents en Mainnet: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Construye el payload EIP-712 oficial `approveAgent` para Hyperliquid Mainnet (user-signed action).
 * Debe ser firmado por la CUENTA MAESTRA (nunca por la propia API wallet).
 */
export function buildApproveAgentTypedData({ agentAddress, agentName = 'hl_sweep_bot', validUntilMs = null, nonce = Date.now() }) {
  const checksumAgent = getAddress(agentAddress);
  const fullName = validUntilMs ? `${agentName} valid_until ${validUntilMs}` : agentName;

  const domain = {
    name: 'HyperliquidSignTransaction',
    version: '1',
    chainId: params.endpoints.signatureChainId, // 42161 Arbitrum One
    verifyingContract: '0x0000000000000000000000000000000000000000',
  };

  const types = {
    'HyperliquidTransaction:ApproveAgent': [
      { name: 'hyperliquidChain', type: 'string' },
      { name: 'agentAddress', type: 'address' },
      { name: 'agentName', type: 'string' },
      { name: 'nonce', type: 'uint64' },
    ],
  };

  const message = {
    hyperliquidChain: params.endpoints.hyperliquidChain, // "Mainnet"
    agentAddress: checksumAgent,
    agentName: fullName,
    nonce: BigInt(nonce),
  };

  const action = {
    type: 'approveAgent',
    signatureChainId: params.endpoints.signatureChainIdHex, // "0xa4b1"
    hyperliquidChain: params.endpoints.hyperliquidChain, // "Mainnet"
    agentAddress: checksumAgent,
    agentName: fullName,
    nonce,
  };

  return { domain, types, message, action, nonce };
}

/**
 * Firma y envía `approveAgent` a Mainnet usando una llave maestra temporal pasada en script CLI.
 */
export async function submitApproveAgent({ masterPrivateKey, agentAddress, agentName = 'hl_sweep_bot', validUntilMs = null }) {
  const masterWallet = new Wallet(masterPrivateKey.startsWith('0x') ? masterPrivateKey : `0x${masterPrivateKey}`);
  const typed = buildApproveAgentTypedData({ agentAddress, agentName, validUntilMs });
  const rawSig = await masterWallet.signTypedData(typed.domain, typed.types, typed.message);
  const r = rawSig.slice(0, 66);
  const s = '0x' + rawSig.slice(66, 130);
  const v = parseInt(rawSig.slice(130, 132), 16);

  const url = assertMainnetUrl(params.endpoints.exchangeUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: typed.action,
      nonce: typed.nonce,
      signature: { r, s, v },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} en approveAgent`);
  }
  return res.json();
}
