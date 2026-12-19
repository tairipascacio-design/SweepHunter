import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { createTradingEngine } from './index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

const ALLOWED_INTERVALS = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '4h']);
const SYMBOL_REGEX = /^[A-Z0-9]{1,12}$/;

async function main() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  const engine = createTradingEngine();

  // Arranque no bloqueante del motor conectado a Hyperliquid L1 MAINNET
  engine.start().catch((err) => {
    console.error('[ENGINE BOOT ERROR]', err instanceof Error ? err.message : err);
  });

  // ── API Endpoints (sin exponer llaves privadas ni secretos) ──

  app.get('/api/state', (req, res) => {
    const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    const symbol = SYMBOL_REGEX.test(rawSym) ? rawSym : undefined;
    res.json(engine.getState(symbol));
  });

  app.get('/api/trades', (_req, res) => {
    res.json({ trades: engine.getTrades() });
  });

  app.get('/api/agent-status', async (_req, res) => {
    try {
      const status = await engine.refreshAgentStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando estado de API wallet',
      });
    }
  });

  app.post('/api/engine/reconcile', async (_req, res) => {
    try {
      const result = await engine.reconcile();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error ejecutando reconciliación',
      });
    }
  });

  app.post('/api/engine/pause', (req, res) => {
    const paused = Boolean(req.body?.paused);
    engine.setPaused(paused);
    res.json({ ok: true, paused });
  });

  app.post('/api/engine/symbol', async (req, res) => {
    const rawSym = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
    const rawInterval = typeof req.body?.interval === 'string' ? req.body.interval.trim() : '';

    if (rawSym && !SYMBOL_REGEX.test(rawSym)) {
      res.status(400).json({ error: 'Símbolo inválido' });
      return;
    }
    if (rawInterval && !ALLOWED_INTERVALS.has(rawInterval)) {
      res.status(400).json({ error: 'Intervalo no soportado' });
      return;
    }

    try {
      const state = await engine.setSymbolAndInterval(rawSym || undefined, rawInterval || undefined);
      res.json(state);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error cambiando suscripción',
      });
    }
  });

  app.post('/api/engine/triggers', (req, res) => {
    const allowedKeys = new Set([
      'sweepLow',
      'sweepHigh',
      'fakeoutUp',
      'fakeoutDown',
      'supportBounce',
      'resistanceReject',
      'whaleFilterEnabled',
    ]);
    const patch: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(req.body || {})) {
      if (allowedKeys.has(k) && typeof v === 'boolean') {
        patch[k] = v;
      }
    }
    res.json({ ok: true, triggers: engine.updateTriggers(patch) });
  });

  app.post('/api/engine/phases', (req, res) => {
    const patch: Record<string, boolean> = {};
    if (typeof req.body?.phase1Enabled === 'boolean') patch.phase1Enabled = req.body.phase1Enabled;
    if (typeof req.body?.phase2Enabled === 'boolean') patch.phase2Enabled = req.body.phase2Enabled;
    res.json({ ok: true, phases: engine.updatePhases(patch) });
  });

  app.post('/api/engine/scan', async (_req, res) => {
    try {
      const snapshot = await engine.runScanner();
      res.json({ ok: true, scanner: snapshot });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error escaneando perpetuos Mainnet',
      });
    }
  });

  // ── Vite Dev Middleware / Static Prod Build ──
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[HL Sweep] Server running on http://0.0.0.0:${PORT} (MAINNET only)`);
  });

  const shutdown = () => {
    engine.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[SERVER FATAL]', err);
  process.exit(1);
});
