import {
  BarChart3,
  CalendarClock,
  Dumbbell,
  Film,
  Gamepad2,
  History,
  LayoutTemplate,
  Radio,
  Settings,
  Trophy,
  Tv,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface Destination {
  path: string;
  /** Under `common:nav`. The sidebar, the header and the palette all use it. */
  key: string;
  icon: LucideIcon;
  /** Extra words that find it in the command palette, in any language. */
  keywords: string;
}

/** What is happening, what happened, what makes you better, what others see. */
export const NAV_GROUPS: { key: string | null; items: Destination[] }[] = [
  {
    key: null,
    items: [
      { path: "/", key: "live", icon: Radio, keywords: "live en vivo directo partida actual dashboard inicio" },
    ],
  },
  {
    key: "data",
    items: [
      { path: "/history", key: "history", icon: History, keywords: "history partidas matches historial" },
      { path: "/analytics", key: "analytics", icon: BarChart3, keywords: "analytics estadisticas stats rendimiento analisis temporadas" },
      { path: "/sessions", key: "sessions", icon: CalendarClock, keywords: "sessions sesiones bloques fatiga" },
      { path: "/records", key: "records", icon: Trophy, keywords: "records logros achievements hall of fame" },
      { path: "/players", key: "players", icon: Users, keywords: "players directorio jugadores rivales" },
      { path: "/recap", key: "recap", icon: Film, keywords: "resumen recap wrapped año year ano historia" },
    ],
  },
  {
    key: "improve",
    items: [
      { path: "/training-packs", key: "trainingPacks", icon: Dumbbell, keywords: "training packs entrenamientos practica" },
      { path: "/pro-configs", key: "proConfigs", icon: Gamepad2, keywords: "pro configs configuraciones profesionales camara" },
    ],
  },
  {
    key: "stream",
    items: [
      { path: "/broadcast", key: "broadcast", icon: Tv, keywords: "broadcast transmision stream obs torneo caster" },
      { path: "/studio", key: "studio", icon: LayoutTemplate, keywords: "studio overlay obs stream editor drag" },
    ],
  },
];

export const NAV_FOOTER: Destination[] = [
  { path: "/profile", key: "profile", icon: User, keywords: "profile perfil carrera presets" },
  { path: "/settings", key: "settings", icon: Settings, keywords: "settings configuracion configuraciones preferencias ajustes" },
];

export const DESTINATIONS = [...NAV_GROUPS.flatMap((group) => group.items), ...NAV_FOOTER];

/** Key under `common:nav` for the page title. */
export function titleKeyOf(pathname: string): string {
  if (pathname.startsWith("/history/")) return "matchDetail";
  if (pathname.startsWith("/sessions/")) return "sessionDetail";
  const found = DESTINATIONS.find(
    ({ path }) => path !== "/" && (pathname === path || pathname.startsWith(`${path}/`)),
  );
  return found?.key ?? "live";
}
