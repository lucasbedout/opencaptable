import Link from "next/link";
import { LoginForm } from "@/components/auth/login-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { appConfig } from "@/lib/app-config";
import { BrandMark } from "@/components/brand-mark";
import { isHostedMode } from "@/lib/tenant";

function safeNext(raw: string | undefined): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/dashboard";
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const params = await searchParams;
  const hosted = isHostedMode();
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <BrandMark size={48} className="rounded-lg mb-4 mx-auto" />
          <h1 className="font-display text-2xl font-semibold text-foreground">
            {hosted ? "Open Cap Table" : `${appConfig().companyShortName} Equity Dashboard`}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {hosted ? "Your equity, your company's cap table" : `Track your equity at ${appConfig().companyName}`}
          </p>
        </div>

        <Card>
          <CardHeader className="text-center">
            <CardTitle className="text-lg">Sign in</CardTitle>
            <CardDescription>Enter your email to receive a magic link</CardDescription>
          </CardHeader>
          <CardContent>
            {params.error && (
              <p className="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm">{params.error.slice(0, 200)}</p>
            )}
            <LoginForm next={safeNext(params.next)} />
          </CardContent>
        </Card>

        {hosted ? (
          <p className="text-center text-sm text-muted-foreground mt-6">
            New company?{" "}
            <Link href="/signup" className="text-primary hover:underline">
              Create a free account
            </Link>
          </p>
        ) : (
          <p className="text-center text-xs text-muted-foreground mt-6">Your data is stored securely and only accessible to you</p>
        )}
      </div>
    </main>
  );
}
