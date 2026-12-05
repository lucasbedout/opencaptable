import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AskAI } from "@/components/help/ask-ai";
import { HelpNav, HelpMenuButton } from "@/components/help/help-nav";
import { HelpSearch } from "@/components/help/help-search";
import { ThemeToggle } from "@/components/theme-toggle";
import { BrandMark } from "@/components/brand-mark";
import { nav, searchDocs } from "@/lib/help.server";

// Layout of the help center, after withallo.com/help: a bar with search, the topics on the left,
// the article in the middle, "On this page" on the right. Articles live in content/help.
export default function HelpLayout({ children }: { children: React.ReactNode }) {
  const topics = nav();
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-40 border-b border-line bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 lg:px-6">
          <HelpMenuButton topics={topics} />
          <Link href="/help" className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <span className="text-sm font-semibold text-foreground">Help center</span>
          </Link>
          <Link
            href="/dashboard"
            className="ml-2 hidden items-center gap-1.5 border-l border-line pl-4 text-sm text-neutral-70 hover:text-foreground md:flex"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            My equity
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <HelpSearch docs={searchDocs()} />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1440px]">
        <aside
          data-help-scroll
          className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-64 shrink-0 overflow-y-auto border-r border-line px-3 py-6 lg:block"
        >
          <HelpNav topics={topics} />
        </aside>
        <main className="min-w-0 flex-1">{children}</main>
      </div>

      <AskAI />
    </div>
  );
}
