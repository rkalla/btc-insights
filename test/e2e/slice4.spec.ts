import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Slice 4: Signal Deep-Dive Cards, 2030s Volatility Lab & Client-Side Backtest Simulator", () => {
  test("renders all 11 model cards (5 core + 6 overlays), expands deep dives, spotlights on MasterChart, and exercises Volatility Lab", async ({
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

    // All 11 model cards render with live levels, backtest/context strips, and "Where This Model Breaks"
    const allIds = [
      "power-law",
      "onchain-mvrv",
      "technical-sma",
      "macro-liquidity",
      "derivatives-funding",
      "cycle-lows",
      "log-log-peaks",
      "btc-gold",
      "cycle-phase",
      "linear-channel",
      "vol-corridor",
    ];
    for (const id of allIds) {
      await expect(page.getByTestId(`signal-card-${id}`)).toBeVisible();
      await expect(page.getByTestId(`breaks-box-${id}`)).toBeVisible();
      await expect(page.getByTestId(`backtest-strip-${id}`)).toBeVisible();
    }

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

    // Verify Backtest ECharts canvas renders cleanly
    const btCanvas = page
      .getByTestId("backtest-chart")
      .locator("canvas")
      .first();
    await expect(btCanvas).toBeVisible();
    const btBox = await btCanvas.boundingBox();
    expect(btBox).not.toBeNull();
    expect(btBox!.width).toBeGreaterThan(280);
    expect(btBox!.height).toBeGreaterThan(200);

    // Switch historical windows & chart modes (BTC <-> USD)
    const initialAlpha = await page.getByTestId("bt-kpi-alpha").textContent();
    await page.getByTestId("bt-window-2021").click();
    await expect(page.getByTestId("bt-window-2021")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const alpha2021 = await page.getByTestId("bt-kpi-alpha").textContent();
    expect(alpha2021).not.toBe(initialAlpha);

    await page.getByTestId("bt-chart-mode-usd").click();
    await expect(page.getByTestId("bt-chart-mode-usd")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Typing a new weekly DCA budget after clearing completely works cleanly (no stuck "1" -> "1250")
    const weeklyInput = page.getByTestId("bt-weekly-usd");
    await weeklyInput.click();
    await weeklyInput.fill("");
    await weeklyInput.type("250");
    await weeklyInput.blur();
    await expect(weeklyInput).toHaveValue("250");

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

    // Personal Drawer is collapsed by default, expands, previews custom weights, and handles dry powder
    await expect(page.getByTestId("personal-drawer-content")).toBeHidden();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();

    await page.getByTestId("sizing-use-custom-score").click();
    await expect(page.getByTestId("sizing-use-custom-score")).toHaveAttribute(
      "aria-pressed",
      "true",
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

  test("passes axe-core WCAG 2 AA accessibility checks across Layer 3 (dark & light) and fits mobile without overflow", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("signal-grid")).toBeVisible();

    // Expand one card & open Personal Drawer so axe audits expanded Layer 3 states too
    await page.getByTestId("expand-signal-power-law").click();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();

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

    // Mobile 390px viewport overflow check across entire dashboard including Layer 3
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
