/**
 * execution/broker.js
 * Capa exclusiva de ejecución para Hyperliquid L1 MAINNET.
 *
 * Cumple reglas oficiales de producción:
 *  - SOLO Mainnet (source: "a", api.hyperliquid.xyz). Testnet estrictamente prohibido.
 *  - Firma EIP-712 Phantom Agent (msgpack(action) + nonce uint64BE + vault flag -> keccak256 -> Exchange chainId 1337).
 *  - Formateo estricto de precios: máx 5 cifras significativas y (6 - szDecimals) decimales (enteros siempre permitidos).
 *  - Formateo estricto de cantidades: szDecimals nativo, sin ceros finales.
 *  - Cola serial con nonce estrictamente monotónico (evita colisiones en el mismo milisegundo).
 *  - Entradas con orden IOC y tope máximo de slippage (maxSlippageBps).
 *  - Colocación inmediata de SL y TP reduceOnly con cloid de 128 bits.
 *  - Limpieza de órdenes huérfanas vía cancelByCloid (omitiendo `f` cuando es false).
 *  - Modo PAPER usa exactamente el mismo pipeline de validación y formateo, solo cambia la capa de envío.
 */

import crypto from 'node:crypto';
import { encode as msgpackEncode } from '@msgpack/msgpack';
import { Wallet, keccak256, getBytes, concat } from 'ethers';
import params, { assertMainnetUrl } from '../config/params.js';
import { getMasterAddressFromEnv } from './agent.js';

const L1_DOMAIN = Object.freeze({
  name: 'Exchange',
  version: '1',
  chainId: params.endpoints.l1DomainChainId, // 1337
  verifyingContract: '0x0000000000000000000000000000000000000000',
});

const AGENT_TYPES = Object.freeze({
  Agent: [
    { name: 'source', type: 'string' },
    { name: 'connectionId', type: 'bytes32' },
  ],
});

/**
 * Quita ceros finales y punto decimal innecesario.
 */
function stripTrailingZeros(str) {
  if (!str.includes('.')) return str;
  return str.replace(/\.?0+$/, '');
}

/**
 * Formatea precio para PERPS en Hyperliquid L1:
 *  - Enteros siempre permitidos sin límite de cifras significativas.
 *  - Máximo 5 cifras significativas.
 *  - Máximo (6 - szDecimals) decimales.
 *  - Sin ceros finales.
 */
export function formatPerpPrice(price, szDecimals, roundMode = 'nearest') {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) {
    throw new Error(`[FAIL-CLOSED] Precio inválido: ${price}`);
  }
  const maxDecimals = Math.max(0, 6 - Math.floor(szDecimals));

  // Si ya es entero exacto
  if (Number.isInteger(p)) {
    return String(p);
  }

  // Aplicar regla de 5 cifras significativas
  const sigStr = p.toPrecision(5);
  let val = Number(sigStr);

  // Aplicar límite de (6 - szDecimals) decimales
  const factor = 10 ** maxDecimals;
  if (roundMode === 'down') {
    val = Math.floor(val * factor + 1e-12) / factor;
  } else if (roundMode === 'up') {
    val = Math.ceil(val * factor - 1e-12) / factor;
  } else {
    val = Math.round(val * factor) / factor;
  }

  // Asegurar que no supere 5 cifras significativas si no es entero
  if (!Number.isInteger(val)) {
    val = Number(val.toPrecision(5));
  }

  const fixed = val.toFixed(maxDecimals);
  return stripTrailingZeros(fixed);
}

/**
 * Formatea tamaño de orden para PERPS en Hyperliquid L1 usando szDecimals.
 */
