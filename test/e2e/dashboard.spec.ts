import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

interface TelemetryCollector {
  thirdPartyUrls: string[];
  failedResponses: string[];
  pageErrors: string[];
  consoleErrors: string[];
}

function attachTelemetryListeners(page: Page): TelemetryCollector {
  const collector: TelemetryCollector = {
    thirdPartyUrls: [],
    failedResponses: [],
    pageErrors: [],
    consoleErrors: [],
  };

  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      collector.thirdPartyUrls.push(req.url());
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      collector.failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on("pageerror", (err) => collector.pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      collector.consoleErrors.push(msg.text());
    }
  });

  return collector;
}

function expectCleanTelemetry(collector: TelemetryCollector): void {
  expect(collector.thirdPartyUrls).toEqual([]);
  expect(collector.failedResponses).toEqual([]);
  expect(collector.pageErrors).toEqual([]);
  expect(collector.consoleErrors).toEqual([]);
}

async function waitForThemeTransitions(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const transitions = document
      .getAnimations()
      .filter((anim) => anim instanceof CSSTransition);
    await Promise.all(transitions.map((anim) => anim.finished.catch(() => {})));
  });
}

async function expectWcagClean(page: Page): Promise<void> {
  await waitForThemeTransitions(page);
  const wcagResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(wcagResults.violations).toEqual([]);

  const landmarkResults = await new AxeBuilder({ page })
    .withRules(["landmark-unique"])
    .analyze();
  expect(landmarkResults.violations).toEqual([]);
}

