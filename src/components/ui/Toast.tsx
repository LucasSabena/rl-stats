import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import { X, CheckCircle, AlertCircle, AlertTriangle, Info } from "lucide-react";

const icons = {
  success: CheckCircle,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
};

const iconColor = {
  success: "text-accent-success",
  error: "text-accent-danger",
  warning: "text-accent-warning",
  info: "text-accent-info",
};

export function ToastContainer() {
  const toasts = useUIStore((state) => state.toastQueue);
  const removeToast = useUIStore((state) => state.removeToast);

  return (
    <div className="fixed right-4 top-16 z-[70] flex flex-col gap-3" aria-live="polite">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onClose={() => removeToast(toast.id)} />
      ))}
    </div>
  );
}

interface ToastItemProps {
  toast: {
    id: string;
    type: "success" | "error" | "warning" | "info";
    title: string;
    message?: string;
    duration?: number;
    action?: { label: string; onClick: () => void };
  };
  onClose: () => void;
}

function ToastItem({ toast, onClose }: ToastItemProps) {
  const { t } = useTranslation("common");
  const duration = toast.duration ?? (toast.action ? 8000 : 4000);
  useEffect(() => {
    const timer = setTimeout(onClose, duration);
    return () => clearTimeout(timer);
  }, [onClose, duration]);

  const Icon = icons[toast.type];

  return (
    <div
      className="flex w-[340px] items-start gap-3 rounded-xl border border-border-default bg-bg-elevated p-4 shadow-level-4 animate-slide-in-right"
      role={toast.type === "error" ? "alert" : undefined}
    >
      <Icon size={18} aria-hidden="true" className={cn("mt-0.5 shrink-0", iconColor[toast.type])} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-text-primary">{toast.title}</p>
        {toast.message && <p className="mt-0.5 break-words text-[13px] leading-snug text-text-secondary">{toast.message}</p>}
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              toast.action?.onClick();
              onClose();
            }}
            className="mt-2.5 rounded-md border border-border-highlight px-2.5 py-1 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-hover"
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        onClick={onClose}
        className="shrink-0 rounded-md p-1 text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-primary"
        aria-label={t("accessibility.close")}
      >
        <X size={14} />
      </button>
    </div>
  );
}
