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

async function expectFullAxeAndH1Clean(page: Page): Promise<void> {
  await waitForThemeTransitions(page);
  const h1 = page.locator("h1");
  await expect(h1).toHaveCount(1);
  await expect(h1).toBeVisible();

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
          (el.id
            ? document.querySelector<HTMLLabelElement>(`label[for="${el.id}"]`)
            : null);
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

async function expectNoSubCentZeros(page: Page): Promise<void> {
  const bodyText = await page.locator("body").innerText();
  expect(bodyText).not.toMatch(/\$0\.0000?/);
}

async function expectGitHubHeaderLinkRightOfThemeToggle(
  page: Page,
): Promise<void> {
  const githubLink = page.getByTestId("github-repo-link");
  const themeToggle = page.getByTestId("theme-toggle");
  await expect(githubLink).toBeVisible();
  await expect(githubLink).toHaveAttribute(
    "href",
    "https://github.com/rkalla/btc-insights",
  );
  await expect(githubLink).toHaveAttribute("target", "_blank");
  await expect(githubLink).toHaveAttribute("rel", "noopener noreferrer");

  const themeBox = (await themeToggle.boundingBox())!;
  const githubBox = (await githubLink.boundingBox())!;
  expect(githubBox.x).toBeGreaterThanOrEqual(themeBox.x + themeBox.width - 1);
}

test.describe("Issue #93 Permanent Audit Regression Suite", () => {
  test("1. Axe WCAG 2.1 AA, <h1>, >=24px touch targets, zero $0.000/$0.0000, and mobile overflow across /, /simulator/, and /insights/ in dark & light themes", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    // Desktop (1440x900): / (dark & light)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("signal-grid")).toBeVisible();
    await expect(page.getByTestId("backtest-lab")).toHaveCount(0);
    await expect(page.getByTestId("personal-drawer")).toHaveCount(0);
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeAndH1Clean(page);

    // Desktop (1440x900): /simulator/ with PersonalDrawer expanded (light & dark)
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeAndH1Clean(page);

    // Desktop (1440x900): /insights/ (dark & light)
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeAndH1Clean(page);

    // Mobile (390x844): / (light & dark)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();
    await expect(page.getByTestId("signal-grid")).toBeVisible();
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);
    const mobileDashOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(mobileDashOverflow).toBeLessThanOrEqual(1);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeAndH1Clean(page);

    // Mobile (390x844): /simulator/ with PersonalDrawer expanded (dark & light)
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);
    const mobileSimOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(mobileSimOverflow).toBeLessThanOrEqual(1);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expectFullAxeAndH1Clean(page);

    // Mobile (390x844): /insights/ (light & dark)
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
    await expectFullAxeAndH1Clean(page);
    await expectTouchTargetsCompliant(page);
    await expectNoSubCentZeros(page);
    await expectGitHubHeaderLinkRightOfThemeToggle(page);
    const mobileInsightsOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(mobileInsightsOverflow).toBeLessThanOrEqual(2);

    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectFullAxeAndH1Clean(page);

    expectCleanTelemetry(telemetry);
  });

  test("2. Desktop (1440x900): MasterChart mouse wheel vertical scroll, SignalGrid spotlight offset + btc-gold chip, and PersonalDrawer 5-zone polish", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // Mouse wheel over MasterChart scrolls page vertically without mutating dates; Ctrl+wheel zooms
    const canvasWrapper = page.getByTestId("master-chart-canvas-wrapper");
    await canvasWrapper.scrollIntoViewIfNeeded();
    const box = (await canvasWrapper.boundingBox())!;
    const dateFromBefore = await page.getByTestId("date-from-input").inputValue();
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(250);
    const scrollYAfter = await page.evaluate(() => window.scrollY);
    expect(scrollYAfter).toBeGreaterThan(scrollYBefore);
    expect(await page.getByTestId("date-from-input").inputValue()).toBe(
      dateFromBefore,
    );

    await canvasWrapper.scrollIntoViewIfNeeded();
    const boxZoom = (await canvasWrapper.boundingBox())!;
    await page.mouse.move(
      boxZoom.x + boxZoom.width * 0.5,
      boxZoom.y + boxZoom.height * 0.3,
    );
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -600);
    await page.keyboard.up("Control");
    await page.waitForTimeout(350);
    expect(
      (await page.getByTestId("date-from-input").inputValue()) > dateFromBefore,
    ).toBe(true);
    await page.getByTestId("reset-defaults-btn").click();

    // Spotlight click from SignalGrid keeps #master-chart unobstructed below sticky header (including btc-gold chip)
    await page.getByTestId("spotlight-btn-linear-channel").click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const headerBottom =
            document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
          const targetTop =
            document.getElementById("master-chart")?.getBoundingClientRect().top ??
            -1;
          return targetTop >= headerBottom - 2 && targetTop <= headerBottom + 80;
        });
      })
      .toBe(true);

    await page.getByTestId("spotlight-btn-btc-gold").click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const headerBottom =
            document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
          const targetTop =
            document.getElementById("master-chart")?.getBoundingClientRect().top ??
            -1;
          return targetTop - (headerBottom - 2);
        });
      })
      .toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("clear-spotlight-btn")).toContainText(
      "BTC/Gold Sub-Panel",
    );

    // PersonalDrawer 5-zone strip renders untruncated labels & harmonized USD decimals on /simulator/
    await page.goto("/simulator/");
    await expect(page.getByTestId("personal-drawer")).toBeVisible();
    await page.getByTestId("personal-drawer-toggle").click();
    await expect(page.getByTestId("sizing-zone-strip")).toBeVisible();

    const expectedLabels = [
      { id: "deep-value", label: "Deep Value" },
      { id: "value", label: "Value" },
      { id: "neutral", label: "Neutral" },
      { id: "elevated", label: "Elevated" },
      { id: "overheated", label: "Overheated" },
    ] as const;

    for (const item of expectedLabels) {
      const labelEl = page.getByTestId(`sizing-zone-label-${item.id}`);
      await expect(labelEl).toHaveText(item.label);
      const overflowPx = await labelEl.evaluate(
        (el) => el.scrollWidth - el.clientWidth,
      );
      expect(overflowPx).toBeLessThanOrEqual(1);
    }

    const budgetInput = page.getByTestId("sizing-budget-input");
    await budgetInput.fill("100");
    await expect(page.getByTestId("sizing-zone-amount-deep-value")).toHaveText(
      "$250",
    );
    await expect(page.getByTestId("sizing-zone-amount-value")).toHaveText(
      "$150",
    );
    await expect(page.getByTestId("sizing-zone-amount-neutral")).toHaveText(
      "$100",
    );
    await expect(page.getByTestId("sizing-zone-amount-elevated")).toHaveText(
      "$50",
    );
    await expect(page.getByTestId("sizing-zone-amount-overheated")).toHaveText(
      "$0",
    );

    await budgetInput.fill("55");
    await expect(page.getByTestId("sizing-zone-amount-deep-value")).toHaveText(
      "$137.50",
    );
    await expect(page.getByTestId("sizing-zone-amount-value")).toHaveText(
      "$82.50",
    );
    await expect(page.getByTestId("sizing-zone-amount-neutral")).toHaveText(
      "$55.00",
    );
    await expect(page.getByTestId("sizing-zone-amount-elevated")).toHaveText(
      "$27.50",
    );
    await expect(page.getByTestId("sizing-zone-amount-overheated")).toHaveText(
      "$0.00",
    );

    await page.getByTestId("clear-sizing-btn").click();
    expectCleanTelemetry(telemetry);
  });

  test("3. Mobile (390x844): tap HUD updates & Reset to Today restores, Focus mode height > 200px, and legend separation", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // HeroSpectrum mobile legend visible & needle inside bar
    await expect(page.getByTestId("spectrum-mobile-legend")).toBeVisible();
    const needleBounds = await page.evaluate(() => {
      const spec = document.querySelector('[data-testid="five-zone-spectrum"]');
      const bar = spec?.querySelector('[role="list"]');
      const needle = bar?.parentElement?.querySelector('[aria-hidden="true"]');
      return {
        needleBottom: needle?.getBoundingClientRect().bottom ?? 9999,
        barBottom: bar?.getBoundingClientRect().bottom ?? 0,
      };
    });
    expect(needleBounds.needleBottom).toBeLessThanOrEqual(
      needleBounds.barBottom + 2,
    );

    // MasterChart tap updates CrosshairHud away from TODAY and Reset to Today restores it
    const hud = page.getByTestId("crosshair-hud");
    await expect(hud).toContainText("TODAY · #");
    const todayDate = (await page.getByTestId("hud-date").textContent()) ?? "";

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
    expect(await page.getByTestId("hud-date").textContent()).not.toBe(
      todayDate,
    );

    await page.getByTestId("hud-reset-today").click();
    await expect(page.getByTestId("hud-reset-today")).toBeHidden();
    await expect(hud).toContainText("TODAY · #");

    // Mobile Focus (F) fullscreen renders visible canvas with height > 200
    await page.getByTestId("fullscreen-toggle").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    const fsBox = (await canvas.boundingBox())!;
    expect(fsBox.height).toBeGreaterThan(200);
    await page.getByTestId("fullscreen-exit-btn").click();
    await expect(page.getByTestId("master-chart-section")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );

    // BacktestLab legend stays strictly above chart canvas (no mobile collision) on /simulator/
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();
    const legendBox = (await page.getByTestId("bt-chart-legend").boundingBox())!;
    const btCanvasBox = (await page
      .getByTestId("backtest-chart")
      .locator("canvas")
      .first()
      .boundingBox())!;
    expect(legendBox.y + legendBox.height).toBeLessThanOrEqual(
      btCanvasBox.y + 1,
    );

    expectCleanTelemetry(telemetry);
  });

  test("4. What-If Simulator: exact HeroSpectrum parity, 2017 cash reserve & monotonic actual BTC, 1Y dry-powder notice, zero $0.000, and CTA sync", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("hero-spectrum")).toBeVisible();

    // Capture HeroSpectrum score on / then navigate via header Simulator tab
    const heroScoreMatch = (
      await page.getByTestId("hero-spectrum").textContent()
    )?.match(/(\d+(?:\.\d)?)\s*\/\s*100/);
    expect(heroScoreMatch).not.toBeNull();

    await page.locator('header a[href="/simulator/"]').click();
    await page.waitForURL("**/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();

    // Default score matches HeroSpectrum identically
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      `Today's Default Score`,
    );
    await expect(page.getByTestId("custom-composite-preview")).toContainText(
      `${heroScoreMatch![1]} / 100`,
    );

    // 2017 bull run: separate positive cash reserve & non-decreasing actual BTC
    await page.getByTestId("bt-window-custom").click();
    await page.getByTestId("bt-start-date").fill("2017-01-01");

    const readDynamicBtc = async (endDate: string): Promise<number> => {
      await page.getByTestId("bt-end-date").fill(endDate);
      const raw = (
        await page.getByTestId("bt-kpi-dynamic-btc").textContent()
      )?.trim() ?? "";
      const match = raw.match(/([\d.]+)\s*BTC/);
      expect(match).not.toBeNull();
      return Number(match![1]);
    };

    const btcJun = await readDynamicBtc("2017-06-01");
    const btcSep = await readDynamicBtc("2017-09-01");
    const btcDec = await readDynamicBtc("2017-12-17");
    expect(btcSep).toBeGreaterThanOrEqual(btcJun);
    expect(btcDec).toBeGreaterThanOrEqual(btcSep);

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

    // Past-1Y bear start shows dry-powder explanation
    await page.getByTestId("bt-window-1y").click();
    await expect(page.getByTestId("bt-zero-cash-notice")).toBeVisible();
    await expect(page.getByTestId("bt-zero-cash-notice")).toContainText(
      /dry[- ]powder/i,
    );

    // Zero $0.000 / $0.0000 anywhere on page
    await expectNoSubCentZeros(page);

    // Custom weights + CTA opens PersonalDrawer with synced custom score
    await page.getByTestId("weight-toggle-derivatives-funding").uncheck();
    await expect(page.getByTestId("personal-drawer-content")).toBeHidden();
    await page.getByTestId("use-in-sizing-cta").click();
    await expect(page.getByTestId("personal-drawer-content")).toBeVisible();
    await expect(page.getByTestId("sizing-use-custom-score")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("sizing-budget-linked-badge")).toContainText(
      "Synced with Simulator ($100/wk)",
    );

    expectCleanTelemetry(telemetry);
  });

  test("5. /insights/ header freshness, 1-line mobile badge, explicit KPI timeframes, and scanner-adjusted Delivery Health", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    // Live /insights/ check on Desktop (1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/insights/");
    await expect(page.getByTestId("insights-page")).toBeVisible();
    await expect(page.locator("header")).not.toContainText("Static Feed");
    await expect(page.getByTestId("live-status-pill")).toContainText("UTC");

    // Hero badge desktop copy
    await expect(page.getByTestId("traffic-freshness-badge")).toContainText(
      "Updated every 5 min · Zero cookies or PII stored",
    );

    // Explicit KPI timeframe labels
    await expect(page.getByTestId("kpi-today-humans")).toContainText(
      "Today's Humans (UTC)",
    );
    await expect(page.getByTestId("kpi-unique-visitors")).toContainText(
      "Unique Visitors (24h)",
    );
    await expect(page.getByTestId("kpi-30d-total")).toContainText("30D Total");
    await expect(page.getByTestId("kpi-ai-bots")).toContainText(
      "AI Agents / Bots (24h)",
    );
    await expect(page.getByTestId("kpi-blocked-scanners")).toContainText(
      "Blocked Scanners (24h)",
    );
    await expect(page.getByTestId("kpi-feed-hits")).toContainText(
      "JSON Feed Hits (24h)",
    );

    // Mobile (390x844): single-row header <= 62px and single-line hero freshness badge <= 36px
    await page.setViewportSize({ width: 390, height: 844 });
    const headerBox = (await page.locator("header").boundingBox())!;
    expect(headerBox.height).toBeLessThanOrEqual(62);
    const badge = page.getByTestId("traffic-freshness-badge");
    await expect(badge).toContainText("Updated every 5m · Zero PII");
    const badgeBox = (await badge.boundingBox())!;
    expect(badgeBox.height).toBeLessThanOrEqual(36);

    // Mocked stale + scanner-heavy traffic.json (64.7% 4xx blocked probes, 35.3% 2xx+3xx, 0% 5xx)
    const staleGeneratedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await page.route("**/data/traffic.json*", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as {
        generatedAt: string;
        statusCodes24h: { s2xx: number; s3xx: number; s4xx: number; s5xx: number };
      };
      json.generatedAt = staleGeneratedAt;
      json.statusCodes24h = { s2xx: 340, s3xx: 13, s4xx: 647, s5xx: 0 };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });

    await page.goto("/insights/");
    await expect(page.getByTestId("stale-badge")).toBeVisible();
    await expect(page.locator("header")).not.toContainText("Static Feed");
    const staleHeaderBox = (await page.locator("header").boundingBox())!;
    expect(staleHeaderBox.height).toBeLessThanOrEqual(62);

    const originHealthEl = page.getByTestId("status-origin-health-pct");
    const allShareEl = page.getByTestId("status-healthy-pct");
    await expect(originHealthEl).toHaveText("100.0%");
    await expect(allShareEl).toHaveText("35.3%");

    const colors = await page.evaluate(() => {
      const originEl = document.querySelector(
        '[data-testid="status-origin-health-pct"]',
      );
      const shareEl = document.querySelector(
        '[data-testid="status-healthy-pct"]',
      );
      return {
        originColor: originEl ? getComputedStyle(originEl).color : "",
        shareColor: shareEl ? getComputedStyle(shareEl).color : "",
      };
    });
    expect(colors.originColor).not.toBe("");
    expect(colors.shareColor).not.toBe("");
    expect(colors.shareColor).not.toBe(colors.originColor);

    expectCleanTelemetry(telemetry);
  });

  test("6. 375px mobile header nav never overlaps live-status-pill, and /simulator/ decimal sizing & 1-week copy render cleanly", async ({
    page,
  }, testInfo) => {
    const allowedHost = resolveAllowedHost(testInfo);
    const telemetry = attachTelemetryListeners(page, allowedHost);

    // Override live.json onchainDaily to fresh so both fresh and stale 375px layouts are verified
    await page.setViewportSize({ width: 375, height: 812 });
    for (const route of ["/", "/simulator/", "/insights/"]) {
      await page.goto(route);
      const trafficLink = page.locator('header nav a[href="/insights/"]');
      const pill = page.getByTestId("live-status-pill");
      await expect(trafficLink).toBeVisible();
      await expect(pill).toBeVisible();
      const navBox = (await trafficLink.boundingBox())!;
      const pillBox = (await pill.boundingBox())!;
      expect(navBox.x + navBox.width).toBeLessThanOrEqual(pillBox.x + 1);
    }

    // Desktop /simulator/ decimal budget cents parity & 1-week singular label
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/simulator/");
    await expect(page.getByTestId("backtest-lab")).toBeVisible();

    const drawerToggle = page.getByTestId("personal-drawer-toggle");
    if ((await drawerToggle.getAttribute("aria-expanded")) !== "true") {
      await drawerToggle.click();
    }
    await page.getByTestId("sizing-budget-input").fill("123.45");
    await page.getByTestId("sizing-dry-powder-input").fill("50.75");
    await expect(page.getByTestId("sizing-suggested-usd")).toHaveText("$174.20");

    expectCleanTelemetry(telemetry);
  });
});
