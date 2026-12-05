"use client";

import { createContext, useContext } from "react";
import type { CompanyFacts } from "@/lib/company-facts";

const CompanyFactsContext = createContext<CompanyFacts | null>(null);

/** Company facts are loaded server-side from the DB and handed to the client tree. */
export function CompanyFactsProvider({ facts, children }: { facts: CompanyFacts; children: React.ReactNode }) {
  return <CompanyFactsContext.Provider value={facts}>{children}</CompanyFactsContext.Provider>;
}

export function useCompanyFacts(): CompanyFacts {
  const facts = useContext(CompanyFactsContext);
  if (!facts) throw new Error("useCompanyFacts must be used inside <CompanyFactsProvider>");
  return facts;
}
