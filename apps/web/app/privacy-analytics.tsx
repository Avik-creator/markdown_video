"use client";

import { Analytics } from "@vercel/analytics/next";
import { usePathname } from "next/navigation";
import { beforeSendAnalyticsEvent } from "@/lib/analytics";

/**
 * Privacy-preserving wrapper around Vercel Analytics. It exists because the
 * root layout is a server component and function props (like `beforeSend`)
 * are not serializable across the server/client boundary — the middleware has
 * to be attached inside a client component.
 *
 * The beforeSend middleware strips the query string and hash fragment from
 * every reported URL so inline share links (?md=<full document>) can never
 * leak user markdown into analytics events. Embed pages are not reported at
 * all: their path contains the project ID, which is enough to open the project.
 */
export function PrivacyAnalytics() {
  const pathname = usePathname();
  if (pathname === "/embed" || pathname?.startsWith("/embed/")) return null;
  return <Analytics beforeSend={beforeSendAnalyticsEvent} />;
}
