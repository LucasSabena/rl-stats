import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, Copy, Download } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/lib/utils";
import { SHARE_FORMATS, type ShareCard, type ShareFormat } from "@/lib/share/model";
import { renderShareCard, toPng } from "@/lib/share/render";
import { useUIStore } from "@/stores/uiStore";

const FORMAT_KEY = "rl-share-format";
const FORMATS = Object.keys(SHARE_FORMATS) as ShareFormat[];

function storedFormat(): ShareFormat {
  const stored = localStorage.getItem(FORMAT_KEY);
  return FORMATS.find((format) => format === stored) ?? "story";
}

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  card: ShareCard | null;
}

export function ShareModal({ isOpen, onClose, card }: ShareModalProps) {
  if (!isOpen || !card) return null;
  return <ShareDialog card={card} onClose={onClose} />;
}

function ShareDialog({ card, onClose }: { card: ShareCard; onClose: () => void }) {
  const { t } = useTranslation("share");
  const addToast = useUIStore((state) => state.addToast);
  const headlineId = useId();
  const [format, setFormat] = useState<ShareFormat>(storedFormat);
  const [hideNames, setHideNames] = useState(false);
  const [headline, setHeadline] = useState(card.facts[0] ?? "");
  const [preview, setPreview] = useState<{ url: string; blob: Blob } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // A headline that names someone would defeat hiding the names.
  const facts = useMemo(
    () =>
      card.facts
        .filter((fact) => !hideNames || !card.names.some((name) => fact.includes(name)))
        .slice(0, 4),
    [card, hideNames],
  );
  const shownHeadline =
    hideNames && card.names.some((name) => headline.includes(name)) ? (facts[0] ?? "") : headline;

  // Typing redraws the image; only the latest render may reach the screen.
  const renderId = useRef(0);
  useEffect(() => {
    const id = ++renderId.current;
    const timer = window.setTimeout(() => {
      renderShareCard(card, { format, headline: shownHeadline, hideNames })
        .then(toPng)
        .then((blob) => {
          if (id !== renderId.current) return;
          setError(null);
          setPreview({ blob, url: URL.createObjectURL(blob) });
        })
        .catch((cause: unknown) => {
          if (id !== renderId.current) return;
          console.error("[share] render failed", cause);
          setError(t("modal.generationError"));
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
      renderId.current += 1;
    };
  }, [card, format, shownHeadline, hideNames, attempt, t]);

  useEffect(() => {
    const url = preview?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [preview]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (!preview) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": preview.blob })]);
      setCopied(true);
    } catch {
      setError(t("modal.clipboardError"));
    }
  };

  const save = () => {
    if (!preview) return;
    const link = document.createElement("a");
    link.href = preview.url;
    link.download = `rl-stats-${card.slug}.png`;
    link.click();
    addToast({ type: "success", title: t("modal.saved"), message: t("modal.savedMessage") });
  };

  const { width, height } = SHARE_FORMATS[format];

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t("modal.title")}
      description={t("modal.description")}
      size="xl"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => void copy()}
            disabled={!preview}
            leftIcon={copied ? Check : Copy}
          >
            {copied ? t("modal.copied") : t("modal.copy")}
          </Button>
          <Button onClick={save} disabled={!preview} leftIcon={Download}>
            {t("modal.save")}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex h-[min(58vh,560px)] items-center justify-center rounded-lg bg-bg-sunken p-4">
          {preview ? (
            <img
              src={preview.url}
              alt={t("modal.previewAlt")}
              width={width}
              height={height}
              className="h-auto max-h-full w-auto max-w-full rounded-md object-contain shadow-level-3"
            />
          ) : (
            !error && (
              <p role="status" className="text-sm text-text-secondary">
                {t("modal.generating")}
              </p>
            )
          )}
        </div>

        <div className="flex flex-col gap-5">
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-text-secondary">{t("modal.format")}</p>
            <SegmentedControl
              aria-label={t("modal.format")}
              value={format}
              onChange={(next) => {
                setFormat(next);
                localStorage.setItem(FORMAT_KEY, next);
              }}
              options={FORMATS.map((value) => ({ value, label: t(`modal.formats.${value}`) }))}
            />
            <p className="tabular mt-1.5 text-xs text-text-muted">
              {width} × {height}
            </p>
          </div>

          <div>
            <label
              htmlFor={headlineId}
              className="mb-1.5 block text-[13px] font-medium text-text-secondary"
            >
              {t("modal.headline")}
            </label>
            <textarea
              id={headlineId}
              rows={2}
              maxLength={90}
              value={shownHeadline}
              onChange={(event) => setHeadline(event.target.value)}
              placeholder={t("modal.headlinePlaceholder")}
              className="w-full resize-none rounded-md border border-border-default bg-bg-surface px-3 py-2 text-sm text-text-primary placeholder:text-text-muted hover:border-border-highlight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            />
            {facts.length > 1 && (
              <div className="mt-2 flex flex-col items-start gap-1">
                {facts.map((fact) => (
                  <button
                    key={fact}
                    type="button"
                    aria-pressed={fact === shownHeadline}
                    onClick={() => setHeadline(fact)}
                    className={cn(
                      "rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                      fact === shownHeadline
                        ? "bg-accent-primary-subtle text-accent-primary"
                        : "text-text-secondary hover:bg-surface-hover hover:text-text-primary",
                    )}
                  >
                    {fact}
                  </button>
                ))}
              </div>
            )}
          </div>

          {card.names.length > 0 && (
            <Switch
              size="sm"
              checked={hideNames}
              onChange={setHideNames}
              label={t("modal.hideNames")}
              description={card.kind === "match" ? t("modal.hideNamesHint") : undefined}
            />
          )}

          {error && (
            <div role="alert" className="flex items-start gap-2 text-xs text-accent-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <p>{error}</p>
                <button
                  type="button"
                  className="mt-1 underline"
                  onClick={() => {
                    setError(null);
                    setAttempt((value) => value + 1);
                  }}
                >
                  {t("modal.retry")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
