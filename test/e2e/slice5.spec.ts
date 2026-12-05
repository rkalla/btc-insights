import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Slice 5: Public Traffic Insights (/insights)", () => {
  test("renders KPI strip, ECharts 24h & daily charts, breakdown tables, and interactive toggles on desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const thirdPartyUrls: string[] = [];
    const failedResponses: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
        thirdPartyUrls.push(req.url());
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("traffic-freshness-badge")).toContainText(
      "Updated every 5 min · Zero cookies or PII stored",
    );

    // KPI Strip renders all 6 cards
    for (const id of [
      "kpi-today-humans",
      "kpi-unique-visitors",
      "kpi-30d-total",
      "kpi-ai-bots",
      "kpi-blocked-scanners",
      "kpi-feed-hits",
    ]) {
      await expect(page.getByTestId(id)).toBeVisible();
    }

    // ECharts Canvas renders cleanly with real dimensions
    const canvas = page
      .getByTestId("traffic-chart-canvas")
      .locator("canvas")
      .first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(400);
    expect(box!.height).toBeGreaterThan(250);

    // Switch timeframes: 24h -> 30d -> 90d -> all -> 24h
    await page.getByTestId("timeframe-30d").click();
    await expect(page.getByTestId("timeframe-30d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("traffic-chart-section")).toContainText(
      "Daily UTC rollups",
    );

    await page.getByTestId("timeframe-90d").click();
    await expect(page.getByTestId("timeframe-90d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.getByTestId("timeframe-all").click();
    await expect(page.getByTestId("timeframe-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Switch stacked bar <-> stacked area
    await page.getByTestId("chart-mode-area").click();
    await expect(page.getByTestId("chart-mode-area")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByTestId("chart-mode-bar").click();
    await expect(page.getByTestId("chart-mode-bar")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Toggle series visibility
    await page.getByTestId("series-toggle-blockedScanners").click();
    await expect(
      page.getByTestId("series-toggle-blockedScanners"),
    ).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("series-toggle-blockedScanners").click();
    await expect(
      page.getByTestId("series-toggle-blockedScanners"),
    ).toHaveAttribute("aria-pressed", "true");

    // Breakdown tables & HTTP status code health
    await expect(page.getByTestId("table-top-pages")).toContainText("/");
    await expect(page.getByTestId("table-top-pages")).toContainText("/insights");
    await expect(page.getByTestId("table-top-referrers")).toContainText(
      "github.com",
    );
    await expect(page.getByTestId("table-top-referrers")).toContainText("x.com");
    await expect(page.getByTestId("table-feed-breakdown")).toContainText(
      "/data/live.json",
    );
    await expect(page.getByTestId("table-feed-breakdown")).toContainText(
      "/llms.txt",
    );

    await expect(page.getByTestId("status-health-card")).toBeVisible();
    await page.getByTestId("status-window-all").click();
    await expect(page.getByTestId("status-window-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    expect(thirdPartyUrls).toEqual([]);
    expect(failedResponses).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("passes axe-core WCAG checks in dark & light modes and renders cleanly on mobile (390x844)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/insights/");
    await expect(page.getByTestId("kpi-strip")).toBeVisible();

    // Dark mode axe-core audit
    const darkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(darkAxe.violations).toEqual([]);

    // Switch to light mode & wait for CSS color transitions before axe-core audit
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await page.waitForTimeout(260);
    const lightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(lightAxe.violations).toEqual([]);

    // Mobile viewport check (390x844) with zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("traffic-freshness-badge")).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);
  });
});
