export function InsightsApp() {
  return (
    <div className="min-h-screen bg-[#090b0f] text-[#f3f5f8]">
      <header className="border-b border-white/10 bg-[#11151d]/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
            <span className="text-base font-semibold tracking-tight">
              BTC Insights
            </span>
          </div>
          <nav className="flex items-center gap-6 text-sm text-[#98a2b3]">
            <a href="/" className="hover:text-white">
              Dashboard
            </a>
            <a href="/insights/" className="font-medium text-white">
              Traffic
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10">
        <section className="rounded-xl border border-white/10 bg-[#11151d] p-6">
          <p className="font-mono-tabular text-xs uppercase tracking-wider text-emerald-400">
            Zero-PII Traffic Analytics
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            Public Traffic Insights (/insights)
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[#98a2b3]">
            Scaffold route for zero-PII 5-minute nginx log analytics backed by
            /data/traffic.json.
          </p>
        </section>
      </main>
    </div>
  );
}
