import { LoadingState } from "@/components/VisitorState";

export default function Loading() {
  return <main className="visitor-container py-12 sm:py-16"><h1 className="mb-6 text-3xl font-semibold">Loading page</h1><LoadingState>Loading content…</LoadingState></main>;
}
