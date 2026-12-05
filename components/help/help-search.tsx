"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { CornerDownLeft, FileText, Search as SearchIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import type { SearchDoc } from "@/lib/help.server";
import { escape, fold, searchHelp, words } from "@/lib/help-search";

/** A slice of the text around the first match, with the matches marked. */
function Snippet({ text, query, max = 140 }: { text: string; query: string; max?: number }) {
  const terms = words(query);
  const folded = fold(text);
  let at = -1;
  for (const t of terms) {
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}`, "u").exec(folded);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  const start = text.length > max && at > 40 ? Math.min(at - 40, text.length - max) : 0;
  const from = start > 0 ? text.indexOf(" ", start) + 1 : 0;
  const cut = (from > 0 ? "… " : "") + text.slice(from, from + max) + (text.length > from + max ? " …" : "");
  if (!terms.length) return <>{cut}</>;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.map(escape).join("|")})[\\p{L}\\p{N}]*`, "gu");
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of fold(cut).matchAll(re)) {
    out.push(cut.slice(last, m.index), (
      <mark key={m.index} className="rounded-sm bg-secondary-30 px-0.5 text-foreground dark:bg-secondary-100/40">
        {cut.slice(m.index!, m.index! + m[0].length)}
      </mark>
    ));
    last = m.index! + m[0].length;
  }
  out.push(cut.slice(last));
  return <>{out}</>;
}

/** Opens the search dialog from anywhere: the hero field, a chip, a link. */
export function openHelpSearch(query = "") {
  window.dispatchEvent(new CustomEvent("open-help-search", { detail: query }));
}

/** The search pill in the bar, and the dialog it opens (also on ⌘K and "/"). */
export function HelpSearch({ docs }: { docs: SearchDoc[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const [mounted, setMounted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const hits = useMemo(() => searchHelp(docs, q), [docs, q]);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "/" && !/INPUT|TEXTAREA/.test((e.target as HTMLElement).tagName) && !(e.target as HTMLElement).isContentEditable) {
        e.preventDefault();
        setOpen(true);
      }
    };
    const onOpen = (e: Event) => {
      setQ((e as CustomEvent<string>).detail || "");
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("open-help-search", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("open-help-search", onOpen);
    };
  }, []);

  useEffect(() => setCursor(0), [q]);
  useEffect(() => {
    if (!open) return;
    before.current = document.activeElement as HTMLElement | null;
    document.documentElement.style.overflow = "hidden";
    requestAnimationFrame(() => input.current?.focus());
    return () => {
      document.documentElement.style.overflow = "";
      before.current?.focus({ preventScroll: true });
    };
  }, [open]);

  const go = (route: string) => {
    setOpen(false);
    setQ("");
    router.push(route);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, hits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter" && hits[cursor]) go(hits[cursor].doc.route);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-9 items-center justify-center gap-2 rounded-full border border-line bg-background text-sm text-neutral-60 hover:border-control-edge sm:w-64 sm:justify-start sm:px-3"
        aria-label="Search the help center"
      >
        <SearchIcon className="h-4 w-4 shrink-0" />
        <span className="hidden flex-1 text-left sm:inline">Search the help center</span>
        <kbd className="hidden rounded border border-line px-1.5 font-sans text-[11px] text-neutral-60 sm:inline">⌘K</kbd>
      </button>

      {mounted && open &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-start justify-center bg-neutral-100/40 px-4 pt-[12vh] backdrop-blur-sm" onMouseDown={() => setOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Search the help center"
              className="w-full max-w-xl overflow-hidden rounded-2xl bg-popover shadow-lg ring-1 ring-surface-ring"
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={onKeyDown}
            >
              <div className="flex items-center gap-3 border-b border-line px-4">
                <SearchIcon className="h-4 w-4 shrink-0 text-neutral-60" />
                <input
                  ref={input}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Ask a question or type a word"
                  className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-neutral-40"
                  role="combobox"
                  aria-expanded={hits.length > 0}
                  aria-controls="help-search-results"
                  aria-activedescendant={hits[cursor] ? `help-hit-${cursor}` : undefined}
                />
                <button type="button" onClick={() => setOpen(false)} className="rounded border border-line px-1.5 text-[11px] text-neutral-60">
                  Esc
                </button>
              </div>
              <div id="help-search-results" role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
                {q.trim() === "" ? (
                  <p className="px-3 py-6 text-center text-sm text-neutral-60">Try “vesting”, “strike price” or “leave”.</p>
                ) : hits.length === 0 ? (
                  <div className="px-3 py-6 text-center text-sm">
                    <p className="text-foreground">Nothing found for “{q}”</p>
                    <p className="mt-1 text-neutral-60">Try fewer words, or ask the assistant at the bottom right.</p>
                  </div>
                ) : (
                  hits.map(({ doc }, i) => (
                    <button
                      key={doc.route}
                      id={`help-hit-${i}`}
                      role="option"
                      aria-selected={i === cursor}
                      type="button"
                      onMouseMove={() => setCursor(i)}
                      onClick={() => go(doc.route)}
                      className={cn("flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left", i === cursor && "bg-neutral-5")}
                    >
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-neutral-60" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-foreground">{doc.title}</span>
                        <span className="block text-xs text-neutral-60">{doc.topic}</span>
                        <span className="mt-1 block text-[13px] leading-snug text-neutral-70">
                          <Snippet text={doc.text} query={q} />
                        </span>
                      </span>
                      {i === cursor && <CornerDownLeft className="mt-0.5 h-4 w-4 shrink-0 text-neutral-40" />}
                    </button>
                  ))
                )}
              </div>
              <div className="flex gap-4 border-t border-line px-4 py-2 text-[11px] text-neutral-60">
                <span>↑↓ to move</span>
                <span>↵ to open</span>
                <span>Esc to close</span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** The big field on the help home page. Typing opens the dialog with what was typed. */
export function HeroSearch({ chips }: { chips: { label: string; query?: string; href?: string }[] }) {
  const [q, setQ] = useState("");
  const router = useRouter();
  return (
    <div className="w-full">
      <form
        className="mx-auto flex h-14 w-full max-w-xl items-center gap-3 rounded-full bg-white pl-5 pr-2 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault();
          openHelpSearch(q);
        }}
      >
        <SearchIcon className="h-5 w-5 shrink-0 text-neutral-60" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask a question or type a word"
          aria-label="Search the help center"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-neutral-100 outline-none placeholder:text-neutral-60"
        />
        <button type="submit" className="h-10 rounded-full bg-secondary-80 px-5 text-sm font-semibold text-neutral-100 hover:bg-secondary-60">
          Search
        </button>
      </form>
      <ul className="mt-4 flex flex-wrap justify-center gap-2">
        {chips.map((c) => (
          <li key={c.label}>
            <button
              type="button"
              onClick={() => (c.href ? router.push(c.href) : openHelpSearch(c.query || c.label))}
              className="rounded-full bg-white/15 px-3 py-1 text-xs font-medium text-white ring-1 ring-white/20 backdrop-blur hover:bg-white/25"
            >
              {c.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
