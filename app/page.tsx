import { redirect } from "next/navigation";
import { getUser } from "@/lib/supabase/server";

export default async function HomePage() {
  const user = await getUser();

  if (!user) {
    // Not logged in - go to login
    redirect("/login");
  }

  // Logged in - go to dashboard (it will handle showing form if no data)
  redirect("/dashboard");
}
