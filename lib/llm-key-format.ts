// Format check of a company's own model key, per provider (the providers lib/import/llm.server.ts
// supports). No live call: a key with the right shape can still be revoked, the import then says so.
// Pure, client-safe (no key is ever logged or returned).

export type KeyProvider = "anthropic" | "openai" | "gateway";

const RULES: Record<KeyProvider, { re: RegExp; hint: string }> = {
  // sk-ant-api03-..., sk-ant-admin01-...
  anthropic: { re: /^sk-ant-[A-Za-z0-9_-]{20,300}$/, hint: "An Anthropic key starts with sk-ant-." },
  // sk-..., sk-proj-..., sk-svcacct-... (never an Anthropic key)
  openai: { re: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/, hint: "An OpenAI key starts with sk- (sk-proj- for project keys)." },
  // Vercel AI Gateway API key
  gateway: { re: /^vck_[A-Za-z0-9_-]{20,300}$/, hint: "A Vercel AI Gateway key starts with vck_." },
};

/** null when the key has the provider's shape, else a message to show. */
export function llmKeyProblem(provider: KeyProvider, key: string): string | null {
  const k = key.trim();
  if (!k) return "Paste the API key.";
  if (/\s/.test(k)) return "The key must not contain spaces or line breaks.";
  const rule = RULES[provider];
  if (rule.re.test(k)) return null;
  // A key of another provider pasted under the wrong one.
  const other = (Object.keys(RULES) as KeyProvider[]).find((p) => p !== provider && RULES[p].re.test(k));
  if (other) return `This looks like ${other === "gateway" ? "a Vercel AI Gateway" : other === "openai" ? "an OpenAI" : "an Anthropic"} key. Pick that provider, or paste your ${provider === "gateway" ? "Vercel AI Gateway" : provider === "openai" ? "OpenAI" : "Anthropic"} key.`;
  return `That does not look like a valid key. ${rule.hint}`;
}
