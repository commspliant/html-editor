#!/usr/bin/env node
/**
 * Crawl Storybook stories and record render failures.
 *
 * Usage:
 *   npm run storybook   # terminal 1 (default port 6007)
 *   npm run storybook:smoke
 */

import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const baseUrl = (process.env.STORYBOOK_URL ?? "http://localhost:6007").replace(/\/$/, "");
const defaultTimeoutMs = Number(process.env.STORYBOOK_SMOKE_TIMEOUT_MS ?? "15000");
const outputPath = process.env.STORYBOOK_SMOKE_OUTPUT
  ? path.resolve(projectRoot, process.env.STORYBOOK_SMOKE_OUTPUT)
  : path.resolve(projectRoot, "docs", `storybook-audit-${new Date().toISOString().slice(0, 10)}.md`);

async function loadIndex() {
  const res = await fetch(`${baseUrl}/index.json`);
  if (!res.ok) {
    throw new Error(`Failed to load index.json (${res.status}). Is Storybook running at ${baseUrl}?`);
  }
  return res.json();
}

function collectStories(index) {
  const entries = index.entries ?? index.stories ?? {};
  return Object.values(entries).filter((entry) => entry.type === "story");
}

async function runWithPlaywright(story) {
  const timeoutMs =
    Number(story.parameters?.storybook?.smokeTimeoutMs) || defaultTimeoutMs;

  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const failedApi = [];
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (url.includes("/api/")) failedApi.push(url);
  });

  const storyUrl = `${baseUrl}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`;

  let overlayText = "";
  let pageError = "";

  try {
    page.on("pageerror", (err) => {
      pageError = err.message;
    });
    await page.goto(storyUrl, { waitUntil: "load", timeout: timeoutMs });
    await page.waitForTimeout(600);

    const viteOverlay = page.locator("vite-error-overlay");
    const sbError = page.locator(".sb-errordisplay");
    if (await viteOverlay.count()) {
      overlayText = (await viteOverlay.first().textContent())?.trim() ?? "Vite error overlay";
    } else if (await sbError.isVisible().catch(() => false)) {
      overlayText = (await sbError.textContent())?.trim() ?? "Storybook error display";
    }
  } catch (err) {
    pageError = err instanceof Error ? err.message : String(err);
  } finally {
    await browser.close();
  }

  const category = overlayText
    ? "render-error"
    : pageError
      ? "runtime"
      : failedApi.length
        ? "api"
        : "ok";

  const errorParts = [overlayText, pageError, ...failedApi.slice(0, 2)].filter(Boolean);

  return {
    id: story.id,
    title: story.title,
    name: story.name,
    status: category === "ok" ? "pass" : "fail",
    category,
    error: errorParts.join(" | ").slice(0, 500),
  };
}

async function main() {
  const index = await loadIndex();
  const stories = collectStories(index);
  if (stories.length === 0) {
    throw new Error("No stories found in index.json");
  }

  try {
    await import("playwright");
  } catch {
    console.error(
      "playwright is not installed. Run: npm install -D playwright && npx playwright install chromium",
    );
    process.exit(1);
  }

  const results = [];
  for (const story of stories) {
    process.stdout.write(`Checking ${story.title} / ${story.name}...\n`);
    results.push(await runWithPlaywright(story));
  }

  const failed = results.filter((row) => row.status === "fail");
  const passed = results.length - failed.length;

  const lines = [
    "# Storybook audit",
    "",
    `Date: ${new Date().toISOString()}`,
    `Base URL: ${baseUrl}`,
    `Stories checked: ${results.length}`,
    `Passed: ${passed}`,
    `Failed: ${failed.length}`,
    "",
    "## Failures",
    "",
    "| Title | Story | Category | Error |",
    "| --- | --- | --- | --- |",
    ...failed.map(
      (row) => `| ${row.title} | ${row.name} | ${row.category} | ${row.error.replace(/\|/g, "\\|")} |`,
    ),
    "",
    "## All results",
    "",
    "| Title | Story | Status | Category |",
    "| --- | --- | --- | --- |",
    ...results.map((row) => `| ${row.title} | ${row.name} | ${row.status} | ${row.category} |`),
    "",
  ];

  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, lines.join("\n"), "utf8");

  console.log(`\nWrote ${outputPath}`);
  console.log(`Passed ${passed}/${results.length}`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});