export function formatPerpSize(size, szDecimals) {
  const s = Number(size);
  if (!Number.isFinite(s) || s <= 0) {
    throw new Error(`[FAIL-CLOSED] Cantidad inválida: ${size}`);
  }
  const dec = Math.max(0, Math.min(8, Math.floor(szDecimals)));
  const factor = 10 ** dec;
  const floored = Math.floor(s * factor + 1e-12) / factor;
  if (floored <= 0) {
    throw new Error(`[FAIL-CLOSED] Cantidad truncada a 0 para szDecimals=${dec}`);
  }
  return stripTrailingZeros(floored.toFixed(dec));
}

/**
 * Genera un Client Order ID (cloid) de 128 bits válido en Hyperliquid (0x + 32 hex chars).
 */
export function generateCloid(prefix = 'a1') {
  const cleanPrefix = prefix.replace(/[^0-9a-f]/gi, '').slice(0, 4).padEnd(2, '0');
  const randomBytes = crypto.randomBytes(16).toString('hex');
  return `0x${cleanPrefix}${randomBytes.slice(cleanPrefix.length)}`;
}

/**
 * Calcula connectionId oficial de Hyperliquid para acciones L1.
 */
export function computeActionHash(action, nonce, vaultAddress = null, expiresAfter = null) {
  const encoded = msgpackEncode(action);
  const nonceBuf = Buffer.alloc(8);
  nonceBuf.writeBigUInt64BE(BigInt(nonce));

  const chunks = [Buffer.from(encoded), nonceBuf];

  if (vaultAddress && vaultAddress.length === 42) {
    chunks.push(Buffer.from([0x01]));
    chunks.push(Buffer.from(getBytes(vaultAddress)));
  } else {
    chunks.push(Buffer.from([0x00]));
  }

  if (expiresAfter !== null && expiresAfter !== undefined) {
    chunks.push(Buffer.from([0x00]));
    const expBuf = Buffer.alloc(8);
    expBuf.writeBigUInt64BE(BigInt(expiresAfter));
    chunks.push(expBuf);
  }

  return keccak256(concat(chunks));
}

export class HyperliquidBroker {
  constructor({ mode = params.mode } = {}) {
    this.mode = mode; // 'PAPER' | 'LIVE'
    this.infoUrl = assertMainnetUrl(params.endpoints.infoUrl);
    this.exchangeUrl = assertMainnetUrl(params.endpoints.exchangeUrl);
    this.vaultAddress = (process.env.HL_VAULT_ADDRESS || '').trim() || null;
    this.masterAddress = getMasterAddressFromEnv().address;

    this.wallet = null;
    this.metaBySymbol = new Map(); // symbol -> { assetIndex, szDecimals, maxLeverage, name }
    this.metaLoadedAt = 0;

    // Cola serial con nonce estrictamente monotónico
    this._lastNonce = 0;
    this._queue = Promise.resolve();

    // Órdenes activas en memoria para modo PAPER (sin tocar Mainnet)
    this.paperPositions = new Map();
    this.paperOrders = new Map();

    if (this.mode === 'LIVE') {
      const pk = (process.env.HL_API_WALLET_PRIVATE_KEY || '').trim();
      if (!pk) {
        throw new Error(
          '[FAIL-CLOSED] MODE=LIVE requiere HL_API_WALLET_PRIVATE_KEY (API wallet sin permisos de retiro) en .env'
        );
      }
      if (!this.masterAddress) {
        throw new Error(
          '[FAIL-CLOSED] MODE=LIVE requiere HL_ACCOUNT_ADDRESS (cuenta maestra) en .env'
        );
      }
      this.wallet = new Wallet(pk.startsWith('0x') ? pk : `0x${pk}`);
    }
  }

