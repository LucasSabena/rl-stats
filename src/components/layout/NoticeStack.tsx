import { useLocation } from "react-router-dom";
import { MoodInbox } from "@/components/mood/MoodInbox";
import { UpdateNotice } from "@/components/updates/UpdateNotice";
import { resolveSection } from "@/lib/settingsSchema";
import { cn } from "@/lib/utils";

/** Things that want an answer but can wait: a corner, never the whole screen. */
export function NoticeStack() {
  const { pathname, search } = useLocation();
  // Settings > App already shows the update, with the same buttons.
  const updateIsOnPage =
    pathname === "/settings" && resolveSection(new URLSearchParams(search).get("tab")) === "app";
  return (
    <div
      className={cn(
        "pointer-events-none fixed right-4 z-40 flex flex-col items-end gap-3 *:pointer-events-auto",
        // Settings keeps its save bar at the bottom.
        pathname === "/settings" ? "bottom-20" : "bottom-4",
      )}
    >
      {!updateIsOnPage && <UpdateNotice />}
      <MoodInbox />
    </div>
  );
}
