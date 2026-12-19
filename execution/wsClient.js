/**
 * execution/wsClient.js
 * Cliente WebSocket oficial de Hyperliquid L1 MAINNET (wss://api.hyperliquid.xyz/ws).
 *  - Heartbeat automático cada 30s ({"method":"ping"}) y medición real de RTT al recibir pong.
 *  - Reconexión automática con backoff exponencial.
 *  - Pausa entradas tras reconexión hasta confirmar `stablePongsRequired` pongs estables <= maxLatencyMs.
 */

import WebSocket from 'ws';
import params, { assertMainnetUrl } from '../config/params.js';
import { getMasterAddressFromEnv } from './agent.js';

export class HyperliquidWsClient {
  constructor({
    symbols = params.market.symbols,
    interval = params.market.interval,
    onBook = () => {},
    onCandle = () => {},
    onTrade = () => {},
    onUserEvent = () => {},
    onReconnectStable = () => {},
    onStatusChange = () => {},
  } = {}) {
    this.url = assertMainnetUrl(params.endpoints.wsUrl);
    this.symbols = [...symbols];
    this.interval = interval;
    this.onBook = onBook;
    this.onCandle = onCandle;
    this.onTrade = onTrade;
    this.onUserEvent = onUserEvent;
    this.onReconnectStable = onReconnectStable;
    this.onStatusChange = onStatusChange;
    this._subscribedKeys = new Set();

    this.ws = null;
    this.connected = false;
    this.stable = false;
    this.rttMs = null;
    this.lastPongAt = null;
    this.lastPingSentAt = null;
    this.consecutiveGoodPongs = 0;
    this.reconnectAttempts = 0;
    this.shouldRun = false;

    this._pingTimer = null;
    this._reconnectTimer = null;
    this._masterAddress = getMasterAddressFromEnv().address;
  }

  start() {
    if (this.shouldRun) return;
    this.shouldRun = true;
    this.#connect();
  }

