"use client";

export default function BranchError({
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <div className="pb-page">
      <main className="pb-wrap pb-state" role="alert">
        <p className="pb-eyebrow">SmartQueue Ethiopia</p>
        <h1>Branch information unavailable</h1>
        <p>We couldn’t load this branch right now. Please try again.</p>
        <button className="pb-retry" onClick={reset}>
          Try again
        </button>
      </main>
    </div>
  );
}
