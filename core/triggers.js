/**
 * core/triggers.js
 * Los 6 gatillos independientes con filtro de ballenas y CERO candado de BTC:
 *   1. sweepLow         — Barrida mín (LONG)
 *   2. sweepHigh        — Barrida máx (SHORT)
 *   3. fakeoutUp        — Ruptura falsa ↑ (SHORT)
 *   4. fakeoutDown      — Ruptura falsa ↓ (LONG)
 *   5. supportBounce    — Rebote soporte (LONG)
 *   6. resistanceReject — Rechazo resistencia (SHORT)
 */

import { detectLiquiditySweep } from './sweepDetector.js';

export const TRIGGER_DEFINITIONS = Object.freeze([
  { id: 'sweepLow', label: 'Barrida mín', direction: 'LONG' },
  { id: 'sweepHigh', label: 'Barrida máx', direction: 'SHORT' },
  { id: 'fakeoutUp', label: 'Ruptura falsa ↑', direction: 'SHORT' },
  { id: 'fakeoutDown', label: 'Ruptura falsa ↓', direction: 'LONG' },
  { id: 'supportBounce', label: 'Rebote soporte', direction: 'LONG' },
  { id: 'resistanceReject', label: 'Rechazo resistencia', direction: 'SHORT' },
]);

/**
 * Valida alineación del filtro de ballenas en cinta real.
 * Si no hay suficientes ballenas en ventana, aborta el gatillo cuando el filtro está activo.
 */
function passesWhaleFilter(direction, tapeMetrics, whaleFilterEnabled) {
  if (!whaleFilterEnabled) return { ok: true, reason: 'WHALE_FILTER_OFF' };
  if (!tapeMetrics || tapeMetrics.whaleCount === 0) {
    return { ok: false, reason: 'NO_WHALE_PRINT' };
  }
  if (direction === 'LONG' && tapeMetrics.whaleBias === 'SHORT') {
    return { ok: false, reason: 'WHALE_BIAS_AGAINST_LONG' };
  }
  if (direction === 'SHORT' && tapeMetrics.whaleBias === 'LONG') {
    return { ok: false, reason: 'WHALE_BIAS_AGAINST_SHORT' };
  }
  return { ok: true, reason: `WHALE_OK (${tapeMetrics.whaleCount} prints)` };
}

/**
 * Evalúa los 6 gatillos activos sobre la vela cerrada y su vela previa (para fakeouts),
 * aplicando el filtro de ballenas y SIN ningún bloqueo de correlación con BTC.
 */
