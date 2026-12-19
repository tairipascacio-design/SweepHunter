/**
 * execution/sizing.js
 * Dimensionamiento determinista con:
 *  - Kill-switch diario
 *  - Truncado nativo a szDecimals de Hyperliquid
 *  - Bloqueo por nocional mínimo ($10 USDC) tanto en orden completa como en parciales
 *  - Cálculo explícito de margen requerido en modo ISOLATED (HL_IS_CROSS=false) con HL_LEVERAGE
 */

export function roundSizeToSzDecimals(rawQty, szDecimals) {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  const dec = Math.max(0, Math.min(8, Math.floor(szDecimals)));
  const factor = 10 ** dec;
  const floored = Math.floor(rawQty * factor + 1e-12) / factor;
  return Number(floored.toFixed(dec));
}

/**
 * Valida que ningún parcial de entrada/TP no-reduceOnly baje de $10 USDC nocionales.
 * Si un split deja piernas menores a $10 USDC, consolida automáticamente a una sola orden completa.
 */
export function buildSafePartialLegs({
  qty,
  entryPrice,
  szDecimals,
  minOrderNotionalUsd = 10,
  desiredSplits = [1],
  reduceOnly = false,
}) {
  const totalNotional = qty * entryPrice;
  if (!reduceOnly && totalNotional < minOrderNotionalUsd) {
    return {
      ok: false,
      reason: `BELOW_MIN_NOTIONAL ($${totalNotional.toFixed(2)} < $${minOrderNotionalUsd})`,
      legs: [],
    };
  }

  const normalized = desiredSplits
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x) && x > 0);
  const sumWeights = normalized.reduce((a, b) => a + b, 0) || 1;

  if (normalized.length <= 1) {
    return {
      ok: true,
      consolidated: false,
      legs: [{ qty, notionalUsd: Number(totalNotional.toFixed(2)) }],
    };
  }

  const candidateLegs = [];
  let allocated = 0;
  for (let i = 0; i < normalized.length; i++) {
    const isLast = i === normalized.length - 1;
    const rawLegQty = isLast
      ? qty - allocated
      : roundSizeToSzDecimals((qty * normalized[i]) / sumWeights, szDecimals);
    const legQty = roundSizeToSzDecimals(rawLegQty, szDecimals);
    const legNotional = legQty * entryPrice;

    // Nunca permitir parciales menores a $10 USDC en órdenes que no sean reduceOnly
    if (legQty <= 0 || (!reduceOnly && legNotional < minOrderNotionalUsd)) {
      return {
        ok: true,
        consolidated: true,
        reason: `PARTIAL_BELOW_MIN_NOTIONAL_CONSOLIDATED ($${legNotional.toFixed(2)} < $${minOrderNotionalUsd})`,
        legs: [{ qty, notionalUsd: Number(totalNotional.toFixed(2)) }],
      };
    }

    allocated += legQty;
    candidateLegs.push({ qty: legQty, notionalUsd: Number(legNotional.toFixed(2)) });
  }

  return { ok: true, consolidated: false, legs: candidateLegs };
}

export function computeOrderSize({
  entryPrice,
  stopPrice,
  weight,
  dailyPnl,
  riskCfg,
  szDecimals = 4,
  leverage = 5,
  isCross = false,
  reduceOnly = false,
  partialSplits = [1],
}) {
  if (!Number.isFinite(dailyPnl)) {
    return { ok: false, reason: 'INVALID_DAILY_PNL' };
  }

  if (!reduceOnly && dailyPnl <= -riskCfg.maxDailyLossUsd) {
    return {
      ok: false,
      reason: `DAILY_LOSS_LIMIT (${dailyPnl.toFixed(2)} <= -${riskCfg.maxDailyLossUsd})`,
    };
  }

  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(stopPrice) || stopPrice <= 0) {
    return { ok: false, reason: 'INVALID_PRICE' };
  }

  const stopDist = Math.abs(entryPrice - stopPrice);
  if (stopDist <= 0) {
    return { ok: false, reason: 'INVALID_STOP' };
  }

  const safeWeight = Number.isFinite(weight)
    ? Math.max(riskCfg.minWeight, Math.min(riskCfg.maxWeight, weight))
    : riskCfg.minWeight;

  const adjustedRiskUsd = riskCfg.baseRiskUsd * safeWeight;
  const rawQty = adjustedRiskUsd / stopDist;
  const qty = roundSizeToSzDecimals(rawQty, szDecimals);

  if (qty <= 0) {
    return { ok: false, reason: `QTY_ROUNDED_TO_ZERO (szDecimals=${szDecimals})` };
  }

  const notionalUsd = qty * entryPrice;
  const safeLev = Math.max(1, Number(leverage) || 1);
  const requiredMarginUsd = notionalUsd / safeLev;

  // Bloquear cualquier orden menor a $10 USDC nocionales (salvo reduceOnly)
  if (!reduceOnly && notionalUsd < riskCfg.minOrderNotionalUsd) {
    return {
      ok: false,
      reason: `BELOW_MIN_NOTIONAL ($${notionalUsd.toFixed(2)} < $${riskCfg.minOrderNotionalUsd})`,
      notionalUsd: Number(notionalUsd.toFixed(2)),
      requiredMarginUsd: Number(requiredMarginUsd.toFixed(2)),
    };
  }

  const partials = buildSafePartialLegs({
    qty,
    entryPrice,
    szDecimals,
    minOrderNotionalUsd: riskCfg.minOrderNotionalUsd,
    desiredSplits: partialSplits,
    reduceOnly,
  });

  if (!partials.ok) {
    return { ok: false, reason: partials.reason };
  }

  return {
    ok: true,
    qty,
    rawQty,
    szDecimals,
    leverage: safeLev,
    marginMode: isCross ? 'CROSS' : 'ISOLATED',
    notionalUsd: Number(notionalUsd.toFixed(2)),
    requiredMarginUsd: Number(requiredMarginUsd.toFixed(2)),
    adjustedRiskUsd: Number(adjustedRiskUsd.toFixed(2)),
    weight: safeWeight,
    stopDist: Number(stopDist.toFixed(6)),
    legs: partials.legs,
    partialsConsolidated: Boolean(partials.consolidated),
  };
}
