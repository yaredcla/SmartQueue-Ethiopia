export default function HomePage() {
  return (
    <main className="shell">
      <header>
        <strong>SmartQueue Ethiopia</strong>
        <nav>
          <a href="/login">Staff sign in</a>
          <a href="/register">Register a business</a>
        </nav>
      </header>
      <section className="hero">
        <h1>Queue management for barbershops</h1>
        <p>
          Register a business or sign in to manage your business and branch
          access.
        </p>
        <p className="notice">
          New businesses require platform approval. A branch's 14-day trial
          begins only after approval.
        </p>
      </section>
    </main>
  );
}
