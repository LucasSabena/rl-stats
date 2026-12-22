import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { ToastItem } from "@/lib/types";

export type Theme = "dark" | "light";

interface UIState {
  sidebarExpanded: boolean;
  toastQueue: ToastItem[];
  theme: Theme;

  toggleSidebar: () => void;
  setSidebarExpanded: (expanded: boolean) => void;
  addToast: (toast: Omit<ToastItem, "id">) => void;
  removeToast: (id: string) => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const SIDEBAR_KEY = "rl-sidebar";

let toastId = 0;

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(theme);
  root.style.colorScheme = theme;
}

/**
 * Mirrors public/theme-init.js, which already applied the theme before paint.
 * Kept in sync so the store never disagrees with what is on screen.
 */
function resolveInitialTheme(): Theme {
  const stored = localStorage.getItem("rl-theme");
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

export const useUIStore = create<UIState>()(
  immer((set, get) => ({
    sidebarExpanded: localStorage.getItem(SIDEBAR_KEY) !== "0",
    toastQueue: [],
    theme: resolveInitialTheme(),

    toggleSidebar: () => get().setSidebarExpanded(!get().sidebarExpanded),

    setSidebarExpanded: (expanded) => {
      localStorage.setItem(SIDEBAR_KEY, expanded ? "1" : "0");
      set((state) => {
        state.sidebarExpanded = expanded;
      });
    },

    addToast: (toast) =>
      set((state) => {
        const id = `toast-${++toastId}`;
        state.toastQueue.push({ ...toast, id });
      }),

    removeToast: (id) =>
      set((state) => {
        state.toastQueue = state.toastQueue.filter((t: ToastItem) => t.id !== id);
      }),

    setTheme: (theme) => {
      localStorage.setItem("rl-theme", theme);
      applyTheme(theme);
      set((state) => {
        state.theme = theme;
      });
    },

    toggleTheme: () => {
      const current = get().theme;
      const next = current === "dark" ? "light" : "dark";
      localStorage.setItem("rl-theme", next);
      applyTheme(next);
      set((state) => {
        state.theme = next;
      });
    },
  }))
);

// Re-assert on load. public/theme-init.js already did this before paint;
// this only keeps the DOM in sync if that script was bypassed (e.g. tests).
applyTheme(resolveInitialTheme());
