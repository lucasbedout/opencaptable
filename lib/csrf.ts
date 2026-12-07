// CSRF decision for cookie-authenticated mutations (POST, PUT, PATCH, DELETE). Pure, so it is tested.
//
// 1. An Origin that exactly matches an allowed origin: allowed.
// 2. Origin missing or "null": some browsers send "null" (privacy settings, referrer policies,
//    pages restored from cache). Allowed only when the browser itself says the request is
//    same-origin (Sec-Fetch-Site, which pages cannot set). With neither header (old clients,
//    server-side fetches without cookies) the old rule stands: a missing Origin is allowed.
// 3. Anything else (another site): refused.
export function csrfAllowed(origin: string | null, secFetchSite: string | null, allowed: string[]): boolean {
  if (origin && origin !== "null") return allowed.includes(origin);
  if (secFetchSite) return secFetchSite === "same-origin" || secFetchSite === "none";
  return origin === null;
}
