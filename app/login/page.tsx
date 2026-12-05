import { LoginForm } from "@/components/auth/login-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { appConfig } from "@/lib/app-config";
import { BrandMark } from "@/components/brand-mark";

export default function LoginPage() {
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <BrandMark size={48} className="rounded-lg mb-4 mx-auto" />
          <h1 className="font-display text-2xl font-semibold text-foreground">
            {appConfig().companyShortName} Equity Dashboard
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Track your equity at {appConfig().companyName}
          </p>
        </div>

        <Card>
          <CardHeader className="text-center">
            <CardTitle className="text-lg">Sign in</CardTitle>
            <CardDescription>
              Enter your email to receive a magic link
            </CardDescription>
          </CardHeader>
          <CardContent>
            <LoginForm />
          </CardContent>
        </Card>

        <p className="text-center text-xs text-muted-foreground mt-6">
          Your data is stored securely and only accessible to you
        </p>
      </div>
    </main>
  );
}
