import { useMemo, useState } from 'react';
import { Bell, Volume2, VolumeX, CheckCheck, Trash2, Send } from 'lucide-react';
import {
  AlertCategory,
  AlertChime,
  AlertTone,
  AppNotification,
  NotificationPrefs,
  playAlertChime,
} from '../utils/notifications';

interface AlertsViewProps {
  prefs: NotificationPrefs;
  onUpdatePrefs: (next: NotificationPrefs) => void;
  history: AppNotification[];
  onMarkAllRead: () => void;
  onClearHistory: () => void;
  onDismissOne: (id: string) => void;
  onSendTest: () => void;
}

const CATEGORY_LABELS: Array<{ key: AlertCategory; label: string; desc: string }> = [
  { key: 'execution', label: 'Ejecuciones', desc: 'Entradas IOC en PAPER o LIVE con SL/TP puestos' },
  { key: 'trade', label: 'Cierres y PnL neto', desc: 'Resultados registrados en trades.jsonl' },
  { key: 'risk', label: 'Riesgo y kill-switch', desc: 'Errores de orden, pausa o límite diario tocado' },
  { key: 'connection', label: 'WebSocket y latencia', desc: 'Desconexiones, reconexión y RTT estable' },
  { key: 'reconcile', label: 'Reconciliación Mainnet', desc: 'Sincronización de cuenta y alertas de huérfanas' },
];

const TONE_OPTIONS: Array<{ id: AlertTone; label: string; hint: string }> = [
  { id: 'scarface', label: 'Tony Montana', hint: 'Directo, filoso, sin rodeos' },
  { id: 'ejecutivo', label: 'Ejecutivo', hint: 'Claro y profesional' },
  { id: 'cuantitativo', label: 'Cuantitativo', hint: 'Evento puro y métrica exacta' },
];

const CHIME_OPTIONS: Array<{ id: AlertChime; label: string }> = [
  { id: 'brass', label: 'Brass Chime' },
  { id: 'deco', label: 'Deco Ping' },
  { id: 'vault', label: 'Vault Bell' },
];

