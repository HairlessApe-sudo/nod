import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";

export default function EventNotFound() {
  return <main className="visitor-container py-12 sm:py-16"><PageHeader title="Event not found" description="This event is unavailable or is not published." /><Link href="/events" prefetch={false} className="visitor-button">Back to events</Link></main>;
}
