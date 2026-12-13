import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, test } from "vitest";
import { parseUtcDateMs } from "../shared/math.ts";
import {
  COMPOSITE_ZONES,
  type HistoryDocument,
  type LiveDocument,
  type ModelsDocument,
} from "../shared/types.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { loadSeedDataset } from "../worker/run.ts";
import { createEmptyTrafficDocument } from "../worker/traffic.ts";
import { Header } from "../web/components/Header.tsx";
import { HeroSpectrum } from "../web/components/HeroSpectrum.tsx";
import { OverlayControls } from "../web/components/OverlayControls.tsx";
import {
  buildMasterChartOption,
  getDateForXValue,
  lookupHudSnapshot,
  prepareChartDataset,
  type PreparedChartDataset,
} from "../web/lib/chartData.ts";
import {
  CHART_PRESETS,
  DEFAULT_PREFS,
  OVERLAY_SPECS,
  SUB_PANEL_OPTIONS,
  applyPreset,
  soloOverlay,
  updatePrefs,
} from "../web/lib/prefs.ts";
import { isSameLiveSnapshot } from "../web/lib/useMarketData.ts";
import { isSameTrafficSnapshot } from "../web/lib/useTrafficData.ts";

let history: HistoryDocument;
let models: ModelsDocument;
let live: LiveDocument;
let dataset: PreparedChartDataset;

beforeAll(() => {
  const seed = loadSeedDataset();
  const built = buildDailyArtifacts(
    seed.btc,
    seed.gold,
    "2026-12-05T13:00:00.000Z",
  );
  history = built.history;
  models = built.models;
  live = {
    ...built.initialLive,
    asOf: {
      ...built.initialLive.asOf,
      btcSpot: "2026-12-05T12:55:00.000Z",
    },
    spot: {
      ...built.initialLive.spot,
      stale: false,
    },
  };
  dataset = prepareChartDataset(history, models, live);
});

describe("Header component rendering", () => {
  test("renders brand, nav routes, live timestamp, and omits stale badge when fresh", () => {
    const html = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="dark"
        onToggleTheme={() => {}}
        live={live}
        nowMs={Date.parse("2026-12-05T13:05:00.000Z")}
      />,
    );
    assert.ok(html.includes("BTC Insights"));
    assert.ok(html.includes('href="/"'));
    assert.ok(html.includes('href="/insights/"'));
    assert.ok(html.includes("12:55 UTC"));
    assert.ok(html.includes("10m ago"));
    assert.equal(html.includes('data-testid="stale-badge"'), false);
  });

  test("shows Stale >30m badge when spot feed is older than 30 minutes or flagged stale", () => {
    const staleByTime = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="light"
        onToggleTheme={() => {}}
        live={live}
        nowMs={Date.parse("2026-12-05T13:35:00.000Z")}
      />,
    );
    assert.ok(staleByTime.includes('data-testid="stale-badge"'));
    assert.ok(staleByTime.includes("Stale &gt;30m"));

    const staleByFlag = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="dark"
        onToggleTheme={() => {}}
        live={{
          ...live,
          spot: { ...live.spot, stale: true },
        }}
        nowMs={Date.parse("2026-12-05T12:56:00.000Z")}
      />,
    );
    assert.ok(staleByFlag.includes('data-testid="stale-badge"'));
  });

  test("warns when onchainDaily > 48h, gold.stale, or blockHeight.stale even if spot is fresh", () => {
    const staleOnchain = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="dark"
        onToggleTheme={() => {}}
        live={{
          ...live,
          asOf: {
            ...live.asOf,
            btcSpot: "2026-12-15T12:00:00.000Z",
            onchainDaily: "2026-12-12T23:59:59.000Z",
          },
          spot: { ...live.spot, stale: false },
          blockHeight: { ...live.blockHeight, stale: false },
          gold: { ...live.gold, stale: false },
        }}
        nowMs={Date.parse("2026-12-15T12:05:00.000Z")}
      />,
    );
    assert.ok(staleOnchain.includes('data-testid="stale-badge"'));
    assert.ok(staleOnchain.includes("Daily &gt;48h"));

    const staleGold = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="dark"
        onToggleTheme={() => {}}
        live={{
          ...live,
          gold: { ...live.gold, stale: true },
        }}
        nowMs={Date.parse("2026-12-05T13:05:00.000Z")}
      />,
    );
    assert.ok(staleGold.includes('data-testid="stale-badge"'));

    const staleBlock = renderToStaticMarkup(
      <Header
        activeRoute="dashboard"
        theme="dark"
        onToggleTheme={() => {}}
        live={{
          ...live,
          blockHeight: { ...live.blockHeight, stale: true },
        }}
        nowMs={Date.parse("2026-12-05T13:05:00.000Z")}
      />,
    );
    assert.ok(staleBlock.includes('data-testid="stale-badge"'));
  });
});

