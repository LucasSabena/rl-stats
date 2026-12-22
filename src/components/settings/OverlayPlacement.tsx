import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { primaryMonitor } from "@tauri-apps/api/window";
import { OverlayPreview } from "./OverlayPreview";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import {
  clampToScreen,
  cornerAt,
  cornerPosition,
  CORNERS,
  type Point,
  type Size,
} from "@/lib/overlayPlacement";
import { cn } from "@/lib/utils";

const FALLBACK_SCREEN: Size = { width: 1920, height: 1080 };

/** The monitor in miniature: drag the overlay to where it should be. */
export function OverlayPlacement() {
  const { t } = useTranslation("settings");
  const { values, change } = useSettingsDraft();
  const [screen, setScreen] = useState(FALLBACK_SCREEN);
  const [scale, setScale] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const grab = useRef<Point | null>(null);

  useEffect(() => {
    void primaryMonitor()
      .then((monitor) => monitor && setScreen(monitor.size))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) =>
      setScale(entry.contentRect.width / screen.width),
    );
    observer.observe(stage);
    return () => observer.disconnect();
  }, [screen.width]);

  const overlay = { width: values?.overlayWidth || 420, height: values?.overlayHeight || 320 };
  const position = clampToScreen(
    { x: values?.overlayPositionX ?? 40, y: values?.overlayPositionY ?? 80 },
    overlay,
    screen,
  );
  const active = cornerAt(position, overlay, screen);

  const moveTo = (point: Point) => {
    const next = clampToScreen(point, overlay, screen);
    change({ overlayPositionX: next.x, overlayPositionY: next.y });
  };

  return (
    <div className="space-y-3">
      <div
        ref={stageRef}
        style={{ aspectRatio: `${screen.width} / ${screen.height}` }}
        className="relative w-full overflow-hidden rounded-md border border-border-default bg-[#0d1420] bg-[url('/arenas/cs_day_p.webp')] bg-cover bg-center"
      >
        {scale > 0 && (
          <div
            role="group"
            tabIndex={0}
            aria-label={t("form.placement.drag")}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              grab.current = {
                x: event.clientX - position.x * scale,
                y: event.clientY - position.y * scale,
              };
            }}
            onPointerMove={(event) => {
              if (!grab.current) return;
              moveTo({
                x: (event.clientX - grab.current.x) / scale,
                y: (event.clientY - grab.current.y) / scale,
              });
            }}
            onPointerUp={() => {
              grab.current = null;
            }}
            onPointerCancel={() => {
              grab.current = null;
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 50 : 10;
              const delta = {
                ArrowLeft: { x: -step, y: 0 },
                ArrowRight: { x: step, y: 0 },
                ArrowUp: { x: 0, y: -step },
                ArrowDown: { x: 0, y: step },
              }[event.key];
              if (!delta) return;
              event.preventDefault();
              moveTo({ x: position.x + delta.x, y: position.y + delta.y });
            }}
            style={{
              left: position.x * scale,
              top: position.y * scale,
              width: overlay.width * scale,
              height: overlay.height * scale,
            }}
            className="absolute cursor-grab touch-none overflow-hidden rounded-sm outline-1 outline-dashed outline-white/60 active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--accent)]"
          >
            <div
              style={{ width: overlay.width, height: overlay.height, transform: `scale(${scale})` }}
              className="pointer-events-none origin-top-left"
            >
              <OverlayPreview />
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {CORNERS.map((corner) => (
            <button
              key={corner}
              type="button"
              aria-pressed={active === corner}
              onClick={() => moveTo(cornerPosition(corner, overlay, screen))}
              className={cn(
                "rounded-md border px-2.5 py-1.5 text-[13px] transition-colors",
                active === corner
                  ? "border-accent-primary text-text-primary"
                  : "border-border-default text-text-secondary hover:border-border-highlight hover:text-text-primary",
              )}
            >
              {t(`form.placement.${corner}`)}
            </button>
          ))}
        </div>
        <p className="text-xs tabular-nums text-text-muted">
          {screen.width} × {screen.height} · x {position.x}, y {position.y}
        </p>
      </div>
    </div>
  );
}
