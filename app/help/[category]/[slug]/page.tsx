import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HelpMarkdown } from "@/components/help/help-markdown";
import { HelpToc } from "@/components/help/help-toc";
import { ArticleRows, Crumbs } from "@/components/help/help-rows";
import { allArticles, articleAt, neighbours, topicBySlug } from "@/lib/help.server";

type Props = { params: Promise<{ category: string; slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => allArticles().map((a) => ({ category: a.topic, slug: a.slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category, slug } = await params;
  const article = articleAt(category, slug);
  return article ? { title: `${article.title} | Help center`, description: article.description } : {};
}

export default async function ArticlePage({ params }: Props) {
  const { category, slug } = await params;
  const topic = topicBySlug(category);
  const article = articleAt(category, slug);
  if (!topic || !article) notFound();
  const { prev, next } = neighbours(article);
  const siblings = topic.articles.filter((a) => a.route !== article.route && a.route !== prev?.route && a.route !== next?.route).slice(0, 4);

  return (
    <div className="flex">
      <div className="min-w-0 flex-1 px-4 py-10 lg:px-12">
        <div className="mx-auto max-w-[720px]">
          <header className="mb-8 border-b border-line pb-8">
            <Crumbs
              items={[
                { name: "Help center", href: "/help" },
                { name: topic.title, href: topic.route },
                { name: article.title, href: article.route },
              ]}
            />
            <h1 className="font-display text-4xl font-semibold tracking-tight text-foreground">{article.title}</h1>
            {article.description && <p className="mt-3 text-lg text-neutral-70">{article.description}</p>}
          </header>

          <article>
            <HelpMarkdown body={article.body} />
          </article>

          {siblings.length > 0 && (
            <section className="mt-14">
              <h2 className="mb-4 font-display text-xl font-semibold text-foreground">In this topic</h2>
              <ArticleRows articles={siblings} />
            </section>
          )}

          {(prev || next) && (
            <nav aria-label="Previous and next article" className="mt-10 grid gap-3 sm:grid-cols-2">
              {prev ? (
                <Link href={prev.route} className="rounded-2xl border border-line px-5 py-4 hover:bg-neutral-5">
                  <span className="block text-xs text-neutral-60">Previous</span>
                  <span className="mt-0.5 block font-medium text-foreground">{prev.title}</span>
                </Link>
              ) : (
                <span />
              )}
              {next && (
                <Link href={next.route} className="rounded-2xl border border-line px-5 py-4 text-right hover:bg-neutral-5">
                  <span className="block text-xs text-neutral-60">Next</span>
                  <span className="mt-0.5 block font-medium text-foreground">{next.title}</span>
                </Link>
              )}
            </nav>
          )}
        </div>
      </div>

      {article.headings.length > 1 && (
        <aside className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-60 shrink-0 overflow-y-auto py-10 pr-6 xl:block">
          <HelpToc headings={article.headings} />
        </aside>
      )}
    </div>
  );
}
