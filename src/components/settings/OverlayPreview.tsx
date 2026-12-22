import { useMemo } from "react";
import { FONT_SCALE } from "@/components/overlay/fontScale";
import { MatchContent } from "@/components/overlay/MatchContent";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import type { LiveMatchState, OverlayDisplaySettings, Player } from "@/lib/types";

const player = (
  id: string,
  team: 0 | 1,
  stats: [score: number, goals: number, assists: number, saves: number, boost: number, speed: number],
): Player => {
  const [score, goals, assists, saves, boostAmount, speed] = stats;
  return { id, name: id, team, score, goals, assists, saves, shots: goals + 1, demos: 0, touches: 20, boostAmount, speed };
};

const PLAYERS: Player[] = [
  player("Kaelis", 0, [412, 2, 0, 1, 78, 1410]),
  player("Riptide", 0, [286, 1, 1, 0, 34, 980]),
  player("Atenea", 0, [190, 0, 1, 3, 100, 2200]),
  player("Voltari", 1, [301, 1, 0, 2, 12, 1530]),
  player("Momo", 1, [244, 1, 0, 1, 55, 760]),
  player("NyxShadow", 1, [128, 0, 1, 0, 90, 1890]),
];
const MATCH: LiveMatchState = {
  matchGuid: "preview",
  players: PLAYERS,
  teamBlueScore: 3,
  teamOrangeScore: 2,
  gameState: {
    timeRemaining: 154,
    isOvertime: false,
    isReplay: false,
    arena: "cs_day_p",
    ballSpeed: 0,
    ballPosition: null,
  },
};
const MY_TEAM: LiveMatchState = { ...MATCH, players: PLAYERS.slice(0, 3) };
const MMR = Object.fromEntries(PLAYERS.map((entry, index) => [entry.id, 1130 + index * 21]));

/** The real overlay widget with a made-up match, using the unsaved values. */
export function OverlayPreview() {
  const { values } = useSettingsDraft();
  const fontScale = (values?.overlayFontScale ?? "medium") as keyof typeof FONT_SCALE;
  const display = useMemo<OverlayDisplaySettings>(
    () => ({
      showScore: values?.overlayShowScore ?? true,
      showPlayers: values?.overlayShowPlayers ?? true,
      showStats: values?.overlayShowStats ?? true,
      showTimer: values?.overlayShowTimer ?? true,
      showNames: values?.overlayShowNames ?? true,
      showPlayerScore: values?.overlayShowPlayerScore ?? true,
      showBoost: values?.overlayShowBoost ?? false,
      showMmr: values?.overlayShowMmr ?? false,
      showSpeed: values?.overlayShowSpeed ?? false,
      playerScope: values?.overlayPlayerScope ?? "all",
      opacity: values?.overlayOpacity ?? 0.75,
      fontScale,
    }),
    [values, fontScale],
  );

  return (
    <div className={`p-2 ${FONT_SCALE[fontScale].root}`} style={{ opacity: display.opacity }}>
      <MatchContent
        match={display.playerScope === "team" ? MY_TEAM : MATCH}
        connectionStatus="connected"
        display={display}
        fontScale={FONT_SCALE[fontScale]}
        mmrMap={MMR}
        mmrErrorMap={{}}
      />
    </div>
  );
}
