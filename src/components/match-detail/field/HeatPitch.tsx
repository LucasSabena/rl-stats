import { memo, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { OUTLINE, VIEW } from "@/lib/pitch";
import { cn } from "@/lib/utils";
import { HEAT_LENGTH, HEAT_WIDTH, paintHeat, RAMP_CSS, type HeatGrid } from "./heat";
import { Pitch, VIEW_BOX } from "./Pitch";

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
const AREA: React.CSSProperties = {
  left: percent(-HEAT_LENGTH - VIEW.x, VIEW.width),
  top: percent(-HEAT_WIDTH - VIEW.y, VIEW.height),
  width: percent(HEAT_LENGTH * 2, VIEW.width),
  height: percent(HEAT_WIDTH * 2, VIEW.height),
  clipPath: `polygon(${OUTLINE.map(
    ([x, y]) => `${percent(x + HEAT_LENGTH, HEAT_LENGTH * 2)} ${percent(y + HEAT_WIDTH, HEAT_WIDTH * 2)}`,
  ).join(",")})`,
};

interface HeatPitchProps {
  grid: HeatGrid;
  label: string;
  /** Which way whoever this is about scores. */
  attacks: "left" | "right";
}

/** A heat map over the pitch, with what its colors mean. */
export const HeatPitch = memo(function HeatPitch({ grid, label, attacks }: HeatPitchProps) {
  const { t } = useTranslation("matchDetail");
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const pixels = new ImageData(paintHeat(grid), grid.columns, grid.rows);
    canvas.current?.getContext("2d")?.putImageData(pixels, 0, 0);
  }, [grid]);

  return (
    <figure>
      <div className="relative">
        <svg viewBox={VIEW_BOX} className="block w-full" aria-hidden="true">
          <Pitch part="floor" />
        </svg>
        {/* One pixel for each cell: stretching it is what smooths it. */}
        <canvas
          ref={canvas}
          width={grid.columns}
          height={grid.rows}
          role="img"
          aria-label={label}
          className="absolute"
          style={AREA}
        />
        <svg viewBox={VIEW_BOX} className="absolute inset-0 block w-full" aria-hidden="true">
          <Pitch part="lines" />
        </svg>
      </div>
      <figcaption className="mt-2 flex items-center justify-between gap-4 text-[11px] text-text-tertiary">
        <span className="flex items-center gap-1.5">
          <ArrowRight
            size={13}
            aria-hidden="true"
            className={cn(attacks === "left" && "rotate-180")}
          />
          {t(attacks === "left" ? "field.heat.attacksLeft" : "field.heat.attacksRight")}
        </span>
        <span className="flex items-center gap-2">
          {t("field.heat.less")}
          <span
            aria-hidden="true"
            className="h-2 w-24 rounded-full"
            style={{ background: RAMP_CSS }}
          />
          {t("field.heat.more")}
        </span>
      </figcaption>
    </figure>
  );
});
