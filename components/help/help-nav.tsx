"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Menu, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { NavTopic } from "@/lib/help.server";
import { TopicIcon } from "./icons";

/** Left menu of the help center: one group per topic, the current article highlighted. */
export function HelpNav({ topics, onNavigate }: { topics: NavTopic[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const ref = useRef<HTMLElement>(null);

  // Bring the current article into view inside the menu, never scrolling the page.
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('a[aria-current="page"]');
    const box = ref.current?.closest<HTMLElement>("[data-help-scroll]");
    if (!el || !box) return;
    const r = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top < b.top + 40 || r.bottom > b.bottom - 40) box.scrollTop += r.top - b.top - box.clientHeight / 2;
  }, [pathname]);

  return (
    <nav ref={ref} aria-label="Help center" className="space-y-6 text-sm">
      <div>
        <Link
          href="/help"
          onClick={onNavigate}
          aria-current={pathname === "/help" ? "page" : undefined}
          className={cn(
            "flex items-center rounded-lg px-2.5 py-1.5 text-neutral-80 hover:bg-neutral-5 hover:text-foreground",
            pathname === "/help" && "bg-neutral-5 font-medium text-foreground",
          )}
        >
          Home
        </Link>
      </div>
      {topics.map((t) => (
        <div key={t.slug}>
          <Link
            href={t.route}
            onClick={onNavigate}
            aria-current={pathname === t.route ? "page" : undefined}
            className={cn(
              "mb-1.5 flex items-center gap-2 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-60 hover:text-foreground",
              pathname === t.route && "text-foreground",
            )}
          >
            <TopicIcon name={t.icon} className="h-3.5 w-3.5" />
            {t.title}
          </Link>
          <ul className="space-y-0.5">
            {t.articles.map((a) => {
              const active = pathname === a.route;
              return (
                <li key={a.route}>
                  <Link
                    href={a.route}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "block rounded-lg px-2.5 py-1.5 leading-snug text-neutral-80 hover:bg-neutral-5 hover:text-foreground",
                      active && "bg-neutral-5 font-medium text-foreground",
                    )}
                  >
                    {a.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Small screens: the same menu in a drawer under the bar. Closes on navigation and on Escape. */
export function HelpMenuButton({ topics }: { topics: NavTopic[] }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = "";
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="lg:hidden -ml-1 rounded-lg p-1.5 text-neutral-80 hover:bg-neutral-5"
        aria-label={open ? "Close menu" : "Menu"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
      </button>
      {open && (
        <div data-help-scroll className="fixed inset-x-0 top-14 bottom-0 z-40 overflow-y-auto bg-background px-4 py-6 lg:hidden">
          <HelpNav topics={topics} onNavigate={() => setOpen(false)} />
        </div>
      )}
    </>
  );
}
