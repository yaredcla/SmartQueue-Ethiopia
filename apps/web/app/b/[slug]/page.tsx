import { notFound } from "next/navigation";
import { PublicBranchLive } from "../../components/public-branch-live";
import { loadPublicBranch } from "../../lib/public-branch";

export const dynamic = "force-dynamic";

export default async function BranchPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const data = await loadPublicBranch(slug);
  if (!data) notFound();
  return <PublicBranchLive key={slug} initial={data} />;
}