export function AlertsView({
  prefs,
  onUpdatePrefs,
  history,
  onMarkAllRead,
  onClearHistory,
  onDismissOne,
  onSendTest,
}: AlertsViewProps) {
  const [filter, setFilter] = useState<'ALL' | 'UNREAD' | AlertCategory>('ALL');
  const [permState, setPermState] = useState<string>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  const handleRequestBrowserPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const res = await Notification.requestPermission();
    setPermState(res);
    if (res === 'granted') {
      onUpdatePrefs({ ...prefs, browserEnabled: true });
    }
  };

  const filtered = useMemo(() => {
    return history.filter((item) => {
      if (filter === 'UNREAD') return !item.read;
      if (filter !== 'ALL') return item.category === filter;
      return true;
    });
  }, [history, filter]);

  const unreadCount = history.filter((h) => !h.read).length;

  return (
    <div className="space-y-6">
      {/* Panel de configuración de notificaciones */}
      <section className="deco-panel">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#272219] px-6 py-4">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-wide text-[#F4EFE4]">
              Centro de Alertas Personalizado
            </h2>
            <p className="mt-0.5 text-xs text-[#A89F8D]">
              Ajusta el tono de los avisos, timbre acústico sintetizado y canales activos. Se guarda en tu navegador.
            </p>
          </div>
          <button
            onClick={onSendTest}
            className="inline-flex items-center gap-2 bg-[#C8A252] px-4 py-2 text-xs font-semibold text-[#090807] transition-colors hover:bg-[#E2C275] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            Probar notificación
          </button>
        </div>

        <div className="grid grid-cols-1 divide-y divide-[#272219] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Columna izquierda: estilo, timbre y canales */}
          <div className="space-y-5 p-6 lg:col-span-6">
            <div>
              <p className="text-xs font-medium text-[#C8A252]">Tono de mensaje</p>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {TONE_OPTIONS.map((opt) => {
                  const active = prefs.tone === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => onUpdatePrefs({ ...prefs, tone: opt.id })}
                      className={`border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#C8A252] bg-[#C8A252]/12 text-[#F4EFE4]'
                          : 'border-[#272219] bg-[#0B0A08] text-[#A89F8D] hover:border-[#3D3424] hover:text-[#F4EFE4]'
                      }`}
                    >
                      <p className="text-xs font-semibold">{opt.label}</p>
                      <p className="mt-0.5 text-[11px] text-[#7A7161]">{opt.hint}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[#C8A252]">Timbre de audio</p>
                <button
                  onClick={() => onUpdatePrefs({ ...prefs, soundEnabled: !prefs.soundEnabled })}
                  className="inline-flex items-center gap-1.5 text-xs text-[#A89F8D] hover:text-[#F4EFE4] cursor-pointer"
                >
                  {prefs.soundEnabled ? (
                    <Volume2 className="h-3.5 w-3.5 text-[#C8A252]" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5 text-[#7A7161]" />
                  )}
                  {prefs.soundEnabled ? 'Activo' : 'Silenciado'}
                </button>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {CHIME_OPTIONS.map((ch) => {
                  const active = prefs.chime === ch.id;
                  return (
                    <button
                      key={ch.id}
                      onClick={() => {
                        onUpdatePrefs({ ...prefs, chime: ch.id, soundEnabled: true });
                        playAlertChime(ch.id, 'info');
                      }}
                      className={`border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'border-[#C8A252] bg-[#C8A252]/12 text-[#F4EFE4]'
                          : 'border-[#272219] bg-[#0B0A08] text-[#A89F8D] hover:border-[#3D3424]'
                      }`}
                    >
                      {ch.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 text-xs cursor-pointer">
                <span className="text-[#E6DFD1]">Avisos en pantalla</span>
                <input
                  type="checkbox"
                  checked={prefs.toastEnabled}
                  onChange={(e) => onUpdatePrefs({ ...prefs, toastEnabled: e.target.checked })}
                  className="accent-[#C8A252]"
                />
              </label>

              <div className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 text-xs">
                <span className="inline-flex items-center gap-1.5 text-[#E6DFD1]">
                  <Bell className="h-3.5 w-3.5 text-[#C8A252]" />
                  Navegador
                </span>
                {permState === 'granted' ? (
                  <input
                    type="checkbox"
                    checked={prefs.browserEnabled}
                    onChange={(e) => onUpdatePrefs({ ...prefs, browserEnabled: e.target.checked })}
                    className="accent-[#C8A252]"
                    aria-label="Activar notificaciones del navegador"
                  />
                ) : permState === 'unsupported' ? (
                  <span className="text-[11px] text-[#7A7161]">No soportado</span>
                ) : (
                  <button
                    onClick={handleRequestBrowserPermission}
                    className="text-[11px] font-medium text-[#E2C275] underline-offset-2 hover:underline cursor-pointer"
                  >
                    Permitir
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 text-xs">
                <span className="text-[#A89F8D]">Auto-cierre toast</span>
                <select
                  value={prefs.autoDismissSec}
                  onChange={(e) => onUpdatePrefs({ ...prefs, autoDismissSec: Number(e.target.value) })}
                  className="bg-transparent font-mono-num text-xs text-[#F4EFE4] focus:outline-none cursor-pointer"
                >
                  <option value={4} className="bg-[#11100E]">4 s</option>
                  <option value={6} className="bg-[#11100E]">6 s</option>
                  <option value={10} className="bg-[#11100E]">10 s</option>
                  <option value={0} className="bg-[#11100E]">Manual</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-3 border border-[#272219] bg-[#0B0A08] px-3.5 py-2.5 text-xs">
                <span className="text-[#A89F8D]">Anti-spam (cooldown)</span>
                <select
                  value={prefs.cooldownSec}
                  onChange={(e) => onUpdatePrefs({ ...prefs, cooldownSec: Number(e.target.value) })}
                  className="bg-transparent font-mono-num text-xs text-[#F4EFE4] focus:outline-none cursor-pointer"
                >
                  <option value={0} className="bg-[#11100E]">Sin espera</option>
                  <option value={15} className="bg-[#11100E]">15 s</option>
                  <option value={60} className="bg-[#11100E]">60 s</option>
                </select>
              </div>
            </div>
          </div>

          {/* Columna derecha: categorías */}
          <div className="p-6 lg:col-span-6">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-[#C8A252]">Eventos activos</p>
              <label className="inline-flex items-center gap-2 text-xs text-[#A89F8D] cursor-pointer">
                <span>Motor de alertas</span>
                <input
                  type="checkbox"
                  checked={prefs.enabled}
                  onChange={(e) => onUpdatePrefs({ ...prefs, enabled: e.target.checked })}
                  className="accent-[#C8A252]"
                />
              </label>
            </div>
            <div className="mt-3 divide-y divide-[#272219]/80 border-t border-b border-[#272219]/80">
              {CATEGORY_LABELS.map((cat) => (
                <label
                  key={cat.key}
                  className="flex items-center justify-between gap-4 py-3 text-xs cursor-pointer"
                >
                  <div>
                    <p className="font-medium text-[#F4EFE4]">{cat.label}</p>
                    <p className="mt-0.5 text-[11px] text-[#7A7161]">{cat.desc}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={prefs.categories[cat.key]}
                    onChange={(e) =>
                      onUpdatePrefs({
                        ...prefs,
                        categories: { ...prefs.categories, [cat.key]: e.target.checked },
                      })
                    }
                    className="h-4 w-4 accent-[#C8A252]"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Bandeja de historial de notificaciones */}
      <section className="deco-panel">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#272219] px-6 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-[#F4EFE4]">Historial de alertas</h3>
            <span className="font-mono-num text-xs text-[#A89F8D]">
              {unreadCount} sin leer · {history.length} total
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 border border-[#272219] bg-[#0B0A08] p-0.5">
              {(
                [
                  { id: 'ALL', label: 'Todas' },
                  { id: 'UNREAD', label: 'Sin leer' },
                  { id: 'execution', label: 'Ejecución' },
                  { id: 'risk', label: 'Riesgo' },
                  { id: 'connection', label: 'WS' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  onClick={() => setFilter(item.id)}
                  className={`px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    filter === item.id
                      ? 'bg-[#211D16] text-[#F4EFE4]'
                      : 'text-[#8F8776] hover:text-[#F4EFE4]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              onClick={onMarkAllRead}
              disabled={unreadCount === 0}
              className="inline-flex items-center gap-1.5 border border-[#272219] px-3 py-1.5 text-xs text-[#D6CEBE] transition-colors hover:border-[#C8A252]/50 hover:text-[#F4EFE4] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Leer todo
            </button>

            <button
              onClick={onClearHistory}
              disabled={history.length === 0}
              className="inline-flex items-center gap-1.5 border border-[#272219] px-3 py-1.5 text-xs text-[#A89F8D] transition-colors hover:border-[#C74A4A]/60 hover:text-[#DF6767] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Limpiar
            </button>
          </div>
        </div>

        <div className="divide-y divide-[#272219]/75">
          {filtered.length > 0 ? (
            filtered.map((item) => (
              <div
                key={item.id}
                className={`flex items-start justify-between gap-4 px-6 py-3.5 text-xs transition-colors hover:bg-[#171511]/80 ${
                  !item.read ? 'bg-[#C8A252]/[0.04]' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px] text-[#7A7161]">
                    <span
                      className={`font-semibold ${
                        item.severity === 'success'
                          ? 'text-[#55B88E]'
                          : item.severity === 'critical'
                            ? 'text-[#DF6767]'
                            : item.severity === 'warning'
                              ? 'text-[#E0A951]'
                              : 'text-[#C8A252]'
                      }`}
                    >
                      {item.category.toUpperCase()}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#A89F8D]">{item.symbol}</span>
                    <span aria-hidden="true">·</span>
                    <span>{new Date(item.ts).toLocaleString('es-ES')}</span>
                    {!item.read && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#E2C275]">Nueva</span>
                      </>
                    )}
                  </div>
                  <p className="mt-1 text-sm font-medium text-[#F4EFE4]">{item.title}</p>
                  <p className="mt-0.5 text-xs text-[#A89F8D]">{item.body}</p>
                </div>
                <button
                  onClick={() => onDismissOne(item.id)}
                  className="shrink-0 text-[#7A7161] hover:text-[#F4EFE4] cursor-pointer"
                  aria-label="Eliminar alerta"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          ) : (
            <div className="px-6 py-10 text-center text-xs text-[#8F8776]">
              No hay alertas en esta vista. Usa <span className="text-[#E2C275]">Probar notificación</span> para escuchar tu timbre y ver el formato activo.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
