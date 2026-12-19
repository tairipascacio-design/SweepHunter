/**
 * core/regime.js
 * Clasificador determinista de régimen de mercado:
 *  - CAOS:    ATR% >= atrChaosPct
 *  - IMPULSO: ADX  >= adxTrendThreshold
 *  - RANGO:   cualquier otro caso válido
 * Incluye cálculo real de ATR% y ADX (Wilder) desde velas cerradas de Hyperliquid.
 */

export function classifyRegime({ adx, atrPct }, cfg) {
  if (!Number.isFinite(adx) || !Number.isFinite(atrPct)) {
    return 'CAOS'; // Fail-closed: ante indicadores inválidos, clasificar como CAOS
  }
  if (atrPct >= cfg.atrChaosPct) return 'CAOS';
  if (adx >= cfg.adxTrendThreshold) return 'IMPULSO';
  return 'RANGO';
}

/**
 * Calcula ATR% y ADX real con suavizado Wilder sobre un arreglo de velas OHLC ordenadas ascendentemente.
 * Cada vela debe tener { high, low, close }.
 */
export function computeRegimeIndicators(candles, { adxPeriod = 14, atrPeriod = 14 } = {}) {
  const minBars = Math.max(adxPeriod * 2 + 1, atrPeriod + 2);
  if (!Array.isArray(candles) || candles.length < minBars) {
    return {
      ok: false,
      reason: `INSUFFICIENT_CANDLES (${candles?.length || 0} < ${minBars})`,
      adx: NaN,
      atr: NaN,
      atrPct: NaN,
      plusDi: NaN,
      minusDi: NaN,
    };
  }

  const trs = [];
  const plusDMs = [];
  const minusDMs = [];

  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;

    const plusDM = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDM = downMove > upMove && downMove > 0 ? downMove : 0;

    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );

    trs.push(tr);
    plusDMs.push(plusDM);
    minusDMs.push(minusDM);
  }

  // Wilder smoothing para ATR
  let atr = 0;
  for (let i = 0; i < atrPeriod; i++) atr += trs[i];
  atr /= atrPeriod;
  for (let i = atrPeriod; i < trs.length; i++) {
    atr = (atr * (atrPeriod - 1) + trs[i]) / atrPeriod;
  }

  // Wilder smoothing para ADX
  let trSmooth = 0;
  let plusSmooth = 0;
  let minusSmooth = 0;
  for (let i = 0; i < adxPeriod; i++) {
    trSmooth += trs[i];
    plusSmooth += plusDMs[i];
    minusSmooth += minusDMs[i];
  }

  const dxs = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  for (let i = adxPeriod; i < trs.length; i++) {
    trSmooth = trSmooth - trSmooth / adxPeriod + trs[i];
    plusSmooth = plusSmooth - plusSmooth / adxPeriod + plusDMs[i];
    minusSmooth = minusSmooth - minusSmooth / adxPeriod + minusDMs[i];

    const plusDi = trSmooth > 0 ? (100 * plusSmooth) / trSmooth : 0;
    const minusDi = trSmooth > 0 ? (100 * minusSmooth) / trSmooth : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0;

    lastPlusDi = plusDi;
    lastMinusDi = minusDi;
    dxs.push(dx);
  }

  if (dxs.length < adxPeriod) {
    return {
      ok: false,
      reason: 'INSUFFICIENT_DX_SERIES',
      adx: NaN,
      atr: NaN,
      atrPct: NaN,
      plusDi: NaN,
      minusDi: NaN,
    };
  }

  let adx = 0;
  for (let i = 0; i < adxPeriod; i++) adx += dxs[i];
  adx /= adxPeriod;
  for (let i = adxPeriod; i < dxs.length; i++) {
    adx = (adx * (adxPeriod - 1) + dxs[i]) / adxPeriod;
  }

  const lastClose = candles[candles.length - 1].close;
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : NaN;

  return {
    ok: Number.isFinite(adx) && Number.isFinite(atrPct),
    adx: Number(adx.toFixed(2)),
    atr: Number(atr.toFixed(6)),
    atrPct: Number(atrPct.toFixed(4)),
    plusDi: Number(lastPlusDi.toFixed(2)),
    minusDi: Number(lastMinusDi.toFixed(2)),
  };
}
