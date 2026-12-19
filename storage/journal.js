/**
 * storage/journal.js
 * Persistencia determinista en disco (`storage/trades.jsonl`).
 * Cada línea es un trade cerrado con su PnL neto real; al reiniciar reconstruye
 * el StrategyScorer y el PnL diario al instante.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const JOURNAL_PATH = path.resolve(__dirname, 'trades.jsonl');

export function getJournalPath() {
  return JOURNAL_PATH;
}

export function appendTrade(trade) {
  if (!trade || typeof trade !== 'object') {
    throw new Error('Trade record inválido para journal.');
  }
  const line = JSON.stringify(trade) + '\n';
  fs.appendFileSync(JOURNAL_PATH, line, 'utf8');
  return trade;
}

export function loadTrades() {
  if (!fs.existsSync(JOURNAL_PATH)) return [];
  const raw = fs.readFileSync(JOURNAL_PATH, 'utf8');
  if (!raw.trim()) return [];
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch {
      // Omitir líneas corruptas sin tumbar el arranque
    }
  }
  return out;
}

export function computeDailyPnl(trades, dateStr = new Date().toISOString().slice(0, 10)) {
  let sum = 0;
  for (const t of trades) {
    if (t.date === dateStr && Number.isFinite(Number(t.pnlNeto))) {
      sum += Number(t.pnlNeto);
    }
  }
  return Number(sum.toFixed(4));
}
