import Link from "next/link";
import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import { HeroSearch } from "@/components/help/help-search";
import { TopicIcon } from "@/components/help/icons";
import { appConfig } from "@/lib/app-config";
import { articleAt, topics } from "@/lib/help.server";

export const metadata: Metadata = { title: "Help center" };

// The three cards under the hero: where most people start.
const START = [
  ["the-basics", "what-is-equity"],
  ["the-basics", "vesting-explained"],
  ["when-you-leave", "what-happens-when-you-leave"],
] as const;

export default function HelpHome() {
  const all = topics();
  const start = START.map(([t, s]) => articleAt(t, s)).filter((a) => a !== undefined);
  const realTalk = all.find((t) => t.slug === "real-talk");

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 lg:px-8">
      <section className="relative overflow-hidden rounded-3xl bg-allo-brand-dark px-6 pb-24 pt-14 text-center text-white sm:px-12">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.18]"
          style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.6) 1px, transparent 1px)", backgroundSize: "14px 14px" }}
        />
        <div className="relative">
          <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">Help center</h1>
          <p className="mx-auto mt-3 max-w-lg text-[15px] text-white/80">
            How your equity at {appConfig().companyName} works: grants, vesting, strike price, leaving, exits.
          </p>
          <div className="mt-8">
            <HeroSearch
              chips={[
                { label: "Vesting", query: "vesting" },
                { label: "Strike price", query: "strike price" },
                { label: "Leaving", query: "leave" },
                { label: "Glossary", href: "/help/glossary/glossary-terms" },
              ]}
            />
          </div>
        </div>
      </section>

      {start.length > 0 && (
        <section className="relative -mt-14 grid gap-4 px-2 sm:grid-cols-3 sm:px-6">
          {start.map((a) => (
            <Link
              key={a.route}
              href={a.route}
              className="group flex flex-col rounded-2xl border border-line bg-card p-5 shadow-md transition-shadow hover:shadow-lg"
            >
              <span className="flex items-start justify-between">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line">
                  <TopicIcon name={all.find((t) => t.slug === a.topic)?.icon || ""} className="h-4 w-4 text-neutral-80" />
                </span>
                <ChevronRight className="h-4 w-4 text-neutral-40 transition-transform group-hover:translate-x-0.5" />
              </span>
              <span className="mt-6 font-display text-lg font-semibold text-foreground">{a.title}</span>
              <span className="mt-1 text-sm text-neutral-70">{a.description}</span>
            </Link>
          ))}
        </section>
      )}

      <section className="mt-14">
        <h2 className="mb-4 font-display text-2xl font-semibold text-foreground">Browse by topic</h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          {all.map((t) => (
            <li key={t.slug}>
              <Link href={t.route} className="group flex items-center gap-4 rounded-2xl border border-line bg-card p-4 hover:bg-neutral-5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-5 group-hover:bg-background">
                  <TopicIcon name={t.icon} className="h-5 w-5 text-neutral-80" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-foreground">{t.title}</span>
                  <span className="block text-sm text-neutral-60">
                    {t.articles.length} article{t.articles.length === 1 ? "" : "s"}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 text-neutral-40 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {realTalk && realTalk.articles.length > 0 && (
        <section className="mt-14">
          <h2 className="mb-4 font-display text-2xl font-semibold text-foreground">Common questions</h2>
          <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {realTalk.articles.map((a) => (
              <details key={a.route} className="group bg-card">
                <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 font-medium text-foreground hover:bg-neutral-5 [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="h-4 w-4 shrink-0 text-neutral-60 transition-transform group-open:rotate-90" />
                  {a.title}
                </summary>
                <div className="px-5 pb-4 pl-12 text-sm text-neutral-70">
                  <p>{a.description}</p>
                  <Link href={a.route} className="mt-2 inline-block font-medium text-action hover:underline">
                    Read the article
                  </Link>
                </div>
              </details>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
