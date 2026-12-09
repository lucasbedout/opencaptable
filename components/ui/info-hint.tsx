import { Info } from "lucide-react";
import { Hint } from "@/components/ui/hint";

/** An info icon that shows a definition or caveat on hover or focus, for detail that need not stay on screen. */
export function InfoHint({ text, align }: { text: string; align?: "center" | "end" }) {
  return (
    <Hint text={text} align={align} className="text-muted-foreground">
      <Info className="h-3.5 w-3.5" aria-label="More information" />
    </Hint>
  );
}
