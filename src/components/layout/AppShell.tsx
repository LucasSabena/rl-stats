import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { ToastContainer } from "@/components/ui/Toast";
import { Header } from "./Header";
import { NoticeStack } from "./NoticeStack";
import { Sidebar } from "./Sidebar";

interface AppShellProps {
  children: React.ReactNode;
}

/** How long going back waits for the page to be tall enough to scroll to. */
const RESTORE_MS = 1500;

/** A new page starts at the top; going back returns to where you were. */
function useRouteScroll(main: React.RefObject<HTMLElement | null>) {
  const { key, pathname } = useLocation();
  const type = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const typeRef = useRef(type);
  typeRef.current = type;

  useEffect(() => {
    const element = main.current;
    if (!element) return;
    const remember = () => positions.current.set(key, element.scrollTop);
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [main, key]);

  useLayoutEffect(() => {
    const element = main.current;
    if (!element) return;
    const target = typeRef.current === "POP" ? (positions.current.get(key) ?? 0) : 0;
    element.scrollTop = target;
    if (target === 0) return;
    // The data of the page arrives later, and with it the height.
    const until = performance.now() + RESTORE_MS;
    let frame = 0;
    const retry = () => {
      if (Math.abs(element.scrollTop - target) < 2 || performance.now() > until) return;
      element.scrollTop = target;
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
    // Query-string changes (tabs, filters) stay where they are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main, pathname]);
}

export function AppShell({ children }: AppShellProps) {
  const main = useRef<HTMLElement>(null);
  useRouteScroll(main);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-bg-base text-text-primary">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Header />
        <main ref={main} className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1360px] px-6 py-6">{children}</div>
        </main>
      </div>
      <NoticeStack />
      <ToastContainer />
    </div>
  );
}
