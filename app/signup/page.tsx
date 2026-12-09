import Link from "next/link";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { isHostedMode } from "@/lib/tenant";

// Hosted only. Step 1 of onboarding: prove the email (magic link, or Google), then /onboarding
// creates the company with this person as owner.
export default function SignupPage() {
  if (!isHostedMode()) redirect("/login");
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <h1 className="font-display text-2xl font-semibold text-foreground">Start your cap table</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Free for startups. Upload your Excel cap table or grant letters, review, done.
          </p>
        </div>
        <Card>
          <CardHeader className="text-center">
            <CardTitle className="text-lg">Create your account</CardTitle>
            <CardDescription>We email you a link. No password.</CardDescription>
          </CardHeader>
          <CardContent>
            <LoginForm next="/onboarding" mode="signup" />
          </CardContent>
        </Card>
        <ul className="text-xs text-muted-foreground mt-6 space-y-1">
          <li>Each company is isolated: nobody outside it sees its data.</li>
          <li>Owners and admins add a second factor (Face ID, Touch ID or an authenticator app) before they apply changes.</li>
          <li>Employees only see their own grants.</li>
        </ul>
        <p className="text-center text-sm text-muted-foreground mt-6">
          Already have an account?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
