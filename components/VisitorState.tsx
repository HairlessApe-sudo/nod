import type { ReactNode } from "react";

type Props = { title: string; children: ReactNode; headingLevel?: 2 | 3 };
function Panel({ title, children, headingLevel = 2, alert = false }: Props & { alert?: boolean }) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return <section role={alert ? "alert" : undefined} className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/30 p-6 sm:p-8">
    <Heading className="break-words text-xl font-semibold">{title}</Heading>
    <p className="mt-3 max-w-2xl leading-7 text-zinc-300">{children}</p>
  </section>;
}
export function EmptyState(props: Props) { return <Panel {...props} />; }
export function ErrorState(props: Props) { return <Panel {...props} alert />; }
export function LoadingState({ children = "Loading events…" }: { children?: ReactNode }) {
  return <p role="status" aria-live="polite" className="rounded-xl border border-zinc-800 p-6 leading-7 text-zinc-300">{children}</p>;
}
