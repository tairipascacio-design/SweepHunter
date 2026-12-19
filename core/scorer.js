/**
 * core/scorer.js
 * Calibrador estadístico segmentado por clave `${setup}:${regime}`.
 * Calcula sobre PnL neto real (pnlBruto - fees - funding - slippage):
 *  - Winrate, Esperanza Matemática (EV), Profit Factor (PF), t-statistic, Max Drawdown
 * Reglas de peso:
 *  - WARMUP  (< minTrades): nunca > 1.0x; si PnL acumulado < 0, baja a 0.85x.
 *  - CAPPED  (>= minTrades y cumPnl <= 0 o EV <= 0): tope 1.0x, penalizado hacia minWeight según PF.
 *  - BOOSTED (>= minTrades, cumPnl > 0, tStat >= 1.5 y PF >= 1.3): escala progresivamente hasta maxWeight.
 */

export class StrategyScorer {
  constructor({ minTrades = 25, maxWeight = 2.0, minWeight = 0.25 } = {}) {
    this.minTrades = minTrades;
    this.maxWeight = maxWeight;
    this.minWeight = minWeight;
    this.buckets = new Map();
  }

  #key(setup, regime) {
    return `${setup}:${regime}`;
  }

  recordTrade(trade) {
    const key = this.#key(trade.setup, trade.regime);
    let arr = this.buckets.get(key);
    if (!arr) {
      arr = [];
      this.buckets.set(key, arr);
    }
    const pnlNeto = Number(trade.pnlNeto);
    if (!Number.isFinite(pnlNeto)) return;
    arr.push(pnlNeto);
  }

  reset() {
    this.buckets.clear();
  }

  evaluate(setup, regime) {
    const key = this.#key(setup, regime);
    const pnls = this.buckets.get(key) || [];
    const n = pnls.length;

    if (n === 0) {
      return {
        key,
        setup,
        regime,
        trades: 0,
        status: 'WARMUP',
        weight: 1.0,
        cumPnl: 0,
        winRate: 0,
        ev: 0,
        profitFactor: 0,
        tStat: 0,
        maxDrawdown: 0,
      };
    }

    let cumPnl = 0;
    let peak = 0;
    let maxDrawdown = 0;
    let wins = 0;
    let grossProfit = 0;
    let grossLoss = 0;

    for (const p of pnls) {
      cumPnl += p;
      if (cumPnl > peak) peak = cumPnl;
      const dd = peak - cumPnl;
      if (dd > maxDrawdown) maxDrawdown = dd;

      if (p > 0) {
        wins += 1;
        grossProfit += p;
      } else if (p < 0) {
        grossLoss += Math.abs(p);
      }
    }

    const ev = cumPnl / n;
    const winRate = wins / n;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.99 : 0;

    // t-statistic = mean / (sampleStd / sqrt(n))
    let tStat = 0;
    if (n >= 2) {
      let varianceSum = 0;
      for (const p of pnls) {
        varianceSum += (p - ev) ** 2;
      }
      const stdDev = Math.sqrt(varianceSum / (n - 1));
      tStat = stdDev > 0 ? ev / (stdDev / Math.sqrt(n)) : ev > 0 ? 10 : -10;
    }

    let status = 'WARMUP';
    let weight = 1.0;

    if (n < this.minTrades) {
      status = 'WARMUP';
      weight = cumPnl < 0 ? 0.85 : 1.0;
    } else if (cumPnl <= 0 || ev <= 0) {
      status = 'CAPPED';
      // Penalización proporcional según Profit Factor hacia minWeight
      const clampedPf = Math.max(0, Math.min(1, profitFactor));
      const raw = this.minWeight + (1.0 - this.minWeight) * clampedPf;
      weight = Math.min(1.0, Math.max(this.minWeight, Number(raw.toFixed(2))));
    } else if (cumPnl > 0 && tStat >= 1.5 && profitFactor >= 1.3) {
      status = 'BOOSTED';
      // Escalado progresivo basado en t-stat (1.5 -> 3.0) y PF (1.3 -> 2.3)
      const tFactor = Math.min(1, (tStat - 1.5) / 1.5);
      const pfFactor = Math.min(1, (profitFactor - 1.3) / 1.0);
      const score = (tFactor + pfFactor) / 2;
      const raw = 1.0 + score * (this.maxWeight - 1.0);
      // En BOOSTED mínimo un pequeño paso sobre 1.0x si cumple todos los umbrales
      weight = Math.min(this.maxWeight, Math.max(1.0, Number(Math.max(1.1, raw).toFixed(2))));
    } else {
      status = 'CAPPED';
      // Rentable pero aún sin significancia estadística (tStat < 1.5 o PF < 1.3)
      weight = 1.0;
    }

    return {
      key,
      setup,
      regime,
      trades: n,
      status,
      weight,
      cumPnl: Number(cumPnl.toFixed(4)),
      winRate: Number(winRate.toFixed(4)),
      ev: Number(ev.toFixed(4)),
      profitFactor: Number(Math.min(profitFactor, 99.99).toFixed(3)),
      tStat: Number(tStat.toFixed(3)),
      maxDrawdown: Number(maxDrawdown.toFixed(4)),
    };
  }

  getSnapshot() {
    const setups = ['sweepDown', 'sweepUp'];
    const regimes = ['RANGO', 'IMPULSO', 'CAOS'];
    const rows = [];
    for (const s of setups) {
      for (const r of regimes) {
        rows.push(this.evaluate(s, r));
      }
    }
    return rows;
  }
}
