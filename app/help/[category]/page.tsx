import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticleRows, Crumbs } from "@/components/help/help-rows";
import { TopicIcon } from "@/components/help/icons";
import { topicBySlug, topics } from "@/lib/help.server";

type Props = { params: Promise<{ category: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => topics().map((t) => ({ category: t.slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const topic = topicBySlug((await params).category);
  return topic ? { title: `${topic.title} | Help center` } : {};
}

export default async function TopicPage({ params }: Props) {
  const topic = topicBySlug((await params).category);
  if (!topic) notFound();
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 lg:px-10">
      <Crumbs items={[{ name: "Help center", href: "/help" }, { name: topic.title, href: topic.route }]} />
      <div className="mb-8 flex items-center gap-4">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-neutral-5">
          <TopicIcon name={topic.icon} className="h-5 w-5 text-neutral-80" />
        </span>
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">{topic.title}</h1>
          <p className="text-sm text-neutral-60">
            {topic.articles.length} article{topic.articles.length === 1 ? "" : "s"}
          </p>
        </div>
      </div>
      <ArticleRows articles={topic.articles} />
    </div>
  );
}
