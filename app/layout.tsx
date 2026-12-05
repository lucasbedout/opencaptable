import type { Metadata } from "next";
import localFont from "next/font/local";
import { ThemeProvider } from "@/components/theme-provider";
import { AuthProvider } from "@/components/auth/auth-provider";
import "./globals.css";
import { appConfig } from "@/lib/app-config";

// Inter for all text, titles included. Self-hosted (OFL) so builds never depend on Google Fonts.
const inter = localFont({
  variable: "--font-inter",
  src: "./fonts/Inter-Variable.woff2",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: `${appConfig().companyShortName} Equity Dashboard`,
  description: `Track and understand your equity at ${appConfig().companyName}`,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${inter.variable} antialiased min-h-screen`}
        suppressHydrationWarning
      >
        <ThemeProvider
          attribute={["class", "data-theme"]}
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <AuthProvider>{children}</AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
