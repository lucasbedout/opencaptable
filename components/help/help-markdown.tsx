import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import { cn } from "@/lib/cn";

/** Renders one help article on the server. Heading ids match lib/help.server.ts (github-slugger). */
export function HelpMarkdown({ body }: { body: string }) {
  return (
    <div className="text-[15px] leading-7 text-neutral-80">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSlug]}
        components={{
          h1: ({ children, id }) => <h2 id={id} className="mt-10 mb-3 scroll-mt-24 font-display text-2xl font-semibold text-foreground">{children}</h2>,
          h2: ({ children, id }) => <h2 id={id} className="mt-10 mb-3 scroll-mt-24 font-display text-2xl font-semibold text-foreground first:mt-0">{children}</h2>,
          h3: ({ children, id }) => <h3 id={id} className="mt-8 mb-2 scroll-mt-24 text-lg font-semibold text-foreground">{children}</h3>,
          h4: ({ children, id }) => <h4 id={id} className="mt-6 mb-2 scroll-mt-24 font-semibold text-foreground">{children}</h4>,
          p: ({ children }) => <p className="mb-4">{children}</p>,
          ul: ({ children }) => <ul className="mb-4 list-disc space-y-1.5 pl-6 marker:text-neutral-40">{children}</ul>,
          ol: ({ children }) => <ol className="mb-4 list-decimal space-y-1.5 pl-6 marker:text-neutral-60">{children}</ol>,
          strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
          a: ({ href = "", children }) =>
            href.startsWith("/") ? (
              <Link href={href} className="font-medium text-action underline decoration-primary-30 underline-offset-4 hover:decoration-current">{children}</Link>
            ) : (
              <a href={href} target="_blank" rel="noreferrer" className="font-medium text-action underline decoration-primary-30 underline-offset-4 hover:decoration-current">{children}</a>
            ),
          blockquote: ({ children }) => (
            <blockquote className="my-6 rounded-xl border border-line bg-neutral-5 px-5 py-4 text-neutral-80 [&>p:last-child]:mb-0">{children}</blockquote>
          ),
          code: ({ className, children }) =>
            className ? (
              <code className={cn("block overflow-x-auto p-4 font-mono text-sm", className)}>{children}</code>
            ) : (
              <code className="rounded-md bg-neutral-5 px-1.5 py-0.5 font-mono text-[13px] text-foreground">{children}</code>
            ),
          pre: ({ children }) => <pre className="mb-4 overflow-hidden rounded-xl border border-line bg-neutral-5">{children}</pre>,
          table: ({ children }) => (
            <div className="mb-6 overflow-x-auto rounded-xl border border-line">
              <table className="w-full border-collapse text-sm tabular-nums">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-neutral-5">{children}</thead>,
          th: ({ children }) => <th className="border-b border-line px-4 py-2.5 text-left font-semibold text-foreground">{children}</th>,
          td: ({ children }) => <td className="border-b border-line px-4 py-2.5 align-top text-neutral-80 [tr:last-child_&]:border-b-0">{children}</td>,
          hr: () => <hr className="my-10 border-line" />,
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}
