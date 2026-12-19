/**
 * execution/reconciler.js
 * Reconciliación obligatoria al arrancar y tras cada reconexión del WS.
 * Consulta `clearinghouseState` y `openOrders` en Hyperliquid Mainnet usando la
 * DIRECCIÓN MAESTRA (HL_ACCOUNT_ADDRESS), nunca la dirección del API wallet.
 */

import { getMasterAddressFromEnv } from './agent.js';

export async function reconcileExchangeState({ broker, riskGuard, logger = () => {} }) {
  const master = getMasterAddressFromEnv();
  const timestamp = Date.now();

  if (!master.configured || !master.valid) {
    const paper = broker.getPaperState();
    return {
      ok: true,
      syncedFromExchange: false,
      reason: 'HL_ACCOUNT_ADDRESS no configurada; estado local PAPER sincronizado.',
      accountValueUsd: null,
      totalMarginUsedUsd: null,
      withdrawableUsd: null,
      positions: paper.positions,
      openOrders: paper.orders,
      orphanedPositions: [],
      reconciledAt: timestamp,
    };
  }

  try {
    const [chState, openOrdersRaw] = await Promise.all([
      broker.postInfo({ type: 'clearinghouseState', user: master.address }),
      broker.postInfo({ type: 'frontendOpenOrders', user: master.address }),
    ]);

    const assetPositions = Array.isArray(chState?.assetPositions) ? chState.assetPositions : [];
    const exchangePositions = assetPositions
      .map((ap) => ap?.position)
      .filter((p) => p && Math.abs(Number(p.szi)) > 0)
      .map((p) => ({
        coin: String(p.coin).toUpperCase(),
        szi: Number(p.szi),
        direction: Number(p.szi) > 0 ? 'LONG' : 'SHORT',
        qty: Math.abs(Number(p.szi)),
        entryPx: Number(p.entryPx),
        positionValue: Number(p.positionValue || 0),
        unrealizedPnl: Number(p.unrealizedPnl || 0),
        liquidationPx: p.liquidationPx ? Number(p.liquidationPx) : null,
        leverage: p.leverage?.value ? Number(p.leverage.value) : null,
        marginType: p.leverage?.type || null,
        source: 'EXCHANGE',
      }));

    const openOrders = (Array.isArray(openOrdersRaw) ? openOrdersRaw : []).map((o) => ({
      oid: o.oid,
      cloid: o.cloid || null,
      coin: String(o.coin || '').toUpperCase(),
      side: o.side,
      limitPx: Number(o.limitPx),
      triggerPx: o.triggerPx ? Number(o.triggerPx) : null,
      sz: Number(o.sz),
      reduceOnly: Boolean(o.reduceOnly),
      orderType: o.orderType || 'Limit',
      isTrigger: Boolean(o.isTrigger),
      isPositionTpsl: Boolean(o.isPositionTpsl),
      timestamp: Number(o.timestamp || timestamp),
    }));

    // Detectar posiciones huérfanas sin SL ni TP reduceOnly
    const orphanedPositions = [];
    for (const pos of exchangePositions) {
      const coinOrders = openOrders.filter((o) => o.coin === pos.coin && o.reduceOnly);
      const hasStopOrTp = coinOrders.some(
        (o) =>
          o.isTrigger ||
          o.isPositionTpsl ||
          String(o.orderType).toLowerCase().includes('stop') ||
          String(o.orderType).toLowerCase().includes('take')
      );
      if (!hasStopOrTp) {
        orphanedPositions.push(pos);
      }
    }

    if (broker.mode === 'LIVE' || exchangePositions.length > 0) {
      riskGuard.syncPositionsFromExchange(exchangePositions);
    }

    const marginSummary = chState?.marginSummary || {};
    const result = {
      ok: orphanedPositions.length === 0,
      syncedFromExchange: true,
      reason:
        orphanedPositions.length > 0
          ? `ALERTA: ${orphanedPositions.length} posición(es) sin SL/TP reduceOnly detectada(s).`
          : 'Reconciliación Mainnet OK',
      accountValueUsd: Number(marginSummary.accountValue ?? 0),
      totalMarginUsedUsd: Number(marginSummary.totalMarginUsed ?? 0),
      withdrawableUsd: Number(chState?.withdrawable ?? 0),
      positions:
        broker.mode === 'PAPER' && exchangePositions.length === 0
          ? broker.getPaperState().positions
          : exchangePositions,
      openOrders:
        broker.mode === 'PAPER' && openOrders.length === 0
          ? broker.getPaperState().orders
          : openOrders,
      orphanedPositions,
      reconciledAt: timestamp,
    };

    logger({
      type: 'RECONCILE',
      ok: result.ok,
      message: result.reason,
      positionsCount: exchangePositions.length,
      ordersCount: openOrders.length,
    });

    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger({ type: 'RECONCILE_ERROR', ok: false, message: msg });
    return {
      ok: false,
      syncedFromExchange: false,
      reason: `Error reconciliando con Hyperliquid Mainnet: ${msg}`,
      accountValueUsd: null,
      totalMarginUsedUsd: null,
      withdrawableUsd: null,
      positions: broker.getPaperState().positions,
      openOrders: broker.getPaperState().orders,
      orphanedPositions: [],
      reconciledAt: timestamp,
    };
  }
}
