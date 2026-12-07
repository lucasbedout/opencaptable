"use client";

import { createContext, useContext } from "react";
import { appConfig, type AppConfig } from "@/lib/app-config";

// The active company's name and money format, passed from the server (lib/brand.server.ts).
// Outside a provider (login, public pages) it falls back to the deployment config.

export type Brand = Pick<AppConfig, "companyName" | "companyShortName" | "currency" | "locale" | "logoPath" | "appUrl"> & {
  /** Help center root: "/help" (self-host) or the public site (hosted). See lib/public-help.ts. */
  helpUrl: string;
};

const BrandContext = createContext<Brand | null>(null);

export function CompanyBrandProvider({ brand, children }: { brand: Brand; children: React.ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

export function useBrand(): Brand {
  return useContext(BrandContext) ?? { ...appConfig(), helpUrl: "/help" };
}
