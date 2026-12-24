import { notFound } from "next/navigation";
import { CustomerRegistration } from "../../../components/customer-registration";
import { BrandMark } from "../../../components/public-branch-page";
import { loadPublicBranch } from "../../../lib/public-branch";
import "./registration.css";

export const dynamic = "force-dynamic";

export default async function JoinPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const data = await loadPublicBranch(slug);
  if (!data) notFound();
  return (
    <div className="pb-page">
      <div className="pb-topbar">
        <div className="pb-wrap pb-topbar-inner">
          <div className="pb-brand">
            <BrandMark />
            <span>
              SmartQueue <span className="pb-brand-country">Ethiopia</span>
            </span>
          </div>
          <span className="pb-top-label">Customer registration</span>
        </div>
      </div>
      <main className="reg-wrap">
        <CustomerRegistration
          branch={data.profile}
          services={data.services}
          queueState={data.queue?.queueAvailability ?? null}
        />
      </main>
    </div>
  );
}
