import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type SignalId,
} from "../../shared/types.ts";

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

const SIGNAL_IDS = Object.keys(CORE_SIGNAL_WEIGHTS) as SignalId[];

export function App() {
  return (
    <div className="min-h-screen bg-[#090b0f] text-[#f3f5f8]">
      <header className="border-b border-white/10 bg-[#11151d]/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" />
            <span className="text-base font-semibold tracking-tight">
              BTC Insights
            </span>
          </div>
          <nav className="flex items-center gap-6 text-sm text-[#98a2b3]">
            <a href="/" className="font-medium text-white">
              Dashboard
            </a>
            <a href="/insights/" className="hover:text-white">
              Traffic
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
        <section className="rounded-xl border border-white/10 bg-[#11151d] p-6">
          <p className="font-mono-tabular text-xs uppercase tracking-wider text-amber-400">
            Clean-Slate v2 Monorepo Scaffold
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            Bitcoin Market Intelligence &amp; Multi-Signal Composite
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[#98a2b3]">
            Frontend shell ready with React 19, Tailwind CSS v4, self-hosted
            Geist &amp; Geist Mono typography, and tree-shaken Apache ECharts
            Canvas ({echarts.version}).
          </p>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-white/10 bg-[#11151d] p-5">
            <h2 className="text-sm font-semibold">6 Core Voting Pillars</h2>
            <ul className="mt-3 space-y-2 text-sm text-[#98a2b3]">
              {SIGNAL_IDS.map((id) => (
                <li key={id} className="flex items-center justify-between">
                  <span>{id}</span>
                  <span className="font-mono-tabular text-white">
                    {Math.round(CORE_SIGNAL_WEIGHTS[id] * 100)}%
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#11151d] p-5">
            <h2 className="text-sm font-semibold">7 Composite Zones</h2>
            <ul className="mt-3 space-y-2 text-sm text-[#98a2b3]">
              {COMPOSITE_ZONES.map((zone) => (
                <li key={zone.id} className="flex items-center justify-between">
                  <span>{zone.label}</span>
                  <span className="font-mono-tabular text-white">
                    {zone.minScore}–{zone.maxScore}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </div>
  );
}
