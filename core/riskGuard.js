/**
 * core/riskGuard.js
 * Control estricto de concurrencia (máx. 1 posición activa por símbolo, sin apilamiento),
 * cooldown obligatorio tras Stop Loss y registro de leverage/margen configurado.
 */

export class RiskGuard {
  constructor({ maxConcurrentPerSymbol = 1, stopLossCooldownMs = 15 * 60 * 1000 } = {}) {
    this.maxConcurrentPerSymbol = maxConcurrentPerSymbol;
    this.stopLossCooldownMs = stopLossCooldownMs;
    this.activePositions = new Map(); // symbol -> position metadata
    this.slCooldownUntil = new Map(); // symbol -> epoch ms
    this.leverageApplied = new Map(); // symbol -> { leverage, isCross, appliedAt }
  }

  canOpenPosition(symbol, nowMs = Date.now()) {
    const key = symbol.toUpperCase();

    // 1. Verificar cooldown tras Stop Loss
    const until = this.slCooldownUntil.get(key);
    if (until && nowMs < until) {
      const remSec = Math.ceil((until - nowMs) / 1000);
      return { ok: false, reason: `SL_COOLDOWN (${remSec}s)` };
    }
    if (until && nowMs >= until) {
      this.slCooldownUntil.delete(key);
    }

    // 2. Verificar concurrencia estricta (máx 1 posición activa por símbolo)
    const active = this.activePositions.get(key);
    if (active && this.maxConcurrentPerSymbol <= 1) {
      return { ok: false, reason: `POSITION_ALREADY_OPEN (${key} ${active.direction})` };
    }

    return { ok: true, reason: 'OK' };
  }

  registerPosition(symbol, position) {
    this.activePositions.set(symbol.toUpperCase(), {
      ...position,
      openedAt: position.openedAt || Date.now(),
    });
  }

  clearPosition(symbol, { wasStopLoss = false, nowMs = Date.now() } = {}) {
    const key = symbol.toUpperCase();
    this.activePositions.delete(key);
    if (wasStopLoss) {
      this.slCooldownUntil.set(key, nowMs + this.stopLossCooldownMs);
    }
  }

  syncPositionsFromExchange(exchangePositions) {
    const next = new Map();
    for (const p of exchangePositions) {
      if (Math.abs(Number(p.szi)) > 0) {
        const key = p.coin.toUpperCase();
        next.set(key, {
          ...(this.activePositions.get(key) || {}),
          coin: key,
          direction: Number(p.szi) > 0 ? 'LONG' : 'SHORT',
          qty: Math.abs(Number(p.szi)),
          entryPrice: Number(p.entryPx),
          unrealizedPnl: Number(p.unrealizedPnl || 0),
          liquidationPx: p.liquidationPx ? Number(p.liquidationPx) : null,
          source: 'EXCHANGE',
        });
      }
    }
    this.activePositions = next;
  }

  markLeverageApplied(symbol, leverage, isCross) {
    this.leverageApplied.set(symbol.toUpperCase(), {
      leverage,
      isCross,
      appliedAt: Date.now(),
    });
  }

  getState(nowMs = Date.now()) {
    const cooldowns = {};
    for (const [sym, until] of this.slCooldownUntil.entries()) {
      if (nowMs < until) cooldowns[sym] = until - nowMs;
    }
    return {
      activePositions: Array.from(this.activePositions.values()),
      cooldowns,
      leverageApplied: Object.fromEntries(this.leverageApplied.entries()),
    };
  }
}
