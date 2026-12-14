import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

interface TelemetryCollector {
  thirdPartyUrls: string[];
  failedResponses: string[];
  pageErrors: string[];
  consoleErrors: string[];
}

function resolveAllowedHost(testInfo: TestInfo): string {
  const base = testInfo.project.use.baseURL;
  if (base) {
    try {
      return new URL(base).hostname;
    } catch {
      // Fallback below
    }
  }
  return "127.0.0.1";
}

function attachTelemetryListeners(
  page: Page,
  allowedHost: string,
): TelemetryCollector {
  const collector: TelemetryCollector = {
    thirdPartyUrls: [],
    failedResponses: [],
    pageErrors: [],
    consoleErrors: [],
  };

  page.on("request", (req) => {
    const url = new URL(req.url());
    if (
      url.hostname !== allowedHost &&
      url.hostname !== "127.0.0.1" &&
      url.hostname !== "localhost"
    ) {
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

async function expectFullAxeClean(page: Page): Promise<void> {
  await waitForThemeTransitions(page);
  const wcagResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(wcagResults.violations).toEqual([]);

  const semanticResults = await new AxeBuilder({ page })
    .withRules(["page-has-heading-one", "heading-order", "landmark-unique"])
    .analyze();
  expect(semanticResults.violations).toEqual([]);
}

async function expectTouchTargetsCompliant(page: Page): Promise<void> {
  const undersized = await page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      "button, a, input, select, textarea",
    );
    const bad: string[] = [];

    for (const el of controls) {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (
        el.offsetParent === null &&
        style.position !== "fixed" &&
        style.position !== "sticky"
      ) {
        continue;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      let effectiveHeight = rect.height;
      if (
        el instanceof HTMLInputElement &&
        (el.type === "checkbox" || el.type === "radio")
      ) {
        const label =
          el.closest("label") ??
          (el.id ? document.querySelector<HTMLLabelElement>(`label[for="${el.id}"]`) : null);
        if (label) {
          effectiveHeight = Math.max(
            effectiveHeight,
            label.getBoundingClientRect().height,
          );
        }
      }

      if (effectiveHeight < 23.5) {
        const label =
          el.getAttribute("data-testid") ??
          el.getAttribute("aria-label") ??
          el.textContent?.trim().slice(0, 24) ??
          el.tagName;
        bad.push(`${el.tagName}[${label}]:${effectiveHeight.toFixed(1)}px`);
      }
    }
    return bad;
  });

  expect(undersized).toEqual([]);
}

test.describe("Issue #92 Acceptance Matrix (Desktop 1440x900 & Mobile 390x844, Dark & Light)", () => {
  test("passes full Axe WCAG + heading/landmark rules on /, /simulator/, and /insights/ across desktop & mobile in dark & light modes, plus WCAG 2.5.8 target sizes", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    // 1. Desktop (1440x900) on /
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeClean(page);

    // 2. Desktop (1440x900) on /simulator/ (light -> dark)
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeClean(page);

    // 3. Desktop (1440x900) on /insights/ (dark -> light)
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeClean(page);

    // 4. Mobile (390x844) on / (light -> dark)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeClean(page);

    // 5. Mobile (390x844) on /simulator/ (dark -> light)
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeClean(page);

    // 6. Mobile (390x844) on /insights/ (light -> dark)
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
    await expectFullAxeClean(page);
    await expectTouchTargetsCompliant(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeClean(page);

    expectCleanTelemetry(telemetry);
  });

  test("desktop (1440x900): above-the-fold fit, single-row presets, wheel scroll vs Ctrl+wheel zoom, HeroSpectrum ticks/needle/labels, spotlight scroll, and Focus mode", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // 1. HeroSpectrum: single <h1>, needle contained in bar, ticks at 0/20/40/60/80/100, untruncated zone labels
    const h1 = page.locator("h1");
    await expect(h1).toHaveCount(1);
    await expect(h1).toBeVisible();
    await expect(h1).toContainText("Bitcoin Market Intelligence");

    const spectrumMetrics = await page.evaluate(() => {
      const spec = document.querySelector('[data-testid="five-zone-spectrum"]');
      if (!spec) return null;
      const bar = spec.querySelector('[role="list"]');
      const barWrapper = bar?.parentElement;
      const needle = barWrapper?.querySelector('[aria-hidden="true"]');
      const barRect = bar?.getBoundingClientRect();
      const needleRect = needle?.getBoundingClientRect();

      const scaleRow = barWrapper?.nextElementSibling;
      const tickSpans = scaleRow ? Array.from(scaleRow.querySelectorAll("span")) : [];
      const scaleRect = scaleRow?.getBoundingClientRect();
      const ticks = tickSpans.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent?.trim() ?? "",
          centerPct:
            scaleRect && scaleRect.width > 0
              ? ((r.left + r.width / 2 - scaleRect.left) / scaleRect.width) * 100
              : -1,
          leftEdgeOffset: scaleRect ? Math.abs(r.left - scaleRect.left) : 999,
          rightEdgeOffset: scaleRect ? Math.abs(r.right - scaleRect.right) : 999,
        };
      });

      const zoneLabels = Array.from(
        spec.querySelectorAll<HTMLElement>('[data-zone] > span'),
      ).map((el) => ({
        text: el.textContent?.trim() ?? "",
        overflowPx: el.scrollWidth - el.clientWidth,
      }));

      return {
        needleBottom: needleRect?.bottom ?? 9999,
        barBottom: barRect?.bottom ?? 0,
        ticks,
        zoneLabels,
      };
    });
    expect(spectrumMetrics).not.toBeNull();
    expect(spectrumMetrics!.needleBottom).toBeLessThanOrEqual(
      spectrumMetrics!.barBottom + 2,
    );
    expect(spectrumMetrics!.ticks.map((t) => t.text)).toEqual([
      "0",
      "20",
      "40",
      "60",
      "80",
      "100",
    ]);
    expect(spectrumMetrics!.ticks[0].leftEdgeOffset).toBeLessThan(3);
    expect(spectrumMetrics!.ticks[1].centerPct).toBeGreaterThan(17);
    expect(spectrumMetrics!.ticks[1].centerPct).toBeLessThan(23);
    expect(spectrumMetrics!.ticks[2].centerPct).toBeGreaterThan(37);
    expect(spectrumMetrics!.ticks[2].centerPct).toBeLessThan(43);
    expect(spectrumMetrics!.ticks[3].centerPct).toBeGreaterThan(57);
    expect(spectrumMetrics!.ticks[3].centerPct).toBeLessThan(63);
    expect(spectrumMetrics!.ticks[4].centerPct).toBeGreaterThan(77);
    expect(spectrumMetrics!.ticks[4].centerPct).toBeLessThan(83);
    expect(spectrumMetrics!.ticks[5].rightEdgeOffset).toBeLessThan(3);
    for (const zl of spectrumMetrics!.zoneLabels) {
      expect(zl.overflowPx).toBeLessThanOrEqual(1);
    }

    // 2. Above-the-fold fit: presets on 1 row, MasterChart canvas visibly starts < 900px
    const presetYs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="preset-"]')).map(
        (el) => el.getBoundingClientRect().top,
      ),
    );
    expect(presetYs.length).toBe(6);
    for (const y of presetYs) {
      expect(Math.abs(y - presetYs[0])).toBeLessThan(4);
    }
    const canvasWrapper = page.getByTestId("master-chart-canvas-wrapper");
    await expect(canvasWrapper).toBeVisible();
    const canvasBox = (await canvasWrapper.boundingBox())!;
    expect(canvasBox.y).toBeLessThan(900);

    // 3. Desktop mouse-wheel over canvas scrolls page without mutating date window; Ctrl+wheel zooms
    const dateFromBefore = await page.getByTestId("date-from-input").inputValue();
    const dateToBefore = await page.getByTestId("date-to-input").inputValue();
    await canvasWrapper.scrollIntoViewIfNeeded();
    const visibleCanvasBox = (await canvasWrapper.boundingBox())!;
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    await page.mouse.move(
      visibleCanvasBox.x + visibleCanvasBox.width * 0.5,
      visibleCanvasBox.y + visibleCanvasBox.height * 0.3,
    );
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(250);
    const scrollYAfterWheel = await page.evaluate(() => window.scrollY);
    expect(scrollYAfterWheel).toBeGreaterThan(scrollYBefore);
    expect(await page.getByTestId("date-from-input").inputValue()).toBe(
      dateFromBefore,
    );
    expect(await page.getByTestId("date-to-input").inputValue()).toBe(
      dateToBefore,
    );

    await canvasWrapper.scrollIntoViewIfNeeded();
    const freshCanvasBox = (await canvasWrapper.boundingBox())!;
    await page.mouse.move(
      freshCanvasBox.x + freshCanvasBox.width * 0.5,
      freshCanvasBox.y + freshCanvasBox.height * 0.3,
    );
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -600);
    await page.keyboard.up("Control");
    await page.waitForTimeout(350);
    const dateFromAfterZoom = await page.getByTestId("date-from-input").inputValue();
    expect(dateFromAfterZoom > dateFromBefore).toBe(true);
    await page.getByTestId("reset-defaults-btn").click();

    // 4. Focus mode (desktop): F opens with Controls collapsed & tall canvas, Esc closes
    await page.keyboard.press("f");
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    await expect(page.getByTestId("fullscreen-focus-bar")).toBeVisible();
    await expect(page.getByTestId("fullscreen-controls-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const fsCanvasBox = (await canvasWrapper.boundingBox())!;
    expect(fsCanvasBox.height).toBeGreaterThan(250);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );

    // 5. SignalGrid & Spotlight scroll offset + btc-gold chip
    const bodyText = await page.locator("body").innerText();
    expect(bodyText.toLowerCase()).not.toContain("layer 3 · the proof");
    await expect(page.getByTestId("signal-grid")).toContainText("Signal Breakdown");

    await page.getByTestId("spotlight-btn-linear-channel").click();
    await expect(page.getByTestId("clear-spotlight-btn")).toBeVisible();
    await expect
      .poll(
        async () => {
          return page.evaluate(() => {
            const headerBottom =
              document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
            const targetTop =
              document.getElementById("master-chart")?.getBoundingClientRect().top ??
              -1;
            return targetTop >= headerBottom - 2 && targetTop <= headerBottom + 80;
          });
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    await page.waitForTimeout(150);

    await page.getByTestId("spotlight-btn-btc-gold").click();
    await expect
      .poll(
        async () => {
          return page.evaluate(() => {
            const headerBottom =
              document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
            const targetTop =
              document.getElementById("master-chart")?.getBoundingClientRect().top ??
              -1;
            return targetTop - (headerBottom - 2);
          });
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("clear-spotlight-btn")).toContainText(
      "BTC/Gold Sub-Panel",
    );

    expectCleanTelemetry(telemetry);
  });

  test("mobile (390x844): single-row header (fresh & stale), collapsed controls, tap-to-inspect HUD, Focus mode, spotlight scroll & SignalGrid/VolatilityLab fit", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // 1. Single-row header <= 62px and zero horizontal overflow
    const headerBox = (await page.locator("header").boundingBox())!;
    expect(headerBox.height).toBeLessThanOrEqual(62);
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBeLessThanOrEqual(1);

    // 2. HeroSpectrum mobile legend visible & needle inside bar
    await expect(page.getByTestId("spectrum-mobile-legend")).toBeVisible();
    const mobileNeedleBounds = await page.evaluate(() => {
      const spec = document.querySelector('[data-testid="five-zone-spectrum"]');
      const bar = spec?.querySelector('[role="list"]');
      const needle = bar?.parentElement?.querySelector('[aria-hidden="true"]');
      return {
        needleBottom: needle?.getBoundingClientRect().bottom ?? 9999,
        barBottom: bar?.getBoundingClientRect().bottom ?? 0,
      };
    });
    expect(mobileNeedleBounds.needleBottom).toBeLessThanOrEqual(
      mobileNeedleBounds.barBottom + 2,
    );

    // 3. OverlayControls collapsed by default on mobile (<= 260px)
    const customizeToggle = page.getByTestId("customize-chart-toggle");
    await expect(customizeToggle).toBeVisible();
    await expect(customizeToggle).toHaveAttribute("aria-expanded", "false");
    const controlsBox = (await page.getByTestId("overlay-controls").boundingBox())!;
    expect(controlsBox.height).toBeLessThanOrEqual(260);

    // 4. Enable 2030s Vol Corridor via mobile drawer, collapse it, then tap historical canvas to inspect
    await customizeToggle.click();
    await expect(customizeToggle).toHaveAttribute("aria-expanded", "true");
    const volPill = page.getByTestId("overlay-pill-volCorridor");
    if ((await volPill.getAttribute("aria-pressed")) !== "true") {
      await volPill.click();
    }
    await customizeToggle.click();
    await expect(customizeToggle).toHaveAttribute("aria-expanded", "false");

    const hud = page.getByTestId("crosshair-hud");
    await expect(hud).toContainText("TODAY · #");
    const todayDateText = (await page.getByTestId("hud-date").textContent()) ?? "";

    const canvas = page
      .getByTestId("master-chart-canvas-wrapper")
      .locator("canvas")
      .first();
    await canvas.scrollIntoViewIfNeeded();
    const canvasBox = (await canvas.boundingBox())!;
    await page.mouse.click(
      canvasBox.x + canvasBox.width * 0.35,
      canvasBox.y + canvasBox.height * 0.3,
    );

    await expect(page.getByTestId("hud-reset-today")).toBeVisible();
    await expect(hud).not.toContainText("TODAY · #");
    const pinnedDateText = (await page.getByTestId("hud-date").textContent()) ?? "";
    expect(pinnedDateText).not.toBe(todayDateText);

    // Move pointer away and confirm HUD stays pinned and omits future-only '—' rows
    await page.mouse.move(5, 5);
    await page.waitForTimeout(200);
    await expect(page.getByTestId("hud-reset-today")).toBeVisible();
    await expect(page.getByTestId("hud-date")).toHaveText(pinnedDateText);
    await expect(hud).not.toContainText("2030s Vol Corridor");

    await page.getByTestId("hud-reset-today").click();
    await expect(page.getByTestId("hud-reset-today")).toBeHidden();
    await expect(hud).toContainText("TODAY · #");

    // 5. Mobile Focus mode: canvas > 250px, expanding Controls keeps canvas > 150px, Exit closes
    await page.getByTestId("fullscreen-toggle").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    await expect(page.getByTestId("fullscreen-focus-bar")).toBeVisible();
    await expect(page.getByTestId("fullscreen-controls-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const fsMobCanvasCollapsed = (await canvas.boundingBox())!;
    expect(fsMobCanvasCollapsed.height).toBeGreaterThan(250);

    await page.getByTestId("fullscreen-controls-toggle").click();
    await expect(page.getByTestId("fullscreen-controls-toggle")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const fsMobCanvasExpanded = (await canvas.boundingBox())!;
    expect(fsMobCanvasExpanded.height).toBeGreaterThan(150);

    await page.getByTestId("fullscreen-exit-btn").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );

    // 6. SignalGrid mobile fit + Spotlight scroll to #master-chart-hud + dismissible spotlight-banner
    const stripFit = await page.evaluate(() => {
      const strip = document.querySelector(
        '[data-testid="backtest-strip-power-law"]',
      );
      if (!strip) return null;
      return {
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
      };
    });
    expect(stripFit).not.toBeNull();
    expect(stripFit!.scrollWidth).toBeLessThanOrEqual(stripFit!.clientWidth + 2);

    await page.getByTestId("spotlight-btn-linear-channel").click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const headerBottom =
            document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
          const hudTop =
            document
              .getElementById("master-chart-hud")
              ?.getBoundingClientRect().top ?? -1;
          return hudTop - (headerBottom - 2);
        });
      })
      .toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("spotlight-banner")).toBeVisible();
    await page.getByTestId("spotlight-banner").click();
    await expect(page.getByTestId("spotlight-banner")).toBeHidden();

    await page.getByTestId("spotlight-btn-btc-gold").click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const headerBottom =
            document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
          const hudTop =
            document
              .getElementById("master-chart-hud")
              ?.getBoundingClientRect().top ?? -1;
          return hudTop - (headerBottom - 2);
        });
      })
      .toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("spotlight-banner")).toContainText(
      "BTC/Gold Sub-Panel",
    );
    await page.getByTestId("spotlight-banner").click();
    await expect(page.getByTestId("spotlight-banner")).toBeHidden();

    // 7. VolatilityLab mobile roadmap cards & 2045 full-span milestone card
    await expect(page.getByTestId("cycle-roadmap-mobile-cards")).toBeVisible();
    await expect(page.getByTestId("roadmap-card-2030")).toBeVisible();
    await expect(page.getByTestId("roadmap-card-2034")).toBeVisible();
    await expect(page.getByTestId("roadmap-card-2038")).toBeVisible();

    const milestoneCardWidths = await page.evaluate(() => {
      const explorer = document.querySelector(
        '[data-testid="volatility-explorer"]',
      );
      const grid = explorer?.lastElementChild;
      const cards = grid ? Array.from(grid.children) : [];
      return cards.map((c) => c.getBoundingClientRect().width);
    });
    expect(milestoneCardWidths.length).toBe(5);
    expect(milestoneCardWidths[4]).toBeGreaterThan(milestoneCardWidths[3] * 1.5);

    // 8. Stale live.json mobile header check: still single-row <= 62px with zero overflow
    await page.route("**/data/live.json*", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as {
        spot: { stale: boolean };
      };
      json.spot.stale = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });
    await page.goto("/");
    await expect(page.getByTestId("stale-badge")).toBeVisible();
    const staleHeaderBox = (await page.locator("header").boundingBox())!;
    expect(staleHeaderBox.height).toBeLessThanOrEqual(62);
    const staleOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(staleOverflow).toBeLessThanOrEqual(1);

    await page.goto("/simulator/");
    await expect(page.getByTestId("stale-badge")).toBeVisible();
    const staleSimHeaderBox = (await page.locator("header").boundingBox())!;
    expect(staleSimHeaderBox.height).toBeLessThanOrEqual(62);
    const staleSimOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(staleSimOverflow).toBeLessThanOrEqual(1);

    await page.goto("/insights/");
    await expect(page.getByTestId("live-status-pill")).toBeVisible();
    const insightsHeaderBox = (await page.locator("header").boundingBox())!;
    expect(insightsHeaderBox.height).toBeLessThanOrEqual(62);
    const insightsOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(insightsOverflow).toBeLessThanOrEqual(1);

    expectCleanTelemetry(telemetry);
  });
});
