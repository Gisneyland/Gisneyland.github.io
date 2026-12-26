import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";

const targets = [
  { name: "fengcheng-heya-2026", url: "https://fengcheng-heya-2026.web.app/", gate: false },
  { name: "gisneyland-pull-request-preview", url: "http://127.0.0.1:4173/", gate: true },
  { name: "gisneyland-device-diagnostics", url: "http://127.0.0.1:4173/device-test/?audit=1#diagnostics", gate: true },
];
const viewports = [
  { name: "desktop-1440", width: 1440, height: 1000 },
  { name: "mobile-390", width: 390, height: 844, isMobile: true, hasTouch: true },
];
const outDir = "artifacts/external-visual-audit";
await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const report = [];

try {
  for (const target of targets) {
    for (const viewport of viewports) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.isMobile ? 2 : 1,
        isMobile: Boolean(viewport.isMobile),
        hasTouch: Boolean(viewport.hasTouch),
      });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const externalScriptErrors = [];
      const failedRequests = [];
      page.on("console", msg => {
        if (msg.type() === "error") {
          consoleErrors.push({ text: msg.text(), url: msg.location().url || null });
        }
      });
      page.on("pageerror", error => {
        const entry = { message: error.message, stack: error.stack ?? null };
        // Google Translate runs in a third-party frame and can throw when
        // Chromium has no translation UI available. Keep it in the report,
        // but do not misclassify that vendor runtime exception as a site error.
        if (/Cannot read properties of undefined \(reading 'height'\)/.test(entry.message)
          && /translate\.googleapis\.com/.test(entry.stack || "")
          && /applyGoogleTranslation/.test(entry.stack || "")) {
          externalScriptErrors.push(entry);
        } else {
          pageErrors.push(entry);
        }
      });
      page.on("requestfailed", request => {
        const error = request.failure()?.errorText ?? "unknown";
        if (error !== "net::ERR_ABORTED") failedRequests.push({ url: request.url(), error });
      });
      const item = {
        site: target.name, url: target.url, viewport: viewport.name,
        status: null, finalUrl: null, title: null, description: null,
        headings: [], links: 0, images: 0, brokenImages: [],
        documentWidth: null, viewportWidth: viewport.width, horizontalOverflow: null,
        bodyTextSample: "", consoleErrors, pageErrors, externalScriptErrors, failedRequests,
        screenshot: null, error: null,
      };
      try {
        const response = await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.locator("body").waitFor({ state: "visible", timeout: 15000 });
        await Promise.race([
          page.evaluate(() => document.fonts?.ready),
          page.waitForTimeout(5000),
        ]);
        item.status = response?.status() ?? null;
        item.finalUrl = page.url();
        await page.waitForTimeout(1200);
        item.title = await page.title();
        item.description = await page.locator('meta[name="description"]').getAttribute("content").catch(() => null);
        item.headings = await page.locator("h1,h2,h3").allTextContents().then(xs => xs.map(x => x.trim()).filter(Boolean).slice(0, 40));
        item.links = await page.locator("a[href]").count();
        item.images = await page.locator("img").count();
        item.brokenImages = await page.locator("img").evaluateAll(imgs =>
          imgs.filter(img => !img.complete || img.naturalWidth === 0).map(img => img.currentSrc || img.src).slice(0, 30)
        );
        const layoutWidths = await page.evaluate(() => ({
          documentWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          viewportWidth: window.innerWidth,
        }));
        item.documentWidth = layoutWidths.documentWidth;
        item.clientWidth = layoutWidths.clientWidth;
        item.actualViewportWidth = layoutWidths.viewportWidth;
        item.horizontalOverflow = item.documentWidth > item.clientWidth + 1;
        // html overflow-x: clip can clamp document scrollWidth and hide a
        // real layout defect. Inspect visible element bounds as a second,
        // independent signal, while allowing intentional horizontal scrollers
        // and descendants clipped by their own containers.
        item.layoutOverflowElements = await page.evaluate(() => {
          const viewportWidth = document.documentElement.clientWidth;
          const insideContainedRegion = element => {
            // Google Translate injects off-canvas helper UI into the document.
            // It is third-party chrome, not part of the page layout under audit.
            for (let node = element; node && node !== document.body; node = node.parentElement) {
              const classes = typeof node.className === "string" ? node.className : "";
              if (classes.split(/\s+/).some(name => name.startsWith("VIpgJd-"))) return true;
            }
            for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
              const overflowX = getComputedStyle(parent).overflowX;
              if (["auto", "scroll", "hidden", "clip"].includes(overflowX)) return true;
            }
            return false;
          };
          return Array.from(document.body.querySelectorAll("*")).filter(element => {
            if (insideContainedRegion(element)) return false;
            const style = getComputedStyle(element);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05) return false;
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && (rect.left < -1 || rect.right > viewportWidth + 1);
          }).slice(0, 20).map(element => {
            const rect = element.getBoundingClientRect();
            return {
              tag: element.tagName.toLowerCase(),
              id: element.id || null,
              className: typeof element.className === "string" ? element.className.slice(0, 100) : null,
              left: Math.round(rect.left),
              right: Math.round(rect.right),
            };
          });
        });
        item.layoutOverflow = item.layoutOverflowElements.length > 0;
        item.bodyTextSample = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 1200);
        if (target.name === "gisneyland-pull-request-preview") {
          item.editorRuntimeModules = await page.evaluate(() => ({
            model: typeof window.SiteEditorModel?.normalize === "function",
            rich: typeof window.SiteEditorRich?.readRuns === "function",
            dom: typeof window.SiteEditorDOM?.capture === "function",
            dialogs: typeof window.SiteEditorDialogs?.create === "function",
            inline: typeof window.SiteEditorInline?.create === "function",
          }));
          item.editorRuntimeModulesReady = Object.values(item.editorRuntimeModules).every(Boolean);
        }
        await page.emulateMedia({ reducedMotion: "reduce" });
        item.reducedMotion = await page.evaluate(() => ({
          ambientAnimation: getComputedStyle(document.body, "::before").animationName,
          skeletonAnimation: document.querySelector(".skeleton-block, .news-skeleton")
            ? getComputedStyle(document.querySelector(".skeleton-block, .news-skeleton")).animationName
            : "no-skeleton",
        }));
        item.reducedMotionReady = item.reducedMotion.ambientAnimation === "none"
          && ["none", "no-skeleton"].includes(item.reducedMotion.skeletonAnimation);
        if (target.name === "gisneyland-pull-request-preview") {
          item.heroCtaContrast = await page.evaluate(() => {
            const parseColor = value => {
              const match = value.match(/^rgba?\(([^)]+)\)$/);
              if (!match) return null;
              const channels = match[1].split(",").map(part => Number.parseFloat(part.trim()));
              return channels.length >= 3 && channels.slice(0, 3).every(Number.isFinite)
                ? channels.slice(0, 3).map(channel => channel / 255)
                : null;
            };
            const luminance = color => {
              const linear = color.map(channel => channel <= 0.04045
                ? channel / 12.92
                : ((channel + 0.055) / 1.055) ** 2.4);
              return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
            };
            const measure = theme => {
              if (theme === "dark") document.documentElement.setAttribute("data-theme", "dark");
              else document.documentElement.removeAttribute("data-theme");
              const button = document.querySelector(".hero-card .hero-actions .btn");
              if (!button) return { theme, found: false, ratio: null };
              const style = getComputedStyle(button);
              const foreground = parseColor(style.color);
              const background = parseColor(style.backgroundColor);
              if (!foreground || !background) return {
                theme, found: true, color: style.color, background: style.backgroundColor, ratio: null,
              };
              const light = Math.max(luminance(foreground), luminance(background));
              const dark = Math.min(luminance(foreground), luminance(background));
              return {
                theme, found: true, color: style.color, background: style.backgroundColor,
                ratio: Number(((light + 0.05) / (dark + 0.05)).toFixed(2)),
              };
            };
            const results = [measure("light"), measure("dark")];
            document.documentElement.removeAttribute("data-theme");
            return results;
          });
          item.heroCtaContrastReady = item.heroCtaContrast.length === 2
            && item.heroCtaContrast.every(result => result.found && result.ratio >= 4.5);
        }
        if (target.name === "gisneyland-device-diagnostics") {
          const tapButton = page.locator("#tap-test");
          await tapButton.scrollIntoViewIfNeeded();
          if (viewport.hasTouch) {
            const bounds = await tapButton.boundingBox();
            if (!bounds) throw new Error("Touch test button is not visible");
            const viewportSize = page.viewportSize();
            const centerX = bounds.x + bounds.width / 2;
            const centerY = bounds.y + bounds.height / 2;
            if (centerX < 0 || centerY < 0 || centerX > viewportSize.width || centerY > viewportSize.height) {
              throw new Error("Touch test button center is outside the visible viewport");
            }
            await page.touchscreen.tap(centerX, centerY);
          } else {
            await tapButton.click();
          }
          await page.waitForFunction(
            () => document.querySelector("#tap-result")?.dataset.tested === "true",
            null,
            { timeout: 3000 },
          );
          item.diagnosticsButtonTest = await page.locator("#tap-result").getAttribute("data-tested");
          await page.locator("#keyboard-test").fill("qa-secret-marker");
          // Simulate a rejection whose raw reason contains typed text and a query token.
          // The diagnostic export must retain neither value.
          await page.evaluate(() => {
            const event = new Event("unhandledrejection");
            Object.defineProperty(event, "reason", {
              value: "qa-secret-marker https://example.test/path?token=private-query-value",
            });
            window.dispatchEvent(event);
          });
          const [download] = await Promise.all([
            page.waitForEvent("download"),
            page.locator("#download-report").click(),
          ]);
          item.diagnosticsReportDownload = download.suggestedFilename() === "gisneyland-device-diagnostic.json";
          const downloadPath = await download.path();
          const exported = downloadPath ? JSON.parse(await fs.readFile(downloadPath, "utf8")) : null;
          item.diagnosticsReportPrivacy = Boolean(exported
            && exported.page === "http://127.0.0.1:4173/device-test/"
            && exported.interaction.keyboardInputUsed === true
            && !JSON.stringify(exported).includes("qa-secret-marker")
            && !JSON.stringify(exported).includes("private-query-value")
            && !JSON.stringify(exported).includes("token=private"));
          if (item.diagnosticsButtonTest !== "true" || !item.diagnosticsReportDownload
            || !item.diagnosticsReportPrivacy) {
            throw new Error("Device diagnostics interaction or privacy checks failed");
          }
        }
        const screenshot = path.join(outDir, `${target.name}-${viewport.name}.png`);
        await page.screenshot({ path: screenshot, fullPage: true, animations: "disabled" });
        item.screenshot = screenshot;
      } catch (error) {
        item.error = error.message;
      }
      report.push(item);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
