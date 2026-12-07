import { describe, expect, it } from "vitest";
import { friendlyDbError, friendlyStorageError, looksBlockedUpstream, looksLikeHtml } from "./storage-errors";

const CLOUDFLARE =
  "<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>";

describe("friendlyDbError", () => {
  it("turns a Cloudflare block page into a clean 4xx message (QA: ' OR 1=1 --)", () => {
    expect(looksLikeHtml(CLOUDFLARE)).toBe(true);
    expect(looksBlockedUpstream(CLOUDFLARE)).toBe(true);
    const f = friendlyDbError({ message: CLOUDFLARE });
    expect(f.kind).toBe("invalid_input");
    expect(f.message).not.toMatch(/</);
    expect(f.message).toMatch(/firewall/i);
  });

  it("maps any other HTML answer to unavailable, without the HTML", () => {
    const f = friendlyDbError({ message: "<html><body>502 Bad Gateway</body></html>" });
    expect(f.kind).toBe("unavailable");
    expect(f.message).not.toMatch(/</);
  });

  it("maps Postgres codes and hides raw messages", () => {
    expect(friendlyDbError({ code: "23505", message: 'duplicate key value violates unique constraint "x"' }).kind).toBe("conflict");
    expect(friendlyDbError({ code: "23503", message: "fk" }).kind).toBe("invalid_input");
    expect(friendlyDbError({ code: "23514", message: "check" }).kind).toBe("invalid_input");
    const generic = friendlyDbError({ code: "XX000", message: "relation public.secret_table does not exist" });
    expect(generic.kind).toBe("internal");
    expect(generic.message).not.toMatch(/secret_table/);
    expect(friendlyDbError({ code: "P0001", message: "documents is append-only (DELETE blocked)" }).message).toMatch(/append-only/);
    expect(friendlyDbError(null).kind).toBe("internal");
  });
});

describe("friendlyStorageError", () => {
  it("never echoes the raw storage message", () => {
    const f = friendlyStorageError({ message: "new row violates row-level security policy for table objects", statusCode: "403" });
    expect(f.message).not.toMatch(/row-level|objects/);
    expect(f.kind).toBe("internal");
  });

  it("maps size, type, duplicate and missing objects", () => {
    expect(friendlyStorageError({ message: "Payload too large", statusCode: "413" }).kind).toBe("invalid_input");
    expect(friendlyStorageError({ message: "mime type text/html is not supported" }).kind).toBe("invalid_input");
    expect(friendlyStorageError({ message: "The resource already exists", statusCode: "409" }).kind).toBe("conflict");
    expect(friendlyStorageError({ message: "Object not found", statusCode: "404" }).kind).toBe("not_found");
    expect(friendlyStorageError({ message: CLOUDFLARE }).kind).toBe("unavailable");
  });
});
