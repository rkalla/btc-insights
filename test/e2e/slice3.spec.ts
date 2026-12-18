import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Slice 3: Hero Guidance Spectrum & Interactive Multi-Trend Chart", () => {
  test("loads cleanly with zero third-party requests, renders Layer 1 & Layer 2 canvas, and supports all 6 presets & sub-panels", async ({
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

    // Layer 1: Hero Guidance Spectrum
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("active-zone-badge")).toBeVisible();
    await expect(page.getByTestId("new-cash-posture")).toBeVisible();
    await expect(page.getByTestId("held-coins-posture")).toBeVisible();
    await expect(page.getByTestId("telemetry-spot-price")).toContainText("$");
    await expect(page.getByTestId("telemetry-ath-drawdown")).toContainText("%");
    await expect(page.getByTestId("telemetry-consensus-pill")).toBeVisible();
    await expect(page.getByTestId("telemetry-cycle-badge")).toContainText(
      "Cycle",
    );

    // Layer 2: MasterChart ECharts Canvas renders cleanly
    const canvas = page
      .getByTestId("master-chart-canvas-wrapper")
      .locator("canvas")
      .first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(300);
    expect(box!.height).toBeGreaterThan(300);

    // Crosshair HUD reads out BTC price & date, and shows — (not "Low") for future-only overlays on TODAY
    await expect(page.getByTestId("crosshair-hud")).toBeVisible();
    await expect(page.getByTestId("hud-btc-price")).toContainText("$");
    await expect(page.getByTestId("crosshair-hud")).not.toContainText(
      /2030s Vol Corridor\s+Low/,
    );

    // Sweep pointer across chart canvas to verify interactive crosshair HUD
    await page.mouse.move(box!.x + box!.width * 0.35, box!.y + box!.height * 0.3);
    await page.waitForTimeout(150);
    const hoveredDate = await page.getByTestId("hud-date").textContent();
    expect(hoveredDate).toBeTruthy();

    // Exercise all 6 one-click presets
    const presetIds = [
      "bear-floor-hunter",
      "cycle-lows-log-log",
      "linear-channel",
      "projections-vol",
      "cowen-roadmap",
      "full-atlas",
    ];
    for (const id of presetIds) {
      await page.getByTestId(`preset-${id}`).click();
      await expect(page.getByTestId(`preset-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }

    // Exercise Log/Linear & Time/Block-Height switches
    await page.getByTestId("yaxis-linear").click();
    await expect(page.getByTestId("yaxis-linear")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("xaxis-block-height").click();
    await expect(page.getByTestId("xaxis-block-height")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("xaxis-time").click();
    await page.getByTestId("yaxis-log").click();

    // Exercise overlay hover spotlight & double-click solo
    const smaPill = page.getByTestId("overlay-pill-sma200w");
    await smaPill.hover();
    await smaPill.dblclick();
    await expect(smaPill).toHaveAttribute("data-solo", "true");
    await expect(page.getByTestId("overlay-pill-powerLaw")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // Un-solo restores previous overlays
    await smaPill.dblclick();
    await expect(smaPill).toHaveAttribute("data-solo", "false");
    await expect(page.getByTestId("overlay-pill-powerLaw")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Exercise all 5 synchronized lower sub-panels
    for (const sp of ["volatility", "mvrv", "btc-gold", "hidden", "composite"]) {
      await page.getByTestId(`subpanel-${sp}`).click();
      await expect(page.getByTestId(`subpanel-${sp}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }

    // Exercise time-range quick buttons
    await page.getByTestId("range-1Y").click();
    await page.getByTestId("range-2017-2035").click();
    await expect(page.getByTestId("date-from-input")).toHaveValue("2017-01-01");
    await expect(page.getByTestId("date-to-input")).toHaveValue("2035-12-31");

    // Exercise Alt-click solo & un-solo
    const powerLawPill = page.getByTestId("overlay-pill-powerLaw");
    await powerLawPill.click({ modifiers: ["Alt"] });
    await expect(powerLawPill).toHaveAttribute("data-solo", "true");
    await powerLawPill.click({ modifiers: ["Alt"] });
    await expect(powerLawPill).toHaveAttribute("data-solo", "false");

    // Exercise keyboard shortcut R to reset defaults cleanly
    await page.getByTestId("preset-cowen-roadmap").click();
    await expect(page.getByTestId("customized-reset-indicator")).toBeVisible();
    await page.keyboard.press("r");
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("customized-reset-indicator")).toBeHidden();

    // Exercise keyboard shortcuts: F (Fullscreen) -> Escape (Exit)
    await page.keyboard.press("f");
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );

    expect(thirdPartyUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("passes axe-core accessibility checks in dark and light modes and shares theme on /simulator/ and /insights/", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    const darkResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(darkResults.violations).toEqual([]);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await page.waitForTimeout(260);

    const lightResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(lightResults.violations).toEqual([]);

    await page.goto("/simulator/");
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Strategy Simulator",
    );

    await page.goto("/insights/");
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Traffic Insights",
    );
  });

  test("persists customized settings in localStorage across hard reloads and resets cleanly", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // Customize theme, preset, sub-panel, and cycle phase shading
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);

    await page.getByTestId("preset-linear-channel").click();
    await page.getByTestId("subpanel-btc-gold").click();
    await page.getByTestId("toggle-cycle-phase").click();
    await expect(page.getByTestId("customized-reset-indicator")).toBeVisible();

    // Hard reload and verify persistence
    await page.reload();
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByTestId("yaxis-linear")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-btc-gold")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("toggle-cycle-phase")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("customized-reset-indicator")).toBeVisible();

    // Reset restores Full Atlas defaults cleanly and persists after reload
    await page.getByTestId("customized-reset-indicator").click();
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("yaxis-log")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("subpanel-composite")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("customized-reset-indicator")).toBeHidden();

    await page.reload();
    await expect(page.getByTestId("preset-full-atlas")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("customized-reset-indicator")).toBeHidden();
  });

  test("Copy Shareable View Link reproduces exact chart configuration in a brand-new fresh session", async ({
    page,
    browser,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    await page.getByTestId("preset-projections-vol").click();
    await page.getByTestId("yaxis-linear").click();
    await page.getByTestId("toggle-cycle-phase").click();
    await page.getByTestId("overlay-pill-volCorridor").dblclick(); // solo volCorridor
    await page.getByTestId("copy-share-link").click();

    await expect(page.getByTestId("copy-share-link")).toContainText("Copied");
    const sharedUrl = page.url();
    expect(sharedUrl).toContain("#v=1");

    // Open in a completely fresh BrowserContext (empty localStorage)
    const freshContext = await browser.newContext();
    const freshPage = await freshContext.newPage();
    await freshPage.goto(sharedUrl);
    await expect(freshPage.getByTestId("hero-spectrum")).toBeVisible();

    await expect(freshPage.getByTestId("yaxis-linear")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(freshPage.getByTestId("subpanel-volatility")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(freshPage.getByTestId("toggle-cycle-phase")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      freshPage.getByTestId("overlay-pill-volCorridor"),
    ).toHaveAttribute("data-solo", "true");
    await expect(freshPage.getByTestId("date-from-input")).toHaveValue(
      "2017-01-01",
    );
    await expect(freshPage.getByTestId("date-to-input")).toHaveValue(
      "2040-12-31",
    );

    await freshContext.close();
  });

  test("renders cleanly on mobile viewport without horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(
      page.getByTestId("master-chart-canvas-wrapper").locator("canvas").first(),
    ).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("handles Copy Link -> edit -> reload, Future Horizon toggling, smooth drag-pan, 2044 HUD, and Log-Block-Height zoom", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // 1. Copy View Link -> subsequent preset edit -> hard reload must keep the latest edit (not revert to stale hash)
    await page.getByTestId("preset-cowen-roadmap").click();
    await page.getByTestId("copy-share-link").click();
    expect(page.url()).toContain("#v=1");
    await page.getByTestId("preset-bear-floor-hunter").click();
    expect(page.url()).not.toContain("#v=1");
    await page.reload();
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("preset-bear-floor-hunter")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 2. Future Horizon toggle ON from 1Y extends dateTo to 2040; toggle OFF from 2030–2040 clamps cleanly
    await page.getByTestId("range-1Y").click();
    const todayDate = await page.getByTestId("date-to-input").inputValue();
    await page.getByTestId("toggle-future-horizon").click();
    await expect(page.getByTestId("date-to-input")).toHaveValue("2040-12-31");

    await page.getByTestId("date-from-input").fill("2030-01-01");
    await page.getByTestId("toggle-future-horizon").click();
    await expect(page.getByTestId("toggle-future-horizon")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    const clampedTo = await page.getByTestId("date-to-input").inputValue();
    const clampedFrom = await page.getByTestId("date-from-input").inputValue();
    expect(clampedTo).toBe(todayDate);
    expect(clampedFrom < clampedTo).toBe(true);

    // 3. Continuous canvas drag-pan with mid-drag pause (>350ms) does not drop the gesture
    await page.getByTestId("reset-defaults-btn").click();
    await page.getByTestId("range-2017-2035").click();
    const wrapper = page.getByTestId("master-chart-canvas-wrapper");
    await wrapper.scrollIntoViewIfNeeded();
    const canvas = wrapper.locator("canvas").first();
    const box = (await canvas.boundingBox())!;

    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.3, {
      steps: 5,
    });
    await page.waitForTimeout(350);
    // Mid-drag: state hasn't torn down the chart yet
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.3, {
      steps: 8,
    });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const draggedFrom = await page.getByTestId("date-from-input").inputValue();
    // Moving 30% of plot width from 2017-2035 (18yr span) shifts start back >4 years (earlier than 2014)
    expect(draggedFrom < "2014-01-01").toBe(true);

    // 4. Hovering 2044 in Volatility sub-panel reads out 2044 decay figures (not frozen at 2040)
    await page.getByTestId("preset-projections-vol").click();
    await page.getByTestId("date-to-input").fill("2045-01-01");
    await wrapper.scrollIntoViewIfNeeded();
    const boxVol = (await canvas.boundingBox())!;
    await page.mouse.move(
      boxVol.x + boxVol.width - 40,
      boxVol.y + boxVol.height * 0.78,
    );
    await page.waitForTimeout(150);
    await expect(page.getByTestId("hud-date")).toContainText(/204[345]/);
    await expect(page.getByTestId("hud-subpanel-readout")).toContainText(
      "Decay Base:",
    );

    // 5. Log Block Height wheel-zoom persists across overlay pill hover (no snap-back)
    await page.getByTestId("preset-cycle-lows-log-log").click();
    await wrapper.scrollIntoViewIfNeeded();
    const boxLog = (await canvas.boundingBox())!;
    const fromBeforeLogZoom = await page
      .getByTestId("date-from-input")
      .inputValue();
    await page.mouse.move(
      boxLog.x + boxLog.width * 0.5,
      boxLog.y + boxLog.height * 0.3,
    );
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -600);
    await page.keyboard.up("Control");
    await page.waitForTimeout(350);
    const fromAfterLogZoom = await page
      .getByTestId("date-from-input")
      .inputValue();
    expect(fromAfterLogZoom > fromBeforeLogZoom).toBe(true);
    await page.getByTestId("overlay-pill-powerLaw").hover();
    await page.waitForTimeout(150);
    expect(await page.getByTestId("date-from-input").inputValue()).toBe(
      fromAfterLogZoom,
    );
  });

  test("visibility-aware 60s live.json polling pauses when hidden and refreshes daily feeds on UTC rollover", async ({
    page,
  }) => {
    await page.clock.install();

    let liveFetches = 0;
    let liveFulfilled = 0;
    let historyFetches = 0;
    let modelsFetches = 0;
    let bumpDailyOnNextLive = false;

    await page.route("**/data/history.json*", async (route) => {
      historyFetches += 1;
      await route.continue();
    });
    await page.route("**/data/models.json*", async (route) => {
      modelsFetches += 1;
      await route.continue();
    });
    await page.route("**/data/live.json*", async (route) => {
      liveFetches += 1;
      const response = await route.fetch();
      const json = (await response.json()) as {
        asOf: { btcSpot: string; onchainDaily: string };
        spot: { priceUsd: number };
      };
      if (bumpDailyOnNextLive) {
        json.spot.priceUsd = 49_876;
        json.asOf.onchainDaily = "2099-01-02T00:15:00.000Z";
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(json),
      });
      liveFulfilled += 1;
    });

    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    expect(liveFetches).toBe(1);
    await expect.poll(() => liveFulfilled).toBe(1);
    const initialHistoryFetches = historyFetches;
    const initialModelsFetches = modelsFetches;

    // Advance 61s while visible -> polls live.json once and wait for response commit
    await page.clock.runFor(61_000);
    await expect.poll(() => liveFulfilled).toBe(2);
    // Let React/fetch microtasks settle `lastPollAtRef.current = Date.now()` before advancing fake clock
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

    // Hide the tab and advance 3 minutes -> ZERO additional live.json polls
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(180_000);
    expect(liveFetches).toBe(2);

    // Make tab visible again with newer onchainDaily -> immediate live poll + automatic daily feed refresh
    bumpDailyOnNextLive = true;
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await expect.poll(() => liveFetches).toBe(3);
    await expect(page.getByTestId("telemetry-spot-price")).toContainText(
      "$49,876",
    );
    await expect.poll(() => historyFetches).toBeGreaterThan(initialHistoryFetches);
    await expect.poll(() => modelsFetches).toBeGreaterThan(initialModelsFetches);
  });

  test("automatically recovers from a stale v2 history.json cache hit via reload retry", async ({
    page,
  }) => {
    let historyFetches = 0;
    await page.route("**/data/history.json*", async (route) => {
      historyFetches += 1;
      if (historyFetches === 1) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ schemaVersion: 2, rows: [] }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("master-chart-canvas-wrapper")).toBeVisible();
    await expect(page.getByText("Malformed /data/history.json")).toHaveCount(0);
    expect(historyFetches).toBe(2);
  });

  test("manual Retry Feed Load recovers when stale responses persist past auto-reload", async ({
    page,
  }) => {
    let historyFetches = 0;
    await page.route("**/data/history.json*", async (route) => {
      historyFetches += 1;
      if (historyFetches <= 2) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ schemaVersion: 2, rows: [] }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto("/");
    await expect(page.getByText("Malformed /data/history.json")).toBeVisible();
    await page.getByRole("button", { name: "Retry Feed Load" }).click();

    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("master-chart-canvas-wrapper")).toBeVisible();
    expect(historyFetches).toBe(3);
  });

  test("renders HeroSpectrum progressively while history.json is still loading", async ({
    page,
  }) => {
    let releaseHistory!: () => void;
    const historyGate = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });

    await page.route("**/data/history.json*", async (route) => {
      await historyGate;
      await route.continue();
    });

    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("chart-section-skeleton")).toBeVisible();

    releaseHistory();

    await expect(page.getByTestId("chart-section-skeleton")).toHaveCount(0);
    await expect(page.getByTestId("master-chart-canvas-wrapper")).toBeVisible();
    await expect(page.getByTestId("signal-grid")).toBeVisible();
  });
});