await fs.writeFile(path.join(outDir, "report.json"), JSON.stringify({
  generatedAt: new Date().toISOString(), results: report,
}, null, 2));
console.log(JSON.stringify(report.map(({site, viewport, status, title, horizontalOverflow, error}) =>
  ({site, viewport, status, title, horizontalOverflow, error})), null, 2));
const gatedFailures = report.filter(item => {
  const target = targets.find(candidate => candidate.name === item.site);
  const origin = new URL(item.url).origin;
  const sameOriginConsoleErrors = item.consoleErrors.filter(error => {
    if (!error.url) return true;
    try { return new URL(error.url).origin === origin; } catch { return true; }
  });
  const sameOriginFailedRequests = item.failedRequests.filter(request => {
    try { return new URL(request.url).origin === origin; } catch { return false; }
  });
  return target?.gate && (
    item.error || item.status !== 200 || item.horizontalOverflow || item.layoutOverflow ||
    item.reducedMotionReady !== true ||
    (item.site === "gisneyland-pull-request-preview" && item.heroCtaContrastReady !== true) ||
    item.brokenImages.length || item.pageErrors.length ||
    (item.site === "gisneyland-pull-request-preview" && item.editorRuntimeModulesReady !== true) ||
    sameOriginConsoleErrors.length || sameOriginFailedRequests.length
  );
});
if (gatedFailures.length) process.exitCode = 1;
