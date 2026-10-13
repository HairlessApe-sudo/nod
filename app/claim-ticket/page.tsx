"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";

type ClaimResult = {
  ticket?: {
    id: string;
    ticket_number: number;
    status: string;
  };
  event?: {
    id: string;
    name: string;
  };
  player?: {
    id: string;
    first_name: string;
    last_name: string;
  };
  error?: string;
};

function ClaimTicketContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [message, setMessage] = useState(
    "Checking your account..."
  );

  const [result, setResult] =
    useState<ClaimResult | null>(null);

  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function claimTicket() {
      if (!token) {
        setMessage(
          "No ticket claim token was provided."
        );
        setLoading(false);
        return;
      }

      try {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (sessionError) {
          throw new Error(
            "Unable to check your login session."
          );
        }

        if (!session) {
          setMessage(
            "You need to log in before you can claim this ticket."
          );
          setLoading(false);
          return;
        }

        const response = await fetch(
          "/api/tickets/claim",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ token }),
          }
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "Unable to claim ticket."
          );
        }

        if (!cancelled) {
          setResult(data);
          setMessage(
            "Your ticket has been successfully claimed."
          );
        }
      } catch (error) {
        if (!cancelled) {
          setMessage(
            error instanceof Error
              ? error.message
              : "Unable to claim ticket."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    claimTicket();

    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <main className="min-h-screen bg-[#09090b] px-6 py-16 text-white">
      <div className="mx-auto max-w-2xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.35em] text-gray-500">
          Nerds of Darts
        </p>

        {loading ? (
          <>
            <div className="mx-auto mt-10 flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-2xl">
              ...
            </div>

            <h1 className="mt-6 text-4xl font-bold">
              Claiming ticket
            </h1>

            <p className="mt-4 text-gray-400">
              Please wait while we connect your
              ticket to your account.
            </p>
          </>
        ) : result?.ticket ? (
          <>
            <div className="mx-auto mt-10 flex h-16 w-16 items-center justify-center rounded-full bg-green-500/20 text-3xl">
              ✓
            </div>

            <h1 className="mt-6 text-4xl font-bold">
              Ticket claimed
            </h1>

            <p className="mt-4 text-lg text-gray-400">
              {message}
            </p>

            {result.event && (
              <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-left">
                <p className="text-sm text-gray-500">
                  Event
                </p>

                <p className="mt-1 text-xl font-semibold">
                  {result.event.name}
                </p>

                {result.player && (
                  <div className="mt-5">
                    <p className="text-sm text-gray-500">
                      Player
                    </p>

                    <p className="mt-1 font-semibold">
                      {result.player.first_name}{" "}
                      {result.player.last_name}
                    </p>
                  </div>
                )}

                <div className="mt-5">
                  <p className="text-sm text-gray-500">
                    Ticket
                  </p>

                  <p className="mt-1 font-semibold">
                    #{result.ticket.ticket_number}
                  </p>
                </div>

                <div className="mt-5">
                  <p className="text-sm text-gray-500">
                    Status
                  </p>

                  <p className="mt-1 font-semibold capitalize">
                    {result.ticket.status}
                  </p>
                </div>
              </div>
            )}

            <Link
              href="/account"
              className="mt-8 inline-block rounded-xl bg-white px-6 py-3 font-semibold text-black transition hover:bg-gray-200"
            >
              View my account
            </Link>
          </>
        ) : (
          <>
            <div className="mx-auto mt-10 flex h-16 w-16 items-center justify-center rounded-full bg-red-500/20 text-2xl">
              !
            </div>

            <h1 className="mt-6 text-4xl font-bold">
              Unable to claim ticket
            </h1>

            <p className="mt-4 text-gray-400">
              {message}
            </p>

            <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
              <Link
                href="/login"
                className="rounded-xl bg-white px-6 py-3 font-semibold text-black transition hover:bg-gray-200"
              >
                Log in
              </Link>

              <Link
                href="/account"
                className="rounded-xl border border-white/10 px-6 py-3 font-semibold text-white transition hover:bg-white/10"
              >
                My account
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

export default function ClaimTicketPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-[#09090b] px-6 py-16 text-center text-white">
          <h1 className="mt-8 text-3xl font-bold">
            Loading ticket claim...
          </h1>
        </main>
      }
    >
      <ClaimTicketContent />
    </Suspense>
  );
}