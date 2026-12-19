export type AlertCategory = 'execution' | 'trade' | 'risk' | 'connection' | 'reconcile';
export type AlertSeverity = 'success' | 'info' | 'warning' | 'critical';
export type AlertTone = 'scarface' | 'ejecutivo' | 'cuantitativo';
export type AlertChime = 'brass' | 'deco' | 'vault';

export interface NotificationPrefs {
  enabled: boolean;
  tone: AlertTone;
  soundEnabled: boolean;
  chime: AlertChime;
  browserEnabled: boolean;
  toastEnabled: boolean;
  autoDismissSec: number; // 0 = persistente
  cooldownSec: number; // 0 | 15 | 60
  categories: Record<AlertCategory, boolean>;
}

export interface AppNotification {
  id: string;
  ts: number;
  category: AlertCategory;
  severity: AlertSeverity;
  symbol: string;
  eventType: string;
  title: string;
  body: string;
  read: boolean;
}

const PREFS_KEY = 'hl_sweep_alert_prefs_v1';
const HISTORY_KEY = 'hl_sweep_alert_history_v1';
const MAX_HISTORY = 80;

export const DEFAULT_PREFS: NotificationPrefs = {
  enabled: true,
  tone: 'scarface',
  soundEnabled: true,
  chime: 'brass',
  browserEnabled: false,
  toastEnabled: true,
  autoDismissSec: 6,
  cooldownSec: 15,
  categories: {
    execution: true,
    trade: true,
    risk: true,
    connection: true,
    reconcile: true,
  },
};