describe("HeroSpectrum component rendering", () => {
  test("renders 0-100 gauge, all 7 zones, both separate action lines, and full telemetry strip", () => {
    const html = renderToStaticMarkup(<HeroSpectrum live={live} />);

    assert.ok(html.includes('data-testid="hero-spectrum"'));
    assert.ok(html.includes('data-testid="new-cash-posture"'));
    assert.ok(html.includes('data-testid="held-coins-posture"'));
    assert.ok(html.includes(live.composite.newCashPosture));
    assert.ok(html.includes(live.composite.heldCoinsPosture));

    for (const zone of COMPOSITE_ZONES) {
      assert.ok(
        html.includes(`data-zone="${zone.id}"`),
        `Expected zone ${zone.id} in 7-zone spectrum bar`,
      );
    }

    assert.ok(html.includes('data-testid="telemetry-spot-price"'));
    assert.ok(html.includes('data-testid="telemetry-24h-delta"'));
    assert.ok(html.includes('data-testid="telemetry-ath-drawdown"'));
    assert.ok(html.includes("daily-close ATH"));
    assert.ok(html.includes('data-testid="telemetry-consensus-pill"'));
    assert.ok(html.includes('data-testid="telemetry-cycle-badge"'));
    assert.ok(html.includes(`Cycle ${live.cyclePhase.currentCycle}`));
  });

  test("handles boundary scores (0 and 100) and null 24h delta cleanly", () => {
    const extremeLow: LiveDocument = {
      ...live,
      spot: { ...live.spot, change24hPct: null },
      composite: {
        ...live.composite,
        score: 0,
        zoneId: "max-accumulation",
        zoneLabel: "Maximum Accumulation",
      },
    };
    const lowHtml = renderToStaticMarkup(<HeroSpectrum live={extremeLow} />);
    assert.ok(lowHtml.includes('data-zone="max-accumulation" data-active="true"'));
    assert.ok(lowHtml.includes("24h —"));

    const extremeHigh: LiveDocument = {
      ...live,
      composite: {
        ...live.composite,
        score: 100,
        zoneId: "extreme-overheating",
        zoneLabel: "Extreme Overheating",
      },
    };
    const highHtml = renderToStaticMarkup(<HeroSpectrum live={extremeHigh} />);
    assert.ok(
      highHtml.includes('data-zone="extreme-overheating" data-active="true"'),
    );
  });
});

describe("OverlayControls component rendering", () => {
  const noop = () => {};

  test("renders all 6 presets, all 11 overlay pills, axis toggles, time ranges, and sub-panels", () => {
    const html = renderToStaticMarkup(
      <OverlayControls
        prefs={DEFAULT_PREFS}
        customized={false}
        isFullscreen={false}
        copiedLink={false}
        spotlightOverlay={null}
        onSelectPreset={noop}
        onToggleOverlay={noop}
        onSoloOverlay={noop}
        onSpotlightOverlay={noop}
        onChangeYAxis={noop}
        onChangeXAxis={noop}
        onToggleFutureHorizon={noop}
        onToggleCyclePhaseShading={noop}
        onToggleExtremeMarkers={noop}
        onSelectTimeRange={noop}
        onChangeDateFrom={noop}
        onChangeDateTo={noop}
        onChangeSubPanel={noop}
        onCopyShareLink={noop}
        onToggleFullscreen={noop}
        onResetDefaults={noop}
      />,
    );

    for (const preset of CHART_PRESETS) {
      assert.ok(html.includes(`data-testid="preset-${preset.id}"`));
    }
    for (const spec of OVERLAY_SPECS) {
      assert.ok(html.includes(`data-testid="overlay-pill-${spec.key}"`));
    }
    for (const sp of SUB_PANEL_OPTIONS) {
      assert.ok(html.includes(`data-testid="subpanel-${sp.id}"`));
    }
    assert.equal(html.includes('data-testid="customized-reset-indicator"'), false);
    assert.ok(html.includes('data-testid="copy-share-link"'));
    assert.ok(html.includes('data-testid="fullscreen-toggle"'));
  });

  test("renders Customized · Reset indicator and Solo tag when customized", () => {
    const soloed = soloOverlay(DEFAULT_PREFS, "cycleLows");
    const html = renderToStaticMarkup(
      <OverlayControls
        prefs={soloed}
        customized={true}
        isFullscreen={true}
        copiedLink={true}
        spotlightOverlay="cycleLows"
        onSelectPreset={noop}
        onToggleOverlay={noop}
        onSoloOverlay={noop}
        onSpotlightOverlay={noop}
        onChangeYAxis={noop}
        onChangeXAxis={noop}
        onToggleFutureHorizon={noop}
        onToggleCyclePhaseShading={noop}
        onToggleExtremeMarkers={noop}
        onSelectTimeRange={noop}
        onChangeDateFrom={noop}
        onChangeDateTo={noop}
        onChangeSubPanel={noop}
        onCopyShareLink={noop}
        onToggleFullscreen={noop}
        onResetDefaults={noop}
      />,
    );
    assert.ok(html.includes('data-testid="customized-reset-indicator"'));
    assert.ok(html.includes("Copied Link"));
    assert.ok(html.includes("Exit (Esc)"));
    assert.ok(html.includes('data-solo="true"'));
  });
});

