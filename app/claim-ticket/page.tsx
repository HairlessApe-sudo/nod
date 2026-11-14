"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { TicketClaimResult } from "@/components/TicketClaimResult";
import { createClaimClient, type ClaimPageState } from "@/lib/ticket-claim-client";
import { createClaimJourney } from "@/lib/ticket-claim-flow";
import { parseClaimTokenQuery } from "@/lib/ticket-claim-contract";
import { authReturnHref, getTabStorage, rememberClaimReturn } from "@/lib/claim-auth-return";

// Retain in-flight work across effect replay, never in persistent browser storage.
const client = createClaimClient();
const loading: ClaimPageState = { status: "loading" };

function ClaimTicketContent() {
  const query = useSearchParams();
  const router = useRouter();
  const token = parseClaimTokenQuery(new URLSearchParams(query.toString()));
  const [view, setView] = useState<{ token: string | null; state: ClaimPageState }>({ token, state: loading });
  const [authInNewTab, setAuthInNewTab] = useState(false);
  const journeyRef = useRef<{ token: string | null; journey: ReturnType<typeof createClaimJourney> } | null>(null);

  useEffect(() => {
    const journey = createClaimJourney({
      token,
      getSession: () => supabase.auth.getSession(),
      submit: client.submit,
      clear: client.clear,
      publish: state => setView({ token, state }),
    });
    journeyRef.current = { token, journey };
    void journey.run();
    // Forward exact SDK session context without calling Auth inside its callback.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(journey.onSession);
    return () => {
      journey.dispose();
      subscription.unsubscribe();
      if (journeyRef.current?.journey === journey) journeyRef.current = null;
    };
  }, [token]);

  function authenticate(path: "/login" | "/signup") {
    if (!token) return;
    const target = `/claim-ticket?${new URLSearchParams({ token })}`;
    const handle = rememberClaimReturn(getTabStorage(), target);
    if (handle) router.push(authReturnHref(path, handle));
    else {
      // Keep the original claim tab rather than leaking the token into login URLs.
      setAuthInNewTab(true);
      try { window.open(path, "_blank", "noopener,noreferrer"); }
      catch { /* The view also provides a safe explicit new-tab sign-in link. */ }
    }
  }

  return <TicketClaimResult
    state={view.token === token ? view.state : loading}
    onAuthenticate={authenticate}
    onConfirm={() => {
      const active = journeyRef.current;
      // A queued click from a previous render must not confirm a different link.
      if (active?.token === token && view.token === token) void active.journey.confirm(view.state);
    }}
    onCheckSession={() => {
      const active = journeyRef.current;
      if (active?.token === token) void active.journey.run();
    }}
    authInNewTab={authInNewTab}
  />;
}

export default function ClaimTicketPage() {
  return <Suspense fallback={<TicketClaimResult state={loading} onAuthenticate={() => {}} onConfirm={() => {}} onCheckSession={() => {}} />}>
    <ClaimTicketContent />
  </Suspense>;
}
