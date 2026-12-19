/**
 * core/levels.js
 * Generador determinista de niveles de liquidez válidos (PDH/PDL y swings confirmados de N velas).
 * Una vez barrido y operado un nivel, se marca como CONSUMED con cooldown configurable
 * para evitar re-entradas repetidas.
 */

export class LiquidityLevels {
  constructor({ swingLookback = 3, maxSwingsPerSide = 6, consumedCooldownMs = 60 * 60 * 1000 } = {}) {
    this.swingLookback = swingLookback;
    this.maxSwingsPerSide = maxSwingsPerSide;
    this.consumedCooldownMs = consumedCooldownMs;
    // Mapa: `${symbol}:${levelId}` -> { consumedAt, cooldownUntil }
    this.consumed = new Map();
    // Niveles calculados por símbolo
    this.levelsBySymbol = new Map();
  }

  /**
   * Actualiza los niveles para un símbolo a partir de velas diarias (PDH/PDL) y velas intradía (swings).
   */
  update(symbol, { dailyCandles = [], candles = [] }, nowMs = Date.now()) {
    const out = [];

    // 1. PDH / PDL desde la vela diaria anterior cerrada
    if (dailyCandles.length >= 2) {
      const prevDay = dailyCandles[dailyCandles.length - 2];
      if (Number.isFinite(prevDay.high) && prevDay.high > 0) {
        out.push(this.#buildLevel(symbol, 'PDH', 'HIGH', prevDay.high, prevDay.openTime, nowMs));
      }
      if (Number.isFinite(prevDay.low) && prevDay.low > 0) {
        out.push(this.#buildLevel(symbol, 'PDL', 'LOW', prevDay.low, prevDay.openTime, nowMs));
      }
    }

    // 2. Swings confirmados de N velas (sin lookahead: el pivote i tiene lookback velas a cada lado ya cerradas)
    const n = this.swingLookback;
    const swingHighs = [];
    const swingLows = [];

    // Excluimos la última vela en curso si existe
    const closed = candles;
    for (let i = n; i < closed.length - n; i++) {
      const pivot = closed[i];
      let isHigh = true;
      let isLow = true;

      for (let k = i - n; k <= i + n; k++) {
        if (k === i) continue;
        if (closed[k].high >= pivot.high) isHigh = false;
        if (closed[k].low <= pivot.low) isLow = false;
        if (!isHigh && !isLow) break;
      }

      if (isHigh) {
        swingHighs.push(
          this.#buildLevel(symbol, `SWING_H_${pivot.openTime}`, 'HIGH', pivot.high, pivot.openTime, nowMs)
        );
      }
      if (isLow) {
        swingLows.push(
          this.#buildLevel(symbol, `SWING_L_${pivot.openTime}`, 'LOW', pivot.low, pivot.openTime, nowMs)
        );
      }
    }

    // Retener los swings más recientes por cada lado
    const recentHighs = swingHighs.slice(-this.maxSwingsPerSide);
    const recentLows = swingLows.slice(-this.maxSwingsPerSide);

    const all = [...out, ...recentHighs, ...recentLows].sort((a, b) => b.price - a.price);
    this.levelsBySymbol.set(symbol, all);
    return all;
  }

  #buildLevel(symbol, id, side, price, formedAt, nowMs) {
    const key = `${symbol}:${id}`;
    const state = this.consumed.get(key);
    let status = 'ACTIVE';
    let cooldownRemainingMs = 0;

    if (state) {
      if (nowMs < state.cooldownUntil) {
        status = 'CONSUMED';
        cooldownRemainingMs = state.cooldownUntil - nowMs;
      } else {
        this.consumed.delete(key);
      }
    }

    return {
      id,
      symbol,
      kind: id.startsWith('PD') ? id : side === 'HIGH' ? 'SWING_HIGH' : 'SWING_LOW',
      side, // 'HIGH' (para SHORT sweepUp) | 'LOW' (para LONG sweepDown)
      price: Number(price),
      formedAt,
      status, // 'ACTIVE' | 'CONSUMED'
      cooldownRemainingMs,
      cooldownUntil: status === 'CONSUMED' ? state.cooldownUntil : null,
    };
  }

  getLevels(symbol) {
    return this.levelsBySymbol.get(symbol) || [];
  }

  getActiveLevels(symbol, nowMs = Date.now()) {
    return this.getLevels(symbol).filter((lvl) => {
      const key = `${symbol}:${lvl.id}`;
      const state = this.consumed.get(key);
      if (state && nowMs < state.cooldownUntil) return false;
      if (state && nowMs >= state.cooldownUntil) {
        this.consumed.delete(key);
      }
      return true;
    });
  }

  markConsumed(symbol, levelId, nowMs = Date.now()) {
    const key = `${symbol}:${levelId}`;
    this.consumed.set(key, {
      consumedAt: nowMs,
      cooldownUntil: nowMs + this.consumedCooldownMs,
    });
    const list = this.levelsBySymbol.get(symbol);
    if (list) {
      const target = list.find((l) => l.id === levelId);
      if (target) {
        target.status = 'CONSUMED';
        target.cooldownUntil = nowMs + this.consumedCooldownMs;
        target.cooldownRemainingMs = this.consumedCooldownMs;
      }
    }
  }
}