export function evaluateSixTriggers({
  candle,
  prevCandle = null,
  activeLevels = [],
  triggersCfg,
  sweepCfg = { minWickRatio: 0.45 },
  touchToleranceBps = 8,
  tapeMetrics = null,
}) {
  if (!candle || !Array.isArray(activeLevels) || activeLevels.length === 0) {
    return { hit: null, rejectedReason: 'NO_ACTIVE_LEVELS' };
  }

  const whaleEnabled = Boolean(triggersCfg?.whaleFilterEnabled);
  const tolFactor = touchToleranceBps / 10_000;
  const range = candle.high - candle.low;
  if (range <= 0) return { hit: null, rejectedReason: 'ZERO_RANGE_CANDLE' };

  const candidates = [];

  for (const level of activeLevels) {
    const px = level.price;
    if (!Number.isFinite(px) || px <= 0) continue;

    // 1. Barrida mín (LONG)
    if (level.side === 'LOW' && triggersCfg?.sweepLow) {
      const s = detectLiquiditySweep(candle, px, 'LONG', sweepCfg);
      if (s) {
        candidates.push({
          ...s,
          triggerId: 'sweepLow',
          label: 'Barrida mín',
          signal: 'sweepDown',
          levelId: level.id,
          levelKind: level.kind,
          score: s.wickRatio + 0.25,
        });
      }
    }

    // 2. Barrida máx (SHORT)
    if (level.side === 'HIGH' && triggersCfg?.sweepHigh) {
      const s = detectLiquiditySweep(candle, px, 'SHORT', sweepCfg);
      if (s) {
        candidates.push({
          ...s,
          triggerId: 'sweepHigh',
          label: 'Barrida máx',
          signal: 'sweepUp',
          levelId: level.id,
          levelKind: level.kind,
          score: s.wickRatio + 0.25,
        });
      }
    }

    // 3. Ruptura falsa ↑ (SHORT): vela previa cerró/rompió arriba, actual reingresa debajo del nivel
    if (level.side === 'HIGH' && triggersCfg?.fakeoutUp && prevCandle) {
      const prevBrokeUp = prevCandle.high > px && prevCandle.close >= px;
      const reclaimedDown = candle.close < px && candle.close < candle.open;
      if (prevBrokeUp && reclaimedDown) {
        const upperWick = (candle.high - Math.max(candle.open, candle.close)) / range;
        candidates.push({
          triggerId: 'fakeoutUp',
          label: 'Ruptura falsa ↑',
          signal: 'fakeoutUp',
          direction: 'SHORT',
          keyLevel: px,
          levelId: level.id,
          levelKind: level.kind,
          wickRatio: Number(upperWick.toFixed(4)),
          sweepExtreme: Math.max(candle.high, prevCandle.high),
          score: 0.72 + upperWick * 0.3,
        });
      }
    }

    // 4. Ruptura falsa ↓ (LONG): vela previa cerró/rompió abajo, actual recupera encima del nivel
    if (level.side === 'LOW' && triggersCfg?.fakeoutDown && prevCandle) {
      const prevBrokeDown = prevCandle.low < px && prevCandle.close <= px;
      const reclaimedUp = candle.close > px && candle.close > candle.open;
      if (prevBrokeDown && reclaimedUp) {
        const lowerWick = (Math.min(candle.open, candle.close) - candle.low) / range;
        candidates.push({
          triggerId: 'fakeoutDown',
          label: 'Ruptura falsa ↓',
          signal: 'fakeoutDown',
          direction: 'LONG',
          keyLevel: px,
          levelId: level.id,
          levelKind: level.kind,
          wickRatio: Number(lowerWick.toFixed(4)),
          sweepExtreme: Math.min(candle.low, prevCandle.low),
          score: 0.72 + lowerWick * 0.3,
        });
      }
    }

    // 5. Rebote soporte (LONG): toque dentro de tolerancia sin romper + vela alcista de absorción
    if (level.side === 'LOW' && triggersCfg?.supportBounce) {
      const touched = candle.low <= px * (1 + tolFactor) && candle.low >= px * (1 - tolFactor);
      const bullishClose = candle.close > candle.open && candle.close > px;
      const lowerWick = (Math.min(candle.open, candle.close) - candle.low) / range;
      if (touched && bullishClose && lowerWick >= 0.3) {
        candidates.push({
          triggerId: 'supportBounce',
          label: 'Rebote soporte',
          signal: 'supportBounce',
          direction: 'LONG',
          keyLevel: px,
          levelId: level.id,
          levelKind: level.kind,
          wickRatio: Number(lowerWick.toFixed(4)),
          sweepExtreme: candle.low,
          score: 0.55 + lowerWick * 0.35,
        });
      }
    }

    // 6. Rechazo resistencia (SHORT): toque dentro de tolerancia sin romper + vela bajista de rechazo
    if (level.side === 'HIGH' && triggersCfg?.resistanceReject) {
      const touched = candle.high >= px * (1 - tolFactor) && candle.high <= px * (1 + tolFactor);
      const bearishClose = candle.close < candle.open && candle.close < px;
      const upperWick = (candle.high - Math.max(candle.open, candle.close)) / range;
      if (touched && bearishClose && upperWick >= 0.3) {
        candidates.push({
          triggerId: 'resistanceReject',
          label: 'Rechazo resistencia',
          signal: 'resistanceReject',
          direction: 'SHORT',
          keyLevel: px,
          levelId: level.id,
          levelKind: level.kind,
          wickRatio: Number(upperWick.toFixed(4)),
          sweepExtreme: candle.high,
          score: 0.55 + upperWick * 0.35,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return { hit: null, rejectedReason: 'NO_TRIGGER' };
  }

  candidates.sort((a, b) => b.score - a.score);

  for (const cand of candidates) {
    const whale = passesWhaleFilter(cand.direction, tapeMetrics, whaleEnabled);
    if (!whale.ok) {
      continue;
    }
    return {
      hit: {
        ...cand,
        phase: 'PHASE2_PULLBACK',
        whaleCheck: whale.reason,
        btcLockApplied: false,
      },
      rejectedReason: null,
    };
  }

  return { hit: null, rejectedReason: 'WHALE_FILTER_BLOCKED' };
}
