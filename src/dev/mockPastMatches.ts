import { emit } from "@tauri-apps/api/event";
import type { EpicTotals, HistoryImportStatus, ImportProgress, SeasonHistory } from "@/lib/api";

const IDLE: ImportProgress = {
  source: null,
  running: false,
  total: 0,
  done: 0,
  added: 0,
  linked: 0,
  unusable: 0,
  notMine: 0,
  otherAccounts: [],
  waitingUntil: null,
  error: null,
};

const status: HistoryImportStatus = {
  progress: IDLE,
  totals: { added: 0, linked: 0, oldest: null, newest: null },
  folders: ["C:/Users/demo/Documents/My Games/Rocket League/TAGame/DemosEpic"],
  replays: 214,
  hasBallchasingKey: false,
};

let timer = 0;

function show(change: Partial<ImportProgress>) {
  status.progress = { ...status.progress, ...change };
  void emit("history-import-progress", status.progress);
}

function finish() {
  window.clearInterval(timer);
  const { added, linked } = status.progress;
  status.totals = {
    added: status.totals.added + added,
    linked: status.totals.linked + linked,
    oldest: "2017-03-04T21:10:00Z",
    newest: "2026-09-30T02:41:00Z",
  };
  show({ running: false });
}

function start(source: "replay" | "ballchasing", total: number) {
  window.clearInterval(timer);
  show({ ...IDLE, source, running: true });
  timer = window.setInterval(() => {
    const done = Math.min(total, status.progress.done + Math.ceil(total / 40));
    show({
      total,
      done,
      added: Math.floor(done * 0.8),
      linked: Math.floor(done * 0.1),
      notMine: Math.floor(done * 0.06),
      unusable: Math.floor(done * 0.03),
      otherAccounts: [
        { primaryId: "Steam|76561190000000000|0", name: "MiCuentaVieja", matches: Math.floor(done * 0.06) },
      ],
    });
    if (done === total) finish();
  }, 200);
}

const RANKS = ["Gold II", "Gold III", "Platinum I", "Platinum II", "Platinum III", "Diamond I", "Diamond II", "Diamond III", "Champion I", "Champion II"];

let histories: SeasonHistory[] = [
  {
    account: "Epic|0123456789abcdef",
    seasons: Array.from({ length: 27 }, (_, index) => {
      const season = 37 - index;
      const level = Math.max(0, Math.round((season - 11) / 3 + Math.sin(season) * 0.8));
      const rank = (playlist: "duel" | "doubles" | "standard" | "rumble" | "hoops", behind: number, matches: number) => ({
        playlist,
        rank: matches < 10 ? "Unranked" : RANKS[Math.max(0, level - behind)],
        division: matches < 10 ? null : (season % 4) + 1,
        mmr: 560 + Math.max(0, level - behind) * 72 + (season % 4) * 15,
        matches,
      });
      return {
        season,
        data: {
          player: "Demo",
          ranks: [
            rank("duel", 2, (season * 7) % 40),
            rank("doubles", 0, 80 + ((season * 53) % 240)),
            rank("standard", 1, 20 + ((season * 31) % 110)),
            rank("rumble", 1, (season * 3) % 25),
            rank("hoops", 2, 0),
          ],
          casualMmr: 900 + season * 11,
          reward: RANKS[level].replace(/ I+$/, ""),
          totals: {
            wins: season * 210,
            mvps: season * 74,
            goals: season * 480,
            assists: season * 190,
            saves: season * 330,
            shots: season * 1100,
          },
        },
      };
    }),
    ratings: Array.from({ length: 60 }, (_, index) => ({
      playlist: index % 3 ? "doubles" : "standard",
      at: new Date(Date.UTC(2026, 5, 1 + index * 3)).toISOString(),
      mmr: (index % 3 ? 1120 : 1040) + Math.round(Math.sin(index / 4) * 40),
    })),
  },
];

const EPIC: EpicTotals = {
  matches: 9850,
  firstMatch: "2017-03-04",
  lastMatch: "2026-12-20",
  daysPlayed: 1240,
  ranked: 7420,
  duel: 210,
  doubles: 4630,
  standard: 1890,
  soloStandard: 45,
  premiumPasses: 14,
  trades: 120,
  cratesOpened: 640,
  items: 2150,
  itemsEver: 4300,
  updated: "2026-12-23",
};
let epic: EpicTotals | null = EPIC;

/** Commands about old matches and seasons. `undefined` for any other one. */
export function mockPastMatches(command: string, args: unknown): unknown {
  switch (command) {
    case "get_history_import":
      return { ...status };
    case "import_replays":
      start("replay", status.replays);
      return null;
    case "import_ballchasing":
      status.hasBallchasingKey = true;
      start("ballchasing", 1830);
      return null;
    case "stop_history_import":
      finish();
      return null;
    case "forget_ballchasing_key":
      status.hasBallchasingKey = false;
      return null;
    case "remove_imported_matches": {
      const { added } = status.totals;
      status.totals = { added: 0, linked: 0, oldest: null, newest: null };
      status.progress = IDLE;
      return added;
    }
    case "get_match_origin":
      return null;
    case "get_season_histories":
      return histories;
    case "save_season_history": {
      const { history } = args as { history: SeasonHistory };
      histories = [...histories.filter(({ account }) => account !== history.account), history];
      return null;
    }
    case "get_epic_totals":
      return epic;
    case "save_epic_report":
      epic = EPIC;
      return null;
    case "delete_epic_totals":
      epic = null;
      return null;
    case "delete_season_history":
      histories = histories.filter(({ account }) => account !== (args as { account: string }).account);
      return null;
  }
}
