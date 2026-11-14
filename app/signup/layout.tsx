import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Create account | Nerds of Darts",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};
export default function SignupLayout({ children }: { children: ReactNode }) {
  return children;
}
