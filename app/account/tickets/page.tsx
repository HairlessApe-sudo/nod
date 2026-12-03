import { redirect } from "next/navigation";

// Kept for old links and bookmarks: My NOD lives at /account.
export default function MyTicketsPage() {
  redirect("/account");
}
