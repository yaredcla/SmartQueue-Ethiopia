import { BrandMark } from "../../components/public-branch-page";

export default function LoadingBranch() {
  return (
    <div className="pb-page">
      <div className="pb-topbar">
        <div className="pb-wrap pb-brand">
          <BrandMark />
          SmartQueue Ethiopia
        </div>
      </div>
      <main className="pb-wrap pb-state" role="status">
        <h1>Loading branch information</h1>
        <p>Getting the latest branch and queue details.</p>
      </main>
    </div>
  );
}
