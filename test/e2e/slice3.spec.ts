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

    // Crosshair HUD reads out BTC price & date
    await expect(page.getByTestId("crosshair-hud")).toBeVisible();
    await expect(page.getByTestId("hud-btc-price")).toContainText("$");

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

  test("passes axe-core accessibility checks in dark and light modes and shares theme on /insights/", async ({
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
});