  stop() {
    this.shouldRun = false;
    clearInterval(this._pingTimer);
    clearTimeout(this._reconnectTimer);
    this._pingTimer = null;
    this._reconnectTimer = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // noop
      }
      this.ws = null;
    }
    this.connected = false;
    this.stable = false;
    this.#emitStatus('STOPPED');
  }

  setSubscription({ symbols, interval }) {
    const nextSymbols = symbols ? symbols.map((s) => s.toUpperCase()) : this.symbols;
    const nextInterval = interval || this.interval;
    const changed =
      nextInterval !== this.interval ||
      nextSymbols.join(',') !== this.symbols.join(',');

    this.symbols = nextSymbols;
    this.interval = nextInterval;

    if (changed && this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.#subscribeAll();
    }
  }

  getStatus() {
    return {
      url: this.url,
      connected: this.connected,
      stable: this.stable,
      rttMs: this.rttMs,
      lastPongAt: this.lastPongAt,
      consecutiveGoodPongs: this.consecutiveGoodPongs,
      stablePongsRequired: params.guards.stablePongsRequired,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  #emitStatus(event) {
    this.onStatusChange({ event, ...this.getStatus() });
  }

  #connect() {
    if (!this.shouldRun) return;
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      this.#scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      const wasReconnect = this.reconnectAttempts > 0;
      this.connected = true;
      this.stable = false;
      this.consecutiveGoodPongs = 0;
      this.reconnectAttempts = 0;
      this.#subscribeAll();
      this.#sendPing();
      clearInterval(this._pingTimer);
      this._pingTimer = setInterval(() => this.#sendPing(), params.guards.pingIntervalMs);
      this.#emitStatus(wasReconnect ? 'RECONNECTED' : 'CONNECTED');
    });

    this.ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.channel === 'pong') {
        const now = Date.now();
        if (this.lastPingSentAt) {
          this.rttMs = Math.max(0, now - this.lastPingSentAt);
          this.lastPingSentAt = null;
        }
        this.lastPongAt = now;

        if (this.rttMs !== null && this.rttMs <= params.guards.maxLatencyMs) {
          this.consecutiveGoodPongs += 1;
          if (!this.stable && this.consecutiveGoodPongs >= params.guards.stablePongsRequired) {
            this.stable = true;
            this.#emitStatus('STABLE');
            this.onReconnectStable();
          }
        } else {
          this.consecutiveGoodPongs = 0;
          this.stable = false;
        }
        this.#emitStatus('PONG');
        return;
      }

      if (msg.channel === 'l2Book' && msg.data) {
        const coin = String(msg.data.coin || '').toUpperCase();
        const levels = msg.data.levels;
        if (Array.isArray(levels) && levels.length === 2) {
          const bestBid = levels[0]?.[0]?.px ? Number(levels[0][0].px) : NaN;
          const bestAsk = levels[1]?.[0]?.px ? Number(levels[1][0].px) : NaN;
          const serverTs = Number(msg.data.time || Date.now());
          this.onBook({
            symbol: coin,
            bestBid,
            bestAsk,
            bidSz: Number(levels[0]?.[0]?.sz || 0),
            askSz: Number(levels[1]?.[0]?.sz || 0),
            serverTs,
            receivedAt: Date.now(),
          });
        }
        return;
      }

      if (msg.channel === 'candle' && msg.data) {
        const c = msg.data;
        this.onCandle({
          openTime: Number(c.t),
          closeTime: Number(c.T),
          symbol: String(c.s || '').toUpperCase(),
          interval: c.i || this.interval,
          open: Number(c.o),
          high: Number(c.h),
          low: Number(c.l),
          close: Number(c.c),
          volume: Number(c.v),
          trades: Number(c.n || 0),
          receivedAt: Date.now(),
        });
        return;
      }

      if (msg.channel === 'trades' && Array.isArray(msg.data)) {
        for (const t of msg.data) {
          if (!t) continue;
          this.onTrade({
            symbol: String(t.coin || '').toUpperCase(),
            side: t.side === 'B' ? 'BUY' : 'SELL',
            px: Number(t.px),
            sz: Number(t.sz),
            ts: Number(t.time || Date.now()),
            tid: t.tid,
          });
        }
        return;
      }

      if (msg.channel === 'clearinghouseState' || msg.channel === 'openOrders') {
        this.onUserEvent(msg);
      }
    });

    this.ws.on('close', () => {
      this.connected = false;
      this.stable = false;
      this.consecutiveGoodPongs = 0;
      this._subscribedKeys.clear();
      clearInterval(this._pingTimer);
      this._pingTimer = null;
      this.#emitStatus('DISCONNECTED');
      this.#scheduleReconnect();
    });

    this.ws.on('error', () => {
      // el evento close disparará el backoff de reconexión
    });
  }

  #sendPing() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastPingSentAt = Date.now();
    try {
      this.ws.send(JSON.stringify({ method: 'ping' }));
    } catch {
      // noop
    }
  }

  #subscribeOnce(key, subscription) {
    if (this._subscribedKeys.has(key)) return;
    this._subscribedKeys.add(key);
    this.#send({ method: 'subscribe', subscription });
  }

  #subscribeAll() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (const sym of this.symbols) {
      this.#subscribeOnce(`l2Book:${sym}`, { type: 'l2Book', coin: sym });
      this.#subscribeOnce(`trades:${sym}`, { type: 'trades', coin: sym });
      this.#subscribeOnce(`candle:${sym}:${this.interval}`, {
        type: 'candle',
        coin: sym,
        interval: this.interval,
      });
    }
    if (this._masterAddress) {
      this.#subscribeOnce(`ch:${this._masterAddress}`, {
        type: 'clearinghouseState',
        user: this._masterAddress,
      });
      this.#subscribeOnce(`oo:${this._masterAddress}`, {
        type: 'openOrders',
        user: this._masterAddress,
      });
    }
  }

  #send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  #scheduleReconnect() {
    if (!this.shouldRun) return;
    clearTimeout(this._reconnectTimer);
    this.reconnectAttempts += 1;
    const delay = Math.min(
      params.guards.reconnectMaxMs,
      params.guards.reconnectBaseMs * 2 ** Math.min(this.reconnectAttempts - 1, 5)
    );
    this.#emitStatus('RECONNECTING');
    this._reconnectTimer = setTimeout(() => this.#connect(), delay);
  }
}
