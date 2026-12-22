import { getArenaImagePath } from "@/lib/arenaMap";
import type { RlSeason } from "@/lib/seasons";
import { cn } from "@/lib/utils";

/** Backdrop of a season: its arena, tinted with its own colors. */
export function SeasonArt({ season, className }: { season: RlSeason; className?: string }) {
  const [light, deep] = season.colors;
  const image = season.arena ? getArenaImagePath(season.arena) : null;
  return (
    <span
      aria-hidden="true"
      className={cn("absolute inset-0 overflow-hidden", className)}
      style={{ background: `linear-gradient(115deg, ${deep}, ${light})` }}
    >
      {image && (
        <img src={image} alt="" loading="lazy" className="h-full w-full object-cover" />
      )}
      <span
        className="absolute inset-0"
        style={{
          background: `linear-gradient(100deg, ${deep} 8%, color-mix(in srgb, ${deep} 72%, transparent) 45%, transparent 90%)`,
        }}
      />
    </span>
  );
}
