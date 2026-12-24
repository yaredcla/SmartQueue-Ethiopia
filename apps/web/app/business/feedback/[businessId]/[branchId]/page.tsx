import { FeedbackReview } from "../../../../components/feedback-review";

export default async function FeedbackPage({
  params,
}: {
  params: Promise<{ businessId: string; branchId: string }>;
}) {
  const { businessId, branchId } = await params;
  return <FeedbackReview businessId={businessId} branchId={branchId} />;
}
