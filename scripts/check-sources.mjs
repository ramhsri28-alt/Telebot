#!/usr/bin/env node
/**
 * Source health check for the earning module.
 *
 * Reads the declarative source list from sources.ts, checks robots.txt for each
 * enabled source, fetches it once and prints the HTTP status, size and a rough
 * item count. No login, no bypass, no extra requests.
 *
 * Usage: npm run sources:check
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES_FILE = path.join(ROOT, "src/modules/earning-opportunities/sources.ts");
const USER_AGENT =
  "PersonalOpportunityFinder/0.1 (+personal daily digest; single owner; no crawling)";
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

function parseSources(text) {
  const start = text.indexOf("EARNING_SOURCES");
  if (start < 0) throw new Error("EARNING_SOURCES not found");
  const body = text.slice(start);
  const blocks = body.split(/\n  \{\n/).slice(1);
  const sources = [];
  for (const block of blocks) {
    const end = block.indexOf("\n  },");
    const chunk = end < 0 ? block : block.slice(0, end);
    const key = chunk.match(/\bkey:\s*"([^"]+)"/)?.[1];
    const name = chunk.match(/\bname:\s*"([^"]+)"/)?.[1];
    const url = chunk.match(/\burl:\s*"([^"]+)"/)?.[1];
    const isEnabled = chunk.match(/\bisEnabled:\s*(true|false)/)?.[1] === "true";
    const kind = chunk.match(/\bkind:\s*"([^"]+)"/)?.[1] ?? "json";
    if (key && name && url) sources.push({ key, name, url, kind, isEnabled });
    if (end < 0) break;
  }
  return sources;
}

async function fetchOnce(url, accept) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept },
      redirect: "follow",
      signal: controller.signal,
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "",
      body: buffer.subarray(0, MAX_BYTES).toString("utf8"),
      bytes: buffer.length,
    };
  } catch (error) {
    return { status: null, contentType: "", body: "", bytes: 0, error: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

function robotsAllows(robotsText, targetPath) {
  let applies = false;
  for (const rawLine of robotsText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (line.length === 0) continue;
    const [field, ...rest] = line.split(":");
    const name = (field ?? "").trim().toLowerCase();
    const value = rest.join(":").trim();
    if (name === "user-agent") {
      applies = value === "*";
      continue;
    }
    if (!applies) continue;
    if (name === "disallow" && value.length > 0 && targetPath.startsWith(value)) return false;
  }
  return true;
}

function countItems(kind, body) {
  if (kind === "json") {
    try {
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed)) return parsed.length;
      if (parsed && typeof parsed === "object") {
        for (const key of ["items", "jobs", "results", "data", "result"]) {
          const value = parsed[key];
          if (Array.isArray(value)) return value.length;
          if (value && typeof value === "object") {
            for (const inner of ["projects", "contests", "jobs", "items", "results"]) {
              if (Array.isArray(value[inner])) return value[inner].length;
            }
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }
  if (kind === "rss") {
    return (body.match(/<(?:item|entry)[\s>]/gi) ?? []).length;
  }
  return (body.match(/<a\s+[^>]*href=/gi) ?? []).length;
}

async function main() {
  const text = await readFile(SOURCES_FILE, "utf8");
  const sources = parseSources(text);
  const enabled = sources.filter((source) => source.isEnabled);
  let failures = 0;

  console.log(`Earning sources: ${sources.length} declared, ${enabled.length} enabled\n`);
  console.log(
    ["source", "robots", "http", "items", "size", "detail"].join("\t"),
  );

  for (const source of enabled) {
    const url = new URL(source.url);
    const robotsUrl = `${url.origin}/robots.txt`;
    const robots = await fetchOnce(robotsUrl, "text/plain, */*");
    let robotsLabel = "absent";
    let allowed = true;
    if (robots.status === 200) {
      allowed = robotsAllows(robots.body, url.pathname + url.search);
      robotsLabel = allowed ? "allow" : "BLOCKED";
    } else if (robots.status && robots.status >= 500) {
      robotsLabel = `fail(${robots.status})`;
      allowed = false;
    } else if (robots.status === null) {
      robotsLabel = "unreadable";
      allowed = false;
    }

    if (!allowed) {
      failures += 1;
      console.log(
        [source.key, robotsLabel, "-", "-", "-", "skipped because robots.txt does not allow"].join("\t"),
      );
      continue;
    }

    const result = await fetchOnce(source.url, "application/json, application/xml, text/xml, */*");
    const ok = result.status !== null && result.status >= 200 && result.status < 300;
    if (!ok) failures += 1;
    const items = ok ? countItems(source.kind, result.body) : null;
    const detail = ok
      ? result.bytes > MAX_BYTES
        ? `over ${MAX_BYTES} byte cap`
        : result.contentType.split(";")[0].trim() || "-"
      : result.error ?? `HTTP ${result.status}`;
    console.log(
      [
        source.key,
        robotsLabel,
        result.status ?? "ERR",
        items === null ? "-" : String(items),
        ok ? `${Math.round(result.bytes / 1024)} KB` : "-",
        detail,
      ].join("\t"),
    );
  }

  console.log(`\n${enabled.length - failures}/${enabled.length} enabled sources OK`);
  process.exitCode = failures > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
