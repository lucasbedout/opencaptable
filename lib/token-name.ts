// Agent token names: what the admin form accepts. Same rule as app/api/admin/agents and
// bin/agent-token.mjs: /^[a-z0-9][a-z0-9-]{1,40}$/. Pure, client-safe.

export const TOKEN_NAME_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
export const TOKEN_NAME_MAX = 41;
export const TOKEN_NAME_HINT = "Lowercase letters, digits and dashes, 2 to 41 characters. Example: legal-agent.";

/**
 * Turn what the admin types into a valid-looking name as they type: "Legal Agent" -> "legal-agent",
 * "Grök_Bot!" -> "grok-bot". Keeps one trailing dash so typing "legal-" then "a" works.
 */
export function slugifyTokenName(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "")
    .slice(0, TOKEN_NAME_MAX);
}

/** Null when the name is valid, else a short message for the form. */
export function tokenNameError(name: string): string | null {
  if (!name) return "Enter a name.";
  if (name.length < 2) return "Use at least 2 characters.";
  if (name.length > TOKEN_NAME_MAX) return `Use at most ${TOKEN_NAME_MAX} characters.`;
  if (name.endsWith("-")) return "The name cannot end with a dash.";
  if (!TOKEN_NAME_RE.test(name)) return "Use lowercase letters, digits and dashes only, starting with a letter or digit.";
  return null;
}
