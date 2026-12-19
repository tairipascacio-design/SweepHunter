/**
 * core/sweepDetector.js
 * Detector determinista de barridas de liquidez:
 *  - sweepDown (LONG):  ruptura por debajo del nivel clave, cierre de vuelta por encima, mecha inferior >= minWickRatio.
 *  - sweepUp   (SHORT): ruptura por encima del nivel clave, cierre de vuelta por debajo, mecha superior >= minWickRatio.
 */

export function detectLiquiditySweep(candle, keyLevel, direction, { minWickRatio = 0.45 } = {}) {
  if (!candle || !Number.isFinite(keyLevel) || keyLevel <= 0) return null;

  const { open, high, low, close } = candle;
  if (
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    return null;
  }

  const range = high - low;
  if (range <= 0) return null;

  if (direction === 'LONG') {
    const brokeLevel = low < keyLevel;
    const closedBackInside = close > keyLevel;
    const lowerWick = Math.min(open, close) - low;
    const wickRatio = lowerWick / range;

    if (brokeLevel && closedBackInside && wickRatio >= minWickRatio) {
      return {
        signal: 'sweepDown',
        direction: 'LONG',
        keyLevel,
        wickRatio: Number(wickRatio.toFixed(4)),
        sweepDepth: Number((keyLevel - low).toFixed(6)),
        sweepExtreme: low,
      };
    }
    return null;
  }

  if (direction === 'SHORT') {
    const brokeLevel = high > keyLevel;
    const closedBackInside = close < keyLevel;
    const upperWick = high - Math.max(open, close);
    const wickRatio = upperWick / range;

    if (brokeLevel && closedBackInside && wickRatio >= minWickRatio) {
      return {
        signal: 'sweepUp',
        direction: 'SHORT',
        keyLevel,
        wickRatio: Number(wickRatio.toFixed(4)),
        sweepDepth: Number((high - keyLevel).toFixed(6)),
        sweepExtreme: high,
      };
    }
    return null;
  }

  return null;
}

/**
 * Escanea todos los niveles activos y devuelve la mejor barrida válida (mayor wickRatio).
 */
export function scanActiveLevelsForSweep(candle, activeLevels, sweepCfg = { minWickRatio: 0.45 }) {
  if (!Array.isArray(activeLevels) || activeLevels.length === 0) return null;

  let best = null;
  for (const level of activeLevels) {
    const direction = level.side === 'LOW' ? 'LONG' : 'SHORT';
    const hit = detectLiquiditySweep(candle, level.price, direction, sweepCfg);
    if (!hit) continue;

    if (!best || hit.wickRatio > best.wickRatio) {
      best = {
        ...hit,
        levelId: level.id,
        levelKind: level.kind,
      };
    }
  }
  return best;
}
