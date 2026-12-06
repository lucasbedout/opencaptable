// The company's own model key for reading PDF grant letters.
//   GET    -> { provider, hint, usage, limits }   (admins; the key itself is never returned)
//   POST   { provider: "anthropic" | "openai" | "gateway", apiKey }   (owner)
//   DELETE                                                             (owner) -> back to the free default
// Stored AES-256-GCM encrypted (SECRETS_ENCRYPTION_KEY), bound to the company id.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin } from "@/lib/admin-guard";
import { encryptSecret, secretsConfigured } from "@/lib/secrets.server";
import { FREE_LIMITS } from "@/lib/import/llm.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const db = auth.ctx.db;
  const period = new Date().toISOString().slice(0, 7) + "-01";
  const [{ data: secret }, { data: usage }] = await Promise.all([
    db.from("company_secrets").select("provider, key_hint, updated_at").maybeSingle(),
    db.from("company_usage").select("documents, pages").eq("period", period).maybeSingle(),
  ]);
  return NextResponse.json({
    provider: secret?.provider ?? null,
    hint: secret ? `...${secret.key_hint}` : null,
    updatedAt: secret?.updated_at ?? null,
    usage: usage ?? { documents: 0, pages: 0 },
    limits: FREE_LIMITS,
    canManage: auth.ctx.role === "owner",
  });
}

export async function POST(request: Request) {
  const auth = await requireAdmin({ owner: true });
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`llm-key:${auth.ctx.companyId}`, 10, 3600);
  if (limited) return limited;
  if (!secretsConfigured()) return NextResponse.json({ error: "The server has no SECRETS_ENCRYPTION_KEY: keys cannot be stored." }, { status: 503 });
  let body: { provider?: unknown; apiKey?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const provider = body.provider;
  if (provider !== "anthropic" && provider !== "openai" && provider !== "gateway")
    return NextResponse.json({ error: "provider: anthropic, openai or gateway" }, { status: 400 });
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (apiKey.length < 20 || apiKey.length > 400 || /\s/.test(apiKey)) return NextResponse.json({ error: "That does not look like an API key." }, { status: 400 });

  const { error } = await auth.ctx.db.from("company_secrets").upsert(
    {
      provider,
      ciphertext: encryptSecret(apiKey, auth.ctx.companyId),
      key_hint: apiKey.slice(-4),
      updated_by: auth.actor,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id" }
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ provider, hint: `...${apiKey.slice(-4)}` });
}

export async function DELETE() {
  const auth = await requireAdmin({ owner: true });
  if ("response" in auth) return auth.response;
  const { error } = await auth.ctx.db.from("company_secrets").delete();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
