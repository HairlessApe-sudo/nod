import type { ReactNode } from "react";

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="mb-10 min-w-0">
    <h1 className="break-words text-4xl font-semibold tracking-tight sm:text-5xl">{title}</h1>
    {description && <p className="mt-5 max-w-3xl text-lg leading-8 text-zinc-300">{description}</p>}
    {children && <div className="mt-6">{children}</div>}
  </header>;
}