  #nextNonce() {
    const now = Date.now();
    this._lastNonce = now > this._lastNonce ? now : this._lastNonce + 1;
    return this._lastNonce;
  }

  #enqueue(fn) {
    const run = this._queue.then(() => fn());
    this._queue = run.catch(() => {});
    return run;
  }

  /**
   * Consulta POST /info en Hyperliquid Mainnet (sin auth).
   */
  async postInfo(body) {
    const res = await fetch(this.infoUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Hyperliquid /info HTTP ${res.status}`);
    }
    return res.json();
  }

  /**
   * Carga metadatos reales de perpetuos (assetIndex `a`, `szDecimals`, `maxLeverage`) desde Mainnet.
   */
  async loadMeta(force = false) {
    if (!force && this.metaBySymbol.size > 0 && Date.now() - this.metaLoadedAt < 10 * 60 * 1000) {
      return this.metaBySymbol;
    }
    const meta = await this.postInfo({ type: 'meta' });
    const universe = Array.isArray(meta?.universe) ? meta.universe : [];
    const next = new Map();
    universe.forEach((item, index) => {
      if (!item?.name) return;
      next.set(item.name.toUpperCase(), {
        name: item.name,
        assetIndex: index,
        szDecimals: Number(item.szDecimals ?? 4),
        maxLeverage: Number(item.maxLeverage ?? 20),
        onlyIsolated: Boolean(item.onlyIsolated),
      });
    });
    this.metaBySymbol = next;
    this.metaLoadedAt = Date.now();
    return this.metaBySymbol;
  }

  getAssetMeta(symbol) {
    const meta = this.metaBySymbol.get(String(symbol).toUpperCase());
    if (!meta) {
      throw new Error(`[FAIL-CLOSED] Metadata no encontrada para símbolo ${symbol}`);
    }
    return meta;
  }

  /**
   * Consulta velas históricas reales de Hyperliquid Mainnet (`candleSnapshot`).
   */
  async fetchCandles(symbol, interval, count = 180) {
    const intervalMsMap = {
      '1m': 60_000,
      '3m': 180_000,
      '5m': 300_000,
      '15m': 900_000,
      '30m': 1_800_000,
      '1h': 3_600_000,
      '4h': 14_400_000,
      '1d': 86_400_000,
    };
    const stepMs = intervalMsMap[interval] || 300_000;
    const endTime = Date.now();
    const startTime = endTime - stepMs * (count + 5);

    const raw = await this.postInfo({
      type: 'candleSnapshot',
      req: {
        coin: symbol.toUpperCase(),
        interval,
        startTime,
        endTime,
      },
    });

    if (!Array.isArray(raw)) return [];
    return raw
      .map((c) => ({
        openTime: Number(c.t),
        closeTime: Number(c.T),
        symbol: String(c.s || symbol).toUpperCase(),
        interval: c.i || interval,
        open: Number(c.o),
        high: Number(c.h),
        low: Number(c.l),
        close: Number(c.c),
        volume: Number(c.v),
        trades: Number(c.n || 0),
      }))
      .sort((a, b) => a.openTime - b.openTime);
  }

  /**
   * Firma una acción L1 con Phantom Agent EIP-712 (source="a" Mainnet) y la envía a /exchange.
   */
  async #signAndSendL1(action) {
    if (this.mode !== 'LIVE' || !this.wallet) {
      throw new Error('[FAIL-CLOSED] Intento de envío LIVE sin broker en modo LIVE.');
    }
    return this.#enqueue(async () => {
      const nonce = this.#nextNonce();
      const connectionId = computeActionHash(action, nonce, this.vaultAddress);
      const phantomAgent = {
        source: params.endpoints.phantomSource, // "a" Mainnet
        connectionId,
      };

      const sigHex = await this.wallet.signTypedData(L1_DOMAIN, AGENT_TYPES, phantomAgent);
      const r = sigHex.slice(0, 66);
      const s = '0x' + sigHex.slice(66, 130);
      const v = parseInt(sigHex.slice(130, 132), 16);

      const body = {
        action,
        nonce,
        signature: { r, s, v },
      };
      if (this.vaultAddress) {
        body.vaultAddress = this.vaultAddress;
      }

      const res = await fetch(this.exchangeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || data?.status === 'err') {
        throw new Error(`Hyperliquid /exchange rechazó acción: ${JSON.stringify(data || res.status)}`);
      }
      return { nonce, response: data };
    });
  }

  /**
   * Configura apalancamiento y modo de margen (cross/isolated) en arranque.
   */
  async updateLeverage(symbol, leverage, isCross = false) {
    const meta = this.getAssetMeta(symbol);
    const clampedLev = Math.max(1, Math.min(meta.maxLeverage, Math.floor(leverage)));

    if (this.mode === 'PAPER') {
      return {
        mode: 'PAPER',
        symbol: meta.name,
        asset: meta.assetIndex,
        leverage: clampedLev,
        isCross: Boolean(isCross),
        status: 'ok',
      };
    }

    const action = {
      type: 'updateLeverage',
      asset: meta.assetIndex,
      isCross: Boolean(isCross),
      leverage: clampedLev,
    };

    return this.#signAndSendL1(action);
  }

  /**
   * Limpia órdenes huérfanas vía cancelByCloid (omitiendo campo `f` cuando es false).
   */
  async cancelByCloid(symbol, cloids) {
    const meta = this.getAssetMeta(symbol);
    const list = (Array.isArray(cloids) ? cloids : [cloids]).filter(Boolean);
    if (list.length === 0) return { skipped: true };

    if (this.mode === 'PAPER') {
      for (const c of list) this.paperOrders.delete(c);
      return { mode: 'PAPER', cancelled: list };
    }

    const action = {
      type: 'cancelByCloid',
      cancels: list.map((cloid) => ({
        asset: meta.assetIndex,
        cloid,
      })),
    };
    return this.#signAndSendL1(action);
  }

  /**
   * Ejecuta orden de entrada IOC (con tope maxSlippageBps) + colocación inmediata de SL/TP reduceOnly.
   * Si el SL/TP falla en LIVE, limpia órdenes huérfanas con cancelByCloid.
   */
  async placeOrderWithSlTp({
    symbol,
    setup,
    regime,
    direction,
    entryPrice,
    stopPrice,
    takeProfitPrice,
    qty,
    weight,
    latencyMs,
    maxSlippageBps = params.guards.maxSlippageBps,
  }) {
    const meta = this.getAssetMeta(symbol);
    const isBuy = direction === 'LONG';

    // Slippage cap explícito para orden IOC
    const slipFactor = maxSlippageBps / 10_000;
    const limitEntryPx = isBuy ? entryPrice * (1 + slipFactor) : entryPrice * (1 - slipFactor);

    const formattedEntryPx = formatPerpPrice(limitEntryPx, meta.szDecimals, isBuy ? 'up' : 'down');
    const formattedSlPx = formatPerpPrice(stopPrice, meta.szDecimals, isBuy ? 'down' : 'up');
    const formattedTpPx = formatPerpPrice(takeProfitPrice, meta.szDecimals, isBuy ? 'up' : 'down');
    const formattedSz = formatPerpSize(qty, meta.szDecimals);

    const entryCloid = generateCloid('e1');
    const slCloid = generateCloid('s1');
    const tpCloid = generateCloid('t1');

    const entryOrder = {
      a: meta.assetIndex,
      b: isBuy,
      p: formattedEntryPx,
      s: formattedSz,
      r: false,
      t: { limit: { tif: 'Ioc' } },
      c: entryCloid,
    };

    const slOrder = {
      a: meta.assetIndex,
      b: !isBuy,
      p: formattedSlPx,
      s: formattedSz,
      r: true,
      t: { trigger: { isMarket: true, triggerPx: formattedSlPx, tpsl: 'sl' } },
      c: slCloid,
    };

    const tpOrder = {
      a: meta.assetIndex,
      b: !isBuy,
      p: formattedTpPx,
      s: formattedSz,
      r: true,
      t: { trigger: { isMarket: true, triggerPx: formattedTpPx, tpsl: 'tp' } },
      c: tpCloid,
    };

    const wireSummary = {
      mode: this.mode,
      symbol: meta.name,
      asset: meta.assetIndex,
      szDecimals: meta.szDecimals,
      setup,
      regime,
      direction,
      weight,
      latencyMs,
      entryCloid,
      slCloid,
      tpCloid,
      entryPx: Number(formattedEntryPx),
      slPx: Number(formattedSlPx),
      tpPx: Number(formattedTpPx),
      qty: Number(formattedSz),
      createdAt: Date.now(),
    };

    if (this.mode === 'PAPER') {
      this.paperPositions.set(meta.name, {
        coin: meta.name,
        direction,
        qty: Number(formattedSz),
        entryPrice: Number(entryPrice),
        stopPrice: Number(formattedSlPx),
        takeProfitPrice: Number(formattedTpPx),
        setup,
        regime,
        weight,
        slCloid,
        tpCloid,
        entryCloid,
        openedAt: Date.now(),
        source: 'PAPER',
      });
      this.paperOrders.set(slCloid, { ...slOrder, coin: meta.name, kind: 'SL' });
      this.paperOrders.set(tpCloid, { ...tpOrder, coin: meta.name, kind: 'TP' });
      return { ok: true, mode: 'PAPER', ...wireSummary };
    }

    // LIVE: 1) Entrada IOC primero
    const entryAction = {
      type: 'order',
      orders: [entryOrder],
      grouping: 'na',
    };
    const entryRes = await this.#signAndSendL1(entryAction);

    // 2) Colocar inmediatamente SL y TP reduceOnly agrupados
    try {
      const bracketAction = {
        type: 'order',
        orders: [slOrder, tpOrder],
        grouping: 'positionTpsl',
      };
      const bracketRes = await this.#signAndSendL1(bracketAction);
      return {
        ok: true,
        mode: 'LIVE',
        ...wireSummary,
        entryResponse: entryRes.response,
        bracketResponse: bracketRes.response,
      };
    } catch (err) {
      // Limpieza fail-closed de órdenes huérfanas vía cancelByCloid
      await this.cancelByCloid(meta.name, [entryCloid, slCloid, tpCloid]).catch(() => {});
      throw new Error(
        `[FAIL-CLOSED] Error colocando SL/TP tras entrada IOC; limpieza cancelByCloid ejecutada: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * Coloca únicamente protección SL/TP reduceOnly para reconciliar una posición huérfana.
   */
  async placeProtectionForOrphan({ symbol, direction, qty, stopPrice, takeProfitPrice }) {
    const meta = this.getAssetMeta(symbol);
    const isBuy = direction === 'LONG';
    const formattedSz = formatPerpSize(qty, meta.szDecimals);
    const formattedSlPx = formatPerpPrice(stopPrice, meta.szDecimals, isBuy ? 'down' : 'up');
    const orders = [
      {
        a: meta.assetIndex,
        b: !isBuy,
        p: formattedSlPx,
        s: formattedSz,
        r: true,
        t: { trigger: { isMarket: true, triggerPx: formattedSlPx, tpsl: 'sl' } },
        c: generateCloid('s2'),
      },
    ];
    if (takeProfitPrice && Number.isFinite(takeProfitPrice)) {
      const formattedTpPx = formatPerpPrice(takeProfitPrice, meta.szDecimals, isBuy ? 'up' : 'down');
      orders.push({
        a: meta.assetIndex,
        b: !isBuy,
        p: formattedTpPx,
        s: formattedSz,
        r: true,
        t: { trigger: { isMarket: true, triggerPx: formattedTpPx, tpsl: 'tp' } },
        c: generateCloid('t2'),
      });
    }

    if (this.mode === 'PAPER') {
      return { ok: true, mode: 'PAPER', orders };
    }

    return this.#signAndSendL1({
      type: 'order',
      orders,
      grouping: 'positionTpsl',
    });
  }

  getPaperState() {
    return {
      positions: Array.from(this.paperPositions.values()),
      orders: Array.from(this.paperOrders.values()),
    };
  }
}
