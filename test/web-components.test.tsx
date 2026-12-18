import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, test } from "vitest";
import { addDays, decimalYear, parseUtcDateMs, roundTo } from "../shared/math.ts";
import {
  evaluateLinearChannel,
  evaluateVolatilityDecayAtYear,
} from "../shared/models/volatility.ts";
import {
  COMPOSITE_ZONES,
  type HistoryDocument,
  type LiveDocument,
  type ModelsDocument,
} from "../shared/types.ts";
import { buildDailyArtifacts, type DailySnapshotState } from "../worker/daily.ts";
import { computeLiveDocuments } from "../worker/live.ts";
import { loadSeedDataset } from "../worker/run.ts";
import { createEmptyTrafficDocument } from "../worker/traffic.ts";
import { Header } from "../web/components/Header.tsx";
import { HeroSpectrum } from "../web/components/HeroSpectrum.tsx";
import { MasterChart } from "../web/components/MasterChart.tsx";
import { OverlayControls } from "../web/components/OverlayControls.tsx";
import {
  buildMasterChartOption,
  downsampleBand,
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
import { formatUsd } from "../web/lib/format.ts";
import { isSameLiveSnapshot } from "../web/lib/useMarketData.ts";
import { isSameTrafficSnapshot } from "../web/lib/useTrafficData.ts";

let history: HistoryDocument;
let models: ModelsDocument;
let live: LiveDocument;
let snapshot: DailySnapshotState;
let dataset: PreparedChartDataset;

beforeAll(() => {
  const seed = loadSeedDataset();
  const built = buildDailyArtifacts(
    seed.btc,
    seed.gold,
    seed.macro,
    seed.funding,
    "2026-12-12T13:00:00.000Z",
  );
  history = built.history;
  models = built.models;
  snapshot = built.snapshot;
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
    assert.ok(html.includes('href="/simulator/"'));
    assert.ok(html.includes('href="/insights/"'));
    assert.ok(html.includes("Dashboard"));
    assert.ok(html.includes("Simulator"));
    assert.ok(html.includes("Traffic"));
    assert.ok(html.indexOf('href="/"') < html.indexOf('href="/simulator/"'));
    assert.ok(
      html.indexOf('href="/simulator/"') < html.indexOf('href="/insights/"'),
    );
    assert.ok(html.includes("12:55 UTC"));
    assert.ok(html.includes("10m ago"));
    assert.equal(html.includes('data-testid="stale-badge"'), false);
    assert.ok(html.includes('data-testid="github-repo-link"'));
    assert.ok(html.includes('href="https://github.com/rkalla/btc-insights"'));
    assert.ok(html.includes('target="_blank"'));
    assert.ok(html.includes('rel="noopener noreferrer"'));
    assert.ok(html.includes('aria-label="View BTC Insights on GitHub"'));
    assert.ok(
      html.indexOf('data-testid="github-repo-link"') >
        html.indexOf('data-testid="theme-toggle"'),
    );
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

  test("marks Simulator tab active on /simulator/ and renders live status pill", () => {
    const html = renderToStaticMarkup(
      <Header
        activeRoute="simulator"
        theme="dark"
        onToggleTheme={() => {}}
        live={live}
        nowMs={Date.parse("2026-12-05T13:05:00.000Z")}
      />,
    );
    assert.ok(html.includes('href="/simulator/" aria-current="page"'));
    assert.equal(html.includes('href="/" aria-current="page"'), false);
    assert.equal(html.includes('href="/insights/" aria-current="page"'), false);
    assert.ok(html.includes('data-testid="live-status-pill"'));
    assert.ok(html.includes("12:55 UTC"));
    assert.ok(html.includes('data-testid="github-repo-link"'));
    assert.ok(
      html.indexOf('data-testid="github-repo-link"') >
        html.indexOf('data-testid="theme-toggle"'),
    );
  });

  test("renders live 5-min traffic freshness on /insights/ without ever showing Static Feed", () => {
    const trafficDoc = createEmptyTrafficDocument("2026-12-05T12:55:00.000Z");

    const freshInsights = renderToStaticMarkup(
      <Header
        activeRoute="insights"
        theme="dark"
        onToggleTheme={() => {}}
        traffic={trafficDoc}
        nowMs={Date.parse("2026-12-05T13:05:00.000Z")}
      />,
    );
    assert.equal(freshInsights.includes("Static Feed"), false);
    assert.ok(freshInsights.includes('data-testid="live-status-pill"'));
    assert.ok(freshInsights.includes("Live · 5m"));
    assert.ok(freshInsights.includes("12:55 UTC"));
    assert.ok(freshInsights.includes("10m ago"));
    assert.equal(freshInsights.includes('data-testid="stale-badge"'), false);
    assert.ok(freshInsights.includes('data-testid="github-repo-link"'));
    assert.ok(
      freshInsights.includes('href="https://github.com/rkalla/btc-insights"'),
    );
    assert.ok(
      freshInsights.indexOf('data-testid="github-repo-link"') >
        freshInsights.indexOf('data-testid="theme-toggle"'),
    );

    const staleInsights = renderToStaticMarkup(
      <Header
        activeRoute="insights"
        theme="light"
        onToggleTheme={() => {}}
        traffic={trafficDoc}
        nowMs={Date.parse("2026-12-05T13:35:00.000Z")}
      />,
    );
    assert.equal(staleInsights.includes("Static Feed"), false);
    assert.ok(staleInsights.includes("Feed Stale"));
    assert.ok(staleInsights.includes('data-testid="stale-badge"'));
    assert.ok(staleInsights.includes("Stale &gt;30m"));

    const loadingInsights = renderToStaticMarkup(
      <Header
        activeRoute="insights"
        theme="dark"
        onToggleTheme={() => {}}
        traffic={null}
      />,
    );
    assert.equal(loadingInsights.includes("Static Feed"), false);
    assert.ok(loadingInsights.includes("5m Rollup"));

    const errorInsights = renderToStaticMarkup(
      <Header
        activeRoute="insights"
        theme="dark"
        onToggleTheme={() => {}}
        traffic={null}
        feedError={true}
      />,
    );
    assert.equal(errorInsights.includes("Static Feed"), false);
    assert.ok(errorInsights.includes("Feed Offline"));
  });
});

describe("HeroSpectrum component rendering", () => {
  test("renders 0-100 gauge, all 5 quintile zones, regime-break caution banner, both separate action lines, and full telemetry strip without Cowen roadmap", () => {
    const html = renderToStaticMarkup(<HeroSpectrum live={live} />);

    assert.ok(html.includes('data-testid="hero-spectrum"'));
    assert.ok(html.includes('data-testid="regime-break-banner"'));
    const decodeEntities = (s: string) =>
      s.replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/&#x27;/g, "'");
    const decodedHtml = decodeEntities(html);
    assert.ok(html.includes('data-testid="new-cash-posture"'));
    assert.ok(html.includes('data-testid="held-coins-posture"'));
    assert.ok(decodedHtml.includes(live.composite.newCashPosture));
    assert.ok(decodedHtml.includes(live.composite.heldCoinsPosture));

    for (const zone of COMPOSITE_ZONES) {
      assert.ok(
        html.includes(`data-zone="${zone.id}"`),
        `Expected zone ${zone.id} in 5-quintile spectrum bar`,
      );
    }

    assert.ok(html.includes('data-testid="telemetry-spot-price"'));
    assert.ok(html.includes('data-testid="telemetry-24h-delta"'));
    assert.ok(html.includes('data-testid="telemetry-ath-drawdown"'));
    assert.ok(html.includes("daily-close ATH"));
    assert.ok(html.includes('data-testid="telemetry-consensus-pill"'));
    assert.ok(html.includes('data-testid="telemetry-cycle-badge"'));
    assert.ok(html.includes(`Cycle ${live.cyclePhase.currentCycle}`));
    // Cowen roadmap must NOT appear inside HeroSpectrum strip
    assert.equal(html.includes("Cowen roadmap phase"), false);
  });

  test("handles boundary scores (0 and 100) and null 24h delta cleanly", () => {
    const extremeLow: LiveDocument = {
      ...live,
      spot: { ...live.spot, change24hPct: null },
      composite: {
        ...live.composite,
        score: 0,
        zoneId: "deep-value",
        zoneLabel: "Deep Value",
      },
    };
    const lowHtml = renderToStaticMarkup(<HeroSpectrum live={extremeLow} />);
    assert.ok(lowHtml.includes('data-zone="deep-value" data-active="true"'));
    assert.ok(lowHtml.includes("24h —"));

    const extremeHigh: LiveDocument = {
      ...live,
      composite: {
        ...live.composite,
        score: 100,
        zoneId: "overheated",
        zoneLabel: "Overheated",
      },
    };
    const highHtml = renderToStaticMarkup(<HeroSpectrum live={extremeHigh} />);
    assert.ok(highHtml.includes('data-zone="overheated" data-active="true"'));

    // Rounding-cliff parity: 20.0 -> Value active zone matches zoneId & badge
    const cliffLive: LiveDocument = {
      ...live,
      composite: {
        ...live.composite,
        score: 20,
        zoneId: "value",
        zoneLabel: "Value",
      },
    };
    const cliffHtml = renderToStaticMarkup(<HeroSpectrum live={cliffLive} />);
    assert.ok(cliffHtml.includes('data-zone="value" data-active="true"'));
    assert.ok(cliffHtml.includes('data-zone="deep-value" data-active="false"'));
    assert.ok(cliffHtml.includes("20.0 / 100"));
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

        if (preset.id === "bear-floor-hunter") {
          assert.ok(series.some((s) => s.id === "minerFloor-band"));
          assert.ok(series.some((s) => s.id === "minerFloor-elec-hist"));
          assert.ok(series.some((s) => s.id === "minerFloor-prod-hist"));
          // Miner floor must NEVER project into 2027-2040 future space
          assert.equal(
            series.some((s) => s.id === "minerFloor-elec-fut" || s.id === "minerFloor-prod-fut"),
            false,
          );
        } else {
          assert.equal(series.some((s) => s.id === "minerFloor-band"), false);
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

    // Hovering an INACTIVE overlay pill must NOT dim active minerFloor-band opacity
    const bearPrefs = applyPreset(DEFAULT_PREFS, "bear-floor-hunter");
    const bearDefaultOpt = buildMasterChartOption(dataset, bearPrefs, null);
    const bearInactiveHoverOpt = buildMasterChartOption(dataset, bearPrefs, "powerLaw");
    const getBandOpacity = (opt: ReturnType<typeof buildMasterChartOption>) => {
      const s = (opt.series as Array<{ id?: string; renderItem?: (p: unknown, a: unknown) => { style?: { opacity?: number } } | null }>)
        .find((item) => item.id === "minerFloor-band");
      assert.ok(s?.renderItem);
      const rendered = s.renderItem(
        { coordSys: { x: 0, y: 0, width: 800, height: 400 } },
        { coord: ([x, y]: [number, number]) => [x, y] },
      );
      return rendered?.style?.opacity;
    };
    assert.equal(getBandOpacity(bearInactiveHoverOpt), getBandOpacity(bearDefaultOpt));
    assert.ok((getBandOpacity(bearInactiveHoverOpt) ?? 0) >= 0.12);

    // downsampleBand preserves sharp halving step-jumps (both pre-jump and post-jump vertices)
    const triples: Array<[number, number, number]> = [];
    for (let i = 0; i < 1000; i += 1) {
      const lo = i < 503 ? 26_000 : 52_000;
      triples.push([i, lo, lo / 0.6]);
    }
    const sampled = downsampleBand(triples, 200);
    assert.ok(sampled.some(([x, lo]) => x === 502 && lo === 26_000));
    assert.ok(sampled.some(([x, lo]) => x === 503 && lo === 52_000));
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

  test("MasterChart todayPoint hydrates all live model curves to the cent vs live.json and uses decimalYear for projections", () => {
    const nextDate = addDays(history.endDate, 2);
    const nextIso = `${nextDate}T15:30:00.000Z`;
    const shiftedLive = computeLiveDocuments(
      snapshot,
      {
        spotPriceUsd: 48_765.43,
        change24hPct: 4.12,
        spotSource: "coinbase",
        spotStale: false,
        spotAsOf: nextIso,
        blockHeight: snapshot.latestBtc.blockHeight + 288,
        blockHeightSource: "mempool",
        blockHeightStale: false,
        blockHeightAsOf: nextIso,
        goldPriceUsd: snapshot.latestGold.closeUsd + 75,
        goldFilled: false,
        goldSourceDate: nextDate,
        goldSource: "live-gold",
        goldStale: false,
        goldAsOf: nextIso,
      },
      nextIso,
    ).live;

    const hydratedDataset = prepareChartDataset(history, models, shiftedLive);
    const tp = hydratedDataset.todayPoint;
    const sigMap = new Map(shiftedLive.signals.map((s) => [s.id, s]));
    const ovMap = new Map(shiftedLive.overlays.map((o) => [o.id, o]));

    assert.equal(tp.date, nextDate);
    assert.equal(tp.price, shiftedLive.spot.priceUsd);
    assert.equal(tp.blockHeight, shiftedLive.blockHeight.height);
    assert.equal(tp.compositeScore, shiftedLive.composite.score);

    // Exact cent-level parity against live.json signals & overlays
    assert.equal(tp.powerLawFair, sigMap.get("power-law")!.modelValue);
    assert.equal(tp.cycleLowsFloor, ovMap.get("cycle-lows")!.modelValue);
    assert.equal(tp.logLogPeak, ovMap.get("log-log-peaks")!.modelValue);
    assert.equal(
      tp.logLogTrough,
      roundTo(
        ovMap.get("log-log-peaks")!.modelValue! *
          models.logLogPeaks.troughMultiplier,
        2,
      ),
    );
    assert.equal(tp.realizedPrice, sigMap.get("onchain-mvrv")!.modelValue);
    assert.equal(tp.sma200w, sigMap.get("technical-sma")!.modelValue);
    assert.equal(tp.btcGoldZ, ovMap.get("btc-gold")!.gapPct);
    assert.equal(tp.goldDriven, Boolean(ovMap.get("btc-gold")!.goldDriven));

    // Must not remain stale at previous historical close values
    const prevHist = hydratedDataset.timeline[hydratedDataset.historicalCount - 2];
    assert.notEqual(tp.powerLawFair, prevHist.powerLawFair);
    assert.notEqual(tp.cycleLowsFloor, prevHist.cycleLowsFloor);
    assert.notEqual(tp.logLogPeak, prevHist.logLogPeak);
    assert.notEqual(tp.logLogTrough, prevHist.logLogTrough);
    assert.notEqual(tp.sma200w, prevHist.sma200w);
    assert.notEqual(tp.sma200d, prevHist.sma200d);

    const expectedLinear = evaluateLinearChannel(nextDate);
    assert.equal(tp.linearCeiling, roundTo(expectedLinear.ceiling!, 2));
    assert.equal(tp.linearFloor, roundTo(expectedLinear.floor!, 2));

    // HUD snapshot on TODAY exposes the exact hydrated live model readings
    const allVisible = { ...DEFAULT_PREFS.visibleOverlays };
    for (const k of Object.keys(allVisible) as Array<keyof typeof allVisible>) {
      allVisible[k] = true;
    }
    const hud = lookupHudSnapshot(hydratedDataset, null, {
      ...DEFAULT_PREFS,
      visibleOverlays: allVisible,
    });
    assert.equal(
      hud.models.find((m) => m.key === "powerLaw")!.primaryValue,
      sigMap.get("power-law")!.modelValue,
    );
    assert.equal(
      hud.models.find((m) => m.key === "cycleLows")!.primaryValue,
      ovMap.get("cycle-lows")!.modelValue,
    );
    assert.equal(
      hud.models.find((m) => m.key === "logLogPeaks")!.primaryValue,
      ovMap.get("log-log-peaks")!.modelValue,
    );
    assert.equal(
      hud.models.find((m) => m.key === "logLogPeaks")!.secondaryValue,
      tp.logLogTrough,
    );
    assert.equal(
      hud.models.find((m) => m.key === "sma200w")!.primaryValue,
      sigMap.get("technical-sma")!.modelValue,
    );
    assert.equal(hud.btcGoldZ, ovMap.get("btc-gold")!.gapPct);

    // Future projection volatility decay uses exact decimalYear(date), not approximate (month - 1) / 12
    const projPoint = hydratedDataset.timeline.find((p) => p.date === "2030-03-01")!;
    const expectedDecay = evaluateVolatilityDecayAtYear(decimalYear("2030-03-01"));
    assert.equal(projPoint.volDecayBase, roundTo(expectedDecay.asymptoticGoldFloor, 2));
    assert.equal(projPoint.volDecayUpper, roundTo(expectedDecay.powerLawDecay, 2));
    assert.equal(projPoint.volDecayRaw, roundTo(expectedDecay.rawExponential, 2));

    // Same-day Object.assign branch (liveDate === history.endDate) hydrates in place without appending a duplicate day
    const sameDayIso = `${history.endDate}T16:00:00.000Z`;
    const sameDayLive = computeLiveDocuments(
      snapshot,
      {
        spotPriceUsd: 55_432.1,
        change24hPct: 2.5,
        spotSource: "coinbase",
        spotStale: false,
        spotAsOf: sameDayIso,
        blockHeight: snapshot.latestBtc.blockHeight + 24,
        blockHeightSource: "mempool",
        blockHeightStale: false,
        blockHeightAsOf: sameDayIso,
        goldPriceUsd: snapshot.latestGold.closeUsd + 50,
        goldFilled: false,
        goldSourceDate: history.endDate,
        goldSource: "live-gold",
        goldStale: false,
        goldAsOf: sameDayIso,
      },
      sameDayIso,
    ).live;
    const sameDayDataset = prepareChartDataset(history, models, sameDayLive);
    assert.equal(sameDayDataset.historicalCount, history.rows.length);
    assert.equal(sameDayDataset.todayPoint.date, history.endDate);
    assert.equal(sameDayDataset.todayPoint.price, 55_432.1);
    const sameSigMap = new Map(sameDayLive.signals.map((s) => [s.id, s]));
    const sameOvMap = new Map(sameDayLive.overlays.map((o) => [o.id, o]));
    assert.equal(sameDayDataset.todayPoint.sma200w, sameSigMap.get("technical-sma")!.modelValue);
    assert.equal(sameDayDataset.todayPoint.btcGoldZ, sameOvMap.get("btc-gold")!.gapPct);

    // Partial/empty live.signals & live.overlays fallback computes live curves cleanly
    const emptySignalsLive: LiveDocument = {
      ...sameDayLive,
      signals: [],
      overlays: [],
    };
    const fallbackDataset = prepareChartDataset(history, models, emptySignalsLive);
    assert.equal(fallbackDataset.todayPoint.sma200w, sameSigMap.get("technical-sma")!.modelValue);
    assert.equal(fallbackDataset.todayPoint.powerLawFair, sameSigMap.get("power-law")!.modelValue);
    assert.equal(fallbackDataset.todayPoint.cycleLowsFloor, sameOvMap.get("cycle-lows")!.modelValue);
    assert.equal(fallbackDataset.todayPoint.logLogPeak, sameOvMap.get("log-log-peaks")!.modelValue);
    assert.ok(
      Math.abs((fallbackDataset.todayPoint.btcGoldZ ?? 0) - (sameOvMap.get("btc-gold")!.gapPct ?? 0)) <
        0.001,
    );

    // HUD honors explicit live.composite.zoneId on TODAY (matching HeroSpectrum & PersonalDrawer)
    const explicitZoneLive: LiveDocument = {
      ...sameDayLive,
      composite: {
        ...sameDayLive.composite,
        score: 14.96,
        zoneId: "deep-value",
        zoneLabel: "Deep Value",
      },
    };
    const explicitDataset = prepareChartDataset(history, models, explicitZoneLive);
    const explicitHud = lookupHudSnapshot(explicitDataset, null, DEFAULT_PREFS);
    assert.equal(explicitHud.compositeZoneLabel, "Deep Value");

    // formatUsd rollover & negative-zero guards
    assert.equal(formatUsd(-0.00001), "$0.0000");
    assert.equal(formatUsd(-0.00001, { compact: true }), "$0.000");
    assert.equal(formatUsd(9_996, { compact: true }), "$10.0k");
    assert.equal(formatUsd(9_999, { compact: true }), "$10.0k");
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

describe("Issue #92 responsive chart options, HeroSpectrum ticks/legend, OverlayControls & CrosshairHud SSR", () => {
  const noop = () => {};

  test("buildMasterChartOption adapts zoomOnMouseWheel, mobile margins, axisPointer labels/formatters, and peak labels", () => {
    const mobileOpt = buildMasterChartOption(dataset, DEFAULT_PREFS, null, {
      isMobile: true,
      isFullscreen: false,
    });
    const mobileDz = mobileOpt.dataZoom as Array<{
      zoomOnMouseWheel?: unknown;
      left?: number;
      right?: number;
    }>;
    assert.equal(mobileDz[0].zoomOnMouseWheel, "ctrl");
    assert.equal(mobileDz[1].left, 48);
    assert.equal(mobileDz[1].right, 12);

    const mobileGrids = mobileOpt.grid as Array<{ left?: number; right?: number }>;
    assert.equal(mobileGrids[0].left, 48);
    assert.equal(mobileGrids[0].right, 12);
    assert.equal(mobileGrids[1].left, 48);
    assert.equal(mobileGrids[1].right, 12);

    const mobileBtcGoldOpt = buildMasterChartOption(
      dataset,
      updatePrefs(DEFAULT_PREFS, { subPanel: "btc-gold" }),
      null,
      { isMobile: true, isFullscreen: false },
    );
    const mobileBtcGoldGrids = mobileBtcGoldOpt.grid as Array<{ left?: number; right?: number }>;
    assert.equal(mobileBtcGoldGrids[0].left, 48);
    assert.equal(mobileBtcGoldGrids[0].right, 40);

    const fsOpt = buildMasterChartOption(dataset, DEFAULT_PREFS, null, {
      isMobile: true,
      isFullscreen: true,
    });
    const fsDz = fsOpt.dataZoom as Array<{ zoomOnMouseWheel?: unknown }>;
    assert.equal(fsDz[0].zoomOnMouseWheel, true);

    // Upper-grid axisPointer.label hidden when subPanel active; UTC X & formatUsd Y formatters match HUD
    const mobileXAxes = mobileOpt.xAxis as Array<{
      axisPointer?: { label?: { show?: boolean; formatter?: (p: { value?: unknown }) => string } };
    }>;
    assert.equal(mobileXAxes[0].axisPointer?.label?.show, false);
    const xFormatter = mobileXAxes[1].axisPointer?.label?.formatter;
    assert.ok(typeof xFormatter === "function");

    const sampleTs = parseUtcDateMs("2022-11-21") + 11 * 3_600_000;
    const expectedHud = lookupHudSnapshot(dataset, sampleTs, DEFAULT_PREFS);
    assert.equal(xFormatter({ value: sampleTs }), expectedHud.date);

    // Extended 2044 UTC parity
    const extTs = parseUtcDateMs("2044-06-01");
    assert.equal(
      xFormatter({ value: extTs }),
      lookupHudSnapshot(dataset, extTs, DEFAULT_PREFS).date,
    );

    // Log block height formatter includes block & date
    const kruegerOpt = buildMasterChartOption(
      dataset,
      applyPreset(DEFAULT_PREFS, "cycle-lows-log-log"),
      null,
      { isMobile: false, isFullscreen: false },
    );
    const kruegerXAxes = kruegerOpt.xAxis as Array<{
      axisPointer?: { label?: { formatter?: (p: { value?: unknown }) => string } };
    }>;
    const blockFmt = kruegerXAxes[1].axisPointer?.label?.formatter;
    assert.ok(typeof blockFmt === "function");
    const blockLabel = blockFmt({ value: 630_000 });
    assert.match(blockLabel, /^#\d.* · \d{4}-\d{2}-\d{2}$/);

    const mobileYAxes = mobileOpt.yAxis as Array<{
      axisLabel?: { fontSize?: number };
      axisPointer?: { label?: { formatter?: (p: { value?: unknown }) => string } };
    }>;
    assert.equal(mobileYAxes[0].axisLabel?.fontSize, 9.5);
    assert.equal(mobileYAxes[0].axisPointer?.label?.formatter?.({ value: 126.58 }), "$127");

    // Mobile hides peak/low labels; desktop keeps them with labelLayout.hideOverlap
    const mobilePeaks = (
      mobileOpt.series as Array<{
        id?: string;
        label?: { show?: boolean };
        labelLayout?: { hideOverlap?: boolean };
      }>
    ).find((s) => s.id === "extreme-peaks");
    assert.equal(mobilePeaks?.label?.show, false);
    assert.equal(mobilePeaks?.labelLayout?.hideOverlap, true);

    const desktopOpt = buildMasterChartOption(dataset, DEFAULT_PREFS, null, {
      isMobile: false,
      isFullscreen: false,
    });
    const desktopPeaks = (
      desktopOpt.series as Array<{
        id?: string;
        label?: { show?: boolean };
        labelLayout?: { hideOverlap?: boolean };
      }>
    ).find((s) => s.id === "extreme-peaks");
    assert.equal(desktopPeaks?.label?.show, true);
    assert.equal(desktopPeaks?.labelLayout?.hideOverlap, true);
  });

  test("CrosshairHud SSR omits null future-only overlay rows on historical/TODAY dates while lookupHudSnapshot preserves volCorridor", () => {
    const prefsWithVol = updatePrefs(DEFAULT_PREFS, {
      visibleOverlays: {
        ...DEFAULT_PREFS.visibleOverlays,
        volCorridor: true,
      },
    });
    const hudToday = lookupHudSnapshot(dataset, null, prefsWithVol);
    const volEntry = hudToday.models.find((m) => m.key === "volCorridor");
    assert.ok(volEntry);
    assert.equal(volEntry.primaryValue, null);

    const html = renderToStaticMarkup(
      <MasterChart
        history={history}
        models={models}
        live={live}
        prefs={prefsWithVol}
        onChangePrefs={noop}
        onResetPrefs={noop}
      />,
    );
    const hudStart = html.indexOf('data-testid="crosshair-hud"');
    const canvasStart = html.indexOf('data-testid="master-chart-canvas-wrapper"');
    assert.ok(hudStart >= 0 && canvasStart > hudStart);
    const hudHtml = html.slice(hudStart, canvasStart);
    assert.equal(hudHtml.includes("2030s Vol Corridor"), false);
  });

  test("HeroSpectrum SSR renders single h1, exact tick percentages, spectrum-mobile-legend, and bar-contained needle", () => {
    const html = renderToStaticMarkup(<HeroSpectrum live={live} />);
    assert.ok(html.includes("<h1"));
    assert.ok(html.includes("Bitcoin Market Intelligence &amp; Composite Signal"));
    for (const tickClass of [
      "left-0",
      "left-[20%]",
      "left-[40%]",
      "left-[60%]",
      "left-[80%]",
      "right-0",
    ]) {
      assert.ok(html.includes(tickClass), `Expected tick class ${tickClass}`);
    }
    assert.ok(html.includes('data-testid="spectrum-mobile-legend"'));
    // Needle uses shrink-0 dot + flex-1 stem inside top-1.5 bottom-0 bar container
    assert.ok(html.includes("top-1.5 bottom-0"));
    assert.ok(html.includes("shrink-0 rounded-full"));
    assert.ok(html.includes("w-0.5 flex-1"));
  });

  test("OverlayControls SSR renders customize-chart-toggle and clear-spotlight-btn for btc-gold sub-panel", () => {
    const btcGoldPrefs = updatePrefs(DEFAULT_PREFS, { subPanel: "btc-gold" });
    const html = renderToStaticMarkup(
      <OverlayControls
        prefs={btcGoldPrefs}
        customized={true}
        isFullscreen={false}
        copiedLink={false}
        spotlightOverlay={null}
        activeSpotlightModel="btc-gold"
        onClearSpotlight={noop}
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
    assert.ok(html.includes('data-testid="customize-chart-toggle"'));
    assert.ok(html.includes('aria-expanded="false"'));
    assert.ok(html.includes('data-testid="clear-spotlight-btn"'));
    assert.ok(html.includes("Spotlight: BTC/Gold Sub-Panel"));
  });

  test("2027-01-01+ volCorridor hydrates onto todayPoint, future blockHeights stay strictly monotonic, and useUTC is enabled", () => {
    const optDefault = buildMasterChartOption(dataset, DEFAULT_PREFS, null) as {
      useUTC?: boolean;
    };
    assert.equal(optDefault.useUTC, true);

    // Simulate 2027-01-15 with fast block production surpassing 2027-02-01's static daily estimate
    const firstFebProj = models.projections2027To2040.find(
      (p) => p.date === "2027-02-01",
    )!;
    const live2027 = {
      ...live,
      asOf: {
        ...live.asOf,
        btcSpot: "2027-01-15T12:00:00.000Z",
        blockHeight: "2027-01-15T12:00:00.000Z",
      },
      blockHeight: {
        ...live.blockHeight,
        height: firstFebProj.blockHeightEstimate + 50,
      },
    };
    const ds2027 = prepareChartDataset(history, models, live2027);
    assert.equal(ds2027.todayDate, "2027-01-15");
    assert.ok(
      ds2027.todayPoint.volCorridorLow !== null &&
        ds2027.todayPoint.volCorridorHigh !== null &&
        ds2027.todayPoint.volCorridorHigh > ds2027.todayPoint.volCorridorLow,
      "Expected 2027+ todayPoint to hydrate volCorridor with zero 1-month gap",
    );
    for (let i = 1; i < ds2027.timeline.length; i += 1) {
      assert.ok(
        ds2027.timeline[i]!.blockHeight >= ds2027.timeline[i - 1]!.blockHeight,
        `Expected monotonic blockHeight at index ${i} (${ds2027.timeline[i]!.date})`,
      );
    }
  });
});
