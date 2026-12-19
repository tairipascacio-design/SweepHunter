/**
 * core/scanner.js
 * Escáner dinámico real de Hyperliquid L1 Mainnet (Top 54 perpetuos por volumen/tendencia/RSI).
 * Cuando HL_SYMBOLS está vacío, escanea `metaAndAssetCtxs` sin amarrar el motor a BTC/ETH/SOL.
 * CERO candado de BTC: cada token se puntúa exclusivamente por su propio volumen, tendencia y momentum.
 */

import params, { assertMainnetUrl } from '../config/params.js';

export function computeRsi(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

export class MarketScanner {
  constructor({
    topN = params.scanner.topN,
    minDayVolumeUsd = params.scanner.minDayVolumeUsd,
    explicitSymbols = params.market.symbols,
  } = {}) {
    this.topN = topN;
    this.minDayVolumeUsd = minDayVolumeUsd;
    this.explicitSymbols = Array.isArray(explicitSymbols)
      ? explicitSymbols.map((s) => s.toUpperCase()).filter(Boolean)
      : [];
    this.ranked = [];
    this.lastScanAt = 0;
    this.rsiBySymbol = new Map();
    this.btcLock = false; // Nunca bloquear altcoins por BTC
  }

  /**
   * Consulta `metaAndAssetCtxs` directo de Hyperliquid Mainnet y rankea hasta `topN` tokens (54 por defecto).
   */
  async scan({ infoUrl = params.endpoints.infoUrl } = {}) {
    const url = assertMainnetUrl(infoUrl);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      throw new Error(`Hyperliquid metaAndAssetCtxs HTTP ${res.status}`);
    }

    const payload = await res.json();
    if (!Array.isArray(payload) || payload.length < 2) {
      throw new Error('Respuesta inválida de metaAndAssetCtxs');
    }

    const universe = Array.isArray(payload[0]?.universe) ? payload[0].universe : [];
    const ctxs = Array.isArray(payload[1]) ? payload[1] : [];

    const rows = [];
    for (let i = 0; i < universe.length; i++) {
      const asset = universe[i];
      const ctx = ctxs[i];
      if (!asset?.name || !ctx || asset.isDelisted) continue;

      const coin = String(asset.name).toUpperCase();
      if (this.explicitSymbols.length > 0 && !this.explicitSymbols.includes(coin)) {
        continue;
      }

      const markPx = Number(ctx.markPx ?? ctx.midPx ?? 0);
      const prevDayPx = Number(ctx.prevDayPx ?? markPx);
      const dayNtlVlm = Number(ctx.dayNtlVlm ?? 0);
      const openInterest = Number(ctx.openInterest ?? 0);
      const funding = Number(ctx.funding ?? 0);
      const changePct = prevDayPx > 0 ? ((markPx - prevDayPx) / prevDayPx) * 100 : 0;

      if (this.explicitSymbols.length === 0 && dayNtlVlm < this.minDayVolumeUsd) {
        continue;
      }
      if (!Number.isFinite(markPx) || markPx <= 0) continue;

      const trend = changePct >= 1.5 ? 'ALCISTA' : changePct <= -1.5 ? 'BAJISTA' : 'LATERAL';
      const rsi = this.rsiBySymbol.get(coin) ?? null;

      // Score compuesto: liquidez (log volumen) + impulso absoluto (|changePct|) + extremo RSI opcional
      const volScore = dayNtlVlm > 0 ? Math.log10(dayNtlVlm) * 12 : 0;
      const moveScore = Math.min(25, Math.abs(changePct) * 2.2);
      const rsiBoost = rsi !== null ? Math.min(12, Math.abs(rsi - 50) * 0.35) : 0;
      const score = Number((volScore + moveScore + rsiBoost).toFixed(2));

      rows.push({
        symbol: coin,
        assetIndex: i,
        szDecimals: Number(asset.szDecimals ?? 4),
        maxLeverage: Number(asset.maxLeverage ?? 20),
        markPx,
        prevDayPx,
        changePct: Number(changePct.toFixed(2)),
        dayNtlVlm: Math.round(dayNtlVlm),
        openInterestUsd: Math.round(openInterest * markPx),
        fundingBps: Number((funding * 10_000).toFixed(3)),
        trend,
        rsi,
        score,
      });
    }

    rows.sort((a, b) => b.score - a.score || b.dayNtlVlm - a.dayNtlVlm);
    this.ranked = rows.slice(0, this.explicitSymbols.length > 0 ? rows.length : this.topN);
    this.lastScanAt = Date.now();
    return this.ranked;
  }

  updateRsiFromCandles(symbol, candles) {
    if (!Array.isArray(candles) || candles.length < 16) return null;
    const closes = candles.map((c) => Number(c.close)).filter(Number.isFinite);
    const rsi = computeRsi(closes, 14);
    if (rsi !== null) {
      const sym = String(symbol).toUpperCase();
      this.rsiBySymbol.set(sym, rsi);
      const row = this.ranked.find((r) => r.symbol === sym);
      if (row) row.rsi = rsi;
    }
    return rsi;
  }

  getTopSymbols(limit = this.topN) {
    return this.ranked.slice(0, limit).map((r) => r.symbol);
  }

  getSnapshot() {
    return {
      mode: this.explicitSymbols.length > 0 ? 'MANUAL' : 'AUTO_DYNAMIC',
      targetCount: this.explicitSymbols.length > 0 ? this.explicitSymbols.length : this.topN,
      totalScanned: this.ranked.length,
      lastScanAt: this.lastScanAt,
      btcLock: false,
      tokens: this.ranked,
    };
  }
}
