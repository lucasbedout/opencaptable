"use client";

import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useBrand } from "@/components/company-brand";
import { cn } from "@/lib/cn";
import { formatTimestamp } from "@/lib/date-only";
import { searchText, type DocumentsByPerson, type PersonDocuments } from "@/lib/documents-by-person";

function initials(name: string): string {
  const words = name.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export function DocumentsByPersonView({ data }: { data: DocumentsByPerson }) {
  const { locale } = useBrand();
  const [query, setQuery] = useState("");
  const all = useMemo(() => [...data.people, data.unlinked], [data]);
  const [selectedKey, setSelectedKey] = useState(() => all[0]?.key);
  const q = searchText(query.trim());
  const shown = q ? data.people.filter((p) => p.search.includes(q)) : all;
  const selected = all.find((p) => p.key === selectedKey) ?? all[0];

  return (
    <div className="grid gap-3.5 md:grid-cols-[220px_minmax(0,1fr)]">
      <Card className="min-w-0 self-start p-2.5">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search people"
          aria-label="Search people"
          className="mb-2 h-9"
        />
        <ul className="space-y-0.5">
          {shown.map((p) => (
            <li key={p.key}>
              <PersonButton person={p} unlinked={p.key === data.unlinked.key} active={p.key === selected?.key} onSelect={() => setSelectedKey(p.key)} />
            </li>
          ))}
        </ul>
      </Card>

      {selected && (
        <Card className="min-w-0 self-start p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex-1 text-[15px] font-semibold">{selected.name}</h2>
            {selected.tags.map((t) => (
              <span key={t} className="rounded-md bg-primary-light px-2 py-0.5 text-[11px] font-medium text-primary-dark">
                {t}
              </span>
            ))}
          </div>
          {selected.groups.map((g) => (
            <section key={g.label}>
              <h3 className={cn("mt-4 mb-1 text-xs", g.missing ? "text-status-warning-dark" : "text-muted-foreground")}>{g.label}</h3>
              <ul>
                {g.rows.map((r, i) => {
                  const cells = (
                    <>
                      <span className="min-w-0">{r.title}</span>
                      <span className="text-muted-foreground" suppressHydrationWarning>
                        {r.date ? formatTimestamp(r.date, locale) : ""}
                      </span>
                      <span className="flex flex-wrap justify-end gap-1 max-sm:col-span-2 max-sm:justify-start">
                        {r.chips.map((c) => (
                          <span
                            key={c}
                            title="Linked to"
                            className="whitespace-nowrap rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {c}
                          </span>
                        ))}
                      </span>
                    </>
                  );
                  const rowCls =
                    "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 border-t border-line py-2 text-[13px] sm:grid-cols-[minmax(0,1fr)_96px_auto]";
                  return (
                    <li key={r.documentId ?? `missing-${i}`}>
                      {r.documentId ? (
                        <a
                          href={`/api/documents/${r.documentId}`}
                          target="_blank"
                          rel="noreferrer"
                          className={cn(rowCls, "-mx-2 rounded-lg px-2 hover:bg-muted")}
                        >
                          {cells}
                        </a>
                      ) : (
                        <div className={rowCls}>{cells}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </Card>
      )}
    </div>
  );
}

function PersonButton({ person, unlinked, active, onSelect }: { person: PersonDocuments; unlinked: boolean; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] hover:bg-muted",
        active && "bg-muted"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex h-7 w-7 flex-none items-center justify-center rounded-full text-[11px] font-semibold",
          unlinked ? "bg-muted text-muted-foreground" : "bg-primary-light text-primary-dark"
        )}
      >
        {unlinked ? "?" : initials(person.name)}
      </span>
      <span className={cn("min-w-0 flex-1 truncate", unlinked && "text-muted-foreground")}>{person.name}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{person.count}</span>
    </button>
  );
}
