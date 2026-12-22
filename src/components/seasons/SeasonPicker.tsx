import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, X } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { currentSeason, RL_SEASONS, type RlSeason } from "@/lib/seasons";
import { cn } from "@/lib/utils";
import { SeasonArt } from "./SeasonArt";
import { SeasonEmblem } from "./SeasonEmblem";

function useSeasonDates() {
  const { t, i18n } = useTranslation("common");
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(i18n.language, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const day = (date: string) => new Date(`${date}T12:00:00`);
    return (season: RlSeason) =>
      season.endEstimated
        ? `${format.format(day(season.startDate))} – ${t("seasons.until")}`
        : format.formatRange(day(season.startDate), day(season.endDate));
  }, [t, i18n.language]);
}

interface SeasonPickerProps {
  value: number | null;
  onChange: (season: number | null) => void;
  disabled?: boolean;
}

/** Filter by season, chosen by what it looked like and not only by a number. */
export function SeasonPicker({ value, onChange, disabled }: SeasonPickerProps) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const dates = useSeasonDates();
  const running = currentSeason()?.number;

  const choose = (season: number | null) => {
    onChange(season);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="flex h-9 items-center gap-2 rounded-md border border-border-default bg-bg-base px-3 text-sm font-medium text-text-primary transition-colors hover:border-border-highlight disabled:opacity-50"
      >
        {value !== null && <SeasonEmblem season={value} size={22} className="-ml-1" />}
        <span className="truncate">
          {value === null
            ? t("seasons.all")
            : `${t("seasons.short", { number: value })} · ${t(`seasons.names.${value}`)}`}
        </span>
        <ChevronDown size={14} aria-hidden="true" className="text-text-muted" />
      </button>

      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t("seasons.title")}
        description={t("seasons.hint")}
        size="xl"
        footer={
          value !== null && (
            <button
              type="button"
              onClick={() => choose(null)}
              className="h-9 rounded-md px-3 text-sm font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary"
            >
              {t("seasons.clear")}
            </button>
          )
        }
      >
        <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {[...RL_SEASONS].reverse().map((season) => (
            <li key={season.number}>
              <button
                type="button"
                aria-pressed={season.number === value}
                onClick={() => choose(season.number)}
                className={cn(
                  "group relative flex h-[84px] w-full items-center gap-3.5 overflow-hidden rounded-lg px-3.5 text-left text-white",
                  "outline-2 outline-offset-2 transition-[outline-color,filter] hover:brightness-110",
                  season.number === value ? "outline-accent-primary" : "outline-transparent",
                )}
              >
                <SeasonArt season={season} />
                <SeasonEmblem
                  season={season.number}
                  size={56}
                  className="relative shrink-0 drop-shadow-md transition-transform duration-200 group-hover:scale-105"
                />
                <span className="relative min-w-0 [text-shadow:0_1px_3px_rgb(0_0_0/.55)]">
                  <span className="flex items-center gap-2 text-[13px] font-medium text-white/90">
                    {t("seasons.number", { number: season.number })}
                    {season.number === running && (
                      <span className="rounded bg-white px-1.5 py-px text-[11px] font-semibold text-black [text-shadow:none]">
                        {t("seasons.current")}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[17px] font-semibold leading-tight">
                    {t(`seasons.names.${season.number}`)}
                  </span>
                  <span className="mt-0.5 block text-xs text-white/85">{dates(season)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}

/** Heading of a page that is showing a single season. */
export function SeasonBanner({ season, onClear }: { season: RlSeason; onClear: () => void }) {
  const { t } = useTranslation("common");
  const dates = useSeasonDates();
  return (
    <section className="relative flex h-32 items-center gap-5 overflow-hidden rounded-xl px-6 text-white">
      <SeasonArt season={season} />
      <SeasonEmblem season={season.number} size={88} className="relative shrink-0 drop-shadow-lg" />
      <div className="relative min-w-0 flex-1 [text-shadow:0_1px_4px_rgb(0_0_0/.55)]">
        <p className="text-sm font-medium text-white/90">
          {t("seasons.number", { number: season.number })}
        </p>
        <h2 className="truncate text-[28px] font-semibold leading-tight text-white">
          {t(`seasons.names.${season.number}`)}
        </h2>
        <p className="mt-0.5 text-sm text-white/90">{dates(season)}</p>
      </div>
      <button
        type="button"
        onClick={onClear}
        aria-label={t("seasons.clear")}
        title={t("seasons.clear")}
        className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-md bg-black/45 text-white transition-colors hover:bg-black/70"
      >
        <X size={16} />
      </button>
    </section>
  );
}
