import { BookOpen, BookText, Building, DoorOpen, FileText, Gift, MessageCircle, Rocket, CircleHelp } from "lucide-react";

/** Icons a topic can name in content/help/topics.json. Add one here before using it there. */
const ICONS: Record<string, React.ElementType> = { BookOpen, BookText, Building, DoorOpen, FileText, Gift, MessageCircle, Rocket };

export function TopicIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] || CircleHelp;
  return <Icon className={className} aria-hidden />;
}
