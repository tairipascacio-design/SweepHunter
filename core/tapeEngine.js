/**
 * core/tapeEngine.js
 * Motor de Fase 1 EN VIVO sobre cinta real (`trades` WS de Hyperliquid Mainnet).
 * Detecta flujo agresivo de ballenas / liquidaciones para montarse rápido con trailing dinámico,
 * separado por completo de la Fase 2 (pullback en velas).
 */

import params from '../config/params.js';

export class TapeEngine {
  constructor(cfg = params.phases.phase1Tape) {
    this.cfg = { ...cfg };
    // symbol -> TradePrint[]
    this.printsBySymbol = new Map();
    // symbol -> last phase 1 trigger epoch ms
    this.lastFireAt = new Map();
    // symbol -> last whale print metadata
    this.lastWhaleBySymbol = new Map();
  }

  recordTrade(trade) {
    const sym = String(trade.symbol || '').toUpperCase();
    const px = Number(trade.px);
    const sz = Number(trade.sz);
    const ts = Number(trade.ts || Date.now());
    const side = trade.side === 'B' || trade.side === 'BUY' ? 'BUY' : 'SELL';
    if (!sym || !Number.isFinite(px) || !Number.isFinite(sz) || px <= 0 || sz <= 0) {
      return null;
    }

    const notionalUsd = px * sz;
    const isWhale = notionalUsd >= this.cfg.whaleMinNotionalUsd;
    const entry = { ts, px, sz, side, notionalUsd, isWhale };

    let list = this.printsBySymbol.get(sym);
    if (!list) {
      list = [];
      this.printsBySymbol.set(sym, list);
    }
    list.push(entry);

    if (isWhale) {
      this.lastWhaleBySymbol.set(sym, entry);
    }

    // Recortar ventana deslizante
    const cutoff = Date.now() - this.cfg.windowMs;
    while (list.length > 0 && list[0].ts < cutoff) {
      list.shift();
    }
    if (list.length > 400) {
      list.splice(0, list.length - 400);
    }

    return entry;
  }

  getMetrics(symbol, nowMs = Date.now()) {
    const sym = String(symbol).toUpperCase();
    const list = this.printsBySymbol.get(sym) || [];
    const cutoff = nowMs - this.cfg.windowMs;
    const active = list.filter((p) => p.ts >= cutoff);

    let buyUsd = 0;
    let sellUsd = 0;
    let whaleBuyUsd = 0;
    let whaleSellUsd = 0;
    let whaleCount = 0;

    for (const p of active) {
      if (p.side === 'BUY') {
        buyUsd += p.notionalUsd;
        if (p.isWhale) {
          whaleBuyUsd += p.notionalUsd;
          whaleCount += 1;
        }
      } else {
        sellUsd += p.notionalUsd;
        if (p.isWhale) {
          whaleSellUsd += p.notionalUsd;
          whaleCount += 1;
        }
      }
    }

    const totalUsd = buyUsd + sellUsd;
    const buyRatio = totalUsd > 0 ? buyUsd / totalUsd : 0.5;
    const sellRatio = totalUsd > 0 ? sellUsd / totalUsd : 0.5;
    const lastPrice = active.length > 0 ? active[active.length - 1].px : null;
    const whaleBias =
      whaleBuyUsd > whaleSellUsd * 1.15
        ? 'LONG'
        : whaleSellUsd > whaleBuyUsd * 1.15
          ? 'SHORT'
          : 'NEUTRAL';

    return {
      printsCount: active.length,
      totalUsd: Math.round(totalUsd),
      buyUsd: Math.round(buyUsd),
      sellUsd: Math.round(sellUsd),
      buyRatio: Number(buyRatio.toFixed(3)),
      sellRatio: Number(sellRatio.toFixed(3)),
      whaleCount,
      whaleBuyUsd: Math.round(whaleBuyUsd),
      whaleSellUsd: Math.round(whaleSellUsd),
      whaleBias,
      lastPrice,
      lastWhale: this.lastWhaleBySymbol.get(sym) || null,
    };
  }

  /**
   * Evalúa si el tape en vivo dispara una entrada de Fase 1 (montarse en flujo/ballena con trailing).
   */
  evaluatePhase1(symbol, { nowMs = Date.now(), whaleFilterEnabled = true } = {}) {
    if (!this.cfg.enabled) return null;
    const sym = String(symbol).toUpperCase();
    const lastTs = this.lastFireAt.get(sym) || 0;
    if (nowMs - lastTs < this.cfg.cooldownMs) return null;

    const m = this.getMetrics(sym, nowMs);
    if (m.printsCount < this.cfg.minWindowPrints || !m.lastPrice) return null;

    let direction = null;
    let deltaRatio = 0;

    if (m.buyRatio >= this.cfg.minDeltaRatio) {
      direction = 'LONG';
      deltaRatio = m.buyRatio;
    } else if (m.sellRatio >= this.cfg.minDeltaRatio) {
      direction = 'SHORT';
      deltaRatio = m.sellRatio;
    }

    if (!direction) return null;

    // Filtro de ballenas dentro del disparo de Fase 1
    if (whaleFilterEnabled) {
      const aligned =
        (direction === 'LONG' && m.whaleBuyUsd >= this.cfg.whaleMinNotionalUsd) ||
        (direction === 'SHORT' && m.whaleSellUsd >= this.cfg.whaleMinNotionalUsd);
      if (!aligned) return null;
    }

    this.lastFireAt.set(sym, nowMs);

    const stopFactor = this.cfg.stopBps / 10_000;
    const entryPrice = m.lastPrice;
    const stopPrice =
      direction === 'LONG' ? entryPrice * (1 - stopFactor) : entryPrice * (1 + stopFactor);

    return {
      phase: 'PHASE1_TAPE',
      signal: direction === 'LONG' ? 'tapeImpulseLong' : 'tapeImpulseShort',
      direction,
      entryPrice,
      stopPrice,
      trailing: {
        activateBps: this.cfg.trailActivateBps,
        trailBps: this.cfg.trailBps,
      },
      deltaRatio,
      metrics: m,
    };
  }

  /**
   * Actualiza el trailing stop dinámico de una posición abierta de Fase 1.
   */
  computeUpdatedTrailingStop(pos, currentPrice) {
    if (!pos || !pos.trailing || !Number.isFinite(currentPrice) || currentPrice <= 0) {
      return null;
    }
    const entry = Number(pos.entryPrice);
    const currentStop = Number(pos.stopPrice);
    const actPct = pos.trailing.activateBps / 10_000;
    const trailPct = pos.trailing.trailBps / 10_000;

    if (pos.direction === 'LONG') {
      const favorableMove = (currentPrice - entry) / entry;
      if (favorableMove < actPct) return null;
      const candidate = currentPrice * (1 - trailPct);
      return candidate > currentStop ? candidate : null;
    }

    const favorableMove = (entry - currentPrice) / entry;
    if (favorableMove < actPct) return null;
    const candidate = currentPrice * (1 + trailPct);
    return candidate < currentStop ? candidate : null;
  }
}
