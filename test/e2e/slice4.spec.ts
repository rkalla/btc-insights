import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Slice 4: Signal Deep-Dive Cards, 2030s Volatility Lab & Client-Side Backtest Simulator", () => {
  test("renders all 12 model cards (5 core + 7 overlays), expands deep dives, spotlights on MasterChart, and exercises Volatility Lab", async ({
    page,
  }) => {
    const thirdPartyUrls: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
        thirdPartyUrls.push(req.url());
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/");
    await expect(page.getByTestId("signal-grid")).toBeVisible();

    // All 12 model cards render with live levels, backtest/context strips, and "Where This Model Breaks"
    const allIds = [
      "power-law",
      "onchain-mvrv",
      "technical-sma",
      "macro-liquidity",
      "derivatives-funding",
      "cycle-lows",
      "log-log-peaks",
      "btc-gold",
      "miner-floor",
      "cycle-phase",
      "linear-channel",
      "vol-corridor",
    ];
    for (const id of allIds) {
      await expect(page.getByTestId(`signal-card-${id}`)).toBeVisible();
      await expect(page.getByTestId(`breaks-box-${id}`)).toBeVisible();
      await expect(page.getByTestId(`backtest-strip-${id}`)).toBeVisible();
    }

    // Miner Electrical Production Cost overlay card renders as Non-Voting with assumptions pill & caveats
    await expect(page.getByTestId("signal-badge-miner-floor")).toContainText(
      "Non-Voting Context · 0%",
    );
    await expect(page.getByTestId("miner-floor-assumptions-pill")).toContainText(
      "$0.05/kWh",
    );
    await expect(page.getByTestId("miner-floor-assumptions-pill")).toContainText(
      "1.10 PUE",
    );
    await expect(page.getByTestId("miner-floor-assumptions-pill")).toContainText(
      "J/TH",
    );
    await expect(page.getByTestId("miner-floor-assumptions-pill")).toContainText(
      "EH/s",
    );
    await expect(page.getByTestId("miner-floor-assumptions-pill")).toContainText(
      "Non-Voting",
    );
    await expect(page.getByTestId("miner-floor-puell-row")).toBeVisible();
    await expect(page.getByTestId("miner-floor-puell-row")).toContainText(
      "Puell Multiple (Rev / 365d Avg):",
    );
    await expect(page.getByTestId("miner-floor-puell-row")).toContainText(
      "0.50× line $",
    );
    await expect(page.getByTestId("miner-floor-puell-row")).toContainText(
      "Price / 365D SMA",
    );
    await expect(page.getByTestId("miner-floor-breach-context")).toContainText(
      "<1.25×",
    );
    await expect(page.getByTestId("breaks-box-miner-floor")).toContainText(
      "halvings",
    );
    await expect(page.getByTestId("breaks-box-miner-floor")).toContainText(
      "Price / 365D SMA",
    );
    await expect(page.getByTestId("breaks-box-miner-floor")).toContainText(
      "volatility compression",
    );
    // No standalone MasterChart overlay pill is added for Puell Multiple
    await expect(page.locator('[data-testid*="puell"]')).toHaveCount(1);

    // Core vs Overlay filtering
    await page.getByTestId("signal-filter-core").click();
    await expect(page.getByTestId("signal-card-power-law")).toBeVisible();
    await expect(page.getByTestId("signal-card-linear-channel")).toBeHidden();

    await page.getByTestId("signal-filter-overlay").click();
    await expect(page.getByTestId("signal-card-linear-channel")).toBeVisible();
    await expect(page.getByTestId("signal-card-power-law")).toBeHidden();

    await page.getByTestId("signal-filter-all").click();
    await expect(page.getByTestId("signal-card-power-law")).toBeVisible();

    // Expand Math & Thesis deep dive on Power Law card -> reveals 2010–2017 start-year sensitivity
    await page.getByTestId("expand-signal-power-law").click();
    await expect(page.getByTestId("signal-details-power-law")).toBeVisible();
    await expect(page.getByTestId("signal-details-power-law")).toContainText(
      "Start-Year Sensitivity",
    );

    // "Spotlight on Chart" focuses the corresponding overlay/sub-panel on MasterChart
    await page.getByTestId("spotlight-btn-linear-channel").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-spotlight",
      "linearChannel",
    );
    await expect(page.getByTestId("overlay-pill-linearChannel")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("clear-spotlight-btn")).toBeVisible();

    // Toggling off the currently spotlit overlay clears spotlight instead of leaving other series dimmed
    await page.getByTestId("overlay-pill-linearChannel").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-spotlight",
      "",
    );
    await expect(page.getByTestId("clear-spotlight-btn")).toBeHidden();

    // Re-spotlighting and clicking the explicit Clear Spotlight pill clears it cleanly (keyboard/mobile safe)
    await page.getByTestId("spotlight-btn-linear-channel").click();
    await expect(page.getByTestId("clear-spotlight-btn")).toBeVisible();
    await page.getByTestId("clear-spotlight-btn").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-spotlight",
      "",
    );

    await page.getByTestId("spotlight-btn-btc-gold").click();
    await expect(page.getByTestId("subpanel-btc-gold")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 2030s Projections & Volatility Compression Lab
    const volLab = page.getByTestId("volatility-lab");
    await volLab.scrollIntoViewIfNeeded();
    await expect(volLab).toBeVisible();
    await expect(page.getByTestId("roadmap-row-2030")).toBeVisible();
    await expect(page.getByTestId("roadmap-row-2034")).toBeVisible();
    await expect(page.getByTestId("roadmap-row-2038")).toBeVisible();
    await expect(page.getByTestId("volatility-symmetry-box")).toBeVisible();

    // Volatility Explorer ECharts Canvas renders cleanly
    const volCanvas = page
      .getByTestId("volatility-explorer-canvas")
      .locator("canvas")
      .first();
    await expect(volCanvas).toBeVisible();
    const volBox = await volCanvas.boundingBox();
    expect(volBox).not.toBeNull();
    expect(volBox!.width).toBeGreaterThan(280);
    expect(volBox!.height).toBeGreaterThan(200);

    // Toggle decay curves cleanly
    await page.getByTestId("vol-toggle-rawExponential").click();
    await expect(page.getByTestId("vol-toggle-rawExponential")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await page.getByTestId("vol-toggle-rawExponential").click();
    await expect(page.getByTestId("vol-toggle-rawExponential")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    expect(thirdPartyUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("Backtest Simulator recomputes client-side with zero network calls, persists custom weights, and Personal Drawer stays local-only", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    const heroScoreMatch = (
      await page.getByTestId("hero-spectrum").textContent()
    )?.match(/(\d+(?:\.\d)?)\s*\/\s*100/);
    expect(heroScoreMatch).not.toBeNull();

    await page.locator('header a[href="/simulator/"]').click();
    await page.waitForURL("**/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();

    // Fresh page load must NOT write personal sizing to localStorage before user opts in
    const initialSizingStorage = await page.evaluate(() =>
      window.localStorage.getItem("btc-insights:sizing:v1"),
    );
    expect(initialSizingStorage).toBeNull();

    // Track ALL network requests after initial load -> must stay 0 during backtest & sizing edits
    const postLoadRequests: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("request", (req) => {
      postLoadRequests.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    // Verify Backtest ECharts canvas renders cleanly and defaults to Portfolio Value ($)
    await expect(page.getByTestId("bt-chart-mode-usd")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      `Today's Default Score`,
    );
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      `${heroScoreMatch![1]} / 100`,
    );

    const btCanvas = page
      .getByTestId("backtest-chart")
      .locator("canvas")
      .first();
    await expect(btCanvas).toBeVisible();
    const btBox = await btCanvas.boundingBox();
    expect(btBox).not.toBeNull();
    expect(btBox!.width).toBeGreaterThan(280);
    expect(btBox!.height).toBeGreaterThan(200);

    // 2017-01-01 -> 2017-12-17 surfaces positive Cash Reserve KPI & Actual BTC Bought mode
    await page.getByTestId("bt-window-custom").click();
    await page.getByTestId("bt-start-date").fill("2017-01-01");
    await page.getByTestId("bt-end-date").fill("2017-12-17");
    const cashReserve2017 = await page
      .getByTestId("bt-kpi-cash-reserve")
      .textContent();
    expect(cashReserve2017).toMatch(/\+\s*\$(?!0\b)\d/);
    await page.getByTestId("bt-chart-mode-btc-actual").click();
    await expect(page.getByTestId("bt-chart-mode-btc-actual")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("bt-chart-legend")).toContainText(
      "Actual BTC Bought",
    );

    // Past 1Y shows contextual dry-powder constraint notice; adding $2,000 starting reserve updates KPIs & takeaway
    await page.getByTestId("bt-window-1y").click();
    await expect(page.getByTestId("bt-window-1y")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("bt-zero-cash-notice")).toBeVisible();
    await page.getByTestId("bt-starting-reserve").fill("2000");
    await page.getByTestId("bt-starting-reserve").blur();
    await expect(page.getByTestId("bt-takeaway-banner")).toContainText(
      "$2,000 reserve",
    );
    await page.getByTestId("bt-starting-reserve").fill("0");
    await page.getByTestId("bt-starting-reserve").blur();

    // Switch historical windows & chart modes (BTC <-> USD)
    await page.getByTestId("bt-window-2018").click();
    const initialAlpha = await page.getByTestId("bt-kpi-alpha").textContent();
    await page.getByTestId("bt-window-2021").click();
    await expect(page.getByTestId("bt-window-2021")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const alpha2021 = await page.getByTestId("bt-kpi-alpha").textContent();
    expect(alpha2021).not.toBe(initialAlpha);

    await page.getByTestId("bt-chart-mode-btc").click();
    await expect(page.getByTestId("bt-chart-mode-btc")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("bt-chart-mode-usd").click();
    await expect(page.getByTestId("bt-chart-mode-usd")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // W10: Invalid budget triggers immediate inline validation error without network calls, then recovers cleanly
    const weeklyInput = page.getByTestId("bt-weekly-usd");
    await weeklyInput.click();
    await weeklyInput.fill("0");
    await expect(weeklyInput).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByTestId("bt-weekly-usd-error")).toBeVisible();

    // Typing a new weekly DCA budget after clearing completely works cleanly (no stuck "1" -> "1250")
    await weeklyInput.fill("");
    await weeklyInput.type("250");
    await weeklyInput.blur();
    await expect(weeklyInput).toHaveValue("250");
    await expect(page.getByTestId("bt-weekly-usd-error")).toBeHidden();

    // Expandable "How the buying rules work" updates weekly spend amounts dynamically ($250 * 2.5x = $625/wk)
    await page.getByTestId("bt-rules-toggle").click();
    await expect(page.getByTestId("bt-rules-table")).toBeVisible();
    await expect(page.getByTestId("bt-rules-table")).toContainText("$625/wk");

    // Rolling 4-Year Win Rate disclosure expands cleanly
    const rollingBox = page.getByTestId("bt-rolling-win-rate");
    await expect(rollingBox).toContainText(
      "Rolling 4-Year Win Rate vs. Steady DCA:",
    );
    const rollingToggle = rollingBox.locator("button");
    await rollingToggle.click();
    await expect(rollingToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#bt-rolling-win-rate-list")).toBeVisible();
    await expect(page.locator("#bt-rolling-win-rate-list")).toContainText("2012–2016");
    await expect(page.locator("#bt-rolling-win-rate-list")).toContainText("2022–2026");

    // Inverted custom date window shows clean em-dash placeholders, then recovers ECharts cleanly
    await page.getByTestId("bt-window-custom").click();
    await page.getByTestId("bt-start-date").fill("2026-01-01");
    await page.getByTestId("bt-end-date").fill("2020-01-01");
    await expect(page.getByTestId("bt-kpi-alpha")).toHaveText("—");
    await expect(page.getByTestId("bt-kpi-avg-cost")).toHaveText("—");
    await page.getByTestId("bt-start-date").fill("2020-01-01");
    await page.getByTestId("bt-end-date").fill("2026-01-01");
    await expect(page.getByTestId("bt-kpi-alpha")).not.toHaveText("—");
    await page.getByTestId("bt-window-2021").click();

    // Step 3 preset profiles & single Importance -> Live readout
    await page.getByTestId("weight-preset-trend").click();
    await expect(page.getByTestId("weight-norm-power-law")).toHaveText("40.0%");
    await expect(page.getByTestId("weight-norm-technical-sma")).toHaveText("60.0%");
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      "Today's Custom Score",
    );
    await page.getByTestId("weight-preset-default").click();
    await expect(page.getByTestId("reset-weights-btn")).toBeDisabled();

    // Dragging all 5 core pillar sliders to 0% triggers Neutral 50.0 fallback banner with zero NaN/errors
    const coreIds = [
      "power-law",
      "onchain-mvrv",
      "technical-sma",
      "macro-liquidity",
      "derivatives-funding",
    ];
    for (const id of coreIds) {
      await page.getByTestId(`weight-slider-${id}`).fill("0");
    }
    await expect(
      page.getByTestId("custom-weights-panel").getByRole("alert"),
    ).toContainText("All signals disabled");
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      "50.0 / 100",
    );
    await page.getByTestId("reset-weights-btn").click();
    await expect(page.getByTestId("reset-weights-btn")).toBeDisabled();

    // Customize signal weights: toggle off Perp Funding
    await page.getByTestId("weight-toggle-derivatives-funding").uncheck();
    await expect(page.getByTestId("weight-norm-derivatives-funding")).toHaveText("0.0%");
    await expect(page.getByTestId("reset-weights-btn")).toBeEnabled();

    // Explicit CTA opens Personal Drawer, activates custom score, and syncs weekly budget ($250/wk)
    await expect(page.getByTestId("personal-drawer-content")).toBeHidden();
    await page.getByTestId("use-in-sizing-cta").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();
    await expect(page.getByTestId("sizing-use-custom-score")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("sizing-budget-input")).toHaveValue("250");
    await expect(page.getByTestId("sizing-budget-linked-badge")).toContainText(
      "Synced with Simulator ($250/wk)",
    );

    // Bidirectional weekly budget sync: $123 passes HTML5 stepMismatch check,
    // pushing 500000 / 123.45 from PersonalDrawer clamps/rounds cleanly in BacktestLab
    const sizingBudgetInput = page.getByTestId("sizing-budget-input");
    await sizingBudgetInput.fill("123");
    const stepMismatch123 = await sizingBudgetInput.evaluate(
      (el) => (el as HTMLInputElement).validity.stepMismatch,
    );
    expect(stepMismatch123).toBe(false);

    await sizingBudgetInput.fill("500000");
    await page.getByTestId("sizing-push-budget-to-sim").click();
    await expect(weeklyInput).toHaveValue("100000");

    await sizingBudgetInput.fill("123.45");
    await page.getByTestId("sizing-push-budget-to-sim").click();
    await expect(weeklyInput).toHaveValue("123");

    await sizingBudgetInput.fill("300");
    await expect(page.getByTestId("sizing-push-budget-to-sim")).toBeVisible();
    await page.getByTestId("sizing-push-budget-to-sim").click();
    await expect(weeklyInput).toHaveValue("300");
    await expect(page.getByTestId("sizing-budget-linked-badge")).toContainText(
      "Synced with Simulator ($300/wk)",
    );

    await page.getByTestId("sizing-budget-input").fill("500");
    await page.getByTestId("sizing-dry-powder-input").fill("100");
    await page.getByTestId("sizing-cadence-monthly").click();
    await expect(page.getByTestId("sizing-cadence-monthly")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("sizing-suggested-usd")).not.toContainText("NaN");

    // Dry-powder $0 cap vs blank (unconstrained) copy & value continuity
    await page.getByTestId("sizing-dry-powder-input").fill("0");
    await page.getByTestId("sizing-dry-powder-input").blur();
    await expect(page.getByTestId("sizing-dry-powder-input")).toHaveValue("0");
    await expect(page.getByTestId("personal-drawer-content")).toContainText(
      "Capped by your $0 dry-powder reserve",
    );
    await expect(page.getByTestId("sizing-suggested-usd")).toHaveText("$500");

    await page.getByTestId("sizing-dry-powder-input").fill("");
    await page.getByTestId("sizing-dry-powder-input").blur();
    await expect(page.getByTestId("sizing-dry-powder-input")).toHaveValue("");
    await expect(page.getByTestId("personal-drawer-content")).toContainText(
      "No dry-powder cap entered — showing unconstrained",
    );

    // Re-enter explicit $0 reserve and verify it persists cleanly across hard reload
    await page.getByTestId("sizing-dry-powder-input").fill("0");
    await page.getByTestId("sizing-dry-powder-input").blur();

    // ZERO network requests or errors occurred during any backtest or personal sizing interaction
    expect(postLoadRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);

    // Hard reload verifies persistence of BOTH custom weights (btc-insights:prefs:v1)
    // and local sizing (btc-insights:sizing:v1) including explicit dryPowderUsd: 0
    await page.reload();
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expect(page.getByTestId("weight-toggle-derivatives-funding")).not.toBeChecked();
    await expect(page.getByTestId("weight-norm-derivatives-funding")).toHaveText("0.0%");

    // 1-click Reset Weights restores defaults cleanly
    await page.getByTestId("reset-weights-btn").click();
    await expect(page.getByTestId("weight-toggle-derivatives-funding")).toBeChecked();
    await expect(page.getByTestId("reset-weights-btn")).toBeDisabled();

    // Personal Drawer re-opens with persisted $500 monthly budget & explicit $0 reserve,
    // then verifies clearing to blank (null) persists across reload, and Clear resets storage.
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("sizing-budget-input")).toHaveValue("500");
    await expect(page.getByTestId("sizing-dry-powder-input")).toHaveValue("0");
    await expect(page.getByTestId("personal-drawer-content")).toContainText(
      "Capped by your $0 dry-powder reserve",
    );

    await page.getByTestId("sizing-dry-powder-input").fill("");
    await page.getByTestId("sizing-dry-powder-input").blur();
    await page.reload();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("sizing-dry-powder-input")).toHaveValue("");
    await expect(page.getByTestId("personal-drawer-content")).toContainText(
      "No dry-powder cap entered — showing unconstrained",
    );

    await page.getByTestId("clear-sizing-btn").click();
    await expect(page.getByTestId("sizing-budget-input")).toHaveValue("250");
    await expect(page.getByTestId("sizing-dry-powder-input")).toHaveValue("");
    const clearedStorage = await page.evaluate(() =>
      window.localStorage.getItem("btc-insights:sizing:v1"),
    );
    expect(clearedStorage).toBeNull();
  });

  test("passes axe-core WCAG 2 AA accessibility checks across Layer 3 & /simulator/ (dark & light) and fits mobile without overflow", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("signal-grid")).toBeVisible();

    // Expand one card on Dashboard
    await page.getByTestId("expand-signal-power-law").click();
    await expect(page.getByTestId("signal-details-power-law")).toBeVisible();

    const darkResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(darkResults.violations).toEqual([]);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await page.waitForTimeout(200);

    const lightResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(lightResults.violations).toEqual([]);

    // Mobile 390px viewport overflow check across Dashboard Layer 3
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Open Personal Drawer on /simulator/ and verify dark/light WCAG + mobile overflow
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();
    const simLightResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(simLightResults.violations).toEqual([]);
    const simOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(simOverflow).toBeLessThanOrEqual(1);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.waitForTimeout(200);
    const simDarkResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(simDarkResults.violations).toEqual([]);
  });

  test("desktop (1440x900) & mobile (390x844) BacktestLab layout, legend separation, 2-col custom dates, >=44px touch targets, WCAG & screenshots", async ({
    page,
  }, testInfo) => {
    // 1. Desktop (1440x900) dark & light screenshots + checks
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await page.getByTestId("bt-rules-toggle").click();
    await page.getByTestId("use-in-sizing-cta").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();

    await page.getByTestId("backtest-lab").scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({
      path: testInfo.outputPath("backtest-desktop-dark.png"),
      fullPage: false,
    });
    await page.getByTestId("personal-drawer").scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await page.screenshot({
      path: testInfo.outputPath("personal-drawer-desktop-dark.png"),
      fullPage: false,
    });

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await page.getByTestId("backtest-lab").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({
      path: testInfo.outputPath("backtest-desktop-light.png"),
      fullPage: false,
    });

    // 2. Mobile (390x844) dark & light checks + screenshots
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();

    // Step 3 starts collapsed on mobile
    await expect(page.getByTestId("custom-weights-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    // External HTML legend does not overlap chart canvas
    const legendBox = await page.getByTestId("bt-chart-legend").boundingBox();
    const canvasBox = await page
      .getByTestId("backtest-chart")
      .locator("canvas")
      .first()
      .boundingBox();
    expect(legendBox).not.toBeNull();
    expect(canvasBox).not.toBeNull();
    expect(legendBox!.y + legendBox!.height).toBeLessThanOrEqual(canvasBox!.y + 1);

    // Custom From / To date inputs render in a 2-column grid side by side
    await page.getByTestId("bt-window-custom").click();
    const startDateBox = await page.getByTestId("bt-start-date").boundingBox();
    const endDateBox = await page.getByTestId("bt-end-date").boundingBox();
    expect(startDateBox).not.toBeNull();
    expect(endDateBox).not.toBeNull();
    expect(Math.abs(startDateBox!.y - endDateBox!.y)).toBeLessThan(4);
    expect(endDateBox!.x).toBeGreaterThan(startDateBox!.x);

    // Expand Step 3 and verify every interactive control in BacktestLab has height >= 44px
    await page.getByTestId("custom-weights-toggle").click();
    await expect(page.getByTestId("custom-weights-toggle")).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    const undersizedControls = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="backtest-lab"]');
      if (!root) return ["missing backtest-lab"];
      const items = root.querySelectorAll(
        'button, input[type="number"], input[type="date"], input[type="range"], label:has(input[type="checkbox"])',
      );
      const bad: string[] = [];
      for (const el of items) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.height < 43.5) {
          bad.push(
            `${el.getAttribute("data-testid") ?? el.tagName}:${rect.height.toFixed(1)}px`,
          );
        }
      }
      return bad;
    });
    expect(undersizedControls).toEqual([]);

    const mobileOverflowDark = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(mobileOverflowDark).toBeLessThanOrEqual(1);

    const mobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(mobileDarkAxe.violations).toEqual([]);

    await page.getByTestId("backtest-lab").scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({
      path: testInfo.outputPath("backtest-mobile-dark.png"),
      fullPage: false,
    });

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await page.waitForTimeout(200);

    const mobileOverflowLight = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(mobileOverflowLight).toBeLessThanOrEqual(1);

    const mobileLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(mobileLightAxe.violations).toEqual([]);

    await page.getByTestId("backtest-lab").scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({
      path: testInfo.outputPath("backtest-mobile-light.png"),
      fullPage: false,
    });
  });
});
