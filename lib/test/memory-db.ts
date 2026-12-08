import type { TenantDb } from "@/lib/tenant-db";

// An in-memory stand-in for tenantDb(companyId) in unit tests: tables are arrays, every query is
// filtered by company_id like the real wrapper, inserts are stamped with it. Supports the builder
// calls the webhook code uses (select, insert, update, eq, neq, is, lte, order, limit, single,
// maybeSingle, await).

type Row = Record<string, unknown>;

/** Column defaults the database would fill on insert, per table (like the migration's DEFAULTs). */
const DEFAULTS: Record<string, Row> = {
  webhook_endpoints: { active: true, failure_count: 0, description: null, disabled_at: null, disabled_reason: null },
  webhook_deliveries: { status: "pending", attempts: 0 },
};

export function memoryDb(companyId: string, tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [(r) => r.company_id === companyId];
    let op: { kind: "select" } | { kind: "update"; values: Row } | { kind: "insert"; values: Row } = { kind: "select" };
    let limit = Infinity;
    let columns: string[] | null = null;
    const pick = (r: Row) => (columns ? Object.fromEntries(columns.map((c) => [c, r[c]])) : { ...r });
    const rows = () => (tables[table] ??= []);
    const matching = () => rows().filter((r) => filters.every((f) => f(r)));
    const run = () => {
      if (op.kind === "insert") {
        const row = { id: `${table}-${rows().length + 1}`, ...DEFAULTS[table], ...op.values, company_id: companyId };
        rows().push(row);
        return { data: [pick(row)], error: null };
      }
      const hit = matching().slice(0, limit);
      if (op.kind === "update") for (const r of hit) Object.assign(r, op.values);
      return { data: hit.map(pick), error: null, count: hit.length };
    };
    const b: Record<string, unknown> = {
      select: (cols?: string) => {
        if (cols && cols !== "*") columns = cols.split(",").map((c) => c.trim());
        return b;
      },
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), b),
      insert: (values: Row) => ((op = { kind: "insert", values }), b),
      update: (values: Row) => ((op = { kind: "update", values }), b),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
      lte: (c: string, v: string) => (filters.push((r) => typeof r[c] === "string" && (r[c] as string) <= v), b),
      order: () => b,
      limit: (n: number) => ((limit = n), b),
      maybeSingle: async () => {
        const r = run();
        return { data: r.data[0] ?? null, error: null };
      },
      single: async () => {
        const r = run();
        return { data: r.data[0], error: null };
      },
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  };
  return { companyId, from } as unknown as TenantDb;
}