test.describe("Slice 6: Unified Dashboard & Insights E2E + Accessibility Suite", () => {
  test("desktop (1440x900): Hero Spectrum, all 6 presets, overlays, date slicing, sub-panels, signal cards, and backtest simulator", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const telemetry = attachTelemetryListeners(page);

    await page.goto("/");

    // 1. Hero Spectrum: live spot, 0–100 score, 5-quintile badge, regime-break caution banner, consensus count, New Cash & Held Coins posture
    const hero = page.getByTestId("hero-spectrum");
    await expect(hero).toBeVisible();
    await expect(hero).toContainText(/\d+(?:\.\d)? \/ 100/);
    await expect(page.getByTestId("five-zone-spectrum")).toBeVisible();
    await expect(page.getByTestId("regime-break-banner")).toBeVisible();
    await expect(page.getByTestId("telemetry-spot-price")).toContainText(/\$\d/);
    await expect(page.getByTestId("active-zone-badge")).toContainText(
      /Deep Value|Value|Neutral|Elevated|Overheated/,
    );
    await expect(page.getByTestId("telemetry-consensus-pill")).toContainText(
      /\d+ of 5 Core Signals/,
    );
    await expect(page.getByTestId("new-cash-posture")).toContainText(
      "New Cash Posture",
    );
    await expect(page.getByTestId("new-cash-posture")).toContainText(
      /Deep Value|Value|Neutral|Elevated|Overheated|DCA|Accumulat|Deploy|Hold|Pause/i,
    );
    await expect(page.getByTestId("held-coins-posture")).toContainText(
      "Held Coins Posture",
    );
    await expect(page.getByTestId("held-coins-posture")).toContainText(
      /Hold|Rebalanc|Risk|Core|Accumulat|Review/i,
    );

    // MasterChart canvas renders with desktop dimensions
    const canvas = page
      .getByTestId("master-chart-canvas-wrapper")
      .locator("canvas")
      .first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(600);
    expect(box!.height).toBeGreaterThan(320);

    // 2. All 6 Chart Presets switch scales, axes, date ranges, sub-panels, and overlays cleanly
    await page.getByTestId("preset-bear-floor-hunter").click();
    await expect(page.getByTestId("preset-bear-floor-hunter")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("xaxis-time")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-mvrv")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("date-from-input")).toHaveValue("2014-01-01");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2027-12-31");
    await expect(
      page.getByTestId("overlay-pill-deepCapitulation"),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("overlay-pill-minerFloor")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("hud-miner-floor")).toBeVisible();
    await expect(page.getByTestId("crosshair-hud")).toContainText("All-In Prod:");
    // Toggle minerFloor off & back on cleanly in OverlayControls
    await page.getByTestId("overlay-pill-minerFloor").click();
    await expect(page.getByTestId("overlay-pill-minerFloor")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(page.getByTestId("hud-miner-floor")).toHaveCount(0);
    await page.getByTestId("overlay-pill-minerFloor").click();
    await expect(page.getByTestId("overlay-pill-minerFloor")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("overlay-pill-powerLaw")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await page.getByTestId("preset-cycle-lows-log-log").click();
    await expect(page.getByTestId("preset-cycle-lows-log-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("xaxis-block-height")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("overlay-pill-cycleLows")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("overlay-pill-powerLaw")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.getByTestId("preset-linear-channel").click();
    await expect(page.getByTestId("preset-linear-channel")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-linear")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("xaxis-time")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("date-from-input")).toHaveValue("2017-01-01");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2031-12-31");
    await expect(
      page.getByTestId("overlay-pill-linearChannel"),
    ).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("preset-projections-vol").click();
    await expect(page.getByTestId("preset-projections-vol")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-volatility")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("date-to-input")).toHaveValue("2040-12-31");
    await expect(page.getByTestId("overlay-pill-volCorridor")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("overlay-pill-semiLogCagr")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.getByTestId("preset-cowen-roadmap").click();
    await expect(page.getByTestId("preset-cowen-roadmap")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("toggle-cycle-phase")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("date-from-input")).toHaveValue("2018-01-01");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2042-12-31");
    await expect(
      page.getByTestId("overlay-pill-cowenMilestones"),
    ).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("preset-full-atlas").click();
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("xaxis-time")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-composite")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("date-from-input")).toHaveValue("2010-07-18");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2038-12-31");

    // 3. Overlay pill toggle + solo, date slicing, and sub-panel switcher
    const powerLawPill = page.getByTestId("overlay-pill-powerLaw");
    await powerLawPill.click();
    await expect(powerLawPill).toHaveAttribute("aria-pressed", "false");
    await powerLawPill.click();
    await expect(powerLawPill).toHaveAttribute("aria-pressed", "true");

    const smaPill = page.getByTestId("overlay-pill-sma200w");
    await smaPill.dblclick();
    await expect(smaPill).toHaveAttribute("data-solo", "true");
    await expect(powerLawPill).toHaveAttribute("aria-pressed", "false");
    await smaPill.dblclick();
    await expect(smaPill).toHaveAttribute("data-solo", "false");
    await expect(powerLawPill).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("range-2017-2035").click();
    await expect(page.getByTestId("date-from-input")).toHaveValue("2017-01-01");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2035-12-31");
    await page.getByTestId("date-from-input").fill("2020-01-01");
    await expect(page.getByTestId("date-from-input")).toHaveValue("2020-01-01");

    for (const sp of ["volatility", "mvrv", "btc-gold", "composite"] as const) {
      await page.getByTestId(`subpanel-${sp}`).click();
      await expect(page.getByTestId(`subpanel-${sp}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }

    // 4. Signal cards expand with window-matched base-rate backtest strips, independence metrics & "Where This Model Breaks"
    await expect(page.getByTestId("signal-grid")).toBeVisible();
    await expect(page.getByTestId("independence-metrics-strip")).toBeVisible();
    await expect(page.getByTestId("breaks-box-power-law")).toContainText(
      "Where This Model Breaks",
    );
    const backtestStrip = page.getByTestId("backtest-strip-power-law");
    await expect(backtestStrip).toContainText("Base Rate");
    await expect(backtestStrip).toContainText("1Y (Δ Base)");
    await expect(backtestStrip).toContainText("2Y (Δ Base)");
    await expect(backtestStrip).toContainText("4Y (Δ Base)");
    await expect(backtestStrip).toContainText("W90");
    await page.getByTestId("expand-signal-power-law").click();
    const details = page.getByTestId("signal-details-power-law");
    await expect(details).toBeVisible();
    await expect(details).toContainText("Origin & Thesis");
    await expect(details).toContainText("Formula");
    await expect(details).toContainText("Start-Year Sensitivity");

    // 5. Strategy Simulator & Personal Drawer live on /simulator/, not /
    await expect(page.getByTestId("backtest-lab")).toHaveCount(0);
    await expect(page.getByTestId("personal-drawer")).toHaveCount(0);

    await page.locator('header a[href="/simulator/"]').click();
    await page.waitForURL("**/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expect(page.getByTestId("bt-chart-mode-usd")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("bt-takeaway-banner")).toBeVisible();
    await expect(page.getByTestId("bt-kpi-cash-reserve")).toBeVisible();
    await expect(page.getByTestId("bt-rolling-win-rate")).toBeVisible();
    await expect(page.getByTestId("zone-backtest-table")).toBeVisible();
    const initialNormPowerLaw = await page
      .getByTestId("weight-norm-power-law")
      .textContent();
    const initialDynamicBtc = await page
      .getByTestId("bt-kpi-dynamic-btc")
      .textContent();
    await page.getByTestId("weight-toggle-derivatives-funding").uncheck();
    await page.getByTestId("weight-slider-power-law").fill("50");
    await expect(page.getByTestId("weight-norm-derivatives-funding")).toHaveText("0.0%");
    const updatedNormPowerLaw = await page
      .getByTestId("weight-norm-power-law")
      .textContent();
    expect(updatedNormPowerLaw).not.toBe(initialNormPowerLaw);
    await expect(page.getByTestId("bt-kpi-alpha")).not.toHaveText("—");
    await expect(page.getByTestId("bt-kpi-dynamic-btc")).not.toHaveText(
      initialDynamicBtc ?? "",
    );

    expectCleanTelemetry(telemetry);
  });

  test("desktop (1440x900): localStorage persistence survives hard reload, Reset restores defaults, and URL hash overrides localStorage on load", async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const telemetry = attachTelemetryListeners(page);

    // Create a shareable URL for projections-vol + volCorridor solo in an isolated context
    const senderContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const senderPage = await senderContext.newPage();
    await senderPage.goto("/");
    await expect(senderPage.getByTestId("hero-spectrum")).toBeVisible();
    await senderPage.getByTestId("preset-projections-vol").click();
    await senderPage.getByTestId("overlay-pill-volCorridor").dblclick();
    await senderPage.getByTestId("copy-share-link").click();
    const sharedUrl = senderPage.url();
    expect(sharedUrl).toContain("#v=1");
    await senderContext.close();

    // Customize workspace in primary session -> saved in localStorage
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await page.getByTestId("preset-linear-channel").click();
    await page.getByTestId("subpanel-mvrv").click();
    await page.getByTestId("toggle-cycle-phase").click();
    await expect(page.getByTestId("customized-reset-indicator")).toBeVisible();

    // Hard reload verifies localStorage persistence
    await page.reload();
    await expect(page.getByTestId("yaxis-linear")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-mvrv")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("toggle-cycle-phase")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Navigating to a shared URL hash overrides existing localStorage on load
    await page.goto(sharedUrl);
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-volatility")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("overlay-pill-volCorridor")).toHaveAttribute(
      "data-solo",
      "true",
    );
    await expect(page.getByTestId("date-to-input")).toHaveValue("2040-12-31");

    // Reset restores Full Atlas defaults cleanly, clears share hash, and survives reload
    await page.getByTestId("reset-defaults-btn").click();
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-composite")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("customized-reset-indicator")).toBeHidden();
    expect(page.url()).not.toContain("#v=1");

    await page.reload();
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-composite")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    expectCleanTelemetry(telemetry);
  });

  test("desktop (1440x900): /simulator & /insights routes + dark/light WCAG axe-core checks across all 3 tabs", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const telemetry = attachTelemetryListeners(page);

    // Dashboard dark & light WCAG checks
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("signal-grid")).toBeVisible();
    await expectWcagClean(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectWcagClean(page);

    // Navigate to /simulator/ via header nav link -> shares light theme, renders Simulator & PersonalDrawer
    await page.locator('header a[href="/simulator/"]').click();
    await page.waitForURL("**/simulator/");
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expect(page.getByTestId("personal-drawer")).toBeVisible();
    await expectWcagClean(page);

    // Navigate to /insights/ via header nav link -> shares light theme, renders 24h hourly & daily charts + tables
    await page.locator('header a[href="/insights/"]').click();
    await page.waitForURL("**/insights/");
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();

    const trafficCanvas = page
      .getByTestId("traffic-chart-canvas")
      .locator("canvas")
      .first();
    await expect(trafficCanvas).toBeVisible();
    const box = await trafficCanvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(500);
    expect(box!.height).toBeGreaterThan(250);

    // Switch 24h hourly -> 30d daily chart
    await page.getByTestId("timeframe-30d").click();
    await expect(page.getByTestId("timeframe-30d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("traffic-chart-section")).toContainText(
      "Daily UTC rollups",
    );

    // Breakdown tables
    await expect(page.getByTestId("table-top-pages")).toContainText("/");
    await expect(page.getByTestId("table-top-referrers")).toContainText(
      "github.com",
    );
    await expect(page.getByTestId("table-feed-breakdown")).toContainText(
      "/data/live.json",
    );

    // Light & dark WCAG checks on /insights/
    await expectWcagClean(page);
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectWcagClean(page);

    expectCleanTelemetry(telemetry);
  });

  test("mobile (390x844): dashboard, /simulator, & /insights render without horizontal overflow and pass dark/light WCAG checks", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const telemetry = attachTelemetryListeners(page);

    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("active-zone-badge")).toBeVisible();
    await expect(
      page.getByTestId("master-chart-canvas-wrapper").locator("canvas").first(),
    ).toBeVisible();

    // Switch preset and expand signal cards on mobile Dashboard
    await page.getByTestId("preset-bear-floor-hunter").click();
    await expect(page.getByTestId("subpanel-mvrv")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("expand-signal-power-law").click();
    await expect(page.getByTestId("signal-details-power-law")).toBeVisible();
    await page.getByTestId("expand-signal-cycle-lows").click();
    await expect(page.getByTestId("signal-details-cycle-lows")).toBeVisible();

    const dashboardOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(dashboardOverflow).toBeLessThanOrEqual(1);

    // Mobile WCAG dark & light on /
    await expectWcagClean(page);
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectWcagClean(page);

    // Mobile /simulator/ check (light -> dark)
    await page.goto("/simulator/");
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expect(page.getByTestId("custom-weights-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer")).toBeVisible();
    const simulatorOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(simulatorOverflow).toBeLessThanOrEqual(1);
    await expectWcagClean(page);
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectWcagClean(page);

    // Mobile /insights/ check
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(
      page.getByTestId("traffic-chart-canvas").locator("canvas").first(),
    ).toBeVisible();
    await page.getByTestId("timeframe-30d").click();
    await expect(page.getByTestId("table-top-pages")).toBeVisible();

    const insightsOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(insightsOverflow).toBeLessThanOrEqual(2);

    // Mobile WCAG dark & light on /insights/
    await expectWcagClean(page);
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectWcagClean(page);

    expectCleanTelemetry(telemetry);
  });
});
