import "server-only";
// The help center reads its articles from content/help: one Markdown file per article, one folder per
// topic, topics.json for the order and icons. Edit a file, open a PR, it ships with the next deploy.
//
// Articles may write {{company}} and {{short}}: they become the company name from configuration.
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import GithubSlugger from "github-slugger";
import { appConfig } from "./app-config";

export type Heading = { id: string; text: string; level: 2 | 3 };
export type Article = {
  topic: string;
  slug: string;
  route: string;
  title: string;
  description: string;
  order: number;
  tags: string[];
  body: string;
  headings: Heading[];
};
export type Topic = { slug: string; title: string; icon: string; route: string; articles: Article[] };
/** What the search box needs, sent to the browser. Help articles hold no company figures. */
export type SearchDoc = { route: string; title: string; description: string; topic: string; headings: string[]; text: string };

const ROOT = path.join(process.cwd(), "content", "help");

function fill(text: string): string {
  const { companyName, companyShortName } = appConfig();
  return text.replaceAll("{{company}}", companyName).replaceAll("{{short}}", companyShortName);
}

/** Same ids as rehype-slug gives the rendered headings (both use github-slugger, in document order). */
function headingsOf(body: string): Heading[] {
  const slugger = new GithubSlugger();
  const out: Heading[] = [];
  let inCode = false;
  for (const line of body.split("\n")) {
    if (line.startsWith("```")) inCode = !inCode;
    if (inCode) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const text = m[2].replace(/[*_`]/g, "");
    const id = slugger.slug(text);
    if (m[1].length === 2 || m[1].length === 3) out.push({ id, text, level: m[1].length as 2 | 3 });
  }
  return out;
}

function load(): Topic[] {
  const order: { slug: string; title: string; icon: string }[] = JSON.parse(
    fs.readFileSync(path.join(ROOT, "topics.json"), "utf8"),
  );
  return order.map((t) => {
    const dir = path.join(ROOT, t.slug);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
    const articles = files
      .map((file): Article => {
        const { data, content } = matter(fs.readFileSync(path.join(dir, file), "utf8"));
        const slug = file.replace(/\.md$/, "");
        if (!data.title) throw new Error(`content/help/${t.slug}/${file}: missing title`);
        const body = fill(content.trim());
        return {
          topic: t.slug,
          slug,
          route: `/help/${t.slug}/${slug}`,
          title: fill(String(data.title)),
          description: fill(String(data.description ?? "")),
          order: Number(data.order ?? 99),
          tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          body,
          headings: headingsOf(body),
        };
      })
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    return { slug: t.slug, title: fill(t.title), icon: t.icon, route: `/help/${t.slug}`, articles };
  });
}

let cache: Topic[] | null = null;
export function topics(): Topic[] {
  if (!cache || process.env.NODE_ENV === "development") cache = load();
  return cache;
}

export const allArticles = () => topics().flatMap((t) => t.articles);
export const topicBySlug = (slug: string) => topics().find((t) => t.slug === slug);
export const articleAt = (topic: string, slug: string) =>
  topicBySlug(topic)?.articles.find((a) => a.slug === slug);

/** Previous and next article across the whole help center, in menu order. */
export function neighbours(article: Article): { prev?: Article; next?: Article } {
  const all = allArticles();
  const i = all.findIndex((a) => a.route === article.route);
  return { prev: all[i - 1], next: all[i + 1] };
}

/** Plain text of an article for search: no Markdown signs, no table rules. */
const plain = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function searchDocs(): SearchDoc[] {
  return topics().flatMap((t) =>
    t.articles.map((a) => ({
      route: a.route,
      title: a.title,
      description: a.description,
      topic: t.title,
      headings: a.headings.map((h) => h.text).concat(a.tags),
      text: plain(a.body),
    })),
  );
}

/** The menu, without article bodies, for the sidebar (a client component). */
export type NavTopic = { slug: string; title: string; icon: string; route: string; articles: { title: string; route: string }[] };
export const nav = (): NavTopic[] =>
  topics().map((t) => ({
    slug: t.slug,
    title: t.title,
    icon: t.icon,
    route: t.route,
    articles: t.articles.map((a) => ({ title: a.title, route: a.route })),
  }));
