import { X } from 'lucide-react';
import { AppNotification } from '../utils/notifications';

interface ToastStackProps {
  toasts: AppNotification[];
  onDismiss: (id: string) => void;
  onOpenAlerts: () => void;
}

function severityLabel(severity: AppNotification['severity']): { text: string; cls: string } {
  switch (severity) {
    case 'success':
      return { text: 'EJECUCIÓN', cls: 'text-[#55B88E]' };
    case 'warning':
      return { text: 'AVISO', cls: 'text-[#E0A951]' };
    case 'critical':
      return { text: 'RIESGO', cls: 'text-[#DF6767]' };
    default:
      return { text: 'SISTEMA', cls: 'text-[#D8B86A]' };
  }
}

export function ToastStack({ toasts, onDismiss, onOpenAlerts }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed right-6 top-20 z-50 flex w-[min(360px,calc(100vw-3rem))] flex-col gap-3"
      aria-live="polite"
      aria-label="Notificaciones recientes"
    >
      {toasts.map((item) => {
        const sev = severityLabel(item.severity);
        return (
          <div
            key={item.id}
            className="toast-enter pointer-events-auto border border-[#C8A252]/40 bg-[#12100D]/95 px-4 py-3.5 shadow-[0_14px_40px_rgba(0,0,0,0.65)] backdrop-blur-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <button
                onClick={onOpenAlerts}
                className="min-w-0 flex-1 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 text-[11px] font-mono-num">
                  <span className={`font-semibold ${sev.cls}`}>{sev.text}</span>
                  <span aria-hidden="true" className="text-[#4B4232]">·</span>
                  <span className="text-[#A89F8D]">{item.symbol}</span>
                  <span aria-hidden="true" className="text-[#4B4232]">·</span>
                  <span className="text-[#7A7161]">
                    {new Date(item.ts).toLocaleTimeString('es-ES')}
                  </span>
                </div>
                <p className="mt-1 text-sm font-semibold text-[#F4EFE4]">{item.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#B8B09E]">{item.body}</p>
              </button>
              <button
                onClick={() => onDismiss(item.id)}
                className="shrink-0 p-1 text-[#7A7161] transition-colors hover:text-[#F4EFE4] cursor-pointer"
                aria-label="Cerrar notificación"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
