"use client";

import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/VisitorState";

export default function EventsError({ retry }: { retry: () => void }) {
  return <main className="visitor-container py-12 sm:py-16"><PageHeader title="Events unavailable" /><ErrorState title="This page could not be loaded">Please try again. No ticket selection has been submitted.</ErrorState><button type="button" onClick={retry} className="visitor-button mt-6">Try again</button></main>;
}
