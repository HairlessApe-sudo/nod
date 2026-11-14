"use client";

import Image from "next/image";
import { useState } from "react";
import { publicImageSource, VISITOR_ASSETS } from "@/lib/visitor-content";

export function EventImage({ src, alt, className = "aspect-[3/2]" }: { src: string | null; alt: string; className?: string }) {
  const safeSource = publicImageSource(src) ?? VISITOR_ASSETS.eventPlaceholder;
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source = failedSource === safeSource ? VISITOR_ASSETS.eventPlaceholder : safeSource;
  return <Image src={source} width={1200} height={800} unoptimized referrerPolicy="no-referrer"
    alt={source === VISITOR_ASSETS.eventPlaceholder ? "Event image placeholder" : alt}
    className={`block h-auto w-full bg-zinc-900 object-cover ${className}`} onError={() => setFailedSource(safeSource)} />;
}
