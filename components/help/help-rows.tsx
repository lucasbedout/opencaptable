import Link from "next/link";
import { ChevronRight } from "lucide-react";

/** Breadcrumb above a help page. The last crumb is the page itself. */
export function Crumbs({ items }: { items: { name: string; href: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-[13px] text-neutral-60">
      <ol className="flex flex-wrap items-center gap-1.5">
        {items.map((c, i) => (
          <li key={c.href} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden>/</span>}
            {i < items.length - 1 ? (
              <Link href={c.href} className="hover:text-foreground">{c.name}</Link>
            ) : (
              <span aria-current="page" className="text-neutral-80">{c.name}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A list of articles, one row each: title, summary, arrow. */
export function ArticleRows({ articles }: { articles: { route: string; title: string; description: string }[] }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
      {articles.map((a) => (
        <li key={a.route}>
          <Link href={a.route} className="group flex items-center gap-4 bg-card px-5 py-4 hover:bg-neutral-5">
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground">{a.title}</span>
              {a.description && <span className="mt-0.5 block text-sm text-neutral-60">{a.description}</span>}
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-neutral-40 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