export function loadNotificationPrefs(): NotificationPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      categories: {
        ...DEFAULT_PREFS.categories,
        ...(parsed.categories || {}),
      },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function loadNotificationHistory(): AppNotification[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

export function saveNotificationHistory(items: AppNotification[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
  } catch {
    // ignore storage errors
  }
}

export function categorizeEventType(type: string): {
  category: AlertCategory;
  severity: AlertSeverity;
} {
  if (type === 'LIVE_EXECUTED' || type === 'PAPER_EXECUTED') {
    return { category: 'execution', severity: 'success' };
  }
  if (type === 'TRADE_CLOSED') {
    return { category: 'trade', severity: 'success' };
  }
  if (type === 'ORDER_ERROR' || type === 'KILL_SWITCH' || type === 'LEVERAGE_WARN') {
    return { category: 'risk', severity: 'critical' };
  }
  if (type === 'WS_DISCONNECTED') {
    return { category: 'connection', severity: 'warning' };
  }
  if (type === 'WS_RECONNECTED' || type === 'WS_STABLE') {
    return { category: 'connection', severity: 'info' };
  }
  if (type === 'RECONCILE' || type === 'RECONCILE_ERROR' || type === 'ORPHAN_POSITION') {
    return { category: 'reconcile', severity: type === 'RECONCILE' ? 'info' : 'warning' };
  }
  if (type === 'PAUSED' || type === 'RESUMED') {
    return { category: 'risk', severity: 'warning' };
  }
  if (type === 'BOOT') {
    return { category: 'connection', severity: 'info' };
  }
  return { category: 'reconcile', severity: 'info' };
}

export function formatAlertCopy(
  eventType: string,
  symbol: string,
  rawMessage: string,
  tone: AlertTone
): { title: string; body: string } {
  if (tone === 'cuantitativo') {
    return {
      title: `${eventType} · ${symbol}`,
      body: rawMessage,
    };
  }

  if (tone === 'ejecutivo') {
    switch (eventType) {
      case 'LIVE_EXECUTED':
        return { title: `Orden real ejecutada (${symbol})`, body: rawMessage };
      case 'PAPER_EXECUTED':
        return { title: `Orden PAPER registrada (${symbol})`, body: rawMessage };
      case 'TRADE_CLOSED':
        return { title: `Operación cerrada (${symbol})`, body: rawMessage };
      case 'ORDER_ERROR':
        return { title: `Rechazo o error en orden (${symbol})`, body: rawMessage };
      case 'KILL_SWITCH':
        return { title: 'Límite diario alcanzado', body: rawMessage };
      case 'WS_DISCONNECTED':
        return { title: 'WebSocket desconectado', body: 'Nuevas entradas pausadas hasta estabilizar latencia.' };
      case 'WS_RECONNECTED':
        return { title: 'WebSocket reconectado', body: 'Validando pongs estables antes de reanudar.' };
      case 'WS_STABLE':
        return { title: 'Conexión estable', body: rawMessage };
      case 'ORPHAN_POSITION':
        return { title: `Posición sin protección (${symbol})`, body: rawMessage };
      case 'TEST_ALERT':
        return { title: 'Notificación de prueba', body: 'Canal de alertas configurado y operativo.' };
      default:
        return { title: `${symbol} · ${eventType}`, body: rawMessage };
    }
  }

  // Tone: scarface (personalizado al estilo solicitado por el usuario)
  switch (eventType) {
    case 'LIVE_EXECUTED':
      return { title: `Dentro en Mainnet, chico (${symbol})`, body: `${rawMessage} — Con SL y TP puestos, sin regalar un dólar.` };
    case 'PAPER_EXECUTED':
      return { title: `Tiro en PAPER (${symbol})`, body: `${rawMessage} — Mismo calibre, puro ensayo en Mainnet.` };
    case 'TRADE_CLOSED':
      return { title: `Caja cerrada en ${symbol}`, body: `${rawMessage} — El scorer ya tomó nota, chico.` };
    case 'ORDER_ERROR':
      return { title: `Frenazo en seco (${symbol})`, body: `${rawMessage} — Fail-closed hizo su trabajo.` };
    case 'KILL_SWITCH':
      return { title: '¡Alto ahí! Tope diario tocado', body: `${rawMessage} — Hoy se guarda la mercancía y se respira.` };
    case 'WS_DISCONNECTED':
      return { title: 'Se cayó la línea con Mainnet', body: 'Todo congelado. No se dispara a ciegas ni loco.' };
    case 'WS_RECONNECTED':
      return { title: 'Volvió la señal de Mainnet', body: 'Esperando latencia fina antes de abrir la puerta.' };
    case 'WS_STABLE':
      return { title: 'Línea limpia y firme', body: `${rawMessage} — Ya estamos de vuelta en el negocio.` };
    case 'ORPHAN_POSITION':
      return { title: `Ojo: posición suelta en ${symbol}`, body: `${rawMessage} — Reconcilia y protégela ya.` };
    case 'PAUSED':
      return { title: 'Freno puesto a mano', body: 'Las entradas quedan en espera hasta que digas.' };
    case 'RESUMED':
      return { title: 'De vuelta al ruedo', body: 'Guardias armadas y vigilando cada barrida.' };
    case 'TEST_ALERT':
      return { title: 'Oye chico, el sistema suena limpio', body: 'Edición Obsidian & Brass lista para avisarte en caliente sobre Hyperliquid Mainnet.' };
    default:
      return { title: `${symbol} · ${eventType}`, body: rawMessage };
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Sintetiza 3 timbres exclusivos mediante Web Audio API (sin archivos MP3 externos).
 */
export function playAlertChime(chime: AlertChime, severity: AlertSeverity = 'info'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const isCritical = severity === 'critical';

  const makeTone = (freq: number, start: number, duration: number, gainPeak: number, type: OscillatorType) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + start);
    gain.gain.setValueAtTime(0.0001, now + start);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + start);
    osc.stop(now + start + duration + 0.03);
  };

  if (chime === 'brass') {
    const base = isCritical ? 293.66 : 440; // D4 / A4
    makeTone(base, 0, 0.28, 0.09, 'triangle');
    makeTone(base * 1.5, 0.11, 0.36, 0.07, 'sine');
    if (isCritical) makeTone(base * 1.25, 0.24, 0.42, 0.08, 'triangle');
  } else if (chime === 'deco') {
    const base = isCritical ? 392 : 659.25; // G4 / E5
    makeTone(base, 0, 0.14, 0.08, 'sine');
    makeTone(base * 1.25, 0.09, 0.22, 0.07, 'sine');
  } else {
    // vault bell
    const base = isCritical ? 246.94 : 523.25; // B3 / C5
    makeTone(base, 0, 0.55, 0.08, 'sine');
    makeTone(base * 2.0, 0, 0.3, 0.035, 'triangle');
    makeTone(base * 1.498, 0.18, 0.45, 0.05, 'sine');
  }
}

export function triggerBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: `hl-sweep-${title}`,
      silent: true,
    });
  } catch {
    // noop
  }
}
