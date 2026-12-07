import "server-only";

// PostgREST returns at most `max_rows` rows per request (1000 in supabase/config.toml): a plain
// select on a large register would silently stop there and every derived figure would be wrong.
// Read page by page, in a stable order, until a short page.
export const PAGE = 1000;

export async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}
