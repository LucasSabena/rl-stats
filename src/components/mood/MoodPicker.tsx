import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { MOODS, type MoodKey } from "@/lib/moods";
import { MoodFace } from "./MoodFace";

interface MoodPickerProps {
  value: string | null;
  onChange: (mood: MoodKey) => void;
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  onHover?: (mood: MoodKey) => void;
  /** 0-1 ring around the chosen face while a controller holds to confirm. */
  hold?: number;
}

const FACE_SIZE = { sm: 30, md: 40, lg: 62 };

/**
 * The one mood selector (very happy → very angry): card over the game, card in
 * the app, history and match detail.
 */
export function MoodPicker({
  value,
  onChange,
  size = "md",
  disabled = false,
  onHover,
  hold = 0,
}: MoodPickerProps) {
  const { t } = useTranslation(["mood"]);
  const face = FACE_SIZE[size];
  const ring = face + 10;
  const radius = ring / 2 - 2;
  const length = 2 * Math.PI * radius;

  return (
    <div className="grid grid-cols-5 gap-1" role="radiogroup" aria-label={t("mood:pickerLabel")}>
      {MOODS.map((mood) => {
        const selected = value === mood;
        return (
          <button
            key={mood}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t(`mood:options.${mood}`)}
            disabled={disabled}
            onMouseEnter={onHover && (() => onHover(mood))}
            onFocus={onHover && (() => onHover(mood))}
            onClick={() => onChange(mood)}
            className={cn(
              "group flex min-w-0 flex-col items-center gap-1.5 rounded-lg px-0.5 py-1.5",
              "disabled:cursor-wait",
            )}
          >
            <span className="relative grid place-items-center" style={{ width: ring, height: ring }}>
              <MoodFace
                mood={mood}
                size={face}
                className={cn(
                  "transition-[transform,opacity] duration-150 ease-[var(--ease-out-quint)]",
                  "group-hover:scale-105 group-hover:opacity-100 group-active:scale-95",
                  value !== null && !selected && "scale-90 opacity-45",
                )}
              />
              {selected && (
                <svg
                  width={ring}
                  height={ring}
                  aria-hidden="true"
                  className="absolute inset-0 -rotate-90 text-text-primary"
                >
                  <circle
                    cx={ring / 2}
                    cy={ring / 2}
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={hold > 0 ? 4 : 2}
                    strokeDasharray={length}
                    strokeDashoffset={hold > 0 ? length * (1 - Math.min(1, hold)) : 0}
                  />
                </svg>
              )}
            </span>
            <span
              className={cn(
                "max-w-full truncate leading-tight",
                size === "lg" ? "text-[13px]" : "text-[11px]",
                selected ? "font-semibold text-text-primary" : "text-text-secondary",
              )}
            >
              {t(`mood:options.${mood}`)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
