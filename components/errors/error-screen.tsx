"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { reportError } from "@/lib/report-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Shared body of the route error boundaries. Friendly message, a retry that re-renders the
 * segment (and refetches server data), and a way out: sign out works even when the page is broken.
 */
export function ErrorScreen({
  error,
  reset,
  title = "Something went wrong",
}: {
  error: Error & { digest?: string };
  reset: () => void;
  title?: string;
}) {
  const router = useRouter();
  useEffect(() => {
    console.error(error);
    reportError(error);
  }, [error]);

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <CardTitle>{title}</CardTitle>
          <CardDescription>
            This page hit an error. Your data is safe. Try again, and if it keeps happening, sign out and back in.
            {error.digest ? ` Reference: ${error.digest}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <Button
            onClick={() => {
              router.refresh();
              reset();
            }}
          >
            Try again
          </Button>
          {/* A plain link: /logout is a route handler, so it works without any client state. */}
          <a href="/logout" className="text-center text-sm text-muted-foreground hover:underline">
            Sign out
          </a>
        </CardContent>
      </Card>
    </main>
  );
}
