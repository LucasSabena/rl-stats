import { NavLink } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useUIStore } from "@/stores/uiStore";
import { useLiveStore } from "@/stores/liveStore";
import { useSettingsDraftStore } from "@/stores/settingsDraftStore";
import { NAV_FOOTER, NAV_GROUPS, type Destination } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Logo } from "@/components/ui/Logo";

export function Sidebar() {
  const { t } = useTranslation("common");
  const expanded = useUIStore((state) => state.sidebarExpanded);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  // Boolean selector: avoid re-rendering the nav 20x/s on live match updates.
  const isLive = useLiveStore(
    (state) => state.connectionStatus === "connected" && state.currentMatch !== null,
  );

  const hasUnsaved = useSettingsDraftStore((state) => Object.keys(state.draft).length > 0);

  const renderItem = (item: Destination) => {
    const label = t(`nav.${item.key}`);
    const dot =
      item.path === "/" && isLive
        ? "bg-accent-success"
        : item.path === "/settings" && hasUnsaved
          ? "bg-accent-warning"
          : null;

    return (
      <NavLink
        key={item.path}
        to={item.path}
        title={!expanded ? label : undefined}
        data-tour={`nav-${item.path === "/" ? "live" : item.path.slice(1)}`}
        className={({ isActive }) =>
          cn(
            "relative flex h-9 items-center gap-2.5 rounded-md text-[13px] font-medium",
            "transition-colors duration-150",
            expanded ? "px-2.5" : "justify-center px-0",
            isActive
              ? "bg-accent-primary-subtle text-accent-primary"
              : "text-text-secondary hover:bg-surface-hover hover:text-text-primary",
          )
        }
      >
        <span className="relative flex shrink-0 items-center justify-center">
          <item.icon size={17} aria-hidden="true" />
          {dot && (
            <span
              aria-hidden="true"
              className={cn("absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full", dot)}
            />
          )}
        </span>
        {expanded && <span className="truncate">{label}</span>}
        {dot === "bg-accent-warning" && <span className="sr-only">{t("nav.unsaved")}</span>}
      </NavLink>
    );
  };

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r border-border-subtle bg-bg-surface",
        "transition-[width] duration-200 ease-[var(--ease-out-quint)]",
        expanded ? "w-[228px]" : "w-[60px]",
      )}
    >
      {/* Brand */}
      <div
        className={cn(
          "flex h-14 items-center gap-2.5 border-b border-border-subtle",
          expanded ? "px-3" : "justify-center px-0",
        )}
      >
        <Logo size={26} className="rounded-md" />
        {expanded && (
          <span className="truncate text-[15px] font-semibold tracking-tight text-text-primary">
            {t("brand.name")}
          </span>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-2 py-3">
        {NAV_GROUPS.map((group, index) => (
          <div key={group.key ?? "primary"} className={cn(index > 0 && "mt-5")}>
            {expanded && group.key && (
              <p className="mb-1 px-2.5 text-[11px] font-medium text-text-tertiary">
                {t(`nav.groups.${group.key}`)}
              </p>
            )}
            <div className="flex flex-col gap-0.5">
              {group.items.map(renderItem)}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer */}
      <div className="flex flex-col gap-0.5 border-t border-border-subtle px-2 py-2">
        {NAV_FOOTER.map(renderItem)}
        <ThemeToggle collapsed={!expanded} />
        <button
          onClick={toggleSidebar}
          aria-label={expanded ? t("nav.collapse") : t("nav.expand")}
          title={expanded ? t("nav.collapse") : t("nav.expand")}
          className={cn(
            "flex h-9 items-center gap-2.5 rounded-md text-[13px] font-medium",
            "text-text-tertiary transition-colors duration-150",
            "hover:bg-surface-hover hover:text-text-primary",
            expanded ? "px-2.5" : "justify-center px-0",
          )}
        >
          {expanded ? (
            <PanelLeftClose size={17} aria-hidden="true" />
          ) : (
            <PanelLeftOpen size={17} aria-hidden="true" />
          )}
          {expanded && <span>{t("nav.collapse")}</span>}
        </button>
      </div>
    </aside>
  );
}
