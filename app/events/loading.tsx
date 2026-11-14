import { PageHeader } from "@/components/PageHeader";
import { LoadingState } from "@/components/VisitorState";

export default function LoadingEvents() {
  return <main className="visitor-container py-12 sm:py-16"><PageHeader title="Events" /><LoadingState /></main>;
}
