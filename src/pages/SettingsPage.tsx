import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  AppWindow,
  Cloud,
  Database,
  Gamepad2,
  Gauge,
  LayoutTemplate,
  MonitorPlay,
  Search,
  Smile,
  Swords,
  Users,
  type LucideIcon,
} from "lucide-react";
import { CloudSyncPanel } from "@/components/settings/CloudSyncPanel";
import { DataManagement } from "@/components/settings/DataManagement";
import { DiagnosticsPanel } from "@/components/settings/DiagnosticsPanel";
import { fieldClass, SettingsGroup, ToggleSetting } from "@/components/settings/form";
import { OverlayStreaming } from "@/components/settings/OverlayStreaming";
import { PastMatches } from "@/components/settings/PastMatches";
import { ProfileManagement } from "@/components/settings/ProfileManagement";
import { SaveBar } from "@/components/settings/SaveBar";
import { AppSection } from "@/components/settings/sections/AppSection";
import { GameSection } from "@/components/settings/sections/GameSection";
import { MatchesSection } from "@/components/settings/sections/MatchesSection";
import { MmrSection } from "@/components/settings/sections/MmrSection";
import { MoodSection } from "@/components/settings/sections/MoodSection";
import { OverlaySection } from "@/components/settings/sections/OverlaySection";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import {
  resolveSection,
  sectionOfRow,
  SETTINGS_ROWS,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "@/lib/settingsSchema";
import { cn } from "@/lib/utils";
import { useSettingsDraftStore } from "@/stores/settingsDraftStore";
import { useUIStore } from "@/stores/uiStore";

const ICONS: Record<SettingsSection, LucideIcon> = {
  game: Gamepad2,
  matches: Swords,
  mood: Smile,
  overlay: LayoutTemplate,
  streaming: MonitorPlay,
  mmr: Gauge,
  profiles: Users,
  cloud: Cloud,
  data: Database,
  app: AppWindow,
};

/** Where a row lives when its name in the index is not its own `data-setting`. */
const ROW_ANCHORS: Record<string, string> = {
  overlayHeight: "overlayWidth",
  weeklyGoalWins: "weeklyGoalWins",
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function SettingsPage() {
  const { t } = useTranslation(["settings", "common"]);
  const [searchParams, setSearchParams] = useSearchParams();
  const section = resolveSection(searchParams.get("tab"));
  const focus = searchParams.get("focus");
  const contentRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const { values, isLoading, isError, refetch, save } = useSettingsDraft();

  const goTo = (next: SettingsSection, row?: string) => {
    setSearchParams(row ? { tab: next, focus: row } : { tab: next }, { replace: true });
    if (!row) contentRef.current?.closest("main")?.scrollTo({ top: 0 });
  };

  // Bring a searched or invalid row into view and flash it once.
  useEffect(() => {
    if (!focus || !values) return;
    const row = contentRef.current?.querySelector<HTMLElement>(
      `[data-setting="${CSS.escape(ROW_ANCHORS[focus] ?? focus)}"]`,
    );
    if (!row) return;
    const folded = row.closest("details");
    if (folded) folded.open = true;
    row.scrollIntoView({ block: "center" });
    row.dataset.found = "";
    const timer = window.setTimeout(() => delete row.dataset.found, 900);
    return () => window.clearTimeout(timer);
    // `values` only gates the first paint; later edits must not scroll again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, section, !values]);

  // Leaving with edits keeps them, and says so with a way to save right there.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(
    () => () => {
      if (Object.keys(useSettingsDraftStore.getState().draft).length === 0) return;
      useUIStore.getState().addToast({
        type: "warning",
        title: t("settings:form.save.leftTitle"),
        message: t("settings:form.save.leftMessage"),
        action: {
          label: t("settings:form.save.save"),
          onClick: () => void saveRef.current(),
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const results = useMemo(() => {
    const needle = plain(query.trim());
    if (!needle) return null;
    return SETTINGS_SECTIONS.flatMap((id) =>
      SETTINGS_ROWS[id]
        .map((row) => ({
          id,
          row,
          label: t(`settings:form.rows.${row}.label`),
          hint: t(`settings:form.rows.${row}.hint`, { defaultValue: "" }),
        }))
        .filter((entry) => plain(`${entry.label} ${entry.hint}`).includes(needle)),
    );
  }, [query, t]);

  return (
    <div className="-mb-6 flex min-h-[calc(100vh-5rem)] flex-col">
      <div className="grid flex-1 grid-cols-[208px_minmax(0,1fr)] items-start gap-10">
        <aside className="sticky top-6">
          <div className="relative mb-3">
            <Search
              size={15}
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-2.5 text-text-muted"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && results?.[0]) goTo(results[0].id, results[0].row);
                if (event.key === "Escape") setQuery("");
              }}
              placeholder={t("settings:form.search.placeholder")}
              aria-label={t("settings:form.search.placeholder")}
              className={cn(fieldClass, "w-full pl-8")}
            />
          </div>
          {results ? (
            <ul className="space-y-0.5">
              {results.length === 0 && (
                <li className="px-2.5 py-2 text-[13px] text-text-muted">
                  {t("settings:form.search.empty")}
                </li>
              )}
              {results.map((result) => (
                <li key={result.row}>
                  <button
                    type="button"
                    onClick={() => goTo(result.id, result.row)}
                    className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-surface-hover"
                  >
                    <span className="block text-[13px] font-medium text-text-primary">
                      {result.label}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {t(`settings:form.nav.${result.id}`)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <nav aria-label={t("settings:pageTitle")} className="space-y-0.5">
              {SETTINGS_SECTIONS.map((id) => {
                const Icon = ICONS[id];
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={id === section ? "page" : undefined}
                    onClick={() => goTo(id)}
                    className={cn(
                      "flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors",
                      id === section
                        ? "bg-surface-hover text-text-primary"
                        : "text-text-secondary hover:bg-surface-hover hover:text-text-primary",
                    )}
                  >
                    <Icon
                      size={16}
                      aria-hidden="true"
                      className={id === section ? "text-accent-primary" : "text-text-muted"}
                    />
                    <span className="min-w-0 flex-1 truncate">{t(`settings:form.nav.${id}`)}</span>
                    <SectionMark section={id} />
                  </button>
                );
              })}
            </nav>
          )}
        </aside>

        <div ref={contentRef} className="min-w-0 max-w-[760px]">
          <h2 className="mb-5 text-xl font-semibold tracking-tight text-text-primary">
            {t(`settings:form.nav.${section}`)}
          </h2>
          {isError ? (
            <EmptyState
              icon={AlertTriangle}
              title={t("settings:errors.loadingTitle")}
              description={t("settings:errors.loadingMessage")}
              actionLabel={t("common:buttons.retry")}
              onAction={() => void refetch()}
            />
          ) : isLoading || !values ? (
            <div className="space-y-4">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-52 w-full" />
            </div>
          ) : (
            <Section section={section} />
          )}
        </div>
      </div>
      <SaveBar onInvalid={(key) => goTo(sectionOfRow(key), key)} />
    </div>
  );
}

/** Dot next to the sections that hold unsaved edits. */
function SectionMark({ section }: { section: SettingsSection }) {
  const { t } = useTranslation("settings");
  const dirty = useSettingsDraftStore((state) =>
    Object.keys(state.draft).some((key) => ownerOf(key) === section),
  );
  if (!dirty) return null;
  return (
    <span
      title={t("form.save.unsavedMark")}
      className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-primary"
    />
  );
}

function ownerOf(key: string): SettingsSection {
  if (key.startsWith("overlay")) return "overlay";
  if (/^(tracker|rapidApi|parsebot|mmr)/.test(key)) return "mmr";
  return sectionOfRow(key);
}

function Section({ section }: { section: SettingsSection }) {
  switch (section) {
    case "game":
      return <GameSection />;
    case "matches":
      return <MatchesSection />;
    case "mood":
      return <MoodSection />;
    case "overlay":
      return <OverlaySection />;
    case "streaming":
      return (
        <div data-setting="overlayServer">
          <OverlayStreaming />
        </div>
      );
    case "mmr":
      return <MmrSection />;
    case "profiles":
      return (
        <div className="space-y-7">
          <ProfileManagement />
          <AccountDetection />
        </div>
      );
    case "cloud":
      return (
        <div className="space-y-7" data-setting="cloudSync">
          <CloudSyncPanel />
          <SettingsGroup>
            <ToggleSetting name="autoSyncOnMatchEnd" />
          </SettingsGroup>
        </div>
      );
    case "data":
      return (
        <div className="space-y-7">
          <PastMatches />
          <DataManagement />
          <DiagnosticsPanel />
        </div>
      );
    case "app":
      return <AppSection />;
  }
}

function AccountDetection() {
  const { t } = useTranslation("settings");
  return (
    <SettingsGroup title={t("form.groups.detection.title")} description={t("form.groups.detection.hint")}>
      <ToggleSetting name="warnOnProfileMismatch" />
      <ToggleSetting name="autoSwitchProfileOnExactMatch" />
    </SettingsGroup>
  );
}
