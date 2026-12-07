"use client";

import { useEffect } from "react";
import { reportError } from "@/lib/report-error";

// Last resort when the root layout itself fails: plain HTML, no app styles, reports the error.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => reportError(error), [error]);
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", minHeight: "100vh", margin: 0 }}>
        <div style={{ maxWidth: 360, textAlign: "center", padding: 16 }}>
          <h1 style={{ fontSize: 18 }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: "#555" }}>
            Your data is safe. Try again, or sign out and back in.{error.digest ? ` Reference: ${error.digest}` : ""}
          </p>
          <p style={{ display: "flex", gap: 12, justifyContent: "center" }}>
            <button onClick={() => reset()}>Try again</button>
            <a href="/logout">Sign out</a>
          </p>
        </div>
      </body>
    </html>
  );
}
