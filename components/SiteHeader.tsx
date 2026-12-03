"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { SITE, VISITOR_ASSETS, VISITOR_NAVIGATION } from "@/lib/visitor-content";

const linkClass = "inline-flex min-h-11 items-center rounded px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300";

export default function SiteHeader() {
  const pathname = usePathname();
  // These pages own their claim-aware Auth actions and opaque return handles.
  // Generic login/signup links here would silently discard that context.
  const contextualAuth = pathname === "/claim-ticket" || pathname === "/login" || pathname === "/signup";
  const [signedIn, setSignedIn] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeMenu = () => setMenuOpen(false);
  // Display hint only: account pages/APIs remain responsible for authorization.
  useEffect(() => {
    let disposed = false;
    let authEventSeen = false;
    let snapshotKnown = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (disposed || (_event === "INITIAL_SESSION" && snapshotKnown)) return;
      authEventSeen = true;
      snapshotKnown = true;
      // Never call Auth or start requests from inside an SDK callback.
      setSignedIn(Boolean(session));
    });
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!disposed && !authEventSeen) {
        snapshotKnown = !error;
        setSignedIn(!error && Boolean(data.session));
      }
    }).catch(() => {
      if (!disposed && !authEventSeen) setSignedIn(false);
    });
    return () => { disposed = true; subscription.unsubscribe(); };
  }, []);
  const logo = VISITOR_ASSETS.logo;
  return <header className="border-b border-zinc-800 bg-zinc-950 text-zinc-100" onKeyDown={event => {
    if (event.key === "Escape" && menuOpen) {
      event.preventDefault();
      closeMenu();
      toggleRef.current?.focus();
    }
  }}>
    <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
      <Link href="/" prefetch={false} className={`${linkClass} gap-3`} aria-label={`${SITE.name} home`} onClick={closeMenu}>
        {logo ? <Image src={logo.src} width={logo.width} height={logo.height} alt={logo.alt} /> : <span><span className="block text-lg font-semibold">NOD</span><span className="block text-xs text-zinc-400">LOGO PLACEHOLDER</span></span>}
      </Link>
      <button type="button" ref={toggleRef} aria-expanded={menuOpen} aria-controls={menuId} onClick={() => setMenuOpen(open => !open)} className={`${linkClass} min-w-11 justify-center border border-zinc-500 md:hidden`}>Menu</button>
      {/* display:none removes closed mobile links from keyboard and AT access;
          md:flex keeps the same navigation available on desktop. */}
      <nav id={menuId} aria-label="Primary navigation" className={`${menuOpen ? "flex" : "hidden"} w-full flex-col gap-1 md:flex md:w-auto md:flex-row md:flex-wrap md:items-center`}>
        {VISITOR_NAVIGATION.map(item => <Link key={item.href} href={item.href} prefetch={false} className={linkClass} onClick={closeMenu} aria-current={pathname === item.href || (item.href !== "/" && pathname?.startsWith(`${item.href}/`)) ? "page" : undefined}>{item.label}</Link>)}
        {/* One personal page: tickets, QR codes, teams, programme and account actions. */}
        <Link href="/account" prefetch={false} className={linkClass} onClick={closeMenu} aria-current={pathname === "/account" || pathname?.startsWith("/account/") ? "page" : undefined}>My NOD</Link>
        {!signedIn && !contextualAuth && <>
          <Link href="/login" prefetch={false} className={linkClass} onClick={closeMenu}>Log in</Link>
          <Link href="/signup" prefetch={false} className={linkClass} onClick={closeMenu}>Create account</Link>
        </>}
      </nav>
    </div>
  </header>;
}