describe("web/lib/chartData.ts dataset, ECharts option builder & Crosshair HUD", () => {
  test("prepareChartDataset loads 5,980+ daily rows, 168 future projections, bear lows & analogues", () => {
    assert.ok(dataset.historicalCount >= 5980);
    assert.equal(dataset.timeline.length - dataset.historicalCount, 168);
    assert.equal(dataset.bearLowAnchors.length, 4);
    assert.ok(dataset.extremeMarkers.length >= 9);
    assert.ok(dataset.bearAnalogue2018.length > 100);
    assert.ok(dataset.bearAnalogue2022.length > 100);
    assert.equal(dataset.volDecayPoints.length, 20); // 2026..2045
  });

  test("buildMasterChartOption produces valid options for all 6 presets, all sub-panels, and both themes", () => {
    for (const preset of CHART_PRESETS) {
      for (const theme of ["dark", "light"] as const) {
        const prefs = updatePrefs(applyPreset(DEFAULT_PREFS, preset.id), {
          theme,
        });
        const opt = buildMasterChartOption(dataset, prefs, null);
        const series = opt.series as Array<{ id?: string }>;
        assert.ok(Array.isArray(series) && series.length >= 3);
        assert.ok(series.some((s) => s.id === "btc-price"));

        const yAxes = opt.yAxis as Array<{ type?: string; min?: number; max?: number }>;
        assert.equal(yAxes[0].type, prefs.yAxis === "log" ? "log" : "value");
        assert.ok(
          typeof yAxes[0].min === "number" &&
            typeof yAxes[0].max === "number" &&
            yAxes[0].max > yAxes[0].min,
        );
        if (prefs.yAxis === "log") {
          assert.ok(yAxes[0].min > 0, "Log Y-axis min must be strictly positive");
        }

        const xAxes = opt.xAxis as Array<{ type?: string }>;
        assert.equal(
          xAxes[0].type,
          prefs.xAxis === "log-block-height" ? "log" : "time",
        );
      }
    }

    // Check all 5 sub-panel modes including btc-gold decomposition and hidden
    for (const sp of SUB_PANEL_OPTIONS) {
      const prefs = updatePrefs(DEFAULT_PREFS, { subPanel: sp.id });
      const opt = buildMasterChartOption(dataset, prefs, "powerLaw");
      const grids = opt.grid as unknown[];
      assert.equal(grids.length, sp.id === "hidden" ? 1 : 2);
      if (sp.id === "btc-gold") {
        const series = opt.series as Array<{ id?: string }>;
        assert.ok(series.some((s) => s.id === "sub-btc-gold"));
        assert.ok(series.some((s) => s.id === "sub-btc-gold-btc-leg"));
        assert.ok(series.some((s) => s.id === "sub-btc-gold-gold-leg"));
      }
    }
  });

  test("lookupHudSnapshot reads out accurate historical, future (2035), and log-block-height points", () => {
    // Default (null hover) -> TODAY snapshot
    const todayHud = lookupHudSnapshot(dataset, null, DEFAULT_PREFS);
    assert.equal(todayHud.isToday, true);
    assert.equal(todayHud.isFuture, false);
    assert.ok(todayHud.btcPrice !== null && todayHud.btcPrice > 0);
    assert.ok(todayHud.compositeScore !== null);
    assert.ok(todayHud.models.some((m) => m.key === "powerLaw" && m.gapPct !== null));
    const volCorridorToday = todayHud.models.find((m) => m.key === "volCorridor");
    assert.ok(volCorridorToday);
    assert.equal(volCorridorToday.primaryValue, null);
    assert.equal(volCorridorToday.textValue, undefined);

    // Historical date (2022 bear low era)
    const bearHud = lookupHudSnapshot(
      dataset,
      parseUtcDateMs("2022-11-21"),
      DEFAULT_PREFS,
    );
    assert.equal(bearHud.date, "2022-11-21");
    assert.equal(bearHud.isFuture, false);
    assert.ok(bearHud.btcPrice !== null && bearHud.btcPrice < 20_000);
    assert.ok(bearHud.mvrv !== null && bearHud.mvrv < 1.0);

    // Future projection date (2035-06-01)
    const futureHud = lookupHudSnapshot(
      dataset,
      parseUtcDateMs("2035-06-01"),
      applyPreset(DEFAULT_PREFS, "projections-vol"),
    );
    assert.equal(futureHud.date, "2035-06-01");
    assert.equal(futureHud.isFuture, true);
    assert.equal(futureHud.btcPrice, null);
    assert.ok(futureHud.volDecayBase !== null && futureHud.volDecayBase > 15);
    assert.ok(
      futureHud.models.some(
        (m) => m.key === "volCorridor" && m.primaryValue !== null && m.secondaryValue !== null,
      ),
    );

    // Extended 2041–2045 Volatility Decay horizon lookup
    const hud2044 = lookupHudSnapshot(
      dataset,
      parseUtcDateMs("2044-06-01"),
      applyPreset(DEFAULT_PREFS, "projections-vol"),
    );
    assert.equal(hud2044.date, "2044-06-01");
    assert.equal(hud2044.isFuture, true);
    assert.ok(hud2044.volDecayBase !== null && hud2044.volDecayBase < 22);
    assert.ok(hud2044.volDecayUpper !== null && hud2044.volDecayRaw !== null);

    // Log Block Height X-axis lookup near Cycle 3 halving block (630,000)
    const kruegerPrefs = applyPreset(DEFAULT_PREFS, "cycle-lows-log-log");
    const blockHud = lookupHudSnapshot(dataset, 630_000, kruegerPrefs);
    assert.ok(Math.abs(blockHud.blockHeight - 630_000) < 500);
    assert.ok(blockHud.btcPrice !== null && blockHud.btcPrice > 0);
    assert.equal(getDateForXValue(dataset, 630_000, "log-block-height"), blockHud.date);
  });

  test("isSameLiveSnapshot and isSameTrafficSnapshot skip identical 60s polls and detect changes", () => {
    const clonedLive = structuredClone(live);
    assert.equal(isSameLiveSnapshot(null, live), false);
    assert.equal(isSameLiveSnapshot(live, clonedLive), true);

    assert.equal(
      isSameLiveSnapshot(live, { ...clonedLive, generatedAt: "2026-12-05T13:03:00.000Z" }),
      false,
    );
    assert.equal(
      isSameLiveSnapshot(live, {
        ...clonedLive,
        spot: { ...clonedLive.spot, priceUsd: clonedLive.spot.priceUsd + 1 },
      }),
      false,
    );
    assert.equal(
      isSameLiveSnapshot(live, {
        ...clonedLive,
        asOf: { ...clonedLive.asOf, onchainDaily: "2026-12-05T23:59:59.000Z" },
      }),
      false,
    );

    const traffic = createEmptyTrafficDocument("2026-12-05T13:00:00.000Z");
    const clonedTraffic = structuredClone(traffic);
    assert.equal(isSameTrafficSnapshot(null, traffic), false);
    assert.equal(isSameTrafficSnapshot(traffic, clonedTraffic), true);

    assert.equal(
      isSameTrafficSnapshot(traffic, {
        ...clonedTraffic,
        generatedAt: "2026-12-05T13:05:00.000Z",
      }),
      false,
    );
    assert.equal(
      isSameTrafficSnapshot(traffic, {
        ...clonedTraffic,
        totals24h: { ...clonedTraffic.totals24h, humans: 1 },
      }),
      false,
    );
  });
});
