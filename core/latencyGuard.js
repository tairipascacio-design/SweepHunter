/**
 * core/latencyGuard.js
 * Guardia Fail-Closed de latencia (RTT ping/pong + delta serverTs) y spread en bps.
 * Cualquier valor faltante, NaN, negativo sospechoso o conexión inestable aborta en seco.
 */

export function checkLatencyGuard({
  serverTs,
  rttMs = null,
  wsConnected = true,
  wsStable = true,
  bestBid,
  bestAsk,
  maxLatencyMs,
  maxSpreadBps,
  nowMs = Date.now(),
}) {
  if (!wsConnected) {
    return {
      ok: false,
      reason: 'WS_DISCONNECTED',
      latencyMs: null,
      rttMs: null,
      spreadBps: null,
    };
  }

  if (!wsStable) {
    return {
      ok: false,
      reason: 'WS_RECONNECT_STABILIZING',
      latencyMs: null,
      rttMs,
      spreadBps: null,
    };
  }

  // Medición combinada: prioridad a RTT real de ping/pong; si serverTs está presente, validar ambos.
  const hasServerTs = typeof serverTs === 'number' && Number.isFinite(serverTs) && serverTs > 0;
  const hasRtt = typeof rttMs === 'number' && Number.isFinite(rttMs) && rttMs >= 0;

  if (!hasServerTs && !hasRtt) {
    return {
      ok: false,
      reason: 'MISSING_LATENCY_SAMPLE',
      latencyMs: null,
      rttMs: null,
      spreadBps: null,
    };
  }

  const clockDeltaMs = hasServerTs ? Math.max(0, nowMs - serverTs) : null;

  // RTT de ping/pong es inmune al drift del reloj local.
  // Si el clock delta existe y excede por mucho (ej. feed congelado), también bloqueamos.
  if (hasRtt && rttMs > maxLatencyMs) {
    return {
      ok: false,
      reason: `RTT_EXCEEDED (${Math.round(rttMs)}ms > ${maxLatencyMs}ms)`,
      latencyMs: Math.round(rttMs),
      rttMs: Math.round(rttMs),
      clockDeltaMs: clockDeltaMs !== null ? Math.round(clockDeltaMs) : null,
      spreadBps: null,
    };
  }

  if (hasServerTs && !hasRtt && clockDeltaMs > maxLatencyMs) {
    return {
      ok: false,
      reason: `LATENCY_EXCEEDED (${Math.round(clockDeltaMs)}ms > ${maxLatencyMs}ms)`,
      latencyMs: Math.round(clockDeltaMs),
      rttMs: null,
      clockDeltaMs: Math.round(clockDeltaMs),
      spreadBps: null,
    };
  }

  // Si tenemos ambos, también fallar si el dato del book está claramente estancado (> 3x maxLatency o > 2000ms)
  const staleLimitMs = Math.max(maxLatencyMs * 3, 2000);
  if (hasServerTs && clockDeltaMs > staleLimitMs) {
    return {
      ok: false,
      reason: `STALE_BOOK (${Math.round(clockDeltaMs)}ms)`,
      latencyMs: Math.round(hasRtt ? rttMs : clockDeltaMs),
      rttMs: hasRtt ? Math.round(rttMs) : null,
      clockDeltaMs: Math.round(clockDeltaMs),
      spreadBps: null,
    };
  }

  // Validar top-of-book
  const bid = Number(bestBid);
  const ask = Number(bestAsk);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) {
    return {
      ok: false,
      reason: 'INVALID_BOOK_QUOTE',
      latencyMs: Math.round(hasRtt ? rttMs : clockDeltaMs),
      rttMs: hasRtt ? Math.round(rttMs) : null,
      spreadBps: null,
    };
  }

  const mid = (bid + ask) / 2;
  const spreadBps = ((ask - bid) / mid) * 10_000;

  if (!Number.isFinite(spreadBps) || spreadBps > maxSpreadBps) {
    return {
      ok: false,
      reason: `SPREAD_EXCEEDED (${spreadBps.toFixed(2)}bps > ${maxSpreadBps}bps)`,
      latencyMs: Math.round(hasRtt ? rttMs : clockDeltaMs),
      rttMs: hasRtt ? Math.round(rttMs) : null,
      spreadBps: Number(spreadBps.toFixed(2)),
    };
  }

  return {
    ok: true,
    reason: 'OK',
    latencyMs: Math.round(hasRtt ? rttMs : clockDeltaMs),
    rttMs: hasRtt ? Math.round(rttMs) : null,
    clockDeltaMs: clockDeltaMs !== null ? Math.round(clockDeltaMs) : null,
    spreadBps: Number(spreadBps.toFixed(2)),
    mid,
    bid,
    ask,
  };
}
