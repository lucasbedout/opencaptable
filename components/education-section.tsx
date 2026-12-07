"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import {
  BookOpen,
  ArrowRight,
  Shield,
  Clock,
  DollarSign,
  Sparkles,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useBrand } from "@/components/company-brand";
import { helpLink } from "@/lib/public-help";

const quickLinks = [
  {
    icon: Shield,
    title: "BSPCE & BSA",
    description: "Understand your equity type",
    href: "the-basics/bspce-explained",
    color: "bg-allo-primary",
  },
  {
    icon: Clock,
    title: "Vesting",
    description: "How you earn shares over time",
    href: "the-basics/vesting-explained",
    color: "bg-allo-tertiary",
  },
  {
    icon: DollarSign,
    title: "Strike Price",
    description: "What you pay to exercise",
    href: "the-basics/strike-price",
    color: "bg-allo-gold",
  },
];

export function EducationSection({ equityType }: { equityType: "BSPCE" | "BSA" | "SO" }) {
  // Article paths are relative to the help center root (in-app /help, or the public site when hosted).
  const { helpUrl } = useBrand();
  const primaryLink = equityType === "BSPCE"
    ? "the-basics/bspce-explained"
    : "the-basics/bsa-explained";

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.7 }}
    >
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {/* Header with gradient */}
          <div className="bg-primary-light p-6 border-b border-line">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-action p-2.5 shadow-xs ring-1 ring-inset ring-fill-edge">
                  <BookOpen className="h-5 w-5 text-primary-foreground" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-semibold text-foreground">
                    Learn About Your Equity
                  </h3>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Everything you need to know about {equityType}, vesting, and more
                  </p>
                </div>
              </div>
              <Link href={helpUrl}>
                <Button variant="gradient" size="sm">
                  <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                  Help Center
                  <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
                </Button>
              </Link>
            </div>
          </div>

          {/* Quick Links Grid */}
          <div className="p-6">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-4">
              Popular Topics
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              {quickLinks.map((link, index) => (
                <Link
                  key={link.title}
                  href={helpLink(helpUrl, link.href)}
                  className="group"
                >
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.8 + index * 0.1 }}
                    className="relative rounded-xl border border-border p-4 hover:border-primary-medium hover:shadow-md transition-all bg-card"
                  >
                    <div className={`inline-flex rounded-lg ${link.color} p-2 mb-3`}>
                      <link.icon className="h-4 w-4 text-white" />
                    </div>
                    <h4 className="text-sm font-medium text-foreground group-hover:text-primary-text transition-colors">
                      {link.title}
                    </h4>
                    <p className="text-xs text-muted-foreground mt-1">
                      {link.description}
                    </p>
                    <ArrowRight className="absolute top-4 right-4 h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 group-hover:translate-x-1 transition-all" />
                  </motion.div>
                </Link>
              ))}
            </div>

            {/* Bottom CTA */}
            <div className="mt-6 flex items-center justify-between rounded-xl bg-muted/50 p-4 border border-border">
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-primary/10 p-2">
                  <Sparkles className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Have questions?
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Ask our AI assistant or browse 20+ articles
                  </p>
                </div>
              </div>
              <Link href={helpLink(helpUrl, primaryLink)}>
                <Button variant="outline" size="sm">
                  Read about {equityType}
                  <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
                </Button>
              </Link>
            </div>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
