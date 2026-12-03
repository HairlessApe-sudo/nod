"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import TicketPortal from "@/components/TicketPortal";

// My NOD: the single personal page. Tickets, QR codes, teams and programme come from the
// participant ticket API (ownership decided in SQL from the verified user id). Only the
// display name is read here, from the participant's own RLS-protected profile row.
export default function AccountPage() {
  const router = useRouter();
  const [who, setWho] = useState<{ state: "loading" } | { state: "signed_out" } | { state: "signed_in"; label: string }>({ state: "loading" });

  useEffect(() => {
    let live = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!live) return;
      if (!user) { setWho({ state: "signed_out" }); return; }
      const { data: profile } = await supabase.from("profiles").select("id, full_name").eq("id", user.id).maybeSingle();
      if (live) setWho({ state: "signed_in", label: (typeof profile?.full_name === "string" && profile.full_name.trim()) || user.email || "" });
    })().catch(() => { if (live) setWho({ state: "signed_out" }); });
    return () => { live = false; };
  }, []);

  async function signOut() {
    await supabase.auth.signOut();
    router.replace("/");
    router.refresh();
  }

  return <main className="mx-auto max-w-4xl space-y-8 px-4 py-10 text-zinc-100 sm:px-6">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-4xl font-semibold tracking-tight">My NOD</h1>
        <p className="mt-2 text-zinc-300">Your tickets, check-in codes, teams and programme.</p>
        {who.state === "signed_in" && who.label && <p className="mt-1 break-words text-sm text-zinc-400">Signed in as {who.label}</p>}
      </div>
      {who.state === "signed_in" && <div className="flex flex-wrap gap-2">
        <Link href="/forgot-password" prefetch={false} className="visitor-button visitor-button-secondary">Change password</Link>
        <button type="button" onClick={signOut} className="visitor-button visitor-button-secondary">Sign out</button>
      </div>}
    </header>
    {who.state === "loading" && <p role="status">Loading My NOD…</p>}
    {who.state === "signed_out" && <section className="space-y-4 rounded-xl border border-zinc-800 p-6">
      <h2 className="text-2xl font-semibold">Sign in to see your tickets</h2>
      <p className="text-zinc-300">Bought tickets without an account? Use the personal ticket link from your email — no account needed.</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/login" prefetch={false} className="visitor-button">Log in</Link>
        <Link href="/signup" prefetch={false} className="visitor-button visitor-button-secondary">Create account</Link>
      </div>
    </section>}
    {who.state === "signed_in" && <TicketPortal />}
  </main>;
}
