#!/usr/bin/env node

// src/cli/index.ts
import { existsSync as existsSync8, mkdirSync as mkdirSync4, statSync as statSync8, writeFileSync as writeFileSync7 } from "fs";
import path18 from "path";
import { Command } from "commander";

// src/runner/catalog.ts
import { readFileSync, statSync } from "fs";
import path from "path";
var generalHint = '  configure "reports" globs in flakefinder.config.json';
var runnerCatalog = {
  auto: { reports: [], hint: generalHint, quarantine: "none" },
  pytest: {
    reports: ["junit*.xml"],
    hint: "  pytest: ensure reports are written, e.g. in pytest.ini:\n    [pytest]\n    addopts = --junitxml=junit.xml",
    quarantine: "node-ids"
  },
  jest: {
    reports: ["junit.xml", "test-results/junit*.xml"],
    hint: "  jest: add the jest-junit reporter (npm i -D jest-junit), jest.config:\n    reporters: ['default', ['jest-junit', { outputDirectory: '.', outputName: 'junit.xml' }]]",
    quarantine: "names"
  },
  mocha: {
    reports: ["test-results/report.json", "mocha-report.json"],
    hint: "  mocha: emit JSON reports:\n    mocha --reporter json --reporter-options output=test-results/report.json",
    quarantine: "names"
  },
  go: {
    reports: ["test-output.jsonl"],
    hint: "  go: write the JSON stream to the expected file:\n    go test -json ./... > test-output.jsonl",
    quarantine: "none"
  },
  generic: { reports: [], hint: generalHint, quarantine: "none" }
};
var RUNNER_NAMES = Object.keys(runnerCatalog);
function detectRunner(cwd) {
  const has = (f) => {
    try {
      statSync(path.join(cwd, f));
      return true;
    } catch {
      return false;
    }
  };
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const scripts = JSON.stringify(pkg.scripts ?? {});
      if (deps.jest || deps.vitest || /\b(jest|vitest)\b/.test(scripts)) return "jest";
      if (deps.mocha || /\bmocha\b/.test(scripts)) return "mocha";
    } catch {
    }
  }
  if (has("pyproject.toml") || has("pytest.ini") || has("setup.py") || has("setup.cfg"))
    return "pytest";
  if (has(".mocharc.yml") || has(".mocharc.json") || has(".mocharc.js") || has(".mocharc.cjs"))
    return "mocha";
  if (has("go.mod")) return "go";
  return "generic";
}

// src/config.ts
import { existsSync, readFileSync as readFileSync2 } from "fs";
import path2 from "path";
var CONFIG_FILE_NAME = "flakefinder.config.json";
function stripJsonComments(text2) {
  let out = "";
  let i = 0;
  let inString = false;
  let quote = "";
  while (i < text2.length) {
    const c = text2[i];
    const next = text2[i + 1];
    if (inString) {
      if (c === "\\") {
        out += c + (next ?? "");
        i += 2;
        continue;
      }
      if (c === quote) inString = false;
      out += c;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < text2.length && text2[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < text2.length && !(text2[i] === "*" && text2[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return stripTrailingCommas(out);
}
function stripTrailingCommas(text2) {
  let out = "";
  let inString = false;
  let quote = "";
  for (let i = 0; i < text2.length; i++) {
    const c = text2[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text2[i + 1] ?? "";
        i++;
      } else if (c === quote) {
        inString = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      quote = c;
    } else if (c === ",") {
      let j = i + 1;
      while (j < text2.length && /\s/.test(text2[j])) j++;
      if (text2[j] === "}" || text2[j] === "]") continue;
    }
    out += c;
  }
  return out;
}
var ConfigValidationError = class extends Error {
};
var KNOWN_KEYS = /* @__PURE__ */ new Set([
  "$schema",
  "reports",
  "reportScopes",
  "storeDir",
  "maxRuns",
  "minRuns",
  "liveRetries",
  "flakeScoreThreshold",
  "slowThresholdMs",
  "slowMultiplier",
  "quarantineFile",
  "runner",
  "failOnFlakes",
  "retryMode",
  "timeoutSeconds"
]);
var RETRY_MODES = ["auto", "failed", "full"];
function describe(v) {
  if (typeof v === "string") return `"${v}" (string)`;
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return `${String(v)} (${typeof v})`;
}
var TIMEOUT_MAX_SECONDS = 2147483;
function checkInt(problems, key, v, min, max) {
  if (v === void 0) return;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    problems.push(`${key}: expected integer ${min}\u2013${max}, got ${describe(v)}`);
  }
}
function validateConfig(config) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new ConfigValidationError(
      `invalid flakefinder config: config must be a JSON object, got ${describe(config)}`
    );
  }
  const problems = [];
  for (const key of Object.keys(config)) {
    if (!KNOWN_KEYS.has(key)) {
      problems.push(`${key}: unknown key (valid keys: ${[...KNOWN_KEYS].sort().join(", ")})`);
    }
  }
  const c = config;
  if (c.$schema !== void 0 && (typeof c.$schema !== "string" || c.$schema.trim() === "")) {
    problems.push("$schema: expected non-empty string");
  }
  if (c.reports !== void 0) {
    const ok = Array.isArray(c.reports) && c.reports.every((x) => typeof x === "string" && x.trim() !== "");
    if (!ok)
      problems.push(
        `reports: expected array of non-empty glob strings, got ${describe(c.reports)}`
      );
  }
  if (c.reportScopes !== void 0 && (c.reportScopes === null || typeof c.reportScopes !== "object" || Array.isArray(c.reportScopes) || !Object.entries(c.reportScopes).every(
    ([glob, scope]) => glob.trim() !== "" && typeof scope === "string" && /^[\w.-]+$/.test(scope)
  ))) {
    problems.push(
      "reportScopes: expected an object mapping globs to stable names (letters, numbers, _, -, .)"
    );
  }
  if (c.storeDir !== void 0 && (typeof c.storeDir !== "string" || c.storeDir.trim() === "")) {
    problems.push(`storeDir: expected non-empty string, got ${describe(c.storeDir)}`);
  }
  checkInt(problems, "maxRuns", c.maxRuns, 1, 1e5);
  checkInt(problems, "minRuns", c.minRuns, 1, 1e3);
  checkInt(problems, "liveRetries", c.liveRetries, 0, 10);
  checkInt(problems, "flakeScoreThreshold", c.flakeScoreThreshold, 0, 100);
  if (c.slowThresholdMs !== void 0 && c.slowThresholdMs !== null && (typeof c.slowThresholdMs !== "number" || !Number.isFinite(c.slowThresholdMs) || c.slowThresholdMs <= 0)) {
    problems.push(
      `slowThresholdMs: expected positive number or null, got ${describe(c.slowThresholdMs)}`
    );
  }
  if (c.slowMultiplier !== void 0 && (typeof c.slowMultiplier !== "number" || !Number.isFinite(c.slowMultiplier) || c.slowMultiplier <= 0)) {
    problems.push(`slowMultiplier: expected positive number, got ${describe(c.slowMultiplier)}`);
  }
  if (c.quarantineFile !== void 0 && (typeof c.quarantineFile !== "string" || c.quarantineFile.trim() === "")) {
    problems.push(`quarantineFile: expected non-empty string, got ${describe(c.quarantineFile)}`);
  }
  if (c.runner !== void 0) {
    if (typeof c.runner !== "string" || !RUNNER_NAMES.includes(c.runner)) {
      const guess = RUNNER_NAMES.find(
        (r) => typeof c.runner === "string" && r.toLowerCase() === c.runner.toLowerCase()
      );
      problems.push(
        `runner: expected one of ${RUNNER_NAMES.join("|")}, got ${describe(c.runner)}` + (guess ? ` (did you mean "${guess}"?)` : "")
      );
    }
  }
  if (c.failOnFlakes !== void 0 && typeof c.failOnFlakes !== "boolean") {
    problems.push(`failOnFlakes: expected boolean, got ${describe(c.failOnFlakes)}`);
  }
  if (c.retryMode !== void 0) {
    const modes = RETRY_MODES;
    if (typeof c.retryMode !== "string" || !modes.includes(c.retryMode)) {
      problems.push(`retryMode: expected one of ${modes.join("|")}, got ${describe(c.retryMode)}`);
    }
  }
  if (c.timeoutSeconds !== null) {
    checkInt(problems, "timeoutSeconds", c.timeoutSeconds, 1, TIMEOUT_MAX_SECONDS);
  }
  if (problems.length > 0) {
    throw new ConfigValidationError(`invalid flakefinder config:
  - ${problems.join("\n  - ")}`);
  }
}
function resolveConfig(config = {}, overrides = {}) {
  validateConfig(config);
  validateConfig(overrides);
  const { $schema: _fileSchema, ...fileSettings } = config;
  const { $schema: _overrideSchema, ...overrideSettings } = overrides;
  return {
    reports: [],
    storeDir: ".flakefinder",
    maxRuns: 300,
    minRuns: 3,
    liveRetries: 2,
    flakeScoreThreshold: 30,
    slowThresholdMs: 1e4,
    slowMultiplier: 5,
    quarantineFile: "flakefinder.quarantine.json",
    runner: "auto",
    failOnFlakes: false,
    retryMode: "auto",
    timeoutSeconds: null,
    ...fileSettings,
    ...overrideSettings
  };
}
function anchorConfigPaths(config, configDir) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return config;
  const out = { ...config };
  for (const key of ["storeDir", "quarantineFile"]) {
    const v = out[key];
    if (typeof v === "string" && v.trim() !== "" && !path2.isAbsolute(v)) {
      out[key] = path2.resolve(configDir, v);
    }
  }
  return out;
}
function readConfigFile(file) {
  const abs = path2.resolve(file);
  let raw;
  try {
    raw = readFileSync2(abs, "utf8");
  } catch (err) {
    throw new Error(`cannot read config ${abs}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stripJsonComments(raw.replace(/^\uFEFF/, "")));
  } catch (err) {
    throw new Error(`invalid config in ${abs}: ${err.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `invalid config in ${abs}: config must be a JSON object, got ${describe(parsed)}`
    );
  }
  return anchorConfigPaths(parsed, path2.dirname(abs));
}
function loadConfig(cwd) {
  let dir = path2.resolve(cwd);
  for (let depth = 0; depth <= 3; depth++) {
    const candidate = path2.join(dir, CONFIG_FILE_NAME);
    if (existsSync(candidate)) {
      return { config: readConfigFile(candidate), path: candidate };
    }
    const parent = path2.dirname(dir);
    if (parent === dir || existsSync(path2.join(dir, ".git"))) break;
    dir = parent;
  }
  return { config: {}, path: null };
}

// src/doctor.ts
import { spawnSync } from "child_process";
import { existsSync as existsSync4, statSync as statSync4 } from "fs";
import path7 from "path";

// src/application/report-discovery.ts
import { realpathSync } from "fs";
import path4 from "path";

// src/util/glob.ts
import { lstatSync, readdirSync } from "fs";
import path3 from "path";
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", ".git", "dist", "coverage"]);
function globToRegExp(pattern, caseInsensitive) {
  const parts = pattern.split("/").filter((p) => p.length > 0);
  let re = "^";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "**") {
      re += "(?:[^/]+/)*";
      if (i === parts.length - 1) re += "[^/]*";
      continue;
    }
    let seg = "";
    for (const ch of part) {
      if (ch === "*") seg += "[^/]*";
      else if (ch === "?") seg += "[^/]";
      else seg += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    re += seg;
    if (i < parts.length - 1) re += "/";
  }
  if (!re.endsWith("$")) re += "$";
  return new RegExp(re, caseInsensitive ? "i" : void 0);
}
function expandBareReportPattern(pattern) {
  return pattern.includes("/") ? pattern : `**/${pattern}`;
}
var MAX_ALTERNATIVES = 64;
function normalizeGlob(pattern) {
  const glob = expandBareReportPattern(pattern.replace(/\\/g, "/").replace(/^\.\//, ""));
  let prefixes = [""];
  let offset = 0;
  for (const match of glob.matchAll(/\{([^{}/]+)\}|[{}]/g)) {
    const group = match[1];
    if (!group) return [glob];
    const choices = group.split(",", MAX_ALTERNATIVES + 1);
    if (choices.length < 2 || choices.includes("") || prefixes.length * choices.length > MAX_ALTERNATIVES) {
      return [glob];
    }
    const literal = glob.slice(offset, match.index);
    prefixes = prefixes.flatMap((prefix) => choices.map((choice) => prefix + literal + choice));
    offset = match.index + match[0].length;
  }
  return offset === 0 ? [glob] : prefixes.map((prefix) => prefix + glob.slice(offset));
}
function matchesReportGlob(relativePath, pattern) {
  const file = relativePath.replace(/\\/g, "/");
  return normalizeGlob(pattern).some(
    (glob) => globToRegExp(glob, process.platform === "win32").test(file)
  );
}
function literalPrefix(pattern) {
  const parts = pattern.split("/").filter(Boolean);
  const wildcard = parts.findIndex((part) => /[*?]/.test(part));
  const prefixParts = parts.slice(0, wildcard < 0 ? -1 : wildcard);
  return { parts, wildcard, prefixParts };
}
function prefixIssue(cwd, parts) {
  let ancestor = cwd;
  for (const part of parts) {
    ancestor = path3.join(ancestor, part);
    try {
      const stat = lstatSync(ancestor);
      if (stat.isSymbolicLink())
        return `Discovery skips symbolic link ${JSON.stringify(ancestor)}.`;
      if (!stat.isDirectory()) return `${JSON.stringify(ancestor)} is not a directory.`;
    } catch (err) {
      return err.code === "ENOENT" ? `Directory ${JSON.stringify(ancestor)} is missing.` : `Could not inspect directory ${JSON.stringify(ancestor)}.`;
    }
  }
}
function firstReportPrefixIssue(cwd, patterns) {
  for (const pattern of patterns) {
    for (const glob of normalizeGlob(pattern)) {
      const { parts, prefixParts } = literalPrefix(glob);
      if (parts.includes("..")) return 'Report globs skip paths containing "..".';
      const issue = prefixIssue(cwd, prefixParts);
      if (issue) return issue;
    }
  }
}
function matchGlobs(cwd, patterns) {
  if (patterns.length === 0) return [];
  const caseInsensitive = process.platform === "win32";
  const normalized = patterns.flatMap(normalizeGlob);
  const matches = /* @__PURE__ */ new Map();
  const searches = /* @__PURE__ */ new Map();
  const remember = (file) => {
    const key = caseInsensitive ? file.toLowerCase() : file;
    if (!matches.has(key)) matches.set(key, file);
  };
  const walk3 = (dir, rel, regexps) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const name = caseInsensitive ? entry.name.toLowerCase() : entry.name;
        if (entry.name.startsWith(".") || SKIP_DIRS.has(name)) continue;
        walk3(path3.join(dir, entry.name), relPath, regexps);
      } else if (entry.isFile() && regexps.some((regexp) => regexp.test(relPath))) {
        remember(path3.join(dir, entry.name));
      }
    }
  };
  for (const pattern of normalized) {
    const regexp = globToRegExp(pattern, caseInsensitive);
    const { parts, wildcard, prefixParts } = literalPrefix(pattern);
    if (parts.includes("..") || prefixIssue(cwd, prefixParts)) continue;
    const prefix = prefixParts.join("/");
    const start = path3.join(cwd, ...prefixParts);
    if (wildcard < 0) {
      const candidate = path3.join(cwd, ...parts);
      try {
        if (lstatSync(candidate).isFile() && regexp.test(parts.join("/"))) remember(candidate);
      } catch {
      }
      continue;
    }
    const key = caseInsensitive ? prefix.toLowerCase() : prefix;
    const search = searches.get(key);
    if (search) search.regexps.push(regexp);
    else searches.set(key, { dir: start, prefix, regexps: [regexp] });
  }
  for (const { dir, prefix, regexps } of searches.values()) walk3(dir, prefix, regexps);
  return [...matches.values()].sort();
}

// src/application/report-discovery.ts
function reportDiscoveryHint(cwd, patterns) {
  const base = `Report globs are relative to ${JSON.stringify(path4.resolve(cwd))}.`;
  if (!patterns.length) return `${base} No report globs are configured.`;
  const sample = patterns.slice(0, 3).map((pattern) => JSON.stringify(pattern)).join(", ");
  const issue = firstReportPrefixIssue(cwd, patterns);
  return [
    base,
    `Patterns: ${sample}${patterns.length > 3 ? ", \u2026" : ""}.`,
    issue,
    "Check the test runner\u2019s report output path."
  ].filter(Boolean).join(" ");
}
function discoverReportFiles(cwd, patterns, explicit = []) {
  if (explicit.length === 0) return matchGlobs(cwd, patterns);
  const seen = /* @__PURE__ */ new Set();
  const files = [];
  for (const file of explicit) {
    const resolved = path4.resolve(cwd, file);
    let identity = resolved;
    try {
      identity = realpathSync.native(resolved);
    } catch {
    }
    if (seen.has(identity)) continue;
    seen.add(identity);
    files.push(resolved);
  }
  return files;
}

// src/quarantine/manager.ts
import { existsSync as existsSync2, linkSync, readFileSync as readFileSync3, rmSync, statSync as statSync2, writeFileSync } from "fs";
import path5 from "path";

// src/runner/adapters.ts
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function titleAlternation(names) {
  const alts = names.map((n) => escapeRegExp(n.trim()).replace(/ > /g, "(?: > | )"));
  return [...new Set(alts)].join("|");
}
function failedNamesOf(records) {
  const names = /* @__PURE__ */ new Set();
  for (const r of records) {
    for (const t of r.results) {
      if (t.status === "fail" || t.status === "error") names.add(t.name);
    }
  }
  return [...names];
}
function failedOnlyArgs(runner, failedNames, quarantinedNames = []) {
  if (failedNames.length === 0) return null;
  switch (runner) {
    case "jest":
    case "mocha": {
      const include = titleAlternation(failedNames);
      const exclude = titleAlternation(quarantinedNames);
      const pattern = exclude !== "" ? `^(?=(?:.* )?(?:${include})\\s*$)(?!(?:.* )?(?:${exclude})\\s*$)` : `^(?:.* )?(?:${include})\\s*$`;
      return runner === "jest" ? ["-t", pattern] : ["--grep", pattern];
    }
    case "go": {
      const parents = new Set(failedNames.map((n) => n.includes("/") ? n.split("/")[0] : n));
      const pattern = `^(${[...parents].map(escapeRegExp).join("|")})$`;
      return ["-run", pattern];
    }
    case "pytest":
      return ["--lf"];
    default:
      return null;
  }
}

// src/util/atomic-rename.ts
import { renameSync } from "fs";
var RETRYABLE = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY"]);
var RETRY_ATTEMPTS = 30;
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function renameOverSync(from, to, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") {
    renameSync(from, to);
    return;
  }
  const attempts = opts.attempts ?? RETRY_ATTEMPTS;
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = err.code ?? "";
      if (attempt + 1 >= attempts || !RETRYABLE.has(code)) throw err;
      sleepSync(Math.min(5 * (attempt + 1), 100));
    }
  }
}

// src/util/iso-timestamp.ts
var ISO_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:[0-5]\d)$/;
function parseIsoTimestamp(value) {
  const date = ISO_TIMESTAMP.exec(value)?.[1];
  if (date === void 0) return void 0;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return void 0;
  const midnight = /* @__PURE__ */ new Date(`${date}T00:00:00Z`);
  if (!midnight.toISOString().startsWith(date)) return void 0;
  return timestamp;
}

// src/quarantine/manager.ts
function isQuarantineActive(entry, now) {
  return entry.expiresAt === void 0 || Date.parse(entry.expiresAt) > now;
}
function ambiguousQuarantineName(names, runs) {
  const selected = new Set(names);
  const sources = /* @__PURE__ */ new Map();
  for (const run of runs) {
    for (const result of run.results) {
      if (result.file === void 0 && result.reportScope === void 0 || !selected.has(result.name)) {
        continue;
      }
      const source = JSON.stringify([result.file, result.reportScope]);
      const previous = sources.get(result.name);
      if (previous !== void 0 && previous !== source) return result.name;
      sources.set(result.name, source);
    }
  }
  return void 0;
}
var EMPTY = { version: 1, entries: [] };
function applyOp(entries, op) {
  if (op.kind === "remove") return entries.filter((e) => e.testId !== op.testId);
  if (op.kind === "prune") {
    return entries.filter((e) => e.testId !== op.testId || e.quarantinedAt !== op.quarantinedAt);
  }
  const prior = entries.find((e) => e.testId === op.entry.testId);
  const entry = {
    ...prior,
    ...op.entry,
    quarantinedAt: prior?.quarantinedAt || op.entry.quarantinedAt
  };
  return [...entries.filter((e) => e.testId !== op.entry.testId), entry];
}
var LOCK_TIMEOUT_MS = 1e4;
var LOCK_STALE_MS = 3e4;
function sleepSync2(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function lockPid(content) {
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed === "object" && parsed !== null && typeof parsed.pid === "number") {
      return parsed.pid;
    }
  } catch {
  }
  return Number.parseInt(content, 10);
}
function removeQuietly(target) {
  try {
    rmSync(target, { force: true });
    return true;
  } catch {
    return false;
  }
}
function removePartialLock(lockPath, token) {
  try {
    const content = readFileSync3(lockPath, "utf8");
    if (content !== "" && !token.startsWith(content)) return;
  } catch {
    return;
  }
  removeQuietly(lockPath);
}
function tryCreateLock(lockPath) {
  const token = JSON.stringify({
    pid: process.pid,
    epoch: Date.now(),
    nonce: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  });
  const tmp = `${lockPath}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, token, "utf8");
    try {
      linkSync(tmp, lockPath);
      return token;
    } catch (err) {
      const code = err.code;
      if (code === "EEXIST") return null;
      try {
        writeFileSync(lockPath, token, { flag: "wx" });
      } catch (fallbackErr) {
        if (fallbackErr.code === "EEXIST") return null;
        removePartialLock(lockPath, token);
        throw fallbackErr;
      }
      try {
        if (readFileSync3(lockPath, "utf8") !== token) return null;
      } catch {
        return null;
      }
      return token;
    }
  } finally {
    removeQuietly(tmp);
  }
}
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err.code;
    return code !== "ESRCH" && code !== "EINVAL" && code !== "ERANGE" && code !== "ERR_INVALID_ARG_TYPE" && code !== "ERR_OUT_OF_RANGE";
  }
}
function contentIsStale(content, ageMs) {
  const pid = lockPid(content);
  if (Number.isInteger(pid) && pid > 0) {
    return pid === process.pid || !processAlive(pid);
  }
  return ageMs > LOCK_STALE_MS;
}
function lockState(lockPath) {
  let content;
  let mtimeMs;
  try {
    content = readFileSync3(lockPath, "utf8");
    mtimeMs = statSync2(lockPath).mtimeMs;
  } catch (err) {
    const code = err.code;
    if (code === "ENOENT") return { state: "missing" };
    if (code === "EPERM" || code === "EBUSY" || code === "EACCES") return { state: "live" };
    throw new Error(
      `quarantine lock ${lockPath} exists but cannot be read as a lock file (${code ?? "error"}) \u2014 check that the quarantine directory is writable and that the lock path is not a directory`
    );
  }
  return contentIsStale(content, Date.now() - mtimeMs) ? { state: "stale", content } : { state: "live" };
}
function tryTakeBreaker(breakPath) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = tryCreateLock(breakPath);
    if (token !== null) return token;
    try {
      const content = readFileSync3(breakPath, "utf8");
      const age = Date.now() - statSync2(breakPath).mtimeMs;
      if (contentIsStale(content, age)) {
        if (!removeQuietly(breakPath)) return null;
        continue;
      }
    } catch {
    }
    return null;
  }
  return null;
}
function breakStaleLock(lockPath, observed) {
  const breakPath = `${lockPath}.break`;
  const breakerToken = tryTakeBreaker(breakPath);
  if (breakerToken === null) return false;
  try {
    let content;
    let mtimeMs;
    try {
      content = readFileSync3(lockPath, "utf8");
      mtimeMs = statSync2(lockPath).mtimeMs;
    } catch {
      return false;
    }
    if (content !== observed || !contentIsStale(content, Date.now() - mtimeMs)) return false;
    return removeQuietly(lockPath);
  } finally {
    try {
      if (readFileSync3(breakPath, "utf8") === breakerToken) removeQuietly(breakPath);
    } catch {
    }
  }
}
function withFileLock(target, fn) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let token;
  for (; ; ) {
    const acquired = tryCreateLock(lockPath);
    if (acquired !== null) {
      token = acquired;
      break;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `quarantine file is locked by another flakefinder process (${lockPath}) \u2014 delete the lock if no other flakefinder is running`
      );
    }
    const state = lockState(lockPath);
    if (state.state === "missing") continue;
    if (state.state === "stale") {
      if (!breakStaleLock(lockPath, state.content)) {
        sleepSync2(5 + Math.floor(Math.random() * 15));
      }
      continue;
    }
    sleepSync2(10 + Math.floor(Math.random() * 20));
  }
  try {
    return fn();
  } finally {
    try {
      const current = readFileSync3(lockPath, "utf8");
      const ours = current === token;
      if (ours) {
        rmSync(lockPath, { force: true });
      }
    } catch {
    }
  }
}
var QuarantineManager = class {
  filePath;
  file;
  pending = [];
  constructor(filePath) {
    this.filePath = filePath;
    this.file = this.load();
  }
  load() {
    if (!existsSync2(this.filePath)) return { ...EMPTY, entries: [] };
    try {
      const parsed = JSON.parse(readFileSync3(this.filePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("expected a JSON object");
      }
      const obj = parsed;
      if (!Array.isArray(obj.entries)) throw new Error('missing "entries" array');
      obj.entries.forEach((e, i) => {
        if (typeof e !== "object" || e === null || Array.isArray(e)) {
          throw new Error(`entry #${i + 1} is not an object`);
        }
        for (const field of ["testId", "suite", "name"]) {
          const value = e[field];
          if (typeof value !== "string" || value === "") {
            throw new Error(`entry #${i + 1} has no string "${field}"`);
          }
        }
        if (e.expiresAt !== void 0 && (typeof e.expiresAt !== "string" || parseIsoTimestamp(e.expiresAt) === void 0)) {
          throw new Error(`entry #${i + 1} needs an ISO timestamp with a timezone for "expiresAt"`);
        }
      });
      return { ...obj, version: 1, entries: obj.entries };
    } catch (err) {
      throw new Error(`invalid quarantine file ${this.filePath}: ${err.message}`);
    }
  }
  apply(op) {
    this.pending.push(op);
    this.file.entries = applyOp(this.file.entries, op);
  }
  list() {
    return [...this.file.entries];
  }
  active(now = Date.now()) {
    return this.file.entries.filter((entry) => isQuarantineActive(entry, now));
  }
  /** Add or replace an entry (same testId); a re-add keeps the original quarantinedAt. */
  add(entry) {
    this.apply({ kind: "add", entry });
  }
  remove(testId) {
    const existed = this.file.entries.some((e) => e.testId === testId);
    if (existed) this.apply({ kind: "remove", testId });
    return existed;
  }
  /**
   * Drop entries that no longer deserve quarantine. Deliberately
   * conservative: quarantined tests are excluded from runs, so "not seen
   * lately" is NOT evidence of health (that would silently un-quarantine
   * everything). An entry leaves quarantine only on positive evidence —
   * the test ran (quarantine disabled or full-suite run) since it was
   * quarantined and passed stably — or when the entry is older than 90 days and the test is gone from
   * history. Returns the removed entries.
   */
  prune(verdicts, runs = [], maxAgeDays = 90) {
    if (verdicts.length === 0) return [];
    const byId = new Map(verdicts.map((v) => [v.testId, v]));
    const latestPass = /* @__PURE__ */ new Map();
    for (const run of runs) {
      const time = Date.parse(run.timestamp);
      for (const test of run.results) {
        if (test.status === "pass" && time > (latestPass.get(test.testId) ?? -Infinity)) {
          latestPass.set(test.testId, time);
        }
      }
    }
    const removed = [];
    for (const entry of this.file.entries) {
      const v = byId.get(entry.testId);
      const quarantinedMs = Date.parse(entry.quarantinedAt);
      const passedAt = v?.lastStatus === "pass" ? Date.parse(v.lastSeen) : latestPass.get(entry.testId);
      const healthy = v?.classification === "passing" && v.runsObserved >= 10 && passedAt !== void 0 && passedAt >= quarantinedMs;
      const agedOut = v?.classification === "gone" && !Number.isNaN(quarantinedMs) && Date.now() - quarantinedMs > maxAgeDays * 864e5;
      if (healthy || agedOut) removed.push(entry);
    }
    for (const { testId, quarantinedAt } of removed)
      this.apply({ kind: "prune", testId, quarantinedAt });
    return removed;
  }
  /**
   * Persist this manager's changes. Under the lockfile: re-read the file
   * (another process may have saved since our constructor ran), replay our
   * pending operations onto it, then write atomically — a temp file in the
   * same directory renamed over the target, so neither a crash nor a
   * concurrent reader ever sees a torn file.
   */
  save() {
    withFileLock(this.filePath, () => {
      const fresh = this.load();
      for (const op of this.pending) fresh.entries = applyOp(fresh.entries, op);
      const tmp = `${this.filePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
      try {
        writeFileSync(tmp, `${JSON.stringify(fresh, null, 2)}
`, "utf8");
        renameOverSync(tmp, this.filePath);
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
      this.file = fresh;
      this.pending = [];
    });
  }
};
var ROOT_MARKERS = ["pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg", "setup.py", ".git"];
function existsUpward(cwd, rel) {
  let dir = path5.resolve(cwd);
  for (; ; ) {
    if (existsSync2(path5.join(dir, rel))) return true;
    const parent = path5.dirname(dir);
    if (parent === dir || ROOT_MARKERS.some((m) => existsSync2(path5.join(dir, m)))) return false;
    dir = parent;
  }
}
function pytestNodeId(suite, name, cwd) {
  if (/[\\/]|::|\.py$/.test(suite)) return `${suite.replace(/\\/g, "/")}::${name}`;
  const parts = suite.split(".").filter((p) => p !== "");
  if (parts.length === 0) return name;
  let moduleEnd = 0;
  if (cwd !== void 0) {
    for (let i = parts.length; i >= 1; i--) {
      if (existsUpward(cwd, `${parts.slice(0, i).join("/")}.py`)) {
        moduleEnd = i;
        break;
      }
    }
  }
  if (moduleEnd === 0) {
    moduleEnd = 1;
    for (let i = parts.length - 1; i >= 1; i--) {
      if (!/^[A-Z]/.test(parts[i])) {
        moduleEnd = i + 1;
        break;
      }
    }
  }
  const file = `${parts.slice(0, moduleEnd).join("/")}.py`;
  return [file, ...parts.slice(moduleEnd), name].join("::");
}
function exclusionArgs(runner, entries, cwd) {
  if (entries.length === 0) return [];
  switch (runner) {
    case "pytest": {
      const args = [];
      for (const e of entries) args.push("--deselect", pytestNodeId(e.suite, e.name, cwd));
      return args;
    }
    case "jest":
    case "mocha": {
      const flag = runner === "jest" ? "-t" : "--grep";
      return [flag, `^(?!(?:.* )?(?:${titleAlternation(entries.map((e) => e.name))})\\s*$)`];
    }
    // go / generic: no per-test exclusion — callers must warn
    default:
      return [];
  }
}
var PYTEST_EXACT_PLUGIN_MODULE = "flakefinder_exact_deselect";
var PYTEST_EXACT_ENV = "FLAKEFINDER_EXACT_DESELECT";
var PYTEST_EXACT_PLUGIN_SOURCE = `# Generated by flakefinder: exact quarantine deselection (temporary file).
import json
import os

import pytest


@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(config, items):
    try:
        ours = json.loads(os.environ.get("${PYTEST_EXACT_ENV}", "[]"))
    except ValueError:
        return
    if not isinstance(ours, list) or not ours:
        return
    remaining = list(config.getoption("deselect") or [])
    for node_id in ours:
        if node_id in remaining:
            remaining.remove(node_id)
    config.option.deselect = remaining
    exact = set(ours)
    keep, drop = [], []
    for item in items:
        nid = item.nodeid
        base = nid.split("[", 1)[0]
        (drop if nid in exact or base in exact else keep).append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep
`;
function pytestExactDeselectEnv(nodeIds, pluginDir, env = process.env) {
  const plugins = (env.PYTEST_PLUGINS ?? "").split(",").map((p) => p.trim()).filter((p) => p !== "" && p !== PYTEST_EXACT_PLUGIN_MODULE);
  const pythonPath = env.PYTHONPATH ? `${pluginDir}${path5.delimiter}${env.PYTHONPATH}` : pluginDir;
  return {
    ...env,
    PYTEST_PLUGINS: [...plugins, PYTEST_EXACT_PLUGIN_MODULE].join(","),
    PYTHONPATH: pythonPath,
    [PYTEST_EXACT_ENV]: JSON.stringify(nodeIds)
  };
}
function deselectedNodeIds(args) {
  const ids = [];
  for (let i = 0; i < args.length - 1; i++) if (args[i] === "--deselect") ids.push(args[i + 1]);
  return ids;
}

// src/store/history-store.ts
import { constants as bufferConstants } from "buffer";
import { createHash, randomBytes } from "crypto";
import {
  closeSync,
  copyFileSync,
  existsSync as existsSync3,
  fstatSync,
  linkSync as linkSync2,
  lstatSync as lstatSync2,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync as readFileSync4,
  readSync,
  rmdirSync,
  rmSync as rmSync2,
  statSync as statSync3,
  writeFileSync as writeFileSync2
} from "fs";
import { hostname } from "os";
import path6 from "path";

// src/util/run-key.ts
function runKey(run) {
  return run.environment === void 0 ? `:${run.runId}` : JSON.stringify([run.environment, run.runId]);
}

// src/store/history-store.ts
var PENDING_CI_DIR = "history.jsonl.pending";
var PENDING_CI_OWNER = "flakefinder-ci-transaction-v1";
function snapshotPath(storeDir) {
  return path6.join(storeDir, "verdicts-snapshot.json");
}
var STORE_FORMAT_VERSION = 1;
var StoreBusyError = class extends Error {
};
var MAX_HISTORY_BYTES = bufferConstants.MAX_STRING_LENGTH - 1;
var HistorySizeError = class extends Error {
  constructor(file, size) {
    super(
      `history store too large: ${file} (${size} bytes; limit ${MAX_HISTORY_BYTES} bytes). Archive or trim the history file before retrying. Lower maxRuns to retain fewer runs going forward.`
    );
  }
};
function assertHistorySize(file, size) {
  if (size > MAX_HISTORY_BYTES) throw new HistorySizeError(file, size);
}
function checkHistorySize(file) {
  const stat = statSync3(file, { throwIfNoEntry: false });
  const size = stat?.isFile() ? stat.size : 0;
  assertHistorySize(file, size);
  return size;
}
function readHistoryText(file) {
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    if (stat.isFile()) assertHistorySize(file, stat.size);
    return readFileSync4(fd, "utf8");
  } catch (err) {
    const code = err.code;
    if (code === "ERR_STRING_TOO_LONG" || code === "ERR_FS_FILE_TOO_LARGE") {
      throw new HistorySizeError(file, fstatSync(fd).size);
    }
    throw err;
  } finally {
    closeSync(fd);
  }
}
var LOCK_STALE_MS2 = 3e4;
var lockWaitState = new Int32Array(new SharedArrayBuffer(4));
function lockInTransition(code) {
  return process.platform === "win32" && (code === "EPERM" || code === "EBUSY");
}
function uniqueSuffix() {
  return `${process.pid}-${randomBytes(6).toString("hex")}`;
}
function lockAgeMs(lockPath, content) {
  if (content) {
    try {
      const holder = JSON.parse(content);
      if (typeof holder.epoch === "number" && Number.isFinite(holder.epoch)) {
        return Date.now() - holder.epoch;
      }
    } catch {
    }
  }
  try {
    return Date.now() - statSync3(lockPath).mtimeMs;
  } catch {
    return null;
  }
}
function ownerMayBeAlive(content) {
  let owner;
  try {
    owner = JSON.parse(content);
  } catch {
    return false;
  }
  if (!isJsonObject(owner)) return false;
  if (typeof owner.host === "string" && owner.host !== hostname()) return true;
  if (typeof owner.pid !== "number" || !Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid > 2147483647) {
    return false;
  }
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}
function breakStaleLock2(lockPath, observed) {
  if (ownerMayBeAlive(observed)) return false;
  const generation = createHash("sha256").update(observed).digest("hex").slice(0, 24);
  const claim = `${lockPath}.recover-${generation}`;
  let fd;
  try {
    fd = openSync(claim, "wx");
  } catch {
    return false;
  }
  try {
    const current = readFileSync4(lockPath, "utf8");
    const age = lockAgeMs(lockPath, current);
    if (current !== observed || age === null || age <= LOCK_STALE_MS2) return false;
    rmSync2(lockPath);
    return true;
  } catch {
    return false;
  } finally {
    closeSync(fd);
    rmSync2(claim, { force: true });
  }
}
function lastRuns(records, maxRuns) {
  const kept = /* @__PURE__ */ new Set();
  for (let i = records.length - 1; i >= 0 && kept.size < maxRuns; i--) {
    const record = records[i];
    if (record.results.length > 0) kept.add(runKey(record));
  }
  const retained = records.filter((r) => kept.has(runKey(r)));
  return retained.length === records.length ? records : retained;
}
function isJsonObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isTestStatus(status) {
  return status === "pass" || status === "fail" || status === "skip" || status === "error";
}
function isOptionalString(value) {
  return value === void 0 || typeof value === "string";
}
function isTestResult(result) {
  return isJsonObject(result) && typeof result.testId === "string" && typeof result.suite === "string" && typeof result.name === "string" && isTestStatus(result.status) && (result.durationMs === null || Number.isFinite(result.durationMs)) && isOptionalString(result.message) && isOptionalString(result.stack) && isOptionalString(result.file) && isOptionalString(result.playwrightProject) && isOptionalString(result.reportScope) && (result.independentRepeats === void 0 || result.independentRepeats === true) && (result.reportedOutcome === void 0 || result.reportedOutcome === "expected" || result.reportedOutcome === "unexpected" || result.reportedOutcome === "flaky" || result.reportedOutcome === "skipped") && (result.attempts === void 0 || Array.isArray(result.attempts) && result.attempts.every(isTestStatus));
}
function hasValidRunData(record) {
  return typeof record.runId === "string" && typeof record.timestamp === "string" && // Older or hand-authored history can omit execution metadata.
  (record.attempt === void 0 || Number.isInteger(record.attempt)) && isOptionalString(record.commitSha) && isOptionalString(record.branch) && isOptionalString(record.ciRunId) && isOptionalString(record.environment) && isOptionalString(record.reportFile) && Array.isArray(record.results) && record.results.every(isTestResult);
}
var HistoryStore = class _HistoryStore {
  constructor(storeDir, onWarning) {
    this.onWarning = onWarning;
    this.path = path6.join(storeDir, "history.jsonl");
  }
  onWarning;
  path;
  warnings = [];
  /** Schema version read from the file header; null for legacy header-less stores. */
  formatVersion = null;
  /**
   * Set when `history.jsonl` exists but could not be read at all (EISDIR,
   * EACCES, …): the store then behaves as empty, but callers that diagnose
   * setup (doctor) must treat it as a hard failure, not as "0 runs".
   * Holds `<errno>: <message>`; null when the file was read or is absent.
   */
  unreadable = null;
  loaded = false;
  records = [];
  /** Content of the lock file this instance wrote; release only removes a lock that still matches. */
  lockToken = null;
  /**
   * Record a warning on this instance and tell any subscribers. Callers that
   * never see the instance — `run` goes through runLive, which keeps its
   * store private — subscribe instead of losing e.g. "prune skipped".
   */
  warn(message, first = false) {
    if (first) this.warnings.unshift(message);
    else this.warnings.push(message);
    this.onWarning?.(message);
  }
  ensureStoreDir() {
    mkdirSync(path6.dirname(this.path), { recursive: true });
  }
  ensureLoaded() {
    if (this.loaded) return;
    if (!existsSync3(this.path)) {
      this.loaded = true;
      return;
    }
    let raw;
    try {
      raw = readHistoryText(this.path);
    } catch (err) {
      if (err instanceof HistorySizeError) throw err;
      const e = err;
      const code = e.code ?? "error";
      this.unreadable = e.message.startsWith(code) ? e.message : `${code}: ${e.message}`;
      this.loaded = true;
      this.warn(`history store unreadable (${code}): ${this.path}`);
      return;
    }
    this.loaded = true;
    let start = 0;
    let lineNo = 0;
    while (start < raw.length) {
      let end = raw.indexOf("\n", start);
      if (end === -1) end = raw.length;
      const line = raw.slice(start, end).trim();
      lineNo++;
      this.processLine(line, lineNo);
      start = end + 1;
    }
    if (this.formatVersion !== null && this.formatVersion > STORE_FORMAT_VERSION) {
      this.warn(
        `store format v${this.formatVersion} is newer than this flakefinder (v${STORE_FORMAT_VERSION}) \u2014 some records may be unreadable`,
        true
      );
    }
  }
  processLine(line, i) {
    if (!line) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (this.warnings.length < 10) {
        this.warn(`skipping corrupt line ${i} in ${this.path}`);
      }
      return;
    }
    if (!isJsonObject(parsed)) {
      if (this.warnings.length < 10) {
        this.warn(`skipping record-shaped garbage at line ${i} in ${this.path}`);
      }
      return;
    }
    if (parsed.runId === void 0 && parsed.results === void 0) {
      if (typeof parsed.version === "number") {
        if (i === 1) this.formatVersion = parsed.version;
        else if (this.warnings.length < 10) {
          this.warn(`unexpected schema marker at line ${i} \u2014 skipped`);
        }
        return;
      }
      if (this.warnings.length < 10) {
        this.warn(`skipping record-shaped garbage at line ${i} in ${this.path}`);
      }
      return;
    }
    if (!hasValidRunData(parsed)) {
      if (this.warnings.length < 10) {
        this.warn(`skipping invalid record at line ${i} in ${this.path}`);
      }
      return;
    }
    parsed.attempt ??= 1;
    this.records.push(parsed);
  }
  /** Check the final byte size before any history is copied or appended. */
  prepareAppend(runs) {
    try {
      const size = checkHistorySize(this.path);
      const hasHeader = size === 0;
      let prefix = `${JSON.stringify({ version: STORE_FORMAT_VERSION })}
`;
      if (!hasHeader) {
        const fd = openSync(this.path, "r");
        const tail = Buffer.alloc(1);
        try {
          readSync(fd, tail, 0, 1, size - 1);
        } finally {
          closeSync(fd);
        }
        prefix = tail[0] === 10 ? "" : "\n";
      }
      let projectedSize = size + Buffer.byteLength(prefix);
      const lines = runs.map((run) => {
        const line = JSON.stringify(run);
        projectedSize += Buffer.byteLength(line) + 1;
        assertHistorySize(this.path, projectedSize);
        return line;
      });
      return { text: `${prefix}${lines.join("\n")}
`, hasHeader };
    } catch (err) {
      throw this.writeError(err);
    }
  }
  get lockPath() {
    return `${this.path}.lock`;
  }
  /**
   * Advisory lock around writes (append/prune). Two CI matrix shards writing
   * multi-KB records can interleave in one append and corrupt a line — the
   * lock serializes them. Busy-waits in ≤50 ms slices (Atomics.wait) up to 2 s
   * before giving up with an actionable error; a lock older than 30 s is
   * reclaimed only when its host/process information permits recovery.
   *
   * The lock file is created atomically WITH its content (write a private
   * temp file, then link() it into place — link fails if the lock exists), so
   * competitors never see a half-written lock. Empty/unparseable locks (older
   * flakefinder versions, torn writes) are aged by mtime, and stale locks are
   * reclaimed one waiter at a time (breakStaleLock).
   */
  acquireLock() {
    const deadline = Date.now() + 2e3;
    for (; ; ) {
      if (this.tryCreateLock()) return;
      if (Date.now() >= deadline) {
        throw new StoreBusyError(
          `history store is busy (held by another flakefinder process for >2s): ${this.lockPath}. Run ingest steps serially, or give each CI shard its own storeDir. If the writer stopped on another host or during lock recovery, verify all writers have stopped before removing the abandoned lock and its .recover-* file.`
        );
      }
      let content;
      try {
        content = readFileSync4(this.lockPath, "utf8");
      } catch (err) {
        const code = err.code;
        if (code === "ENOENT") continue;
        if (!lockInTransition(code)) {
          throw this.lockError(code, "exists but cannot be read as a lock file");
        }
      }
      if (content !== void 0) {
        const ageMs = lockAgeMs(this.lockPath, content);
        if (ageMs === null) continue;
        if (ageMs > LOCK_STALE_MS2 && breakStaleLock2(this.lockPath, content)) continue;
      }
      Atomics.wait(lockWaitState, 0, 0, 50);
    }
  }
  lockError(code, what) {
    return new Error(
      `history store lock ${this.lockPath} ${what} (${code ?? "error"}) \u2014 check that the store directory is writable and that the lock path is not a directory`
    );
  }
  /**
   * One attempt to take the lock: true on success, false when another process
   * holds it (EEXIST) or Windows reports it is in transition. Permanent errors
   * such as a read-only directory (EACCES,
   * EROFS), missing dir, … — throws: retrying cannot fix it, and treating it
   * as "held" used to spin forever.
   */
  tryCreateLock() {
    const token = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      epoch: Date.now(),
      nonce: randomBytes(6).toString("hex")
    });
    const tmp = `${this.lockPath}.${uniqueSuffix()}.tmp`;
    try {
      writeFileSync2(tmp, token, "utf8");
    } catch (err) {
      throw this.lockError(err.code, "cannot be created");
    }
    try {
      linkSync2(tmp, this.lockPath);
      this.lockToken = token;
      return true;
    } catch (err) {
      const code = err.code;
      if (code === "EEXIST") return false;
      try {
        writeFileSync2(this.lockPath, token, { flag: "wx" });
        this.lockToken = token;
        return true;
      } catch (err2) {
        const code2 = err2.code;
        if (code2 === "EEXIST" || lockInTransition(code2)) return false;
        throw this.lockError(code2, "cannot be created");
      }
    } finally {
      rmSync2(tmp, { force: true });
    }
  }
  releaseLock() {
    const token = this.lockToken;
    this.lockToken = null;
    try {
      if (readFileSync4(this.lockPath, "utf8") === token) rmSync2(this.lockPath, { force: true });
    } catch {
    }
  }
  runs() {
    this.ensureLoaded();
    return [...this.records];
  }
  /**
   * Write paths must not surface raw EISDIR/EACCES: a directory (or other
   * non-file) at the store path is a setup error that should name the file.
   */
  assertWritableFile() {
    if (existsSync3(this.path) && !statSync3(this.path).isFile()) {
      throw new Error(
        `history store ${this.path} exists but is not a regular file \u2014 delete or rename it (flakefinder recreates it on the next write)`
      );
    }
  }
  /**
   * Appends without reading the store: when this instance has not loaded the
   * file yet, the record simply becomes part of the next (lazy) read.
   */
  append(run) {
    this.withWriteLock(() => {
      const { text: text2, hasHeader } = this.prepareAppend([run]);
      this.writeRecords(text2, this.path);
      if (hasHeader) this.formatVersion = STORE_FORMAT_VERSION;
      if (this.loaded) this.records.push(run);
    });
  }
  /** Commit all report records together so a failed write can be retried as a batch. */
  appendBatch(runs) {
    if (runs.length === 0) return;
    this.withWriteLock(() => this.appendBatchLocked(runs));
  }
  /** Prepare both files before publishing either. Later writers replay an interrupted commit. */
  commitVerdicts(runs, maxRuns, prepare, evaluate) {
    return this.withWriteLock(() => {
      const addition = runs.length > 0 ? this.prepareAppend(runs).text : void 0;
      if (addition === void 0) checkHistorySize(this.path);
      const prepared = prepare();
      const pendingDir = path6.join(path6.dirname(this.path), PENDING_CI_DIR);
      const stagingDir = mkdtempSync(`${pendingDir}-owner-`);
      const owner = path6.join(stagingDir, "owner");
      try {
        writeFileSync2(owner, PENDING_CI_OWNER, { flag: "wx" });
        renameOverSync(stagingDir, pendingDir);
      } finally {
        if (existsSync3(stagingDir)) {
          rmSync2(owner, { force: true });
          rmdirSync(stagingDir);
        }
      }
      let candidate = this;
      if (addition !== void 0) {
        candidate = new _HistoryStore(pendingDir);
        if (existsSync3(this.path)) copyFileSync(this.path, candidate.path);
        this.writeRecords(addition, candidate.path);
        candidate.pruneLocked(maxRuns);
      }
      const history = candidate.runs();
      const warnings = candidate.warnings.map(
        (warning) => warning.replace(candidate.path, this.path)
      );
      const { snapshot, result } = evaluate(prepared, history, warnings);
      writeFileSync2(snapshotPath(pendingDir), snapshot, "utf8");
      writeFileSync2(path6.join(pendingDir, "ready"), "", { flag: "wx" });
      this.recoverVerdicts();
      return result;
    });
  }
  /** Recover local state before a caller can replace it with an older cache. */
  recoverPendingVerdicts() {
    if (!lstatSync2(path6.join(path6.dirname(this.path), PENDING_CI_DIR), { throwIfNoEntry: false }))
      return false;
    return this.withWriteLock((recovered) => recovered);
  }
  recoverVerdicts() {
    const storeDir = path6.dirname(this.path);
    const pendingDir = path6.join(storeDir, PENDING_CI_DIR);
    const directory = lstatSync2(pendingDir, { throwIfNoEntry: false });
    if (!directory) return false;
    const owner = path6.join(pendingDir, "owner");
    if (!directory.isDirectory() || !lstatSync2(owner, { throwIfNoEntry: false })?.isFile() || readFileSync4(owner, "utf8") !== PENDING_CI_OWNER) {
      throw new Error(`cannot recover CI verdicts: ${pendingDir} is not a Flakefinder journal`);
    }
    const ready = path6.join(pendingDir, "ready");
    const history = path6.join(pendingDir, "history.jsonl");
    const snapshot = snapshotPath(pendingDir);
    const prepared = existsSync3(ready);
    if (prepared) {
      checkHistorySize(this.path);
      checkHistorySize(history);
      if (existsSync3(history)) renameOverSync(history, this.path);
      if (existsSync3(snapshot)) renameOverSync(snapshot, snapshotPath(storeDir));
      rmSync2(ready, { force: true });
    } else {
      rmSync2(history, { force: true });
      rmSync2(snapshot, { force: true });
    }
    rmSync2(`${history}.tmp`, { force: true });
    const retired = `${pendingDir}-retired-${uniqueSuffix()}`;
    renameOverSync(pendingDir, retired);
    rmSync2(path6.join(retired, "owner"));
    rmdirSync(retired);
    this.loaded = false;
    this.records = [];
    this.formatVersion = null;
    this.unreadable = null;
    return prepared;
  }
  appendBatchLocked(runs) {
    const { text: text2 } = this.prepareAppend(runs);
    const staged = `${this.path}.batch-${uniqueSuffix()}`;
    try {
      if (existsSync3(this.path)) copyFileSync(this.path, staged);
      this.writeRecords(text2, staged);
      renameOverSync(staged, this.path);
      this.loaded = false;
      this.records = [];
      this.formatVersion = null;
      this.unreadable = null;
    } finally {
      rmSync2(staged, { force: true });
    }
  }
  /** Keep a staged file set stable through an asynchronous cache transfer. */
  async withExclusiveAccess(operation) {
    this.ensureStoreDir();
    this.assertWritableFile();
    this.acquireLock();
    try {
      return await operation(this.recoverVerdicts());
    } finally {
      this.releaseLock();
    }
  }
  /** Serialize snapshot changes with history writes for this store. */
  withWriteLock(update) {
    this.ensureStoreDir();
    this.assertWritableFile();
    this.acquireLock();
    try {
      return update(this.recoverVerdicts());
    } finally {
      this.releaseLock();
    }
  }
  writeRecords(text2, file) {
    try {
      writeFileSync2(file, text2, { encoding: "utf8", flag: "a" });
    } catch (err) {
      throw this.writeError(err);
    }
  }
  writeError(err) {
    if (err instanceof HistorySizeError) return err;
    const e = err;
    return new Error(
      `cannot write history store ${this.path} (${e.code ?? "error"}) \u2014 check it is a writable regular file`
    );
  }
  /**
   * Keep only the last `maxRuns` RUNS (one `run` with
   * retries writes one record per attempt, all sharing an invocation, and they are
   * kept or dropped together); rewrite the file atomically.
   * Re-reads the file FRESH inside the lock: a stale in-memory snapshot
   * would silently delete records another process appended between our load
   * and this prune (verified 10/10 with two concurrent ingests before the
   * fix). In-memory records are resynced to the fresh state — including an
   * empty one: the stale view is only kept when the fresh read FAILED, and
   * then nothing is rewritten.
   */
  prune(maxRuns) {
    if (this.unreadable) return;
    if (!existsSync3(this.path) && !existsSync3(path6.join(path6.dirname(this.path), PENDING_CI_DIR)))
      return;
    this.ensureStoreDir();
    try {
      this.acquireLock();
    } catch (err) {
      if (!(err instanceof StoreBusyError)) throw err;
      this.warn(`history store busy \u2014 prune skipped this time: ${this.path}`);
      return;
    }
    try {
      this.recoverVerdicts();
      if (existsSync3(this.path)) this.pruneLocked(maxRuns);
    } finally {
      this.releaseLock();
    }
  }
  pruneLocked(maxRuns) {
    const fresh = new _HistoryStore(path6.dirname(this.path), this.onWarning);
    const source = fresh.runs();
    if (fresh.unreadable !== null) {
      if (this.loaded) {
        this.warn(`history store unreadable during prune \u2014 not pruned: ${this.path}`);
      } else {
        this.adopt(fresh);
      }
      return;
    }
    if (fresh.formatVersion !== null && fresh.formatVersion > STORE_FORMAT_VERSION) {
      this.adopt(fresh);
      this.warn(
        `history prune skipped for newer store format v${fresh.formatVersion}: ${this.path}`
      );
      return;
    }
    const keep = lastRuns(source, maxRuns);
    if (keep.length === source.length) {
      this.adopt(fresh);
      return;
    }
    const version = STORE_FORMAT_VERSION;
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeFileSync2(fd, `${JSON.stringify({ version })}
`, "utf8");
      for (const r of keep) writeFileSync2(fd, `${JSON.stringify(r)}
`, "utf8");
    } finally {
      closeSync(fd);
    }
    renameOverSync(tmp, this.path);
    this.adopt(fresh);
    this.records = keep;
    this.formatVersion = version;
  }
  /** Resync this instance's view to a fresh read of the same store. */
  adopt(fresh) {
    if (!this.loaded) this.warnings.push(...fresh.warnings);
    this.loaded = true;
    this.records = fresh.runs();
    this.formatVersion = fresh.formatVersion;
    this.unreadable = fresh.unreadable;
  }
};

// src/doctor.ts
var DAY_MS = 864e5;
function runDoctor(cwd, opts = {}) {
  const lines = [];
  let ok = true;
  let config;
  const explicit = opts.configPath ? path7.resolve(cwd, opts.configPath) : null;
  try {
    let configPath;
    if (explicit) {
      config = resolveConfig(readConfigFile(explicit));
      configPath = explicit;
    } else {
      const found = loadConfig(cwd);
      config = resolveConfig(found.config);
      configPath = found.path;
    }
    lines.push({
      status: configPath ? "ok" : "info",
      message: configPath ? `config: ${configPath}${explicit ? " (--config)" : ""}` : `config: none found (defaults in effect) \u2014 create one with flakefinder init`
    });
  } catch (err) {
    ok = false;
    lines.push({
      status: "fail",
      message: `config: invalid \u2014 ${err.message}`,
      hint: `fix ${explicit ?? "flakefinder.config.json"} (every problem is listed above)`
    });
    return { lines, ok };
  }
  const detected = detectRunner(cwd);
  const runner = config.runner === "auto" ? detected : config.runner;
  lines.push({
    status: "info",
    message: `runner: detected "${detected}"${config.runner !== "auto" ? ` (config pins "${config.runner}")` : ""}`
  });
  const reportFiles = discoverReportFiles(cwd, config.reports);
  if (reportFiles.length === 0) {
    lines.push({
      status: "warn",
      message: `reports: no files match ${config.reports.length > 0 ? config.reports.join(", ") : "(no globs configured)"}`,
      hint: `${reportDiscoveryHint(cwd, config.reports)} Run flakefinder init for setup guidance.`
    });
  } else {
    lines.push({
      status: "ok",
      message: `reports: ${reportFiles.length} file(s) match (${reportFiles.slice(0, 3).map((f) => path7.basename(f)).join(", ")}${reportFiles.length > 3 ? ", \u2026" : ""})`
    });
  }
  const store = new HistoryStore(path7.resolve(cwd, config.storeDir));
  if (existsSync4(store.path)) {
    try {
      const runs = store.runs().filter((record) => record.results.length > 0);
      if (store.unreadable !== null) {
        ok = false;
        lines.push({
          status: "fail",
          message: `history: unreadable \u2014 ${store.unreadable}`,
          hint: `check that ${store.path} is a readable regular file (delete or rename it if it is a directory)`
        });
      } else {
        const runCount = new Set(runs.map(runKey)).size;
        const sizeKb = Math.round(statSync4(store.path).size / 1024);
        lines.push({
          status: "ok",
          message: `history: ${runCount} run(s), ${sizeKb} KB${store.formatVersion ? `, format v${store.formatVersion}` : " (legacy, no header)"}`
        });
        if (store.warnings.length > 0) {
          lines.push({
            status: "warn",
            message: `history: ${store.warnings.length}+ skipped/corrupt line(s)`,
            hint: "history is tolerant, but repeated corruption suggests parallel writers \u2014 give each CI shard its own storeDir"
          });
        }
        if (runs.length > 0) {
          const last = runs[runs.length - 1].timestamp;
          const ageDays = (Date.now() - Date.parse(last)) / DAY_MS;
          if (Number.isFinite(ageDays) && ageDays > 7) {
            lines.push({
              status: "warn",
              message: `history: last run ${Math.round(ageDays)} days ago`,
              hint: "flakefinder only knows what it ingests \u2014 is CI actually calling it?"
            });
          }
        }
      }
    } catch (err) {
      ok = false;
      if (err instanceof HistorySizeError) {
        lines.push({ status: "fail", message: err.message });
      } else {
        lines.push({
          status: "fail",
          message: `history: unreadable \u2014 ${err.message}`,
          hint: `check that ${store.path} is a readable regular file`
        });
      }
    }
  } else {
    lines.push({
      status: "warn",
      message: `history: empty (${config.storeDir}/history.jsonl does not exist yet)`,
      hint: "run: flakefinder run -- <test command>  (or flakefinder ingest <report files>)"
    });
  }
  try {
    const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", timeout: 5e3 });
    if (r.status === 0) {
      lines.push({
        status: "ok",
        message: "git: commit SHAs available (same-commit flip detection works)"
      });
    } else {
      lines.push({
        status: "warn",
        message: "git: no commit SHA (not a repo or git missing)",
        hint: "same-commit flip detection is disabled \u2014 flip-flop stats fall back to per-run buckets"
      });
    }
  } catch {
    lines.push({ status: "warn", message: "git: could not check" });
  }
  const qPath = path7.resolve(cwd, config.quarantineFile);
  if (existsSync4(qPath)) {
    let entries;
    try {
      entries = new QuarantineManager(qPath).list();
    } catch (err) {
      ok = false;
      lines.push({
        status: "fail",
        message: `quarantine: unreadable \u2014 ${err.message}`,
        hint: `fix or delete ${qPath} \u2014 until then \`run\` only warns and excludes nothing, and \`quarantine add/remove\` refuse to touch it`
      });
      return { lines, ok };
    }
    const now = Date.now();
    const expired = entries.filter((e) => !isQuarantineActive(e, now)).length;
    const unsupported = entries.length > expired && runnerCatalog[runner].quarantine === "none";
    lines.push({
      status: unsupported ? "warn" : "ok",
      message: `quarantine: ${entries.length} entr${entries.length === 1 ? "y" : "ies"}${expired ? ` (${expired} expired)` : ""}${unsupported ? ` \u2014 runner "${runner}" cannot auto-exclude active entries` : ""}`
    });
  } else {
    lines.push({
      status: "info",
      message: `quarantine: none (${qPath} absent)`
    });
  }
  return { lines, ok };
}

// src/util/project-results.ts
var statusSeverity = { skip: 0, pass: 1, fail: 2, error: 3 };
function attemptKey(record) {
  return JSON.stringify([record.runId, record.attempt, record.environment]);
}
function groupKind(result, report) {
  if (result.playwrightProject !== void 0) return "project";
  if (report && result.file === void 0 && result.reportScope === void 0) return "fileless";
  return void 0;
}
function reconcileReportResults(records, warn) {
  const firstReport = /* @__PURE__ */ new Map();
  const multiple = /* @__PURE__ */ new Set();
  for (const record of records) {
    if (record.parsedFrom !== "junit" || !record.reportFile) continue;
    const attempt = attemptKey(record);
    const first = firstReport.get(attempt);
    if (first === void 0) firstReport.set(attempt, record.reportFile);
    else if (first !== record.reportFile) multiple.add(attempt);
  }
  const groups = /* @__PURE__ */ new Map();
  for (const record of records) {
    const attempt = attemptKey(record);
    const report = record.parsedFrom === "junit" && multiple.has(attempt) ? record.reportFile : void 0;
    for (const result of record.results) {
      const kind = groupKind(result, report);
      if (!kind) continue;
      const key = JSON.stringify([attempt, result.testId, kind]);
      let group = groups.get(key);
      if (!group) {
        group = { attempt, kind, results: /* @__PURE__ */ new Map() };
        groups.set(key, group);
      }
      const source = kind === "project" ? result.playwrightProject : report;
      const previous = group.results.get(source);
      if (!previous || result.status !== "skip") group.results.set(source, result);
    }
  }
  const winners = /* @__PURE__ */ new Map();
  const conflictCounts = /* @__PURE__ */ new Map();
  const affected = /* @__PURE__ */ new Set();
  for (const [key, group] of groups) {
    if (group.results.size < 2) continue;
    let winner;
    let conflict = false;
    for (const result of group.results.values()) {
      if (winner && winner.status !== result.status) conflict = true;
      if (!winner || statusSeverity[result.status] > statusSeverity[winner.status]) winner = result;
    }
    if (!winner || group.kind === "fileless" && !conflict) continue;
    winners.set(key, winner);
    affected.add(group.attempt);
    if (group.kind === "fileless" && warn) {
      conflictCounts.set(group.attempt, (conflictCounts.get(group.attempt) ?? 0) + 1);
    }
  }
  for (const [attempt, count] of conflictCounts) {
    const [runId, attemptNumber] = JSON.parse(attempt);
    warn?.(
      `run ${JSON.stringify(runId)} attempt ${attemptNumber}: ${count} test identit${count === 1 ? "y has" : "ies have"} conflicting rows across JUnit reports without file information. Kept the strongest result. Add file paths or distinct reportScopes.`
    );
  }
  if (winners.size === 0) return records;
  const emitted = /* @__PURE__ */ new Set();
  return records.map((record) => {
    const attempt = attemptKey(record);
    if (!affected.has(attempt)) return record;
    const report = record.parsedFrom === "junit" && multiple.has(attempt) ? record.reportFile : void 0;
    return {
      ...record,
      results: record.results.flatMap((result) => {
        const kind = groupKind(result, report);
        if (!kind) return [result];
        const key = JSON.stringify([attempt, result.testId, kind]);
        const winner = winners.get(key);
        if (!winner) return [result];
        if (emitted.has(key)) return [];
        emitted.add(key);
        return [winner];
      })
    };
  });
}

// src/engine/evidence.ts
var STATUSES = /* @__PURE__ */ new Set(["pass", "fail", "skip", "error"]);
function executionStatuses(r) {
  if (!Array.isArray(r.attempts)) return [r.status];
  const statuses = r.attempts.filter((s) => STATUSES.has(s));
  if ((r.reportedOutcome || r.independentRepeats) && statuses.length > 0) return statuses;
  if (statuses[statuses.length - 1] !== r.status) statuses.push(r.status);
  return statuses.length < 2 ? [r.status] : statuses;
}
function reportedAggregate(result) {
  if (result.reportedOutcome || result.independentRepeats && result.status !== "skip") {
    return result.status;
  }
  return void 0;
}
function effectiveRunStatus(execution, aggregateStatus) {
  return aggregateStatus ?? execution;
}
function executedOutcome(result) {
  const executions = executionStatuses(result);
  for (let i = executions.length - 1; i >= 0; i--) {
    const status = executions[i];
    if (status !== "skip") return effectiveRunStatus(status, reportedAggregate(result));
  }
  return void 0;
}

// src/engine/runs.ts
function groupRuns(records) {
  const groups = /* @__PURE__ */ new Map();
  for (const record of records) {
    const parsed = Date.parse(record.timestamp);
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    const key = runKey(record);
    const group = groups.get(key);
    if (group) {
      if (time < group.time) {
        group.time = time;
        group.start = record;
      }
      group.records.push(record);
    } else {
      groups.set(key, { key, start: record, time, records: [record] });
    }
  }
  const ordered = [...groups.values()].sort((a, b) => a.time - b.time);
  for (const group of ordered) group.records.sort((a, b) => a.attempt - b.attempt);
  return ordered;
}
function summarizeRuns(records, limit) {
  const groups = groupRuns(records).filter(
    (group) => group.records.some((record) => record.results.length > 0)
  );
  return groups.slice(Math.max(0, groups.length - limit)).map((group) => {
    const outcomes = /* @__PURE__ */ new Map();
    for (const record of reconcileReportResults(group.records)) {
      for (const result of record.results) {
        const status = executedOutcome(result);
        if (status !== void 0) outcomes.set(result.testId, status);
      }
    }
    let passCount = 0;
    let failCount = 0;
    for (const status of outcomes.values()) {
      if (status === "pass") passCount++;
      else if (status !== "skip") failCount++;
    }
    return {
      runId: group.start.runId,
      timestamp: group.start.timestamp,
      commitSha: group.start.commitSha,
      ...group.start.environment === void 0 ? {} : { environment: group.start.environment },
      passCount,
      failCount
    };
  });
}

// src/engine/stats.ts
function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
function p95(values) {
  return percentile(values, 95);
}
function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[idx];
}
function durationStats(obs) {
  const vals = obs.map((o) => o.durationMs).filter((v) => typeof v === "number");
  return { medianMs: median(vals), p95Ms: p95(vals) };
}

// src/engine/classify.ts
var GONE_AFTER_RUNS = 30;
var RECENT_WINDOW = 5;
var FAIL_FAMILY = /* @__PURE__ */ new Set(["fail", "error"]);
function isFail(status) {
  return FAIL_FAMILY.has(status);
}
function collectHistories(sortedRuns, warn) {
  const byId = /* @__PURE__ */ new Map();
  for (const run of reconcileReportResults(sortedRuns, warn)) {
    for (const r of run.results) {
      let h = byId.get(r.testId);
      if (!h) {
        h = { testId: r.testId, suite: r.suite, name: r.name, observations: [] };
        if (r.file !== void 0) h.file = r.file;
        if (r.reportScope !== void 0) h.reportScope = r.reportScope;
        byId.set(r.testId, h);
      }
      h.suite = r.suite;
      h.name = r.name;
      const statuses = executionStatuses(r);
      const aggregateStatus = reportedAggregate(r);
      const reportedFlaky = r.reportedOutcome === "flaky" && statuses.includes("pass") && statuses.some(isFail);
      const durationIndex = aggregateStatus === void 0 ? statuses.length - 1 : statuses.lastIndexOf(aggregateStatus);
      const firstExecuted = r.independentRepeats ? statuses.findIndex((status) => status !== "skip") : -1;
      let lastExecuted = statuses.length - 1;
      if (r.independentRepeats) {
        while (statuses[lastExecuted] === "skip") lastExecuted--;
      }
      statuses.forEach((status, sub) => {
        h.observations.push({
          runId: run.runId,
          timestamp: run.timestamp,
          status,
          attempt: run.attempt,
          sub,
          final: sub === statuses.length - 1,
          ...aggregateStatus === void 0 ? {} : { aggregateStatus, reportedFlaky },
          ...r.independentRepeats ? { repeatBoundary: { first: sub === firstExecuted, last: sub === lastExecuted } } : {},
          commitSha: run.commitSha,
          ...run.environment === void 0 ? {} : { environment: run.environment },
          message: r.message,
          durationMs: sub === durationIndex ? r.durationMs ?? void 0 : void 0
        });
      });
    }
  }
  return [...byId.values()];
}
function collapsePerAttempt(observations) {
  const perAttempt = /* @__PURE__ */ new Map();
  let row = [];
  for (const o of observations) {
    if (o.sub === 0) row = [];
    if (o.status !== "skip") row.push(o);
    if (o.final && row.length > 0) {
      perAttempt.set(`${o.runId}\0${o.attempt}`, row);
    }
  }
  return [...perAttempt.values()].flat();
}
function collapsePerRun(collapsed) {
  const perRun = /* @__PURE__ */ new Map();
  for (const o of collapsed) {
    const status = effectiveRunStatus(o.status, o.aggregateStatus);
    perRun.set(o.runId, status === o.status ? o : { ...o, status });
  }
  return [...perRun.values()];
}
function countSameShaFlips(collapsed) {
  const perSha = /* @__PURE__ */ new Map();
  for (const o of collapsed) {
    if (!o.commitSha) continue;
    const entry = perSha.get(o.commitSha) ?? { hasPass: false, hasFail: false };
    if (isFail(o.status)) entry.hasFail = true;
    else entry.hasPass = true;
    perSha.set(o.commitSha, entry);
  }
  let flips = 0;
  for (const e of perSha.values()) {
    if (e.hasPass && e.hasFail) flips++;
  }
  return flips;
}
function countRetryRescues(collapsed) {
  let rescues = 0;
  for (let i = 1; i < collapsed.length; i++) {
    const prev = collapsed[i - 1];
    const cur = collapsed[i];
    if (prev.runId !== cur.runId) continue;
    const withinReport = !cur.repeatBoundary && cur.attempt === prev.attempt && cur.sub === prev.sub + 1;
    const acrossAttempts = (prev.repeatBoundary?.last ?? prev.final) && cur.attempt === prev.attempt + 1 && (cur.repeatBoundary?.first ?? cur.sub === 0);
    const before = prev.repeatBoundary ? effectiveRunStatus(prev.status, prev.aggregateStatus) : prev.status;
    const after = cur.repeatBoundary ? effectiveRunStatus(cur.status, cur.aggregateStatus) : cur.status;
    if ((withinReport || acrossAttempts) && isFail(before) && !isFail(after)) rescues++;
  }
  return rescues;
}
function directionChanges(collapsed) {
  const visits = [];
  for (const o of collapsed) {
    const state = o.commitSha !== void 0 ? `sha:${o.commitSha}` : `run:${o.runId}`;
    const fail = isFail(
      o.repeatBoundary ? effectiveRunStatus(o.status, o.aggregateStatus) : o.status
    );
    const last = visits[visits.length - 1];
    if (!last || last.state !== state) visits.push({ state, fail, since: o.timestamp });
    else if (last.fail !== fail) {
      last.fail = fail;
      last.since = o.timestamp;
    }
  }
  let changes = 0;
  let lastChangeAt;
  for (let i = 1; i < visits.length; i++) {
    if (visits[i].fail !== visits[i - 1].fail) {
      changes++;
      lastChangeAt = visits[i].since;
    }
  }
  return { changes, lastChangeAt };
}
function trailingConsecutiveFails(perRun) {
  let n = 0;
  for (let i = perRun.length - 1; i >= 0; i--) {
    if (isFail(perRun[i].status)) n++;
    else break;
  }
  return n;
}
function recencyMultiplier(lastChangeAt, now) {
  if (lastChangeAt === void 0) return 0.3;
  const ts = Date.parse(lastChangeAt);
  if (Number.isNaN(ts)) return 1;
  const ageDays = (now - ts) / 864e5;
  if (ageDays <= 14) return 1;
  if (ageDays <= 30) return 0.6;
  return 0.3;
}
function flakeScore(opts) {
  let score = opts.confirmed ? 50 : 0;
  score += Math.min(40, opts.retryRescues * 40);
  score += Math.min(24, opts.directionChanges * 8 * recencyMultiplier(opts.lastChangeAt, opts.now));
  if (opts.runsObserved >= 10) score += 10;
  return Math.min(100, Math.round(score));
}
function classify(opts) {
  const { perRun, cfg } = opts;
  if (!opts.seenRecently) return "gone";
  if (perRun.length === 0) return "skipped";
  if (opts.confirmed) return "flaky-confirmed";
  if (opts.retryRescues > 0) return "flaky-retry";
  if (opts.directionChanges >= 2 && perRun.length >= cfg.minRuns && opts.bothFamilies)
    return "flaky-suspected";
  const lastWindow = perRun.slice(-RECENT_WINDOW);
  if (lastWindow.every((o) => isFail(o.status)) && perRun.length >= cfg.minRuns) return "failing";
  const last = perRun[perRun.length - 1];
  if (isFail(last.status)) return "new-failure";
  return "passing";
}
function confidenceFor(classification, perRun, executions, cfg) {
  switch (classification) {
    case "flaky-confirmed":
    case "flaky-retry":
      return 100;
    case "flaky-suspected":
      return Math.min(70, Math.round(35 * perRun.length / Math.max(1, cfg.minRuns)));
    case "failing":
      return Math.min(95, 25 + 5 * trailingConsecutiveFails(perRun));
    case "new-failure":
      return Math.min(50, 10 + 5 * executions.filter((o) => isFail(o.status)).length);
    default:
      return 100;
  }
}
var SLOW_RELATIVE_FLOOR_MS = 100;
function scoreEnvironment(observations, cfg, recentRunIds, now) {
  const collapsed = collapsePerAttempt(observations);
  const perRun = collapsePerRun(collapsed);
  const lastObs = observations[observations.length - 1];
  const sameShaFlips = countSameShaFlips(collapsed);
  const retryRescues = countRetryRescues(collapsed);
  const confirmed = sameShaFlips > 0 || retryRescues === 0 && collapsed.some((o) => o.reportedFlaky);
  const dc = directionChanges(collapsed);
  const seenRecently = observations.some((o) => recentRunIds.has(runKey(o)));
  const bothFamilies = collapsed.some((o) => isFail(o.status)) && collapsed.some((o) => !isFail(o.status));
  const classification = classify({
    seenRecently,
    perRun,
    bothFamilies,
    confirmed,
    retryRescues,
    directionChanges: dc.changes,
    cfg
  });
  const score = bothFamilies ? flakeScore({
    confirmed,
    retryRescues,
    directionChanges: dc.changes,
    runsObserved: perRun.length,
    lastChangeAt: dc.lastChangeAt,
    now
  }) : 0;
  const tags = [];
  if (!seenRecently) tags.push("long-unseen");
  const firstHalf = perRun.slice(0, Math.floor(perRun.length / 2));
  const lastWindow = perRun.slice(-RECENT_WINDOW);
  if (firstHalf.some((o) => isFail(o.status)) && lastWindow.length > 0 && lastWindow.every((o) => !isFail(o.status))) {
    tags.push("recently-fixed");
  }
  return {
    environment: lastObs.environment ?? null,
    lastObs,
    lastStatus: lastObs.aggregateStatus ?? lastObs.status,
    classification,
    flakeScore: score,
    tags,
    confidence: confidenceFor(classification, perRun, collapsed, cfg),
    runsObserved: perRun.length,
    sameShaFlips,
    retryRescues,
    directionChanges: dc.changes,
    collapsed
  };
}
var CLASS_PRECEDENCE = {
  "flaky-confirmed": 7,
  "flaky-retry": 6,
  "flaky-suspected": 5,
  failing: 4,
  "new-failure": 3,
  passing: 2,
  skipped: 1,
  gone: 0
};
function compareEnvironments(a, b) {
  return CLASS_PRECEDENCE[b.classification] - CLASS_PRECEDENCE[a.classification] || b.flakeScore - a.flakeScore || b.lastObs.timestamp.localeCompare(a.lastObs.timestamp);
}
function hasEnvironmentSpecificFailure(environments) {
  const passingShas = new Set(
    environments.filter(
      (v) => v.environment !== null && v.classification === "passing" && v.lastStatus === "pass"
    ).map((v) => v.lastObs.commitSha)
  );
  return environments.some(
    (v) => v.environment !== null && (v.classification === "failing" || v.classification === "new-failure") && isFail(v.lastStatus) && !!v.lastObs.commitSha && passingShas.has(v.lastObs.commitSha)
  );
}
function classifyAll(runs, cfg, warn, now = Date.now()) {
  if (runs.length === 0) return [];
  const groups = groupRuns(runs);
  const sorted = groups.flatMap((group) => group.records);
  const runOrder = groups.filter((group) => group.records.some((record) => record.results.length > 0)).map((group) => group.key);
  const recentRunIds = new Set(runOrder.slice(-GONE_AFTER_RUNS));
  const histories = collectHistories(sorted, warn);
  const verdicts = histories.map((h) => {
    const byEnvironment = /* @__PURE__ */ new Map();
    for (const observation of h.observations) {
      const observations = byEnvironment.get(observation.environment) ?? [];
      observations.push(observation);
      byEnvironment.set(observation.environment, observations);
    }
    const environments = [...byEnvironment.values()].map(
      (observations) => scoreEnvironment(observations, cfg, recentRunIds, now)
    );
    const primary = environments.reduce(
      (best, score) => compareEnvironments(best, score) <= 0 ? best : score
    );
    const collapsed = environments.length === 1 ? primary.collapsed : environments.flatMap((v) => v.collapsed);
    const lastObs = h.observations[h.observations.length - 1];
    const lastFail = [...primary.collapsed].reverse().find((o) => isFail(o.status));
    const { medianMs, p95Ms } = durationStats(collapsed);
    const passes = collapsed.filter((o) => !isFail(o.status)).length;
    const breakdown = byEnvironment.size === 1 && byEnvironment.has(void 0) ? void 0 : environments.map(
      ({ environment, classification, flakeScore: flakeScore2, runsObserved, lastStatus }) => ({
        environment,
        classification,
        flakeScore: flakeScore2,
        runsObserved,
        lastStatus
      })
    );
    return {
      testId: h.testId,
      suite: h.suite,
      name: h.name,
      ...h.file === void 0 ? {} : { file: h.file },
      ...h.reportScope === void 0 ? {} : { reportScope: h.reportScope },
      classification: primary.classification,
      tags: primary.tags,
      flakeScore: primary.flakeScore,
      confidence: primary.confidence,
      // over executions (retry attempts included), so a rescued run reads 50%
      passRate: collapsed.length === 0 ? 0 : passes / collapsed.length,
      runsObserved: environments.reduce((total, v) => total + v.runsObserved, 0),
      lastStatus: lastObs.aggregateStatus ?? lastObs.status,
      lastSeen: lastObs.timestamp,
      lastMessage: lastFail?.message,
      medianDurationMs: medianMs,
      p95DurationMs: p95Ms,
      sameShaFlips: environments.reduce((total, v) => total + v.sameShaFlips, 0),
      retryRescues: environments.reduce((total, v) => total + v.retryRescues, 0),
      directionChanges: environments.reduce((total, v) => total + v.directionChanges, 0),
      ...breakdown === void 0 ? {} : { environments: breakdown },
      ...environments.length > 1 && hasEnvironmentSpecificFailure(environments) ? { environmentSpecificFailure: true } : {}
    };
  });
  const perSuite = /* @__PURE__ */ new Map();
  for (const v of verdicts) {
    if (v.medianDurationMs != null) {
      const list = perSuite.get(v.suite) ?? [];
      list.push(v.medianDurationMs);
      perSuite.set(v.suite, list);
    }
  }
  const suiteMedians = /* @__PURE__ */ new Map();
  for (const [suite, values] of perSuite) {
    const m = median(values);
    if (m != null) suiteMedians.set(suite, m);
  }
  for (const v of verdicts) {
    const suiteMedianMs = suiteMedians.get(v.suite);
    const slowAbsolute = v.medianDurationMs != null && cfg.slowThresholdMs != null && v.medianDurationMs > cfg.slowThresholdMs;
    const slowRelative = v.p95DurationMs != null && suiteMedianMs != null && v.p95DurationMs >= SLOW_RELATIVE_FLOOR_MS && v.p95DurationMs > cfg.slowMultiplier * suiteMedianMs;
    if (slowAbsolute || slowRelative) v.tags.push("slow");
  }
  return verdicts;
}

// src/util/redact.ts
var PATTERNS = [
  // PEM private keys (RSA/EC/OPENSSH/PKCS#8/encrypted…) — the whole block, or
  // to the end of the text when a truncated message lost the END line.
  // Certificates and public keys are not secrets and are left alone.
  {
    name: "pem-private-key",
    re: /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g,
    replacement: "[REDACTED-PRIVATE-KEY]"
  },
  // Credentials embedded in URLs: scheme://user:password@host — the password
  // goes, the user and host stay for debugging.
  {
    name: "url-credentials",
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+@/gi,
    replacement: "$1[REDACTED]@"
  },
  // GitHub tokens: ghp_ (classic PAT), gho_ (OAuth), ghu_ (user-to-server),
  // ghs_ (server-to-server / GITHUB_TOKEN), ghr_ (refresh)
  { name: "github-token", re: /(gh[pousr])_[A-Za-z0-9]{30,}/g, replacement: "$1_[REDACTED]" },
  {
    name: "github-pat-fine",
    re: /github_pat_[A-Za-z0-9_]{20,}/g,
    replacement: "github_pat_[REDACTED]"
  },
  // AKIA = long-lived access key id, ASIA = temporary (STS) key id. Exactly
  // 16 trailing chars: a longer all-caps run is a word, not a key id.
  {
    name: "aws-access-key",
    re: /(AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g,
    replacement: "$1[REDACTED]"
  },
  {
    name: "google-api-key",
    re: /AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
    replacement: "AIza[REDACTED]"
  },
  {
    name: "stripe-key",
    // live keys only: sk_test_/rk_test_ are sandbox keys, and `…_test_…` is
    // far too common in test names to match safely
    re: /\b([sr]k)_live_[0-9A-Za-z]{10,}/g,
    replacement: "$1_live_[REDACTED]"
  },
  // Azure storage / service bus connection strings
  {
    name: "azure-account-key",
    re: /\b(AccountKey|SharedAccessKey)=[^;\s"']+/gi,
    replacement: "$1=[REDACTED]"
  },
  { name: "openai-key", re: /sk-[A-Za-z0-9_-]{20,}/g, replacement: "sk-[REDACTED]" },
  { name: "slack-token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/g, replacement: "xox[REDACTED]" },
  { name: "gitlab-pat", re: /glpat-[A-Za-z0-9_-]{20,}/g, replacement: "glpat-[REDACTED]" },
  {
    name: "npm-token",
    re: /npm_[A-Za-z0-9]{30,}/g,
    replacement: "npm_[REDACTED]"
  },
  // JWT-shaped: three base64url segments
  {
    name: "jwt",
    re: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
    replacement: "[REDACTED-JWT]"
  },
  // Authorization header schemes with raw tokens. `token` is deliberately
  // absent — "Unexpected token 1234567890123456789" is ordinary JSON-error prose.
  {
    name: "auth-header",
    re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{18,}/gi,
    replacement: "$1 [REDACTED]"
  },
  // Assignment forms: SECRET_KEY=... / "api_key": "..." (quoted or not). No
  // leading \b on purpose: compound names like AWS_SECRET_ACCESS_KEY have an
  // underscore before the matched fragment, which is a word char. Values must
  // reach 12+ chars so validation-error prose ("password: required") survives.
  {
    name: "secret-assignment",
    re: /((?:api[_-]?key|secret[_-]?key|access[_-]?key|auth[_-]?token|password|passwd|client[_-]?secret)["']?\s*[:=]\s*["']?)([^\s"']{12,})/gi,
    replacement: "$1[REDACTED]"
  },
  // Strict `=` assignments of token/secret/password (env dumps, query
  // strings, CLI flags) are redacted at ANY length — `password=hunter2` is a
  // real leak. Only the tight `key=value` form qualifies (no spaces, no
  // `==`), so prose and code like `token === undefined` survive.
  {
    name: "short-assignment",
    re: /((?:token|secret|password|passwd)["']?=["']?)(?!\[REDACTED\])[^\s"'=&;,()<>[\]][^\s"'&;,()<>]*/gi,
    replacement: "$1[REDACTED]"
  }
];
function redact(text2) {
  let out = text2;
  for (const p of PATTERNS) {
    out = out.replace(p.re, p.replacement);
  }
  return out;
}

// src/engine/classification.ts
var FLAKY_BY_CLASS = {
  "flaky-confirmed": true,
  "flaky-retry": true,
  "flaky-suspected": true,
  failing: false,
  "new-failure": false,
  passing: false,
  skipped: false,
  gone: false
};
function isFlakyVerdict(verdict) {
  return FLAKY_BY_CLASS[verdict.classification] === true;
}

// src/report/classification.ts
var CLASS_META = {
  "flaky-confirmed": {
    terminal: { label: "FLAKY (confirmed)", colorCode: "31" },
    markdown: "flaky \u2705\u274C",
    dashboard: { label: "Flaky (confirmed)", short: "Flaky", color: "confirmed" },
    failure: false
  },
  "flaky-retry": {
    terminal: { label: "FLAKY (retry-rescued)", colorCode: "33" },
    markdown: "flaky \u{1F501}",
    dashboard: { label: "Flaky (retry-rescued)", short: "Retry-rescued", color: "retry" },
    failure: false
  },
  "flaky-suspected": {
    terminal: { label: "FLAKY (suspected)", colorCode: "33" },
    markdown: "flaky \u2753",
    dashboard: { label: "Flaky (suspected)", short: "Suspected", color: "suspected" },
    failure: false
  },
  failing: {
    terminal: { label: "FAILING", colorCode: "31" },
    markdown: "failing",
    dashboard: { label: "Failing", short: "Failing", color: "failing" },
    failure: true
  },
  "new-failure": {
    terminal: { label: "NEW FAILURE", colorCode: "35" },
    markdown: "new failure",
    dashboard: { label: "New failure", short: "New failure", color: "newfail" },
    failure: true
  },
  passing: {
    terminal: { label: "PASSING", colorCode: "32" },
    markdown: "passing",
    dashboard: { label: "Passing", short: "Passing", color: "passing" },
    failure: false
  },
  skipped: {
    terminal: { label: "SKIPPED", colorCode: "90" },
    markdown: "skipped",
    dashboard: { label: "Skipped", short: "Skipped", color: "skipped" },
    failure: false
  },
  gone: {
    terminal: { label: "GONE", colorCode: "90" },
    markdown: "gone",
    dashboard: { label: "Gone", short: "Gone", color: "gone" },
    failure: false
  }
};
var CLASS_ORDER = Object.keys(CLASS_META);
var PROBLEM_CLASSES = CLASS_ORDER.filter(
  (classification) => isFlakyVerdict({ classification }) || CLASS_META[classification].failure
);
var OTHER_CLASSES = CLASS_ORDER.filter((c) => !PROBLEM_CLASSES.includes(c));

// src/report/text.ts
var CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function escapeControlChars(s) {
  return s.replace(CONTROL, visibleEscape);
}
function escapeControlCharsMultiline(s) {
  return s.replace(/\r\n/g, "\n").replace(CONTROL, (c) => c === "\n" || c === "	" ? c : visibleEscape(c));
}
function visibleEscape(c) {
  const code = c.charCodeAt(0);
  return code < 256 ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
}
function truncateCodePoints(s, max) {
  if (s.length <= max) return s;
  const cps = Array.from(s);
  return cps.length <= max ? s : `${cps.slice(0, max - 1).join("")}\u2026`;
}

// src/report/html.ts
function redactData(data) {
  return {
    ...data,
    verdicts: data.verdicts.map((v) => {
      const name = escapeControlChars(redact(v.name));
      const suite = escapeControlChars(redact(v.suite));
      const file = v.file === void 0 ? void 0 : escapeControlChars(redact(v.file));
      const reportScope2 = v.reportScope === void 0 ? void 0 : escapeControlChars(redact(v.reportScope));
      const lastMessage = v.lastMessage ? escapeControlCharsMultiline(redact(v.lastMessage)) : v.lastMessage;
      const environments = v.environments?.map((entry) => ({
        ...entry,
        environment: entry.environment === null ? null : escapeControlChars(redact(entry.environment))
      }));
      if (name === v.name && suite === v.suite && file === v.file && reportScope2 === v.reportScope && lastMessage === v.lastMessage && environments === void 0)
        return v;
      return {
        ...v,
        name,
        suite,
        file,
        reportScope: reportScope2,
        lastMessage,
        ...environments === void 0 ? {} : { environments }
      };
    }),
    runs: data.runs.map((r) => ({
      ...r,
      ...r.commitSha === void 0 ? {} : { commitSha: escapeControlChars(r.commitSha) },
      ...r.environment === void 0 ? {} : { environment: escapeControlChars(redact(r.environment)) }
    }))
  };
}
function embedJson(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(
    /[\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16)}`
  );
}
function renderDashboard(data) {
  const safeData = redactData(data);
  const json = embedJson(safeData);
  const hasVerdicts = safeData.verdicts.length > 0;
  const hasRuns = safeData.runs.length > 0;
  const lightTokens = String.raw`
    color-scheme: light;
    --bg: #f6f8fa;
    --bg-elev: #ffffff;
    --bg-inset: #f6f8fa;
    --border: #d0d7de;
    --border-soft: #eaeef2;
    --text: #1f2328;
    --text-dim: #59636e;
    --text-faint: #818b98;
    --brand: #cf4b36;
    --accent: #0969da;
    --pass: #1a7f37;
    --fail: #cf222e;
    --fail-deep: #a40e26;
    --error: #82071e;
    --skip: #57606a;
    --warn: #9a6700;
    --suspect: #bf8700;
    --info: #1b7c83;
    --fixed: #0f766e;
    --violet: #8250df;
    --pink: #bf3989;
    --shadow: 0 1px 3px rgba(31,35,40,.1), 0 8px 24px rgba(31,35,40,.07);
`;
  const css = String.raw`
  *, *::before, *::after { box-sizing: border-box; }
  :root, [data-theme='dark'] {
    color-scheme: dark;
    --bg: #0d1117;
    --bg-elev: #161b22;
    --bg-inset: #010409;
    --border: #30363d;
    --border-soft: #21262d;
    --text: #e6edf3;
    --text-dim: #8b949e;
    --text-faint: #6e7681;
    --brand: #f78166;
    --accent: #4493f8;
    --pass: #3fb950;
    --fail: #f85149;
    --fail-deep: #da3633;
    --error: #b62324;
    --skip: #8b949e;
    --warn: #d29922;
    --suspect: #e3b341;
    --info: #39c5cf;
    --fixed: #2dd4bf;
    --violet: #a371f7;
    --pink: #db61a2;
    --mono: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace;
    --shadow: 0 1px 3px rgba(1,4,9,.45), 0 8px 24px rgba(1,4,9,.35);
  }
  [data-theme='light'] {
${lightTokens}  }
  /* no explicit choice: follow the OS (dark stays the default otherwise) */
  @media (prefers-color-scheme: light) {
    :root:not([data-theme='dark']) {
${lightTokens}    }
  }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
    font-size: 14px;
    line-height: 1.5;
    color: var(--text);
    background: var(--bg);
    min-height: 100vh;
    -webkit-font-smoothing: antialiased;
  }
  body::before {
    content: '';
    position: fixed;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background:
      radial-gradient(1100px 480px at 18% -8%, color-mix(in srgb, var(--brand) 7%, transparent), transparent 62%),
      radial-gradient(900px 420px at 92% -10%, color-mix(in srgb, var(--accent) 6%, transparent), transparent 58%);
  }
  h1, h2, h3, p { margin: 0; }
  button { font: inherit; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  code, kbd {
    font-family: var(--mono);
    font-size: 12px;
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 2px 6px;
    color: var(--text);
  }
  kbd { font-size: 11px; border-bottom-width: 2px; color: var(--text-dim); padding: 0 5px; }
  .page { max-width: 1280px; margin: 0 auto; padding: 0 28px 56px; }

  /* ---------- header ---------- */
  .ff-header {
    position: sticky;
    top: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    padding: 14px 0 12px;
    margin-bottom: 4px;
    background: color-mix(in srgb, var(--bg) 86%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--border-soft);
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .logo {
    font-size: 22px;
    line-height: 1;
    color: var(--brand);
    text-shadow: 0 0 20px color-mix(in srgb, var(--brand) 55%, transparent);
  }
  .wordmark {
    font-size: 19px;
    font-weight: 800;
    letter-spacing: -0.03em;
    background: linear-gradient(115deg, var(--text) 30%, var(--brand));
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  .ver {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-dim);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 9px;
  }
  .spacer { flex: 1 1 auto; }
  .meta { text-align: right; color: var(--text-dim); font-size: 12.5px; }
  .meta b { color: var(--text); font-weight: 600; }

  /* ---------- buttons ---------- */
  .btn {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 12px;
    cursor: pointer;
    white-space: nowrap;
    transition: border-color .15s, color .15s, background .15s;
  }
  .btn:hover { border-color: var(--accent); color: var(--accent); }
  .btn:active { transform: translateY(1px); }
  .btn.copied { color: var(--pass); border-color: var(--pass); }
  .btn.sm { padding: 4px 10px; font-size: 12px; }
  #ff-toggle { display: inline-flex; align-items: center; gap: 7px; border-radius: 999px; padding: 6px 14px; }
  .icon-btn {
    font-size: 15px;
    line-height: 1;
    color: var(--text-dim);
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 8px;
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .icon-btn:hover { color: var(--text); border-color: var(--text-dim); }

  /* ---------- cards & sections ---------- */
  .card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
  }
  .section-head { display: flex; align-items: baseline; gap: 12px; margin: 26px 2px 10px; flex-wrap: wrap; }
  .section-title {
    font-size: 12.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .08em;
    color: var(--text-dim);
  }
  .section-sub { color: var(--text-faint); font-size: 12px; }
  .dim-note { color: var(--text-dim); font-size: 13px; margin: 4px 2px 0; }

  /* ---------- chips ---------- */
  .chips { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 14px; margin-top: 18px; }
  .chip {
    --bc: var(--text-dim);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px 5px 11px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    cursor: pointer;
    transition: border-color .15s, background .15s;
  }
  .chip::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--bc);
    box-shadow: 0 0 8px color-mix(in srgb, var(--bc) 55%, transparent);
    flex: none;
  }
  .chip:hover { border-color: color-mix(in srgb, var(--bc) 55%, transparent); }
  .chip .cnt { font-weight: 700; font-size: 14px; font-variant-numeric: tabular-nums; }
  .chip .lbl { color: var(--text-dim); font-size: 12.5px; }
  .chip.active { border-color: var(--bc); background: color-mix(in srgb, var(--bc) 13%, transparent); }
  .chip.active .lbl { color: var(--text); }
  .chip-sep { width: 1px; height: 22px; background: var(--border); margin: 0 4px; flex: none; }
  .k-total { --bc: var(--accent); }
  .k-confirmed { --bc: var(--fail); }
  .k-retry { --bc: var(--warn); }
  .k-suspected { --bc: var(--suspect); }
  .k-failing { --bc: var(--fail-deep); }
  .k-newfail { --bc: var(--pink); }
  .k-passing { --bc: var(--pass); }
  .k-skipped { --bc: var(--skip); }
  .k-gone { --bc: var(--text-faint); }
  .k-slow { --bc: var(--info); }
  .k-fixed { --bc: var(--fixed); }
  .k-long { --bc: var(--violet); }

  /* ---------- runs strip ---------- */
  .legend { display: inline-flex; align-items: center; gap: 6px; color: var(--text-dim); font-size: 12px; }
  .legend .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-left: 6px; }
  .legend .dot:first-child { margin-left: 0; }
  .dot.pass { background: var(--pass); }
  .dot.fail { background: var(--fail); }
  .strip-card { padding: 18px 18px 12px; }
  .runs { display: flex; align-items: flex-end; gap: 3px; height: 148px; }
  .run-col {
    position: relative;
    flex: 1 1 0;
    min-width: 3px;
    max-width: 26px;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    border-radius: 4px;
    padding: 0 1px;
  }
  .run-col:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
  .run-bar {
    width: 100%;
    border-radius: 3px 3px 0 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 5px;
    transition: filter .12s;
  }
  .run-col:hover .run-bar { filter: brightness(1.3) saturate(1.1); }
  .seg { width: 100%; }
  .seg-pass { flex: 1 1 auto; background: var(--pass); }
  .seg-fail {
    background: var(--fail);
    min-height: 3px;
    box-shadow: 0 0 8px color-mix(in srgb, var(--fail) 55%, transparent);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
    color: var(--text-faint);
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: .09em;
  }
  .tip {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-inset);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--shadow);
    padding: 8px 10px;
    font-size: 12px;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity .12s ease .04s;
    z-index: 40;
    text-align: left;
  }
  .run-col:hover .tip { opacity: 1; visibility: visible; }
  .run-col:first-child .tip { left: 0; transform: none; }
  .run-col:last-child .tip { left: auto; right: 0; transform: none; }
  .tip-ts { font-weight: 600; }
  .tip-sha { color: var(--text-dim); font-family: var(--mono); font-size: 11.5px; margin: 1px 0 2px; }
  .tip-counts { display: flex; gap: 8px; }
  .tc-pass { color: var(--pass); font-weight: 600; }
  .tc-fail { color: var(--fail); font-weight: 600; }
  .tc-ok { color: var(--text-dim); }

  /* ---------- table ---------- */
  .toolbar { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--border); flex-wrap: wrap; }
  .filter {
    flex: 1 1 220px;
    max-width: 380px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 12px;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    transition: border-color .15s, box-shadow .15s;
  }
  .filter::placeholder { color: var(--text-faint); }
  .filter:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .toolbar-hint { margin-left: auto; color: var(--text-faint); font-size: 12px; }
  .tbl-wrap { max-height: 620px; overflow: auto; border-radius: 0 0 11px 11px; }
  table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; min-width: 940px; }
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--bg-elev);
    color: var(--text-dim);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .05em;
    text-align: left;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    user-select: none;
  }
  thead th.sortable { cursor: pointer; }
  thead th.sortable:hover { color: var(--text); }
  thead th .arrow { display: inline-block; width: 14px; color: var(--accent); font-size: 11px; }
  th.num-h { text-align: right; }
  tbody td { padding: 8px 12px; border-bottom: 1px solid var(--border-soft); vertical-align: middle; }
  tbody tr:last-child td { border-bottom: none; }
  tbody tr { cursor: pointer; transition: background .1s; }
  tbody tr:hover { background: color-mix(in srgb, var(--accent) 7%, transparent); }
  tbody tr.selected { background: color-mix(in srgb, var(--accent) 14%, transparent); box-shadow: inset 2px 0 0 var(--accent); }
  td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .score-cell { display: inline-flex; align-items: center; gap: 8px; }
  .score-num { font-weight: 700; min-width: 22px; }
  .score-bar, .rate-bar {
    height: 6px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--text) 10%, transparent);
    overflow: hidden;
  }
  .score-bar { width: 52px; }
  .rate-bar { width: 56px; }
  .score-bar i, .rate-bar i, .hbar-fill { display: block; height: 100%; border-radius: 3px; }
  .s-hi { background: var(--fail); }
  .s-mid { background: var(--warn); }
  .s-lo { background: var(--pass); }
  .s-conf { background: var(--accent); }
  .rate-cell { display: inline-flex; align-items: center; gap: 8px; }
  .rate-num { color: var(--text-dim); min-width: 34px; }
  .td-name { max-width: 460px; }
  .tname { display: flex; align-items: baseline; gap: 6px; white-space: nowrap; overflow: hidden; max-width: 460px; }
  .tname .suite { color: var(--text-dim); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; }
  .tname .nm { font-weight: 600; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; }
  .td-tags { white-space: nowrap; }
  .tag {
    display: inline-block;
    font-size: 11px;
    line-height: 1.6;
    padding: 0 8px;
    margin: 1px 3px 1px 0;
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--text-dim);
    white-space: nowrap;
  }
  .tag-slow { color: var(--info); border-color: color-mix(in srgb, var(--info) 40%, transparent); background: color-mix(in srgb, var(--info) 9%, transparent); }
  .tag-fixed { color: var(--fixed); border-color: color-mix(in srgb, var(--fixed) 40%, transparent); background: color-mix(in srgb, var(--fixed) 9%, transparent); }
  .tag-long { color: var(--violet); border-color: color-mix(in srgb, var(--violet) 40%, transparent); background: color-mix(in srgb, var(--violet) 9%, transparent); }
  .tag.none { border-color: transparent; color: var(--text-faint); }

  /* ---------- badges (classification / status lookups) ---------- */
  .badge {
    --bc: var(--text-dim);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 1px 9px 1px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.7;
    color: var(--bc);
    background: color-mix(in srgb, var(--bc) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--bc) 35%, transparent);
    white-space: nowrap;
  }
  .badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--bc); flex: none; }
  .badge.ghost { background: transparent; border-color: var(--border); --bc: var(--text-dim); }
  .c-confirmed { --bc: var(--fail); }
  .c-retry { --bc: var(--warn); }
  .c-suspected { --bc: var(--suspect); }
  .c-failing { --bc: var(--fail-deep); }
  .c-newfail { --bc: var(--pink); }
  .c-passing { --bc: var(--pass); }
  .c-skipped { --bc: var(--skip); }
  .c-gone { --bc: var(--text-faint); }
  .st-pass { --bc: var(--pass); }
  .st-fail { --bc: var(--fail); }
  .st-error { --bc: var(--error); }
  .st-skip { --bc: var(--skip); }

  /* ---------- drawer ---------- */
  .backdrop {
    position: fixed;
    inset: 0;
    background: color-mix(in srgb, #010409 55%, transparent);
    opacity: 0;
    pointer-events: none;
    transition: opacity .2s ease;
    z-index: 60;
  }
  .backdrop.open { opacity: 1; pointer-events: auto; }
  #ff-drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(460px, 92vw);
    z-index: 70;
    display: flex;
    flex-direction: column;
    background: var(--bg-elev);
    border-left: 1px solid var(--border);
    box-shadow: -16px 0 48px color-mix(in srgb, #010409 55%, transparent);
    transform: translateX(103%);
    transition: transform .28s cubic-bezier(.2, .8, .25, 1);
  }
  #ff-drawer.open { transform: translateX(0); }
  .dr-head {
    --bc: var(--border);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding: 16px 20px 13px;
    border-bottom: 1px solid var(--border);
    border-top: 3px solid var(--bc);
  }
  .dr-title { font-size: 15px; font-weight: 700; }
  .dr-hint { color: var(--text-faint); font-size: 11.5px; margin-top: 3px; }
  .dr-body { flex: 1 1 auto; overflow-y: auto; padding: 18px 20px 24px; }
  .dr-suite { color: var(--text-dim); font-size: 12px; font-family: var(--mono); word-break: break-all; }
  .dr-name { margin: 3px 0 12px; font-size: 16.5px; line-height: 1.35; word-break: break-word; }
  .dr-idrow { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
  #ff-dr-id {
    flex: 1;
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-dim);
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 10px;
    word-break: break-all;
  }
  .dr-badges { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; align-items: center; }
  .stats-card {
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
    background: color-mix(in srgb, var(--bg-inset) 55%, var(--bg-elev));
  }
  .stats-top { display: flex; align-items: center; gap: 18px; }
  .donut { flex: none; }
  .donut-bg { fill: none; stroke: color-mix(in srgb, var(--text) 10%, transparent); stroke-width: 5; }
  .donut-fg { fill: none; stroke: var(--pass); stroke-width: 5; stroke-linecap: round; transition: stroke-dasharray .4s ease; }
  .donut-fg.warn { stroke: var(--suspect); }
  .donut-fg.bad { stroke: var(--fail); }
  .donut-num { fill: var(--text); font-size: 11px; font-weight: 700; text-anchor: middle; }
  .donut-lbl { fill: var(--text-faint); font-size: 6.5px; text-anchor: middle; letter-spacing: .08em; text-transform: uppercase; }
  .bars { flex: 1; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .bar-row { display: grid; grid-template-columns: 84px 1fr 28px; align-items: center; gap: 8px; font-size: 12px; }
  .bar-lbl { color: var(--text-dim); }
  .hbar { height: 7px; border-radius: 4px; background: color-mix(in srgb, var(--text) 9%, transparent); overflow: hidden; }
  .hbar-fill { border-radius: 4px; transition: width .35s ease; }
  .bar-val { text-align: right; font-variant-numeric: tabular-nums; font-weight: 700; }
  .tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 16px; }
  .tile { border: 1px solid var(--border-soft); border-radius: 10px; padding: 9px 10px 7px; background: var(--bg-elev); }
  .tile span { display: block; color: var(--text-faint); font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; }
  .tile b { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .tile.hot { border-color: color-mix(in srgb, var(--hot, var(--fail)) 45%, transparent); }
  .tile.hot b { color: var(--hot, var(--fail)); }
  .tile.accent-red { --hot: var(--fail); }
  .tile.accent-orange { --hot: var(--warn); }
  .tile.accent-yellow { --hot: var(--suspect); }
  .dr-msg-block h3 { margin: 18px 0 8px; font-size: 11.5px; text-transform: uppercase; letter-spacing: .07em; color: var(--text-dim); }
  #ff-dr-msg {
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 240px;
    overflow: auto;
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-left: 3px solid var(--fail);
    border-radius: 8px;
    padding: 12px 14px;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.55;
    color: var(--text-dim);
  }
  .dr-foot { border-top: 1px solid var(--border); padding: 14px 20px 16px; }
  .dr-foot-lbl { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: var(--text-faint); margin-bottom: 7px; }
  .dr-foot-row { display: flex; gap: 8px; align-items: stretch; }
  #ff-dr-cmd {
    flex: 1;
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text);
    background: var(--bg-inset);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 10px;
    word-break: break-all;
    align-self: center;
  }

  /* ---------- empty state / footer ---------- */
  .empty-wrap { display: flex; justify-content: center; padding-top: 9vh; }
  .empty-card { max-width: 560px; text-align: center; padding: 52px 44px; }
  .empty-logo {
    font-size: 44px;
    color: var(--brand);
    text-shadow: 0 0 30px color-mix(in srgb, var(--brand) 50%, transparent);
    margin-bottom: 14px;
  }
  .empty-card h2 { margin-bottom: 10px; font-size: 21px; letter-spacing: -0.01em; }
  .empty-card p { color: var(--text-dim); margin-bottom: 10px; }
  .ff-foot {
    margin-top: 34px;
    padding-top: 14px;
    border-top: 1px solid var(--border-soft);
    color: var(--text-faint);
    font-size: 12px;
    display: flex;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .tbl-wrap, .dr-body, #ff-dr-msg { scrollbar-width: thin; scrollbar-color: var(--border) transparent; }

  @media (max-width: 768px) {
    .page { padding: 0 14px 48px; }
    #ff-drawer { width: 100vw; border-left: none; }
    .stats-top { flex-direction: column; }
    .tbl-wrap { max-height: 65vh; }
    .meta { text-align: left; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition: none !important; }
  }
`;
  const dashboardClasses = Object.fromEntries(
    CLASS_ORDER.map((key, rank) => [key, { ...CLASS_META[key].dashboard, rank }])
  );
  const classChips = CLASS_ORDER.map((key) => {
    const { color, label } = CLASS_META[key].dashboard;
    return `  <button type="button" class="chip k-${color}" data-cls="${key}" aria-pressed="false"><span class="cnt" id="cnt-${key}">0</span><span class="lbl">${label}</span></button>`;
  }).join("\n");
  const chips = String.raw`
<nav id="ff-chips" class="chips card" aria-label="Summary filters">
  <button type="button" class="chip k-total" data-clear="1" aria-pressed="false"><span class="cnt" id="cnt-total">0</span><span class="lbl">Tests tracked</span></button>
${classChips}
  <span class="chip-sep" aria-hidden="true"></span>
  <button type="button" class="chip k-slow" data-tag="slow" aria-pressed="false"><span class="cnt" id="cnt-slow">0</span><span class="lbl">Slow</span></button>
  <button type="button" class="chip k-fixed" data-tag="recently-fixed" aria-pressed="false"><span class="cnt" id="cnt-recently-fixed">0</span><span class="lbl">Recently fixed</span></button>
  <button type="button" class="chip k-long" data-tag="long-unseen" aria-pressed="false"><span class="cnt" id="cnt-long-unseen">0</span><span class="lbl">Long unseen</span></button>
</nav>
`;
  const stripCard = String.raw`
<div class="card strip-card">
  <div id="ff-runs" class="runs" role="img" aria-label="Pass and fail counts per run, oldest to newest"></div>
  <div class="axis"><span>oldest</span><span>latest</span></div>
</div>
`;
  const runsNote = String.raw`
<p class="dim-note">No runs recorded yet — the run history chart appears once flakefinder has ingested CI runs.</p>
`;
  const runsSection = String.raw`
<section class="ff-section" aria-label="Run history">
  <div class="section-head">
    <h2 class="section-title">Run history</h2>
    <span class="section-sub" id="ff-runs-sub"></span>
    <span class="legend"><i class="dot pass"></i>pass<i class="dot fail"></i>fail</span>
  </div>
  ${hasRuns ? stripCard : runsNote}
</section>
`;
  const tableSection = String.raw`
<section class="ff-section" aria-label="Tests">
  <div class="section-head">
    <h2 class="section-title">Tests</h2>
    <span class="section-sub" id="ff-showing"></span>
  </div>
  <div class="card">
    <div class="toolbar">
      <input id="ff-filter" class="filter" type="search" placeholder="Filter by suite or test name&hellip;" aria-label="Filter tests" autocomplete="off" spellcheck="false">
      <button type="button" id="ff-clear" class="btn sm" hidden>Clear filters</button>
      <span class="toolbar-hint">Click a row for details</span>
    </div>
    <div class="tbl-wrap">
      <table id="ff-table">
        <thead>
          <tr>
            <th class="sortable num-h" data-key="score" scope="col">Score<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable num-h" data-key="conf" scope="col">Conf %<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable num-h" data-key="runs" scope="col">Runs<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable num-h" data-key="pass" scope="col">Pass rate<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable num-h" data-key="median" scope="col">Median<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable" data-key="class" scope="col">Class<span class="arrow" aria-hidden="true"></span></th>
            <th class="sortable" data-key="name" scope="col">Test<span class="arrow" aria-hidden="true"></span></th>
            <th scope="col">Tags</th>
          </tr>
        </thead>
        <tbody id="ff-tbody"></tbody>
      </table>
    </div>
  </div>
</section>
`;
  const drawerMarkup = String.raw`
<div id="ff-backdrop" class="backdrop" aria-hidden="true"></div>
<aside id="ff-drawer" role="dialog" aria-modal="true" aria-label="Test detail" aria-hidden="true">
  <div class="dr-head">
    <div>
      <div class="dr-title">Test detail</div>
      <div class="dr-hint"><kbd>Esc</kbd> close &middot; <kbd>&larr;</kbd><kbd>&rarr;</kbd> move between tests</div>
    </div>
    <button type="button" id="ff-dr-close" class="icon-btn" aria-label="Close details">&#10005;</button>
  </div>
  <div class="dr-body">
    <div class="dr-suite" id="ff-dr-suite"></div>
    <h2 class="dr-name" id="ff-dr-name"></h2>
    <div class="dr-idrow">
      <code id="ff-dr-id" title="test id"></code>
      <button type="button" class="btn sm" id="ff-dr-copy-id">Copy ID</button>
    </div>
    <div class="dr-badges">
      <span class="badge" id="ff-dr-cls"></span>
      <span class="badge" id="ff-dr-status"></span>
      <span class="badge ghost" id="ff-dr-seen"></span>
    </div>
    <div class="stats-card">
      <div class="stats-top">
        <svg class="donut" viewBox="0 0 48 48" width="84" height="84" aria-hidden="true">
          <circle class="donut-bg" cx="24" cy="24" r="19"></circle>
          <circle class="donut-fg" id="ff-dr-donut" cx="24" cy="24" r="19" transform="rotate(-90 24 24)"></circle>
          <text class="donut-num" id="ff-dr-donut-v" x="24" y="27">&ndash;</text>
          <text class="donut-lbl" x="24" y="37">pass rate</text>
        </svg>
        <div class="bars">
          <div class="bar-row">
            <span class="bar-lbl">Flake score</span>
            <div class="hbar"><i class="hbar-fill s-lo" id="ff-dr-score-bar"></i></div>
            <b class="bar-val" id="ff-dr-score-v">0</b>
          </div>
          <div class="bar-row">
            <span class="bar-lbl">Confidence</span>
            <div class="hbar"><i class="hbar-fill s-conf" id="ff-dr-conf-bar"></i></div>
            <b class="bar-val" id="ff-dr-conf-v">0</b>
          </div>
        </div>
      </div>
      <div class="tiles">
        <div class="tile"><span>Runs</span><b id="ff-dr-runs">0</b></div>
        <div class="tile"><span>Median</span><b id="ff-dr-med">&ndash;</b></div>
        <div class="tile"><span>P95</span><b id="ff-dr-p95">&ndash;</b></div>
        <div class="tile accent-red"><span>Same-SHA flips</span><b id="ff-dr-flips">0</b></div>
        <div class="tile accent-orange"><span>Retry rescues</span><b id="ff-dr-resc">0</b></div>
        <div class="tile accent-yellow"><span>Direction &Delta;</span><b id="ff-dr-dirs">0</b></div>
      </div>
    </div>
    <div class="dr-msg-block" id="ff-dr-env-block" hidden>
      <h3 id="ff-dr-env-heading">Execution environments</h3>
      <pre id="ff-dr-env"></pre>
    </div>
    <div class="dr-msg-block" id="ff-dr-msg-block">
      <h3>Last failure message</h3>
      <pre id="ff-dr-msg"></pre>
    </div>
  </div>
  <div class="dr-foot">
    <div class="dr-foot-lbl">Quarantine this test</div>
    <div class="dr-foot-row">
      <code id="ff-dr-cmd"></code>
      <button type="button" class="btn sm" id="ff-dr-copy-cmd">Copy</button>
    </div>
  </div>
</aside>
`;
  const emptyState = String.raw`
<div class="empty-wrap">
  <div class="card empty-card">
    <div class="empty-logo" aria-hidden="true">&#10052;</div>
    <h2>No test history yet</h2>
    <p>flakefinder learns your suite's health as runs accumulate — this dashboard fills in automatically.</p>
    <p class="empty-hint">Run <code>npx flakefinder run -- npm test</code> a few times locally or in CI, then regenerate with <code>npx flakefinder html</code>.</p>
  </div>
</div>
`;
  const appJs = String.raw`
(function () {
  'use strict';

  // ---------- embedded data ----------
  function readData() {
    var node = document.getElementById('ff-data');
    var text = node ? (node.textContent || '') : '{}';
    return JSON.parse(text);
  }

  var data = readData();
  var verdicts = Array.isArray(data.verdicts) ? data.verdicts : [];
  var runs = Array.isArray(data.runs) ? data.runs : [];

  // ---------- lookup maps ----------
  var CLS = Object.assign(Object.create(null), ${embedJson(dashboardClasses)});
  var TAG_CLS = { slow: 'tag-slow', 'recently-fixed': 'tag-fixed', 'long-unseen': 'tag-long' };
  var STATUS_CLS = { pass: 'st-pass', fail: 'st-fail', error: 'st-error', skip: 'st-skip' };

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  // control/bidi characters made visible, as in src/report/text.ts — for
  // testIds, which stay raw in the data so the copy buttons yield the real id
  function visible(s) {
    return String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, function (c) {
      var code = c.charCodeAt(0);
      return code < 256 ? '\\x' + ('0' + code.toString(16)).slice(-2) : '\\u' + ('000' + code.toString(16)).slice(-4);
    });
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function fmtDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function fmtDur(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '\u2014';
    if (ms < 1000) return Math.round(ms) + ' ms';
    if (ms < 60000) {
      var s = ms / 1000;
      var str = s >= 100 ? s.toFixed(0) : (s >= 10 ? s.toFixed(1) : s.toFixed(2));
      return str + ' s';
    }
    var m = Math.floor(ms / 60000);
    if (m >= 60) {
      var h = Math.floor(m / 60);
      return h + 'h ' + (m % 60) + 'm';
    }
    return m + 'm ' + Math.round((ms - m * 60000) / 1000) + 's';
  }
  function pct(x) { return Math.round(x * 100) + '%'; }
  function clamp01(x) { return Math.max(0, Math.min(1, isFinite(x) ? x : 0)); }
  function clamp100(x) { return Math.max(0, Math.min(100, isFinite(x) ? x : 0)); }
  function scoreCls(n) { return n >= 70 ? 's-hi' : (n >= 40 ? 's-mid' : 's-lo'); }
  function rateCls(r) { return r >= 0.9 ? 's-lo' : (r >= 0.5 ? 's-mid' : 's-hi'); }
  function confCls(n) { return n >= 70 ? 's-conf' : (n >= 40 ? 's-mid' : 's-hi'); }
  function midTrunc(s, max) {
    s = String(s);
    if (s.length <= max) return s;
    // by code point: slicing UTF-16 units would split surrogate pairs (emoji)
    var cps = Array.from(s);
    if (cps.length <= max) return s;
    var keep = max - 1;
    var head = Math.ceil(keep / 2);
    var tail = keep - head;
    return cps.slice(0, head).join('') + '\u2026' + cps.slice(cps.length - tail).join('');
  }
  function shortSha(s) { if (!s) return ''; s = String(s); var d = s.indexOf('-dirty'); return d >= 0 ? s.slice(0, 7) + ' (dirty)' : s.slice(0, 7); }

  // ---------- theme toggle ----------
  var themeBtn = $('ff-toggle');
  // an explicit choice (stored) wins; otherwise follow prefers-color-scheme,
  // dark when the OS has no preference
  var lightQuery = null;
  try { lightQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null; } catch (err) { lightQuery = null; }
  var stored = null;
  try {
    stored = window.localStorage && window.localStorage.getItem('ff-theme');
  } catch (err) { /* storage unavailable (private mode / file origin) */ }
  var explicitTheme = stored === 'light' || stored === 'dark';
  var theme = explicitTheme ? stored : (lightQuery && lightQuery.matches ? 'light' : 'dark');
  if (lightQuery && lightQuery.addEventListener) {
    lightQuery.addEventListener('change', function (e) {
      if (explicitTheme) return;
      theme = e.matches ? 'light' : 'dark';
      applyTheme();
    });
  }
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', theme);
    if (!themeBtn) return;
    var ico = $('ff-toggle-ico');
    var lbl = $('ff-toggle-lbl');
    if (ico) ico.textContent = theme === 'dark' ? '\u2600' : '\u263E';
    if (lbl) lbl.textContent = theme === 'dark' ? 'Light' : 'Dark';
    themeBtn.setAttribute('aria-label', 'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme');
  }
  applyTheme();
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      theme = theme === 'dark' ? 'light' : 'dark';
      explicitTheme = true;
      try { window.localStorage.setItem('ff-theme', theme); } catch (err) { /* ignore */ }
      applyTheme();
    });
  }

  // ---------- header ----------
  var gen = $('ff-generated');
  if (gen) gen.textContent = fmtDateTime(data.generatedAt);
  var ver = $('ff-version');
  if (ver) ver.textContent = 'v' + (data.flakefinderVersion || '');

  // ---------- summary chip counts ----------
  var clsCounts = {};
  var tagCounts = {};
  var idx;
  for (idx = 0; idx < verdicts.length; idx++) {
    var item = verdicts[idx];
    clsCounts[item.classification] = (clsCounts[item.classification] || 0) + 1;
    var itemTags = item.tags || [];
    var t;
    for (t = 0; t < itemTags.length; t++) {
      tagCounts[itemTags[t]] = (tagCounts[itemTags[t]] || 0) + 1;
    }
  }
  function setCount(id, n) {
    var e = $(id);
    if (e) e.textContent = String(n);
  }
  setCount('cnt-total', verdicts.length);
  Object.keys(CLS).forEach(function (k) { setCount('cnt-' + k, clsCounts[k] || 0); });
  setCount('cnt-slow', tagCounts.slow || 0);
  setCount('cnt-recently-fixed', tagCounts['recently-fixed'] || 0);
  setCount('cnt-long-unseen', tagCounts['long-unseen'] || 0);

  // ---------- table state ----------
  var state = { q: '', cls: null, tag: null, sortKey: 'score', sortDir: 'desc' };
  var GETTERS = {
    score: function (x) { return x.flakeScore; },
    conf: function (x) { return x.confidence; },
    runs: function (x) { return x.runsObserved; },
    pass: function (x) { return clamp01(x.passRate); },
    median: function (x) { return x.medianDurationMs == null ? -1 : x.medianDurationMs; },
    'class': function (x) { return CLS[x.classification] ? CLS[x.classification].rank : 99; },
    name: function (x) { return (x.suite + ' / ' + x.name).toLowerCase(); }
  };
  function currentRows() {
    var out = [];
    var j;
    for (j = 0; j < verdicts.length; j++) {
      var x = verdicts[j];
      if (state.cls && x.classification !== state.cls) continue;
      if (state.tag && (x.tags || []).indexOf(state.tag) === -1) continue;
      if (state.q) {
        var hay = (x.suite + ' ' + x.name).toLowerCase();
        if (hay.indexOf(state.q) === -1) continue;
      }
      out.push(x);
    }
    var getter = GETTERS[state.sortKey] || GETTERS.score;
    var dir = state.sortDir === 'asc' ? 1 : -1;
    out.sort(function (a, b) {
      var va = getter(a);
      var vb = getter(b);
      if (va < vb) return -dir;
      if (va > vb) return dir;
      var na = (a.suite + ' / ' + a.name).toLowerCase();
      var nb = (b.suite + ' / ' + b.name).toLowerCase();
      if (na < nb) return -1;
      if (na > nb) return 1;
      return 0;
    });
    return out;
  }

  // ---------- table rendering ----------
  var tbody = $('ff-tbody');
  var showingEl = $('ff-showing');
  var clearBtn = $('ff-clear');

  function rowEl(rows, v, rowIdx) {
    var tr = document.createElement('tr');
    tr.setAttribute('data-idx', String(rowIdx));
    tr.tabIndex = 0;
    var td;

    td = el('td', 'num');
    var scoreCell = el('div', 'score-cell');
    scoreCell.appendChild(el('span', 'score-num', String(Math.round(v.flakeScore))));
    var scoreBar = el('div', 'score-bar');
    var scoreFill = el('i', scoreCls(v.flakeScore));
    scoreFill.style.width = clamp100(v.flakeScore) + '%';
    scoreBar.appendChild(scoreFill);
    scoreCell.appendChild(scoreBar);
    td.appendChild(scoreCell);
    tr.appendChild(td);

    tr.appendChild(el('td', 'num', Math.round(v.confidence) + '%'));

    tr.appendChild(el('td', 'num', String(v.runsObserved)));

    td = el('td', 'num');
    var rate = clamp01(v.passRate);
    var rateCell = el('div', 'rate-cell');
    var rateBar = el('div', 'rate-bar');
    var rateFill = el('i', rateCls(rate));
    rateFill.style.width = Math.round(rate * 100) + '%';
    rateBar.appendChild(rateFill);
    rateCell.appendChild(rateBar);
    rateCell.appendChild(el('span', 'rate-num', pct(rate)));
    td.appendChild(rateCell);
    tr.appendChild(td);

    tr.appendChild(el('td', 'num', fmtDur(v.medianDurationMs)));

    var meta = CLS[v.classification] || CLS.passing;
    tr.appendChild(el('td', null)).appendChild(el('span', 'badge c-' + meta.color, meta.short));

    td = el('td', 'td-name');
    var nameDiv = el('div', 'tname');
    nameDiv.title = v.suite + ' :: ' + v.name + (v.file ? ' (' + v.file + ')' : '') +
      (v.reportScope ? ' [' + v.reportScope + ']' : '');
    nameDiv.appendChild(el('span', 'suite', midTrunc(v.suite, 46) + ' ::'));
    nameDiv.appendChild(el('span', 'nm', midTrunc(v.name, 56)));
    td.appendChild(nameDiv);
    tr.appendChild(td);

    td = el('td', 'td-tags');
    var tags = v.tags || [];
    var k;
    for (k = 0; k < tags.length; k++) {
      td.appendChild(el('span', 'tag ' + (TAG_CLS[tags[k]] || ''), tags[k]));
    }
    if (!tags.length) td.appendChild(el('span', 'tag none', '\u2014'));
    tr.appendChild(td);

    tr.addEventListener('click', function () { openDrawer(rows, rowIdx); });
    tr.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDrawer(rows, rowIdx);
      }
    });
    return tr;
  }

  function updateSortHeads() {
    var heads = document.querySelectorAll('#ff-table thead th[data-key]');
    Array.prototype.forEach.call(heads, function (th) {
      var key = th.getAttribute('data-key');
      var arrow = th.querySelector('.arrow');
      var active = key === state.sortKey;
      if (arrow) arrow.textContent = active ? (state.sortDir === 'asc' ? '\u2191' : '\u2193') : '';
      if (active) th.setAttribute('aria-sort', state.sortDir === 'asc' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
  }

  var RENDER_CAP = 500;
  var showAll = false;

  if (showingEl) {
    showingEl.style.cursor = 'pointer';
    showingEl.title = 'Click to toggle the render cap';
    showingEl.addEventListener('click', function () {
      showAll = !showAll;
      renderTable();
    });
  }
  if (clearBtn) clearBtn.hidden = true;

  function renderTable() {
    var rows = currentRows();
    var frag = document.createDocumentFragment();
    var limit = showAll ? rows.length : Math.min(rows.length, RENDER_CAP);
    var j;
    for (j = 0; j < limit; j++) frag.appendChild(rowEl(rows, rows[j], j));
    if (tbody) tbody.replaceChildren(frag);
    var hidden = rows.length - limit;
    var label = 'Showing ' + limit + ' of ' + verdicts.length + ' tests';
    if (hidden > 0) label += ' (' + hidden + ' hidden for speed — show all)';
    if (showingEl) showingEl.textContent = label;
    if (clearBtn) clearBtn.hidden = !(state.q || state.cls || state.tag);
    updateSortHeads();
  }

  function wireSort() {
    var heads = document.querySelectorAll('#ff-table thead th[data-key]');
    Array.prototype.forEach.call(heads, function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-key');
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = (key === 'name' || key === 'class') ? 'asc' : 'desc';
        }
        renderTable();
      });
    });
  }

  // ---------- filter input + chips ----------
  var filterInput = $('ff-filter');
  var debounceTimer = 0;
  if (filterInput) {
    filterInput.addEventListener('input', function () {
      window.clearTimeout(debounceTimer);
      var value = filterInput.value;
      debounceTimer = window.setTimeout(function () {
        state.q = value.trim().toLowerCase();
        renderTable();
      }, 150);
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      state.q = '';
      state.cls = null;
      state.tag = null;
      if (filterInput) filterInput.value = '';
      syncChipActive();
      renderTable();
    });
  }

  function chipFilterOf(chip) {
    if (chip.getAttribute('data-clear') !== null) return { cls: null, tag: null };
    var c = chip.getAttribute('data-cls');
    if (c) return { cls: c, tag: null };
    var t = chip.getAttribute('data-tag');
    if (t) return { cls: null, tag: t };
    return null;
  }
  function syncChipActive() {
    var chips = document.querySelectorAll('#ff-chips .chip');
    Array.prototype.forEach.call(chips, function (chip) {
      var f = chipFilterOf(chip);
      var on = false;
      if (f) {
        if (f.cls) on = f.cls === state.cls && !state.tag;
        else if (f.tag) on = f.tag === state.tag && !state.cls;
        else on = !state.cls && !state.tag;
      }
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function wireChips() {
    var chips = document.querySelectorAll('#ff-chips .chip');
    Array.prototype.forEach.call(chips, function (chip) {
      chip.addEventListener('click', function () {
        var f = chipFilterOf(chip);
        if (!f) return;
        if (!f.cls && !f.tag) {
          state.cls = null;
          state.tag = null;
        } else if (f.cls && f.cls === state.cls && !state.tag) {
          state.cls = null;
        } else if (f.tag && f.tag === state.tag && !state.cls) {
          state.tag = null;
        } else {
          state.cls = f.cls;
          state.tag = f.tag;
        }
        syncChipActive();
        renderTable();
      });
    });
    syncChipActive();
  }

  // ---------- runs strip chart ----------
  function renderRuns() {
    var wrap = $('ff-runs');
    if (!wrap) return;
    var list = runs.slice().sort(function (a, b) {
      if (a.timestamp < b.timestamp) return -1;
      if (a.timestamp > b.timestamp) return 1;
      return 0;
    }).slice(-50);
    var sub = $('ff-runs-sub');
    if (sub) {
      sub.textContent = list.length + (list.length === 1 ? ' run' : ' runs') + (runs.length > 50 ? ' \u00B7 showing last 50' : '');
    }
    var max = 1;
    var j;
    for (j = 0; j < list.length; j++) {
      var total0 = list[j].passCount + list[j].failCount;
      if (total0 > max) max = total0;
    }
    for (j = 0; j < list.length; j++) {
      var r = list[j];
      var total = Math.max(1, r.passCount + r.failCount);
      var col = el('div', 'run-col');
      var bar = el('div', 'run-bar');
      bar.style.height = Math.max(6, Math.round((total / max) * 100)) + '%';
      if (r.failCount > 0) {
        var segFail = el('div', 'seg seg-fail');
        segFail.style.height = Math.max(6, Math.round((r.failCount / total) * 100)) + '%';
        bar.appendChild(segFail);
      }
      bar.appendChild(el('div', 'seg seg-pass'));
      col.appendChild(bar);

      var tip = el('div', 'tip');
      tip.appendChild(el('div', 'tip-ts', fmtDateTime(r.timestamp)));
      tip.appendChild(el('div', 'tip-sha', r.commitSha ? shortSha(r.commitSha) : 'no commit sha'));
      var counts = el('div', 'tip-counts');
      counts.appendChild(el('span', 'tc-pass', r.passCount + ' pass'));
      if (r.failCount > 0) counts.appendChild(el('span', 'tc-fail', r.failCount + ' fail'));
      else counts.appendChild(el('span', 'tc-ok', 'all green'));
      tip.appendChild(counts);
      col.appendChild(tip);
      wrap.appendChild(col);
    }
  }

  // ---------- detail drawer ----------
  var drawer = $('ff-drawer');
  var backdrop = $('ff-backdrop');
  var drawerRows = [];
  var drawerIdx = -1;
  var current = null;
  var DONUT_C = 2 * Math.PI * 19;

  function setHBar(barId, valId, n, cls) {
    var bar = $(barId);
    var val = $(valId);
    if (bar) {
      bar.style.width = clamp100(n) + '%';
      bar.className = 'hbar-fill ' + cls;
    }
    if (val) val.textContent = String(Math.round(n));
  }
  function tile(id, text, hot) {
    var e = $(id);
    if (e) {
      e.textContent = text;
      if (e.parentElement) e.parentElement.classList.toggle('hot', !!hot);
    }
  }

  function renderDrawer(v) {
    current = v;
    var meta = CLS[v.classification] || CLS.passing;

    var suiteEl = $('ff-dr-suite');
    if (suiteEl) { suiteEl.textContent = v.suite; suiteEl.title = v.suite; }
    var nameEl = $('ff-dr-name');
    if (nameEl) { nameEl.textContent = v.name; nameEl.title = v.name; }
    var idEl = $('ff-dr-id');
    if (idEl) idEl.textContent = visible(v.testId);

    var clsEl = $('ff-dr-cls');
    if (clsEl) { clsEl.textContent = meta.label; clsEl.className = 'badge c-' + meta.color; }
    var head = drawer ? drawer.querySelector('.dr-head') : null;
    if (head) head.className = 'dr-head c-' + meta.color;

    var stEl = $('ff-dr-status');
    if (stEl) {
      stEl.textContent = 'last: ' + v.lastStatus;
      stEl.className = 'badge ' + (STATUS_CLS[v.lastStatus] || 'st-pass');
    }
    var seenEl = $('ff-dr-seen');
    if (seenEl) seenEl.textContent = 'last seen ' + fmtDateTime(v.lastSeen);

    var rate = clamp01(v.passRate);
    var arc = $('ff-dr-donut');
    if (arc) {
      arc.setAttribute('stroke-dasharray', (rate * DONUT_C).toFixed(2) + ' ' + DONUT_C.toFixed(2));
      arc.setAttribute('class', 'donut-fg ' + (rate >= 0.9 ? 'ok' : (rate >= 0.5 ? 'warn' : 'bad')));
    }
    var donutVal = $('ff-dr-donut-v');
    if (donutVal) donutVal.textContent = pct(rate);

    setHBar('ff-dr-score-bar', 'ff-dr-score-v', v.flakeScore, scoreCls(v.flakeScore));
    setHBar('ff-dr-conf-bar', 'ff-dr-conf-v', v.confidence, confCls(v.confidence));

    tile('ff-dr-runs', String(v.runsObserved), false);
    tile('ff-dr-med', fmtDur(v.medianDurationMs), false);
    tile('ff-dr-p95', fmtDur(v.p95DurationMs), false);
    tile('ff-dr-flips', String(v.sameShaFlips || 0), (v.sameShaFlips || 0) > 0);
    tile('ff-dr-resc', String(v.retryRescues || 0), (v.retryRescues || 0) > 0);
    tile('ff-dr-dirs', String(v.directionChanges || 0), (v.directionChanges || 0) > 0);

    var envBlock = $('ff-dr-env-block');
    if (envBlock) {
      var environments = v.environments || [];
      envBlock.hidden = environments.length === 0;
      $('ff-dr-env-heading').textContent = v.environmentSpecificFailure
        ? 'Environment-specific failure' : 'Execution environments';
      $('ff-dr-env').textContent = environments.map(function (entry) {
        var name = entry.environment === null ? 'Unspecified' : entry.environment;
        var cls = CLS[entry.classification] || CLS.passing;
        return name + ' · ' + cls.label + ' · last: ' + entry.lastStatus;
      }).join('\\n');
    }
    var msgBlock = $('ff-dr-msg-block');
    var msgPre = $('ff-dr-msg');
    if (msgBlock && msgPre) {
      if (v.lastMessage) {
        msgBlock.style.display = '';
        msgPre.textContent = v.lastMessage;
      } else {
        msgBlock.style.display = 'none';
      }
    }
    var cmd = $('ff-dr-cmd');
    if (cmd) cmd.textContent = 'flakefinder quarantine add ' + visible(v.testId);
  }

  function highlightDrawerRow() {
    if (!tbody) return;
    var prev = tbody.querySelector('tr.selected');
    if (prev) prev.classList.remove('selected');
    var cur = tbody.querySelector('tr[data-idx="' + drawerIdx + '"]');
    if (cur) cur.classList.add('selected');
  }
  function openDrawer(rows, rowIdx) {
    if (!drawer || !rows.length) return;
    drawerRows = rows;
    drawerIdx = rowIdx;
    renderDrawer(rows[rowIdx]);
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    if (backdrop) backdrop.classList.add('open');
    highlightDrawerRow();
    var closeBtn = $('ff-dr-close');
    if (closeBtn) closeBtn.focus();
  }
  function closeDrawer() {
    if (drawer) {
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (backdrop) backdrop.classList.remove('open');
    if (tbody) {
      var prev = tbody.querySelector('tr.selected');
      if (prev) prev.classList.remove('selected');
    }
  }
  function stepDrawer(delta) {
    if (!drawerRows.length) return;
    drawerIdx = (drawerIdx + delta + drawerRows.length) % drawerRows.length;
    renderDrawer(drawerRows[drawerIdx]);
    highlightDrawerRow();
  }
  function isTypingTarget(e) {
    var t = e.target;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable === true);
  }
  document.addEventListener('keydown', function (e) {
    var open = drawer && drawer.classList.contains('open');
    if (e.key === 'Escape') {
      if (open) closeDrawer();
      return;
    }
    if (!open) return;
    if (e.key === 'ArrowRight' && !isTypingTarget(e)) { e.preventDefault(); stepDrawer(1); }
    else if (e.key === 'ArrowLeft' && !isTypingTarget(e)) { e.preventDefault(); stepDrawer(-1); }
  });

  // ---------- clipboard ----------
  function flashCopyStatus(btn, copied) {
    if (!btn) return;
    var original = btn.getAttribute('data-label') || btn.textContent;
    btn.setAttribute('data-label', original);
    btn.textContent = copied ? 'Copied!' : 'Copy failed';
    btn.classList.toggle('copied', copied);
    window.setTimeout(function () {
      btn.textContent = original;
      btn.classList.remove('copied');
    }, 1400);
  }
  function copyText(text, btn) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (err) { /* copy unavailable */ }
      document.body.removeChild(ta);
      flashCopyStatus(btn, copied);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { flashCopyStatus(btn, true); }, fallback);
    } else {
      fallback();
    }
  }
  function wireCopy(btnId, getText) {
    var btn = $(btnId);
    if (btn) btn.addEventListener('click', function () { copyText(getText(), btn); });
  }
  wireCopy('ff-dr-copy-id', function () { return current ? current.testId : ''; });
  wireCopy('ff-dr-copy-cmd', function () { return current ? 'flakefinder quarantine add ' + current.testId : ''; });
  var drClose = $('ff-dr-close');
  if (drClose) drClose.addEventListener('click', closeDrawer);
  if (backdrop) backdrop.addEventListener('click', closeDrawer);

  // ---------- init ----------
  if ($('ff-table')) {
    wireChips();
    wireSort();
    renderRuns();
    renderTable();
  }
})();
`;
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="dark light">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="flakefinder">
<title>flakefinder dashboard</title>
<style>${css}</style>
</head>
<body>
<div class="page">
  <header class="ff-header">
    <div class="brand">
      <span class="logo" aria-hidden="true">&#10052;</span>
      <span class="wordmark">flakefinder</span>
      <span class="ver" id="ff-version"></span>
    </div>
    <div class="spacer"></div>
    <div class="meta">Generated <b id="ff-generated"></b></div>
    <button type="button" id="ff-toggle" class="btn" aria-label="Toggle color theme"><span id="ff-toggle-ico" aria-hidden="true"></span><span id="ff-toggle-lbl"></span></button>
  </header>
  ${hasVerdicts ? chips : ""}
  ${hasVerdicts ? runsSection : ""}
  ${hasVerdicts ? tableSection : ""}
  ${hasVerdicts ? "" : emptyState}
  <footer class="ff-foot">
    <span>Self-contained offline dashboard &mdash; data embedded at generation time, no network requests.</span>
    <span>flakefinder</span>
  </footer>
</div>
${hasVerdicts ? drawerMarkup : ""}
<script id="ff-data" type="application/json">${json}</script>
<script>${appJs}</script>
</body>
</html>`;
}

// src/types.ts
var FLAKEFINDER_VERSION = "1.2.3";

// src/cli/color.ts
function shouldColor(flag, stream, env = process.env) {
  if (!flag) return false;
  const noColor = env.NO_COLOR;
  if (noColor !== void 0 && noColor !== "") return false;
  return stream.isTTY === true;
}

// src/cli/commands/ci.ts
import { createHash as createHash4, randomUUID as randomUUID2 } from "crypto";
import { mkdirSync as mkdirSync3, writeFileSync as writeFileSync4 } from "fs";
import path12 from "path";

// src/parsers/index.ts
import { createHash as createHash3 } from "crypto";
import path9 from "path";

// src/util/test-id.ts
import { createHash as createHash2 } from "crypto";
import { realpathSync as realpathSync2 } from "fs";
import path8 from "path";
function testFileScope(file, cwd) {
  const normalized = file.replace(/\\/g, "/");
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(normalized);
  const paths = windows ? path8.win32 : path8.posix;
  const root = cwd?.replace(/\\/g, "/");
  const withinWorkspace = (relative) => relative !== "" && relative !== ".." && !relative.startsWith("../") && !paths.isAbsolute(relative);
  if (root && windows === /^(?:[a-z]:\/|\/\/)/i.test(root) && paths.isAbsolute(normalized)) {
    const relative = paths.relative(root, normalized).replace(/\\/g, "/");
    if (withinWorkspace(relative)) return relative;
    if (paths === path8) {
      try {
        const parent = realpathSync2.native(paths.dirname(normalized));
        const physical = paths.join(parent, paths.basename(normalized));
        const scoped = paths.relative(realpathSync2.native(root), physical).replace(/\\/g, "/");
        if (withinWorkspace(scoped)) return scoped;
      } catch {
      }
    }
  }
  return paths.normalize(normalized).replace(/\\/g, "/");
}
function makeTestId(suite, name, file) {
  const norm = (s) => s.trim().replace(/\s+/g, " ");
  const legacy = `${norm(suite)}\0${norm(name)}`;
  return createHash2("sha256").update(file === void 0 ? legacy : JSON.stringify(["file", file, norm(suite), norm(name)])).digest("hex").slice(0, 16);
}

// src/parsers/internal.ts
import { XMLValidator } from "fast-xml-parser";
var XML_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  htmlEntities: true
};
function hasClosedXmlRoot(content, rootName, root) {
  const end = content.trimEnd();
  const lastTag = end.slice(end.lastIndexOf("<") + 1, -1).trimEnd();
  if (lastTag === `/${rootName}` && !(isObj(root) && Object.hasOwn(root, rootName))) return true;
  return XMLValidator.validate(content) === true;
}
function isObj(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function toArray(v) {
  if (v === void 0 || v === null) return [];
  return Array.isArray(v) ? v : [v];
}
function trimTo(value, max) {
  if (typeof value !== "string") return void 0;
  const t = value.trim();
  if (t === "") return void 0;
  return t.length > max ? t.slice(0, max) : t;
}
function stripAnsi(text2) {
  return text2.replace(/\u001b\[[0-9;]*m/g, "");
}
function stripBom(content) {
  return content.charCodeAt(0) === 65279 ? content.slice(1) : content;
}
function msOf(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}
function retryAttempts(failed, final, failStatus = "fail") {
  if (!Number.isInteger(failed) || failed <= 0) return void 0;
  return [...Array(failed).fill(failStatus), final];
}
var jsonCache;
function parseJson(content) {
  if (jsonCache !== void 0 && jsonCache.content === content) return jsonCache.parsed;
  let parsed;
  try {
    parsed = { doc: JSON.parse(stripBom(content)) };
  } catch (err) {
    parsed = { error: errorMessage(err) };
  }
  jsonCache = { content, parsed };
  return parsed;
}
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
var MAX_FLAKY_NAMES = 10;
function flakyRetryMessage(failedAttempts, how, firstFailure, max) {
  const header = `flaky: failed ${failedAttempts} of ${failedAttempts + 1} attempts before passing on ${how}`;
  const first = trimTo(firstFailure, max);
  return trimTo(first !== void 0 ? `${header} \u2014 first failure: ${first}` : header, max);
}
function flakyRetryWarning(format, sourcePath, how, names) {
  const shown = names.slice(0, MAX_FLAKY_NAMES).join(", ");
  const more = names.length > MAX_FLAKY_NAMES ? ` \u2026and ${names.length - MAX_FLAKY_NAMES} more` : "";
  return `${format}: ${sourcePath}: ${names.length} test(s) FLAKY \u2014 failed, then passed on ${how} (recorded as pass with the failure in the message): ${shown}${more}`;
}

// src/parsers/gotest.ts
var MAX_MALFORMED_DETAILS = 5;
var SNIFF_MAX_LINES = 50;
var WARNING_EXCERPT_LINES = 5;
var MESSAGE_MAX_CHARS = 2e3;
var MAX_FLAKY_NAMES2 = 10;
function excerptOf(lines) {
  const kept = lines.map((l) => stripAnsi(l).trim()).filter((l) => l !== "");
  const head = kept.slice(0, WARNING_EXCERPT_LINES).join(" | ");
  return kept.length > WARNING_EXCERPT_LINES ? `${head} | \u2026` : head;
}
function isBenchmark(test) {
  return /^Benchmark/.test(test);
}
function hasBenchResult(outputs) {
  return /^Benchmark\S*\s+\d+\s+[\d.]+ \S+\/op\b/m.test(outputs.join(""));
}
function isFailFamily(status) {
  return status === "fail" || status === "error";
}
function newRun() {
  return { durationMs: null, outputs: [] };
}
function elapsedToMs(ev) {
  const raw = ev.elapsed !== void 0 ? ev.elapsed : ev.Elapsed;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw * 1e3);
}
var FRAMING_LINE = /^\s*(?:=== (?:RUN|PAUSE|CONT|NAME)\b|--- (?:PASS|FAIL|SKIP|BENCH): )/;
function messageFromOutputs(outputs) {
  if (outputs.length === 0) return void 0;
  const text2 = stripAnsi(outputs.join("")).split(/\r?\n/).filter((line) => line.trim() !== "" && !FRAMING_LINE.test(line)).join("\n");
  if (text2 === "") return void 0;
  return text2.length > MESSAGE_MAX_CHARS ? text2.slice(-MESSAGE_MAX_CHARS) : text2;
}
var goTestParser = {
  name: "go",
  sniff(content) {
    let seen = 0;
    for (const raw of stripBom(content).split(/\r?\n/)) {
      const line = raw.trim();
      if (line === "") continue;
      if (++seen > SNIFF_MAX_LINES) return false;
      if (!line.startsWith("{")) continue;
      try {
        const ev = JSON.parse(line);
        if (isObj(ev) && "Action" in ev && ("Package" in ev || "ImportPath" in ev)) return true;
      } catch {
      }
    }
    return false;
  },
  parse(content, sourcePath) {
    const results = [];
    const warnings = [];
    const tests = /* @__PURE__ */ new Map();
    const failedPackages = /* @__PURE__ */ new Map();
    const builds = /* @__PURE__ */ new Map();
    const strayText = [];
    const passedPackages = /* @__PURE__ */ new Set();
    let malformed = 0;
    const lines = stripBom(content).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === void 0 || line.trim() === "") continue;
      if (!line.trimStart().startsWith("{")) {
        strayText.push(line.trim());
        continue;
      }
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (err) {
        malformed++;
        if (malformed <= MAX_MALFORMED_DETAILS) {
          warnings.push(`go: ${sourcePath}: line ${i + 1}: invalid JSON (${errorMessage(err)})`);
        }
        continue;
      }
      if (!isObj(ev)) continue;
      if (ev.Action === "build-output" || ev.Action === "build-fail") {
        const importPath = typeof ev.ImportPath === "string" ? ev.ImportPath : "(unknown)";
        const build = builds.get(importPath) ?? { failed: false, outputs: [] };
        if (ev.Action === "build-fail") build.failed = true;
        else if (typeof ev.Output === "string") build.outputs.push(ev.Output);
        builds.set(importPath, build);
        continue;
      }
      const pkg = typeof ev.Package === "string" ? ev.Package : "";
      const test = typeof ev.Test === "string" && ev.Test.trim() !== "" ? ev.Test : null;
      if (pkg === "") continue;
      const action = ev.Action;
      const out = ev.Output !== void 0 ? ev.Output : ev.output;
      if (test === null) {
        if (action === "pass") passedPackages.add(pkg);
        if (action === "fail") {
          const entry = failedPackages.get(pkg) ?? { failed: false, outputs: [] };
          entry.failed = true;
          if (typeof ev.FailedBuild === "string") entry.failedBuild = ev.FailedBuild;
          failedPackages.set(pkg, entry);
        } else if (action === "output" && typeof out === "string") {
          const entry = failedPackages.get(pkg) ?? { failed: false, outputs: [] };
          entry.outputs.push(out);
          failedPackages.set(pkg, entry);
        }
        continue;
      }
      const key = `${pkg}\0${test}`;
      let acc = tests.get(key);
      if (acc === void 0) {
        if (action !== "run" && action !== "pass" && action !== "fail" && action !== "skip") {
          continue;
        }
        acc = { pkg, test, runs: [newRun()] };
        tests.set(key, acc);
      } else if ((action === "run" || action === "pass" || action === "fail" || action === "skip") && acc.runs[acc.runs.length - 1].status !== void 0) {
        acc.runs.push(newRun());
      }
      const run = acc.runs[acc.runs.length - 1];
      if (action === "pass" || action === "fail" || action === "skip") {
        run.status = action;
        run.durationMs = elapsedToMs(ev);
      } else if (action === "output") {
        if (typeof out === "string") run.outputs.push(out);
      }
    }
    if (malformed > MAX_MALFORMED_DETAILS) {
      warnings.push(`\u2026and ${malformed - MAX_MALFORMED_DETAILS} more malformed lines`);
    }
    const rows = [];
    for (const acc of tests.values()) {
      const last = acc.runs[acc.runs.length - 1];
      if (last.status === void 0 && isBenchmark(acc.test)) {
        const prefix = `${acc.test}/`;
        const ran = hasBenchResult(last.outputs) || passedPackages.has(acc.pkg) || [...tests.values()].some(
          (o) => o.pkg === acc.pkg && o.test.startsWith(prefix) && hasBenchResult(o.runs[o.runs.length - 1].outputs)
        );
        if (ran) last.status = "pass";
      }
      if (last.status === void 0) {
        const result2 = {
          testId: makeTestId(acc.pkg, acc.test),
          suite: acc.pkg,
          name: acc.test,
          status: "error",
          durationMs: null,
          message: "test started but never reported a result (test binary crashed mid-run?)"
        };
        const output = messageFromOutputs(last.outputs);
        if (output !== void 0) result2.message = `${result2.message}
${output}`;
        if (acc.runs.length > 1) {
          result2.independentRepeats = true;
          result2.attempts = [...acc.runs.slice(0, -1).map((r) => r.status), "error"];
        }
        rows.push({ acc, result: result2, dangling: true, flaky: false });
        continue;
      }
      const failed = acc.runs.filter((r) => r.status === "fail");
      const reported = failed[0] ?? last;
      const result = {
        testId: makeTestId(acc.pkg, acc.test),
        suite: acc.pkg,
        name: acc.test,
        status: reported.status,
        durationMs: (failed.at(-1) ?? last).durationMs
      };
      let message = reported.status === "pass" ? void 0 : messageFromOutputs(reported.outputs);
      const isFlaky = failed.length > 0 && acc.runs.some((r) => r.status === "pass");
      if (isFlaky) {
        const note = `flaky: failed ${failed.length} of ${acc.runs.length} runs in this report`;
        message = message !== void 0 ? `${note}
${message}` : note;
      }
      if (message !== void 0) result.message = message;
      if (acc.runs.length > 1) {
        result.independentRepeats = true;
        result.attempts = acc.runs.map((run) => run.status);
      }
      rows.push({ acc, result, dangling: false, flaky: isFlaky });
    }
    const hasChildren = /* @__PURE__ */ new Set();
    const hasFailingChild = /* @__PURE__ */ new Set();
    for (const { acc, result } of rows) {
      const parts = acc.test.split("/");
      for (let depth = 1; depth < parts.length; depth++) {
        const ancestor = `${acc.pkg}\0${parts.slice(0, depth).join("/")}`;
        hasChildren.add(ancestor);
        if (isFailFamily(result.status)) hasFailingChild.add(ancestor);
      }
    }
    let dangling = 0;
    const flaky = [];
    for (const row of rows) {
      const key = `${row.acc.pkg}\0${row.acc.test}`;
      if (hasChildren.has(key) && (hasFailingChild.has(key) || !isFailFamily(row.result.status))) {
        continue;
      }
      if (row.dangling) dangling++;
      if (row.flaky) flaky.push(`${row.acc.pkg} ${row.acc.test}`);
      results.push(row.result);
    }
    if (flaky.length > 0) {
      const shown = flaky.slice(0, MAX_FLAKY_NAMES2).join(", ");
      const more = flaky.length > MAX_FLAKY_NAMES2 ? ` \u2026and ${flaky.length - MAX_FLAKY_NAMES2} more` : "";
      warnings.push(
        `go: ${sourcePath}: ${flaky.length} test(s) failed in some but not all repeated runs (-count) \u2014 reported as fail: ${shown}${more}`
      );
    }
    if (dangling > 0) {
      warnings.push(
        `go: ${sourcePath}: ${dangling} test(s) started but never reported a result \u2014 synthesized as error (package crash?)`
      );
    }
    for (const [importPath, build] of builds) {
      if (!build.failed) continue;
      const excerpt = excerptOf(build.outputs.join("").split(/\r?\n/));
      warnings.push(
        `go: ${sourcePath}: build failed for ${importPath}${excerpt ? `: ${excerpt}` : ""}`
      );
    }
    const pkgsWithFailures = new Set(
      results.filter((r) => isFailFamily(r.status)).map((r) => r.suite)
    );
    const pkgsWithTests = new Set(results.map((r) => r.suite));
    for (const [pkg, entry] of failedPackages) {
      if (!entry.failed || pkgsWithFailures.has(pkg)) continue;
      const build = entry.failedBuild !== void 0 ? builds.get(entry.failedBuild) : void 0;
      const output = messageFromOutputs([...build?.outputs ?? [], ...entry.outputs]);
      const reason = build !== void 0 ? "package failed to build" : pkgsWithTests.has(pkg) ? "package failed outside an individual test (TestMain or teardown?)" : "package failed before any test completed (build or init crash?)";
      results.push({
        testId: makeTestId(pkg, "(package)"),
        suite: pkg,
        name: "(package)",
        status: "error",
        durationMs: null,
        message: output !== void 0 ? `${reason}
${output}` : reason
      });
      if (build === void 0 || !build.failed) {
        warnings.push(
          `go: ${sourcePath}: package ${pkg} failed with ${pkgsWithTests.has(pkg) ? "no failing tests" : "no test results"} \u2014 synthesized as error`
        );
      }
    }
    if (strayText.length > 0) {
      warnings.push(
        `go: ${sourcePath}: ${strayText.length} non-JSON line(s) ignored (stderr merged into the stream? build errors?): ${excerptOf(strayText)}`
      );
    }
    return { results, warnings };
  }
};

// src/parsers/jest.ts
var SUITE_PLACEHOLDER = "(suite)";
function statusOf(status, failureMessages) {
  switch (status) {
    case "passed":
      return "pass";
    case "failed":
      return "fail";
    case "error":
      return "error";
    case "focused":
      return failureMessages.length > 0 ? "fail" : "pass";
    case "pending":
    case "skipped":
    // vitest's json reporter emits "skipped" (jest: "pending")
    case "todo":
    case "disabled":
      return "skip";
    default:
      return null;
  }
}
var jestParser = {
  name: "jest",
  reconcileFilelessRows: true,
  sniff(content) {
    const parsed = parseJson(content);
    if (!("doc" in parsed)) return false;
    const doc = parsed.doc;
    if (!isObj(doc) || !Array.isArray(doc.testResults)) return false;
    if (doc.testResults.length === 0) return true;
    return doc.testResults.some((file) => isObj(file) && Array.isArray(file.assertionResults));
  },
  parse(content, sourcePath, cwd) {
    const results = [];
    const warnings = [];
    const parsed = parseJson(content);
    if (!("doc" in parsed)) {
      return { results, warnings: [`jest: ${sourcePath}: invalid JSON: ${parsed.error}`] };
    }
    const doc = parsed.doc;
    if (!isObj(doc) || !Array.isArray(doc.testResults)) {
      return { results, warnings: [`jest: ${sourcePath}: missing testResults[] array`] };
    }
    const flaky = [];
    const flakyHow = /* @__PURE__ */ new Set();
    for (const file of doc.testResults) {
      if (!isObj(file)) {
        warnings.push(`jest: ${sourcePath}: skipping non-object entry in testResults[]`);
        continue;
      }
      const filePath = typeof file.name === "string" && file.name.trim() !== "" ? file.name.replace(/\\/g, "/") : "(unknown file)";
      const fileScope = filePath === "(unknown file)" ? void 0 : testFileScope(filePath, cwd);
      const assertions = toArray(file.assertionResults);
      let anyAssertionFailed = false;
      for (const assertion of assertions) {
        if (!isObj(assertion)) {
          warnings.push(`jest: ${sourcePath}: skipping non-object entry in assertionResults[]`);
          continue;
        }
        const failureMessages = toArray(assertion.failureMessages);
        const status = statusOf(assertion.status, failureMessages);
        if (status === null) {
          warnings.push(
            `jest: ${sourcePath}: unknown assertion status ${JSON.stringify(assertion.status)}`
          );
          continue;
        }
        const ancestors = Array.isArray(assertion.ancestorTitles) ? assertion.ancestorTitles.filter(
          (title) => typeof title === "string" && title.trim() !== ""
        ) : [];
        const suite = ancestors.length > 0 ? ancestors.join(" > ") : filePath;
        const scope = ancestors.length > 0 ? fileScope : void 0;
        const name = typeof assertion.title === "string" && assertion.title.trim() !== "" ? assertion.title : typeof assertion.fullName === "string" && assertion.fullName.trim() !== "" ? assertion.fullName : status === "error" ? SUITE_PLACEHOLDER : "(unnamed)";
        const durationMs2 = msOf(assertion.duration);
        let message = trimTo(failureMessages[0], 2e3);
        if (status === "fail" || status === "error") anyAssertionFailed = true;
        const invocations = typeof assertion.invocations === "number" && Number.isInteger(assertion.invocations) && assertion.invocations > 1 ? assertion.invocations : void 0;
        let attempts;
        if (status === "pass" && (invocations !== void 0 || failureMessages.length > 0)) {
          const reasons = [
            ...toArray(assertion.retryReasons),
            ...toArray(assertion.retryMessages),
            ...failureMessages
          ];
          const how = invocations !== void 0 ? "jest retry" : "vitest retry";
          const failedAttempts = invocations !== void 0 ? invocations - 1 : failureMessages.length;
          message = flakyRetryMessage(
            failedAttempts,
            how,
            reasons.find((r) => typeof r === "string"),
            2e3
          );
          attempts = retryAttempts(failedAttempts, "pass");
          flaky.push(`${suite} > ${name}`);
          flakyHow.add(how);
        } else if (status === "fail" && invocations !== void 0) {
          attempts = retryAttempts(invocations - 1, "fail");
          const note = `(failed all ${invocations} attempts)`;
          message = trimTo(message !== void 0 ? `${message}
${note}` : note, 2e3);
        }
        const result = {
          testId: makeTestId(suite, name, scope),
          suite,
          name,
          status,
          durationMs: durationMs2
        };
        if (scope !== void 0) result.file = scope;
        if (message !== void 0) result.message = message;
        if (attempts !== void 0) result.attempts = attempts;
        results.push(result);
      }
      const execError = isObj(file.testExecError) ? file.testExecError : void 0;
      if ((file.status === "failed" || execError !== void 0) && !anyAssertionFailed) {
        const message = trimTo(file.message, 2e3) ?? trimTo(file.failureMessage, 2e3) ?? trimTo(execError?.message, 2e3) ?? // vitest leaves the message empty when e.g. beforeAll threw
        "test file failed outside any test (beforeAll/afterAll hook, import or collection error) \u2014 no test carried the failure";
        const result = {
          testId: makeTestId(filePath, SUITE_PLACEHOLDER),
          suite: filePath,
          name: SUITE_PLACEHOLDER,
          status: "fail",
          durationMs: null
        };
        result.message = message;
        results.push(result);
      }
    }
    if (flaky.length > 0) {
      warnings.push(flakyRetryWarning("jest", sourcePath, [...flakyHow].join("/"), flaky));
    }
    return { results, warnings };
  }
};

// src/parsers/junit.ts
import { XMLParser } from "fast-xml-parser";

// src/util/strict-int.ts
function parseStrictInt(value, min, max) {
  if (!/^-?\d+$/.test(value)) return null;
  const n = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

// src/parsers/junit.ts
var xml = new XMLParser(XML_OPTIONS);
var MESSAGE_MAX_CHARS2 = 2e3;
var STACK_MAX_CHARS = 1e3;
function attr(node, name) {
  const v = node[name];
  return typeof v === "string" && v.trim() !== "" ? v : void 0;
}
function textOf(node) {
  if (typeof node === "string") return node;
  if (isObj(node)) {
    const t = node["#text"];
    if (typeof t === "string") return t;
    if (Array.isArray(t)) return t.filter((part) => typeof part === "string").join("");
  }
  return void 0;
}
function durationOf(timeAttr) {
  if (timeAttr === void 0) return null;
  const raw = timeAttr.trim();
  const normalized = raw.includes(".") ? raw.replace(/,/g, "") : raw.replace(/^(\d*),(\d+)$/, "$1.$2");
  const seconds = Number.parseFloat(normalized);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1e3) : null;
}
function detailMessage(detail) {
  let fromAttr = isObj(detail) ? attr(detail, "@_message") : void 0;
  if (fromAttr !== void 0 && /^\s*(?:failed|failure|error)\s*$/i.test(fromAttr)) {
    fromAttr = void 0;
  }
  return trimTo(fromAttr, MESSAGE_MAX_CHARS2) ?? trimTo(detailStack(detail), MESSAGE_MAX_CHARS2) ?? // `<error type="java.lang.NPE"/>`: the type is all there is
  (isObj(detail) ? trimTo(attr(detail, "@_type"), MESSAGE_MAX_CHARS2) : void 0);
}
function detailStack(detail) {
  const text2 = textOf(detail);
  if (text2 !== void 0 && text2.trim() !== "") return text2;
  if (isObj(detail)) {
    const nested = children(detail, "stackTrace")[0];
    return textOf(nested);
  }
  return void 0;
}
function mapTestCase(tc, suiteName, ctx, project, suiteFile) {
  if (!isObj(tc)) return;
  const name = attr(tc, "@_name");
  if (name === void 0) {
    ctx.warnings.push(`junit: ${ctx.sourcePath}: skipping <testcase> without a name attribute`);
    return;
  }
  const suite = attr(tc, "@_classname") ?? suiteName;
  const sourceFile = attr(tc, "@_file") ?? suiteFile;
  const file = sourceFile && sourceFile.replace(/\\/g, "/") !== suite.replace(/\\/g, "/") ? testFileScope(sourceFile, ctx.cwd) : void 0;
  const failures = children(tc, "failure");
  const errors = children(tc, "error");
  const skipped = children(tc, "skipped").length > 0;
  let status = "pass";
  let details = [];
  if (skipped) {
    status = errors.length > 0 ? "error" : "skip";
    details = errors;
  } else if (failures.length > 0) {
    status = "fail";
    details = failures;
  } else if (errors.length > 0) {
    status = "error";
    details = errors;
  }
  const detail = details[0];
  const result = {
    testId: makeTestId(suite, name, file),
    suite,
    name,
    status,
    durationMs: durationOf(attr(tc, "@_time"))
  };
  if (file !== void 0) result.file = file;
  if (project !== void 0) result.playwrightProject = project;
  if (detail !== void 0) {
    let message = detailMessage(detail);
    if (details.length > 1) {
      const kind = status === "fail" ? "failure" : "error";
      const more = `(+${details.length - 1} more ${kind}${details.length > 2 ? "s" : ""})`;
      message = trimTo(message !== void 0 ? `${message}
${more}` : more, MESSAGE_MAX_CHARS2);
    }
    const stack = trimTo(textOf(detail), STACK_MAX_CHARS);
    if (message !== void 0) result.message = message;
    if (stack !== void 0) result.stack = stack;
  }
  const reruns = [...children(tc, "rerunFailure"), ...children(tc, "rerunError")];
  const flakes = [...children(tc, "flakyFailure"), ...children(tc, "flakyError")];
  if ((status === "fail" || status === "error") && reruns.length > 0) {
    const note = `(Surefire: failed all ${reruns.length + 1} attempts)`;
    result.message = trimTo(
      result.message !== void 0 ? `${result.message}
${note}` : note,
      MESSAGE_MAX_CHARS2
    );
    result.attempts = retryAttempts(reruns.length, status, status);
  } else if (status === "pass" && flakes.length > 0) {
    const first = flakes[0];
    result.message = flakyRetryMessage(
      flakes.length,
      "Surefire rerun",
      detailMessage(first),
      MESSAGE_MAX_CHARS2
    );
    const stack = trimTo(detailStack(first), STACK_MAX_CHARS);
    if (stack !== void 0) result.stack = stack;
    const failedKinds = [
      ...children(tc, "flakyFailure").map(() => "fail"),
      ...children(tc, "flakyError").map(() => "error")
    ];
    result.attempts = [...failedKinds, "pass"];
    ctx.flaky.push(`${suite}.${name}`);
  }
  ctx.results.push(result);
}
function collapsePytestReruns(ctx, excess) {
  const groups = /* @__PURE__ */ new Map();
  for (const r of ctx.results) {
    const key = JSON.stringify([r.suite, r.name, r.file]);
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const rerunGroups = [...groups.values()].filter(
    (group) => group.length > 1 && group.slice(0, -1).every((r) => r.status === "pass" && r.message === void 0 && r.stack === void 0)
  );
  const candidates = rerunGroups.reduce((total, group) => total + group.length - 1, 0);
  if (candidates !== excess) return;
  const placeholders = /* @__PURE__ */ new Set();
  for (const group of rerunGroups) {
    const final = group[group.length - 1];
    const retries = group.length - 1;
    const how = "pytest-rerunfailures rerun";
    if (final.status === "pass") {
      final.message = flakyRetryMessage(retries, how, void 0, MESSAGE_MAX_CHARS2);
      final.attempts = retryAttempts(retries, "pass");
      ctx.pytestFlaky.push(`${final.suite}.${final.name}`);
    } else if (final.status === "fail" || final.status === "error") {
      const note = `(failed all ${group.length} attempts)`;
      final.message = trimTo(
        final.message !== void 0 ? `${final.message}
${note}` : note,
        MESSAGE_MAX_CHARS2
      );
      final.attempts = retryAttempts(retries, final.status, final.status);
    }
    for (const earlier of group.slice(0, -1)) placeholders.add(earlier);
  }
  ctx.results = ctx.results.filter((result) => !placeholders.has(result));
}
function children(el, localName) {
  const out = [];
  for (const [key, value] of Object.entries(el)) {
    if (key === localName || key.endsWith(`:${localName}`)) {
      if (Array.isArray(value)) out.push(...value);
      else out.push(value);
    }
  }
  return out;
}
function playwrightSuites(root) {
  if (!isObj(root) || !Object.hasOwn(root, "@_id") || !Object.hasOwn(root, "@_name")) {
    return void 0;
  }
  const suites = children(root, "testsuite");
  if (suites.length === 0 || children(root, "testcase").length > 0) return void 0;
  const projects = /* @__PURE__ */ new Map();
  let reportTimestamp;
  for (const suite of suites) {
    if (!isObj(suite)) return void 0;
    const name = attr(suite, "@_name");
    const timestamp = attr(suite, "@_timestamp");
    const project = suite["@_hostname"];
    if (!name || !/\.[cm]?[jt]sx?$/i.test(name) || !timestamp || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(timestamp) || reportTimestamp !== void 0 && timestamp !== reportTimestamp || typeof project !== "string" || children(suite, "testsuite").length > 0)
      return void 0;
    reportTimestamp = timestamp;
    for (const testcase of children(suite, "testcase")) {
      if (!isObj(testcase) || attr(testcase, "@_classname") !== name) return void 0;
    }
    projects.set(suite, project);
  }
  return projects;
}
function walk(el, inheritedSuite, ctx, inheritedFile) {
  if (!isObj(el)) return;
  const suiteName = attr(el, "@_name");
  const ownSuite = suiteName ?? inheritedSuite;
  const suiteFile = attr(el, "@_file") ?? inheritedFile;
  const testCases = children(el, "testcase");
  const declaredTests = suiteName === "pytest" ? parseStrictInt(attr(el, "@_tests") ?? "", 0, Number.MAX_SAFE_INTEGER) : null;
  const excess = declaredTests === null ? 0 : testCases.length - declaredTests;
  const local = excess > 0 ? { ...ctx, results: [] } : ctx;
  const project = ctx.projects?.get(el);
  for (const tc of testCases) mapTestCase(tc, ownSuite, local, project, suiteFile);
  if (local !== ctx) {
    collapsePytestReruns(local, excess);
    for (const result of local.results) ctx.results.push(result);
  }
  for (const ts of children(el, "testsuite")) walk(ts, ownSuite, ctx, suiteFile);
}
var junitParser = {
  name: "junit",
  reconcileFilelessRows: true,
  recordSourceFile: true,
  sniff(content) {
    const trimmed = stripBom(content).trimStart();
    return trimmed.startsWith("<") && /<(?:[\w.-]+:)?testsuit/.test(trimmed);
  },
  parse(content, sourcePath, cwd) {
    const ctx = {
      sourcePath,
      cwd,
      results: [],
      warnings: [],
      flaky: [],
      pytestFlaky: []
    };
    const body = stripBom(content);
    if (body.trim() === "") {
      ctx.warnings.push(`junit: ${sourcePath}: file is empty`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    const endsInTag = body.trimEnd().endsWith(">");
    if (!endsInTag) {
      ctx.warnings.push(`junit: ${sourcePath}: content appears truncated (does not end with '>')`);
    }
    let doc;
    try {
      doc = xml.parse(body);
    } catch (err) {
      ctx.warnings.push(`junit: ${sourcePath}: failed to parse XML: ${errorMessage(err)}`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    if (!isObj(doc)) {
      ctx.warnings.push(`junit: ${sourcePath}: XML did not parse to a document object`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    const rootKey = Object.keys(doc).find((k) => /(?:^|:)testsuites?$/.test(k));
    let root = rootKey !== void 0 ? doc[rootKey] : void 0;
    if (endsInTag && rootKey !== void 0 && !hasClosedXmlRoot(body, rootKey, root)) {
      ctx.warnings.push(
        `junit: ${sourcePath}: content appears truncated or malformed (check </${rootKey}>)`
      );
    }
    if (Array.isArray(root)) {
      ctx.warnings.push(
        `junit: ${sourcePath}: multiple <testsuites> roots found \u2014 using the first`
      );
      root = root[0];
    }
    if (root === void 0) {
      ctx.warnings.push(`junit: ${sourcePath}: no <testsuites> or <testsuite> root element found`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    if (rootKey?.endsWith("testsuites")) ctx.projects = playwrightSuites(root);
    walk(root, "unknown", ctx);
    if (ctx.flaky.length > 0) {
      ctx.warnings.push(flakyRetryWarning("junit", sourcePath, "Surefire rerun", ctx.flaky));
    }
    if (ctx.pytestFlaky.length > 0) {
      ctx.warnings.push(
        flakyRetryWarning("junit", sourcePath, "pytest-rerunfailures rerun", ctx.pytestFlaky)
      );
    }
    return {
      results: ctx.results,
      warnings: ctx.warnings
    };
  }
};

// src/parsers/mocha.ts
function keyOf(entry) {
  const fullTitle = typeof entry.fullTitle === "string" ? entry.fullTitle.trim() : "";
  if (fullTitle === "") return "";
  const file = typeof entry.file === "string" ? entry.file.trim() : "";
  return `${file}\0${fullTitle}`;
}
function bucket(arr) {
  const map = /* @__PURE__ */ new Map();
  for (const entry of arr) {
    if (!isObj(entry)) continue;
    const key = keyOf(entry);
    if (key === "") continue;
    const queue = map.get(key);
    if (queue) queue.push(entry);
    else map.set(key, [entry]);
  }
  return map;
}
function consume(b, key) {
  if (key === "") return false;
  const queue = b.get(key);
  if (queue === void 0 || queue.length === 0) return false;
  queue.shift();
  return true;
}
function isMochawesome(doc) {
  if (!Array.isArray(doc.results) || doc.results.length === 0) return false;
  const first = doc.results[0];
  return isObj(first) && Array.isArray(first.tests) && Array.isArray(first.suites);
}
var AWESOME_STATE = {
  passed: "pass",
  failed: "fail",
  pending: "skip"
};
function mochawesomeEntries(roots) {
  const files = /* @__PURE__ */ new Set();
  const collectFiles = (suite) => {
    if (!isObj(suite)) return;
    if (typeof suite.fullFile === "string" && suite.fullFile !== "") files.add(suite.fullFile);
    for (const child2 of Array.isArray(suite.suites) ? suite.suites : []) collectFiles(child2);
  };
  for (const root of roots) collectFiles(root);
  const onlyFile = files.size === 1 ? [...files][0] : void 0;
  const out = [];
  const walk3 = (suite, inheritedFile) => {
    if (!isObj(suite)) return;
    const file = typeof suite.fullFile === "string" && suite.fullFile !== "" ? suite.fullFile : inheritedFile ?? onlyFile;
    const toEntry = (t) => {
      const err = isObj(t.err) ? { message: t.err.message, stack: t.err.estack } : t.err;
      return { ...t, file, err };
    };
    const hooks = [
      ...Array.isArray(suite.beforeHooks) ? suite.beforeHooks : [],
      ...Array.isArray(suite.afterHooks) ? suite.afterHooks : []
    ];
    for (const t of Array.isArray(suite.tests) ? suite.tests : []) {
      if (!isObj(t)) continue;
      const state = typeof t.state === "string" ? AWESOME_STATE[t.state] : void 0;
      out.push([toEntry(t), state ?? "skip"]);
    }
    for (const h of hooks) {
      if (isObj(h) && h.state === "failed") out.push([toEntry(h), "fail"]);
    }
    for (const child2 of Array.isArray(suite.suites) ? suite.suites : []) walk3(child2, file);
  };
  for (const root of roots) walk3(root);
  return out;
}
function hasErr(err) {
  return typeof err === "string" && err !== "" || isObj(err) && Object.keys(err).length > 0;
}
var HOOK_TITLE = /^"(?:before|after) (?:all|each)" hook\b/;
function hookName(title) {
  return title.replace(/ (?:for|in) ".*"$/, "");
}
function deriveSuite(entry, title, fullTitle) {
  if (fullTitle !== "" && fullTitle !== title && fullTitle.endsWith(title)) {
    const chain = fullTitle.slice(0, fullTitle.length - title.length).trim();
    if (chain !== "") return chain;
  }
  if (typeof entry.file === "string" && entry.file.trim() !== "") {
    return entry.file.trim().replace(/\\/g, "/");
  }
  return fullTitle !== "" ? fullTitle : "unknown";
}
var mochaParser = {
  name: "mocha",
  reconcileFilelessRows: true,
  sniff(content) {
    const parsed = parseJson(content);
    if (!("doc" in parsed)) return false;
    const doc = parsed.doc;
    if (!isObj(doc)) return false;
    const hasTestList = Array.isArray(doc.results) || Array.isArray(doc.tests);
    if (hasTestList && doc.stats !== void 0) return true;
    return Array.isArray(doc.passes) && Array.isArray(doc.failures);
  },
  parse(content, sourcePath, cwd) {
    const results = [];
    const warnings = [];
    const parsed = parseJson(content);
    if (!("doc" in parsed)) {
      return { results, warnings: [`mocha: ${sourcePath}: invalid JSON: ${parsed.error}`] };
    }
    const doc = parsed.doc;
    if (!isObj(doc)) {
      return { results, warnings: [`mocha: ${sourcePath}: not a JSON object`] };
    }
    const passes = Array.isArray(doc.passes) ? doc.passes : [];
    const failures = Array.isArray(doc.failures) ? doc.failures : [];
    const pending = Array.isArray(doc.pending) ? doc.pending : [];
    const testList = Array.isArray(doc.results) ? doc.results : Array.isArray(doc.tests) ? doc.tests : null;
    if (testList === null && !Array.isArray(doc.passes) && !Array.isArray(doc.failures)) {
      return { results, warnings: [`mocha: ${sourcePath}: missing "tests"/"results" array`] };
    }
    const entries = [];
    const statuses = [];
    const add = (entry, status) => {
      if (!isObj(entry)) {
        warnings.push(`mocha: ${sourcePath}: skipping non-object test entry`);
        return;
      }
      entries.push(entry);
      statuses.push(status);
    };
    if (isMochawesome(doc)) {
      for (const [entry, status] of mochawesomeEntries(doc.results))
        add(entry, status);
    } else if (testList === null) {
      for (const entry of passes) add(entry, "pass");
      for (const entry of failures) add(entry, "fail");
      for (const entry of pending) add(entry, "skip");
    } else {
      const failBucket = bucket(failures);
      const pendingBucket = bucket(pending);
      const passBucket = bucket(passes);
      const shared = /* @__PURE__ */ new Map();
      for (const entry of testList) {
        if (isObj(entry)) shared.set(keyOf(entry), (shared.get(keyOf(entry)) ?? 0) + 1);
      }
      for (const entry of testList) {
        if (!isObj(entry)) {
          add(entry, null);
          continue;
        }
        const key = keyOf(entry);
        const errLess = (shared.get(key) ?? 0) > 1 && !hasErr(entry.err);
        const order = errLess ? [
          [passBucket, "pass"],
          [pendingBucket, "skip"],
          [failBucket, "fail"]
        ] : [
          [failBucket, "fail"],
          [pendingBucket, "skip"],
          [passBucket, "pass"]
        ];
        const hit = order.find(([b]) => consume(b, key));
        if (hit !== void 0) add(entry, hit[1]);
        else if (entry.state === "failed") add(entry, "fail");
        else if (entry.state === "pending") add(entry, "skip");
        else add(entry, null);
      }
      for (const queue of failBucket.values()) for (const leftover of queue) add(leftover, "fail");
    }
    const hooks = [];
    const flaky = [];
    for (let n = 0; n < entries.length; n++) {
      const entry = entries[n];
      const fullTitle = typeof entry.fullTitle === "string" ? entry.fullTitle.trim() : "";
      const title = typeof entry.title === "string" && entry.title.trim() !== "" ? entry.title.trim() : fullTitle !== "" ? fullTitle : "(unnamed)";
      const finalStatus = statuses[n] ?? "pass";
      const suite = deriveSuite(entry, title, fullTitle);
      const file = typeof entry.file === "string" ? entry.file.trim().replace(/\\/g, "/") : "";
      const scope = file && file !== suite ? testFileScope(file, cwd) : void 0;
      const isHook = HOOK_TITLE.test(title);
      const name = isHook ? hookName(title) : title;
      if (isHook && finalStatus === "fail") hooks.push(`${suite} ${name}`);
      const durationMs2 = msOf(entry.duration);
      const result = {
        testId: makeTestId(suite, name, scope),
        suite,
        name,
        status: finalStatus,
        durationMs: durationMs2
      };
      if (scope !== void 0) result.file = scope;
      const err = entry.err;
      if (typeof err === "string") {
        const message = trimTo(err, 2e3);
        if (message !== void 0) result.message = message;
      } else if (isObj(err) && Object.keys(err).length > 0) {
        const message = trimTo(err.message, 2e3);
        const stack = trimTo(err.stack, 1e3);
        if (message !== void 0) result.message = message;
        if (stack !== void 0) result.stack = stack;
      }
      const retries = typeof entry.currentRetry === "number" && Number.isInteger(entry.currentRetry) && entry.currentRetry > 0 ? entry.currentRetry : 0;
      if (retries > 0 && finalStatus === "pass") {
        result.message = flakyRetryMessage(retries, "mocha retry", result.message, 2e3);
        result.attempts = retryAttempts(retries, "pass");
        flaky.push(`${suite} ${name}`);
      } else if (retries > 0 && finalStatus === "fail" && !isHook) {
        const note = `(failed all ${retries + 1} attempts)`;
        result.message = trimTo(
          result.message !== void 0 ? `${result.message}
${note}` : note,
          2e3
        );
        result.attempts = retryAttempts(retries, "fail");
      }
      results.push(result);
    }
    if (flaky.length > 0)
      warnings.push(flakyRetryWarning("mocha", sourcePath, "mocha retry", flaky));
    if (hooks.length > 0) {
      warnings.push(
        `mocha: ${sourcePath}: ${hooks.length} hook failure(s) \u2014 the tests they guard did not run; recorded as failures: ${hooks.join(", ")}`
      );
    }
    return { results, warnings };
  }
};

// src/parsers/playwright.ts
var MESSAGE_MAX_CHARS3 = 2e3;
var STACK_MAX_CHARS2 = 1e3;
var TITLE_SEPARATOR = " \u203A ";
function attemptStatus(status, expected) {
  switch (status) {
    case "skipped":
      return "skip";
    case "passed":
    case "failed":
    case "timedOut":
      return status === (typeof expected === "string" ? expected : "passed") ? "pass" : "fail";
    default:
      return null;
  }
}
function errorOf(result) {
  if (isObj(result.error)) return result.error;
  if (Array.isArray(result.errors)) return result.errors.find(isObj);
  return void 0;
}
function textOf2(value, max) {
  return typeof value === "string" ? trimTo(stripAnsi(value), max) : void 0;
}
function isFailFamily2(status) {
  return status === "fail" || status === "error";
}
var OUTCOME_STATUS = {
  expected: "pass",
  unexpected: "fail",
  flaky: "pass",
  skipped: "skip"
};
function reporterOutcome(value) {
  if (typeof value === "string" && Object.hasOwn(OUTCOME_STATUS, value)) {
    return value;
  }
  return void 0;
}
function severity(row) {
  if (isFailFamily2(row.status)) return 0;
  if (row.status === "pass" && row.attempts.some((a) => isFailFamily2(a.status))) return 1;
  if (row.status === "pass") return 2;
  return 3;
}
function projectRow(project, tests) {
  const attempts = [];
  let failedFinal = false;
  let lastFinal = "skip";
  let preservesOrder = false;
  let reportedFlaky = false;
  let skipReason2;
  for (const test of tests) {
    const own = [];
    for (const result of Array.isArray(test.results) ? test.results : []) {
      if (!isObj(result)) continue;
      const status2 = attemptStatus(result.status, test.expectedStatus);
      if (status2 === null) continue;
      const attempt = { status: status2, durationMs: msOf(result.duration) };
      const error = errorOf(result);
      if (error !== void 0) attempt.error = error;
      own.push(attempt);
    }
    const lastAttempt = own[own.length - 1]?.status ?? "skip";
    const outcome = reporterOutcome(test.status);
    const final = outcome === void 0 ? lastAttempt : OUTCOME_STATUS[outcome];
    if (outcome !== void 0 && final !== lastAttempt) {
      preservesOrder = true;
      reportedFlaky ||= outcome === "flaky";
    }
    if (isFailFamily2(final)) failedFinal = true;
    if (final !== "skip") lastFinal = final;
    if (final === "skip" && skipReason2 === void 0 && Array.isArray(test.annotations)) {
      const note = test.annotations.find((a) => isObj(a) && a.type === "skip");
      if (isObj(note)) skipReason2 = textOf2(note.description, MESSAGE_MAX_CHARS3);
    }
    attempts.push(...own);
  }
  const status = failedFinal ? "fail" : lastFinal;
  if (!preservesOrder && attempts.length > 0 && attempts[attempts.length - 1].status !== status) {
    const matching = attempts.filter((a) => a.status === status);
    const rest = attempts.filter((a) => a.status !== status);
    attempts.splice(0, attempts.length, ...rest, ...matching);
  }
  const row = { project, status, attempts };
  if (preservesOrder) {
    row.reportedOutcome = status === "pass" ? reportedFlaky ? "flaky" : "expected" : status === "skip" ? "skipped" : "unexpected";
  }
  if (skipReason2 !== void 0) row.skipReason = skipReason2;
  return row;
}
function mapSpec(spec, file, titles, ctx) {
  const title = typeof spec.title === "string" ? spec.title : "";
  const name = [...titles, title].join(TITLE_SEPARATOR);
  if (name.trim() === "") {
    ctx.warnings.push(`playwright: ${ctx.sourcePath}: skipping a spec without a title in ${file}`);
    return;
  }
  const byProject = /* @__PURE__ */ new Map();
  for (const test of Array.isArray(spec.tests) ? spec.tests : []) {
    if (!isObj(test)) continue;
    const project = typeof test.projectName === "string" ? test.projectName : "";
    const list = byProject.get(project);
    if (list) list.push(test);
    else byProject.set(project, [test]);
  }
  if (byProject.size === 0) return;
  const rows = [...byProject].map(([project, tests]) => projectRow(project, tests));
  const row = rows.reduce((best, r) => severity(r) < severity(best) ? r : best);
  const result = {
    testId: makeTestId(file, name),
    suite: file,
    name,
    status: row.status,
    durationMs: row.attempts.filter((attempt) => attempt.status === row.status).at(-1)?.durationMs ?? null
  };
  if (row.reportedOutcome !== void 0) result.reportedOutcome = row.reportedOutcome;
  const failures = row.attempts.filter((a) => isFailFamily2(a.status));
  const firstError = failures.find((a) => a.error !== void 0)?.error;
  let message;
  if (row.status === "pass" && failures.length > 0) {
    message = row.reportedOutcome === "flaky" ? [
      "flaky: Playwright reported mixed outcomes during retries",
      textOf2(firstError?.message, MESSAGE_MAX_CHARS3)
    ].filter(Boolean).join(": ") : flakyRetryMessage(
      failures.length,
      "Playwright retry",
      textOf2(firstError?.message, MESSAGE_MAX_CHARS3),
      MESSAGE_MAX_CHARS3
    );
    if (row.reportedOutcome === "flaky") ctx.aggregateFlakes++;
    else ctx.flaky.push(`${file} > ${name}`);
  } else if (isFailFamily2(row.status)) {
    const error = [...failures].reverse().find((a) => a.error !== void 0)?.error;
    message = textOf2(error?.message, MESSAGE_MAX_CHARS3) ?? textOf2(error?.value, MESSAGE_MAX_CHARS3);
    if (row.attempts.length > 1 && failures.length === row.attempts.length) {
      const note = `(failed all ${row.attempts.length} attempts)`;
      message = trimTo(message !== void 0 ? `${message}
${note}` : note, MESSAGE_MAX_CHARS3);
    }
    const stack = textOf2(error?.stack, STACK_MAX_CHARS2);
    if (stack !== void 0) result.stack = stack;
  } else if (row.status === "skip") {
    message = row.skipReason;
  }
  if (message !== void 0 && rows.length > 1 && row.status !== "skip" && row.project !== "") {
    message = trimTo(`[${row.project}] ${message}`, MESSAGE_MAX_CHARS3);
  }
  if (message !== void 0) result.message = message;
  if (row.attempts.length > 1 || row.reportedOutcome && row.attempts.length === 1) {
    result.attempts = row.attempts.map((a) => a.status);
  }
  ctx.results.push(result);
}
function walk2(suite, file, titles, ctx) {
  for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
    if (isObj(spec)) mapSpec(spec, file, titles, ctx);
  }
  for (const child2 of Array.isArray(suite.suites) ? suite.suites : []) {
    if (!isObj(child2)) continue;
    const title = typeof child2.title === "string" ? child2.title : "";
    walk2(child2, file, [...titles, title], ctx);
  }
}
var playwrightParser = {
  name: "playwright",
  sniff(content) {
    const parsed = parseJson(content);
    if (!("doc" in parsed)) return false;
    const doc = parsed.doc;
    return isObj(doc) && Array.isArray(doc.suites) && isObj(doc.config);
  },
  parse(content, sourcePath) {
    const ctx = { sourcePath, results: [], warnings: [], flaky: [], aggregateFlakes: 0 };
    const parsed = parseJson(content);
    if (!("doc" in parsed)) {
      return {
        results: [],
        warnings: [`playwright: ${sourcePath}: invalid JSON: ${parsed.error}`]
      };
    }
    const doc = parsed.doc;
    if (!isObj(doc) || !Array.isArray(doc.suites)) {
      return { results: [], warnings: [`playwright: ${sourcePath}: missing suites[] array`] };
    }
    for (const fileSuite of doc.suites) {
      if (!isObj(fileSuite)) continue;
      const file = typeof fileSuite.title === "string" && fileSuite.title.trim() !== "" ? fileSuite.title : typeof fileSuite.file === "string" && fileSuite.file.trim() !== "" ? fileSuite.file : "(unknown file)";
      walk2(fileSuite, file, [], ctx);
    }
    const globalErrors = (Array.isArray(doc.errors) ? doc.errors : []).filter(isObj);
    if (globalErrors.length > 0) {
      const first = globalErrors[0];
      const firstMessage = textOf2(first.message, MESSAGE_MAX_CHARS3) ?? textOf2(first.value, MESSAGE_MAX_CHARS3) ?? "error outside any test";
      const more = globalErrors.length > 1 ? `
(+${globalErrors.length - 1} more)` : "";
      const result = {
        testId: makeTestId("playwright", "(global)"),
        suite: "playwright",
        name: "(global)",
        status: "error",
        durationMs: null,
        message: trimTo(`${firstMessage}${more}`, MESSAGE_MAX_CHARS3) ?? firstMessage
      };
      const stack = textOf2(first.stack, STACK_MAX_CHARS2);
      if (stack !== void 0) result.stack = stack;
      ctx.results.push(result);
      ctx.warnings.push(
        `playwright: ${sourcePath}: ${globalErrors.length} error(s) outside any test (config, global setup or a spec file that failed to load) \u2014 recorded as playwright :: (global): ${firstMessage.split("\n")[0]}`
      );
    }
    if (ctx.flaky.length > 0) {
      ctx.warnings.push(flakyRetryWarning("playwright", sourcePath, "Playwright retry", ctx.flaky));
    }
    if (ctx.aggregateFlakes > 0) {
      ctx.warnings.push(
        `playwright: ${sourcePath}: ${ctx.aggregateFlakes} test(s) FLAKY according to Playwright's aggregate verdict`
      );
    }
    return { results: ctx.results, warnings: ctx.warnings };
  }
};

// src/parsers/pytest-json.ts
var MESSAGE_MAX_CHARS4 = 2e3;
var STACK_MAX_CHARS3 = 1e3;
var STAGES = ["setup", "call", "teardown"];
var OUTCOMES = {
  passed: "pass",
  xpassed: "pass",
  failed: "fail",
  error: "error",
  skipped: "skip",
  xfailed: "skip",
  rerun: "pass"
};
function junitAddress(nodeid) {
  const bracket = nodeid.indexOf("[");
  const path19 = bracket === -1 ? nodeid : nodeid.slice(0, bracket);
  const params = bracket === -1 ? "" : nodeid.slice(bracket);
  const names = path19.split("::");
  names[0] = names[0].replace(/\//g, ".").replace(/\.py$/, "");
  names[names.length - 1] += params;
  return { classname: names.slice(0, -1).join("."), name: names[names.length - 1] };
}
function text(value, max) {
  return typeof value === "string" ? trimTo(stripAnsi(value), max) : void 0;
}
function firstLine(value) {
  if (typeof value !== "string") return void 0;
  const line = value.split(/\r?\n/).find((l) => l.trim() !== "");
  return text(line, MESSAGE_MAX_CHARS4);
}
function skipReason(longrepr) {
  if (typeof longrepr !== "string") return void 0;
  const m = /,\s*['"](?:Skipped: )?(.*)['"]\)\s*$/s.exec(longrepr);
  return text(m ? m[1] : longrepr, MESSAGE_MAX_CHARS4);
}
var pytestJsonParser = {
  name: "pytest-json",
  sniff(content) {
    const parsed = parseJson(content);
    if (!("doc" in parsed)) return false;
    const doc = parsed.doc;
    return isObj(doc) && isObj(doc.summary) && typeof doc.exitcode === "number" && (Array.isArray(doc.tests) || Array.isArray(doc.collectors));
  },
  parse(content, sourcePath) {
    const results = [];
    const warnings = [];
    const parsed = parseJson(content);
    if (!("doc" in parsed)) {
      return { results, warnings: [`pytest-json: ${sourcePath}: invalid JSON: ${parsed.error}`] };
    }
    const doc = parsed.doc;
    if (!isObj(doc)) {
      return { results, warnings: [`pytest-json: ${sourcePath}: not a JSON object`] };
    }
    const flaky = [];
    for (const test of Array.isArray(doc.tests) ? doc.tests : []) {
      if (!isObj(test)) continue;
      const nodeid = typeof test.nodeid === "string" ? test.nodeid.trim() : "";
      if (nodeid === "") {
        warnings.push(`pytest-json: ${sourcePath}: skipping a test without a nodeid`);
        continue;
      }
      const outcome = typeof test.outcome === "string" ? test.outcome : "";
      const status = OUTCOMES[outcome];
      if (status === void 0) {
        warnings.push(
          `pytest-json: ${sourcePath}: unknown outcome ${JSON.stringify(test.outcome)} for ${nodeid}`
        );
        continue;
      }
      const { classname, name } = junitAddress(nodeid);
      const suite = classname !== "" ? classname : "pytest";
      let seconds = 0;
      let timed = false;
      for (const stage of STAGES) {
        const s = test[stage];
        if (isObj(s) && typeof s.duration === "number" && Number.isFinite(s.duration)) {
          seconds += s.duration;
          timed = true;
        }
      }
      const result = {
        testId: makeTestId(suite, name),
        suite,
        name,
        status,
        durationMs: timed && seconds >= 0 ? Math.round(seconds * 1e3) : null
      };
      if (status === "fail" || status === "error") {
        const failed = STAGES.map((st) => test[st]).find(
          (s) => isObj(s) && s.outcome === "failed"
        );
        const crash = isObj(failed?.crash) ? failed.crash : void 0;
        const message = text(crash?.message, MESSAGE_MAX_CHARS4) ?? firstLine(failed?.longrepr);
        const stack = text(failed?.longrepr, STACK_MAX_CHARS3);
        if (message !== void 0) result.message = message;
        if (stack !== void 0) result.stack = stack;
      } else if (status === "skip") {
        const skipped = STAGES.map((st) => test[st]).find(
          (s) => isObj(s) && s.outcome === "skipped"
        );
        const reason = skipReason(skipped?.longrepr);
        if (reason !== void 0) result.message = reason;
      } else if (outcome === "rerun") {
        result.message = "flaky: failed, then passed on pytest-rerunfailures rerun";
        result.attempts = ["fail", "pass"];
        flaky.push(nodeid);
      }
      results.push(result);
    }
    for (const collector of Array.isArray(doc.collectors) ? doc.collectors : []) {
      if (!isObj(collector) || collector.outcome !== "failed") continue;
      const nodeid = typeof collector.nodeid === "string" ? collector.nodeid.trim() : "";
      const address = nodeid !== "" ? junitAddress(nodeid) : { classname: "", name: "(session)" };
      const suite = address.classname !== "" ? address.classname : "pytest";
      const result = {
        testId: makeTestId(suite, address.name),
        suite,
        name: address.name,
        status: "error",
        durationMs: null,
        message: firstLine(collector.longrepr) ?? "collection failure"
      };
      const stack = text(collector.longrepr, STACK_MAX_CHARS3);
      if (stack !== void 0) result.stack = stack;
      results.push(result);
      warnings.push(
        `pytest-json: ${sourcePath}: ${nodeid || "session"} failed to collect \u2014 recorded as an error`
      );
    }
    if (flaky.length > 0) {
      warnings.push(
        flakyRetryWarning("pytest-json", sourcePath, "pytest-rerunfailures rerun", flaky)
      );
    }
    return { results, warnings };
  }
};

// src/parsers/tap.ts
var ROOT_SUITE = "node:test";
var SNIFF_MAX_LINES2 = 50;
var TAP_LINE = /^(?:(?:not )?ok(?:\s|$)|1\.\.\d+(?:\s+#.*)?\s*$|#|Bail out!|pragma [+-]|TAP version \d+|\s)/;
var MESSAGE_MAX_CHARS5 = 2e3;
var tapParser = {
  name: "tap",
  sniff(content) {
    const lines = stripBom(content).split(/\r?\n/);
    const first = lines.map((l) => l.trim()).find((l) => l !== "");
    if (first === void 0) return false;
    if (/^TAP version \d+\s*$/i.test(first)) return true;
    if (!/^1\.\.\d+(?:\s+#.*)?$/.test(first) && !/^(?:not )?ok \d+(?:\s|$)/.test(first)) {
      return false;
    }
    let seen = 0;
    for (const line of lines) {
      if (line.trim() === "") continue;
      if (++seen > SNIFF_MAX_LINES2) break;
      if (!TAP_LINE.test(line)) return false;
    }
    return true;
  },
  parse(content, sourcePath) {
    const results = [];
    const warnings = [];
    const body = stripBom(content);
    if (body.trim() === "") {
      warnings.push(`tap: ${sourcePath}: file is empty`);
      return { results, warnings };
    }
    const lines = body.split(/\r?\n/);
    const pending = [];
    const headers = [];
    const counters = /* @__PURE__ */ new Map();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const indent = indentOf(line);
      const sub = line.match(/^\s*# Subtest: (.+?)\s*$/);
      if (sub) {
        while (headers.length > 0 && headers[headers.length - 1].indent >= indent) headers.pop();
        headers.push({ indent, name: unescapeName(sub[1]) });
        continue;
      }
      const assertion = line.match(
        /^\s*(not ok|ok)(?=\s|$)(?:\s+(\d+)(?=\s|$))?\s*(?:-(?=\s|$)\s*)?(.*)$/
      );
      if (!assertion) continue;
      const [, verdict, numberText, rest] = assertion;
      const [, rawName, directive, directiveText] = rest.match(
        /^(.*?)(?:(?:^|\s+)#\s*([A-Za-z]+)\b(.*))?$/
      );
      let num = numberText !== void 0 ? Number.parseInt(numberText, 10) : void 0;
      num ??= (counters.get(indent) ?? 0) + 1;
      counters.set(indent, num);
      for (const level of [...counters.keys()]) if (level > indent) counters.delete(level);
      const name = unescapeName(rawName.trim()) || `(test ${num})`;
      let yaml = { isSuite: false };
      const opener = lines[i + 1];
      if (opener !== void 0 && opener.trim() === "---") {
        const yamlIndent = indentOf(opener);
        let j = i + 2;
        while (j < lines.length && !(lines[j].trim() === "..." && indentOf(lines[j]) <= yamlIndent))
          j++;
        yaml = parseYamlBlock(lines.slice(i + 2, j), sourcePath, warnings);
        i = j;
      }
      while (headers.length > 0 && headers[headers.length - 1].indent >= indent) headers.pop();
      let status = verdict === "not ok" ? "fail" : "pass";
      let message = yaml.error;
      const directiveKind = directive?.toUpperCase();
      if (directiveKind === "SKIP" || directiveKind === "TODO") {
        status = "skip";
        const reason = directiveText?.replace(/^\s*-\s*/, "").trim();
        if (reason) message = reason;
      }
      const own = {
        chain: [],
        name,
        status,
        durationMs: yaml.durationMs ?? null,
        message: message !== void 0 && message !== "" ? trimTo(message, MESSAGE_MAX_CHARS5) : void 0,
        stack: status === "fail" && yaml.stack !== void 0 ? trimTo(yaml.stack, 1e3) : void 0
      };
      const children2 = [];
      while (pending.length > 0 && pending[pending.length - 1].indent > indent) {
        children2.unshift(pending.pop());
      }
      if (children2.length === 0 && !yaml.isSuite) {
        pending.push({ indent, entries: [own], failed: status === "fail" });
        continue;
      }
      const entries = children2.flatMap((c) => c.entries);
      for (const e of entries) e.chain.unshift(name);
      const childFailed = children2.some((c) => c.failed);
      const ownFailure = status === "fail" && !childFailed;
      if (ownFailure) entries.push(own);
      pending.push({ indent, entries, failed: childFailed || ownFailure });
    }
    for (let h = headers.length - 1; h >= 0; h--) {
      const header = headers[h];
      for (const subtree of pending) {
        if (subtree.indent > header.indent)
          for (const e of subtree.entries) e.chain.unshift(header.name);
      }
    }
    if (headers.length > 0) {
      warnings.push(
        `tap: ${sourcePath}: ${headers.length} subtest(s) never reported a result (truncated stream?)`
      );
    }
    for (const e of pending.flatMap((p) => p.entries)) {
      const suite = e.chain.length > 0 ? e.chain.join(" > ") : ROOT_SUITE;
      const result = {
        testId: makeTestId(suite, e.name),
        suite,
        name: e.name,
        status: e.status,
        durationMs: e.durationMs
      };
      if (e.message !== void 0) result.message = e.message;
      if (e.stack !== void 0) result.stack = e.stack;
      results.push(result);
    }
    return { results, warnings };
  }
};
function unescapeName(raw) {
  return raw.replace(/\\([\\#])/g, "$1");
}
function parseYamlBlock(block, sourcePath, warnings) {
  const out = { isSuite: false };
  try {
    const keyIndent = Math.min(
      ...block.filter((l) => l.trim() !== "").map((l) => indentOf(l)),
      Number.POSITIVE_INFINITY
    );
    for (let k = 0; k < block.length; k++) {
      const line = block[k];
      if (indentOf(line) !== keyIndent) continue;
      const keyMatch = line.match(/^\s*([A-Za-z_][\w-]*):(?:\s+(.*?))?\s*$/);
      if (!keyMatch) continue;
      const [, key, rawValue = ""] = keyMatch;
      let m = k + 1;
      while (m < block.length && (block[m].trim() === "" || indentOf(block[m]) > keyIndent)) m++;
      const continuation = block.slice(k + 1, m);
      k = m - 1;
      let value;
      const scalar = rawValue.match(/^([|>])([-+]?)\d*$/);
      if (scalar) value = readBlockScalar(continuation, scalar[1] === ">");
      else if (rawValue !== "") value = unquote(rawValue);
      if (value === void 0) continue;
      if (key === "error" && out.error === void 0) out.error = value;
      else if (key === "stack" && out.stack === void 0) out.stack = value;
      else if (key === "type" && value === "suite") out.isSuite = true;
      else if (key === "duration_ms") {
        const ms = Number.parseFloat(value);
        if (Number.isFinite(ms) && ms >= 0) out.durationMs = Math.round(ms);
      }
    }
  } catch (err) {
    warnings.push(`tap: ${sourcePath}: diagnostic block parse skipped (${errorMessage(err)})`);
  }
  return out;
}
function indentOf(line) {
  return line.length - line.trimStart().length;
}
function readBlockScalar(lines, folded) {
  const firstContent = lines.find((l) => l.trim() !== "");
  if (firstContent === void 0) return "";
  const base = indentOf(firstContent);
  const body = lines.map((l) => l.trim() === "" ? "" : l.slice(Math.min(base, indentOf(l))));
  while (body.length > 0 && body[body.length - 1] === "") body.pop();
  if (!folded) return body.join("\n");
  let text2 = "";
  for (let n = 0; n < body.length; n++) {
    const cur = body[n];
    if (n > 0) text2 += cur === "" || body[n - 1] === "" ? "\n" : " ";
    text2 += cur;
  }
  return text2.replace(/\n\n/g, "\n");
}
function unquote(s) {
  const m = s.match(/^(['"`])(.*)\1$/);
  if (m === null) return s;
  const [, quote, inner] = m;
  const text2 = quote === "'" ? inner.replace(/''/g, "'") : inner;
  return text2.replace(/\\(['"`\\])/g, "$1");
}

// src/parsers/trx.ts
import { XMLParser as XMLParser2 } from "fast-xml-parser";
var xml2 = new XMLParser2(XML_OPTIONS);
function attr2(node, name) {
  const v = node[name];
  return typeof v === "string" && v.trim() !== "" ? v : void 0;
}
function textOf3(node) {
  if (typeof node === "string") return node;
  if (isObj(node)) {
    const t = node["#text"];
    if (typeof t === "string") return t;
    if (Array.isArray(t)) return t.filter((p) => typeof p === "string").join("");
  }
  return void 0;
}
function durationMs(raw) {
  if (raw === void 0) return null;
  const m = raw.match(/^(?:(\d+)\.)?(?:(\d+)):([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/);
  if (!m) return null;
  const days = m[1] !== void 0 ? Number.parseInt(m[1], 10) : 0;
  const h = Number.parseInt(m[2], 10);
  const min = Number.parseInt(m[3], 10);
  const sec = Number.parseFloat(m[4]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec) || sec < 0) return null;
  return Math.round((((days * 24 + h) * 60 + min) * 60 + sec) * 1e3);
}
var OUTCOMES2 = {
  passed: "pass",
  passedbutrunaborted: "pass",
  completed: "pass",
  warning: "pass",
  failed: "fail",
  timeout: "fail",
  error: "error",
  aborted: "error",
  disconnected: "error",
  notrunnable: "error",
  inprogress: "error",
  notexecuted: "skip",
  inconclusive: "skip",
  pending: "skip"
};
function outcomeStatus(outcome) {
  return outcome !== void 0 ? OUTCOMES2[outcome.trim().toLowerCase()] ?? null : null;
}
function childList(el, localName) {
  const key = Object.keys(el).find((k) => k === localName || k.endsWith(`:${localName}`));
  return key !== void 0 ? toArray(el[key]) : [];
}
function child(el, localName) {
  const first = childList(el, localName)[0];
  return isObj(first) ? first : void 0;
}
function mapResult(r, suites, ctx) {
  if (!isObj(r)) return;
  const testName = attr2(r, "@_testName");
  if (testName === void 0) {
    ctx.warnings.push(`trx: ${ctx.sourcePath}: skipping <UnitTestResult> without testName`);
    return;
  }
  const outcome = attr2(r, "@_outcome");
  const status = outcomeStatus(outcome);
  if (status === null) {
    ctx.warnings.push(`trx: ${ctx.sourcePath}: unknown outcome "${outcome}" \u2014 skipped ${testName}`);
    return;
  }
  const inner = child(r, "InnerResults");
  const rows = inner !== void 0 ? childList(inner, "UnitTestResult") : [];
  let rowFailed = false;
  if (rows.length > 0) {
    const before = ctx.results.length;
    for (const row of rows) mapResult(row, suites, ctx);
    rowFailed = ctx.results.slice(before).some((x) => x.status === "fail" || x.status === "error");
    if (rowFailed || status !== "fail" && status !== "error") return;
  }
  const errorInfo = (() => {
    const output = child(r, "Output");
    return output !== void 0 ? child(output, "ErrorInfo") : void 0;
  })();
  let message;
  let stack;
  if (errorInfo !== void 0) {
    message = textOf3(childList(errorInfo, "Message")[0]);
    stack = textOf3(childList(errorInfo, "StackTrace")[0]);
  }
  const testId = attr2(r, "@_testId");
  const known = testId !== void 0 ? suites.byId.get(testId.toLowerCase()) : suites.byName.get(testName);
  if (known === void 0 && testId !== void 0) ctx.unresolvedIds++;
  const suite = known ?? "unknown";
  const result = {
    testId: makeTestId(suite, testName),
    suite,
    name: testName,
    status,
    durationMs: durationMs(attr2(r, "@_duration"))
  };
  const trimmedMessage = trimTo(message, 2e3) ?? (status === "fail" || status === "error" ? `outcome: ${outcome}` : void 0);
  if (trimmedMessage !== void 0) result.message = trimmedMessage;
  const trimmedStack = trimTo(stack, 1e3);
  if (trimmedStack !== void 0) result.stack = trimmedStack;
  ctx.results.push(result);
}
var trxParser = {
  name: "trx",
  sniff(content) {
    const trimmed = stripBom(content).trimStart();
    return trimmed.startsWith("<") && /<(?:[\w.-]+:)?TestRun[\s>]/.test(trimmed);
  },
  parse(content, sourcePath) {
    const ctx = { sourcePath, results: [], warnings: [], unresolvedIds: 0 };
    const body = stripBom(content);
    if (body.trim() === "") {
      ctx.warnings.push(`trx: ${sourcePath}: file is empty`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    const endsInTag = body.trimEnd().endsWith(">");
    if (!endsInTag) {
      ctx.warnings.push(`trx: ${sourcePath}: content appears truncated (does not end with '>')`);
    }
    let doc;
    try {
      doc = xml2.parse(body);
    } catch (err) {
      ctx.warnings.push(`trx: ${sourcePath}: failed to parse XML: ${errorMessage(err)}`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    if (!isObj(doc)) {
      ctx.warnings.push(`trx: ${sourcePath}: XML did not parse to a document object`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    const rootKey = Object.keys(doc).find((k) => /(?:^|:)TestRun$/.test(k));
    if (rootKey === void 0) {
      ctx.warnings.push(`trx: ${sourcePath}: no <TestRun> root element found`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    let root = doc[rootKey];
    if (endsInTag && !hasClosedXmlRoot(body, rootKey, root)) {
      ctx.warnings.push(
        `trx: ${sourcePath}: content appears truncated or malformed (check </${rootKey}>)`
      );
    }
    if (Array.isArray(root)) {
      ctx.warnings.push(`trx: ${sourcePath}: multiple <TestRun> roots found \u2014 using the first`);
      root = root[0];
    }
    if (!isObj(root)) return { results: ctx.results, warnings: ctx.warnings };
    const suites = { byId: /* @__PURE__ */ new Map(), byName: /* @__PURE__ */ new Map() };
    const definitions = child(root, "TestDefinitions");
    for (const unit of definitions !== void 0 ? childList(definitions, "UnitTest") : []) {
      if (!isObj(unit)) continue;
      const method = child(unit, "TestMethod");
      const className = method !== void 0 ? attr2(method, "@_className") : void 0;
      if (className === void 0) continue;
      const id = attr2(unit, "@_id");
      if (id !== void 0) suites.byId.set(id.toLowerCase(), className);
      const unitName = attr2(unit, "@_name");
      if (unitName !== void 0 && !suites.byName.has(unitName)) {
        suites.byName.set(unitName, className);
      }
    }
    const resultsEl = child(root, "Results");
    if (resultsEl === void 0 && !Object.keys(root).some((k) => /(?:^|:)Results$/.test(k))) {
      ctx.warnings.push(`trx: ${sourcePath}: no <Results> element found`);
      return { results: ctx.results, warnings: ctx.warnings };
    }
    for (const r of resultsEl !== void 0 ? childList(resultsEl, "UnitTestResult") : []) {
      mapResult(r, suites, ctx);
    }
    if (ctx.unresolvedIds > 0) {
      ctx.warnings.push(
        `trx: ${sourcePath}: ${ctx.unresolvedIds} result(s) have a testId with no matching <TestDefinitions> entry \u2014 recorded with suite 'unknown' (their ids differ from complete reports)`
      );
    }
    return { results: ctx.results, warnings: ctx.warnings };
  }
};

// src/parsers/index.ts
function bomTolerant(parser) {
  return {
    ...parser,
    sniff: (content) => parser.sniff(stripBom(content)),
    parse: (content, sourcePath, cwd) => parser.parse(stripBom(content), sourcePath, cwd)
  };
}
var parsers = [
  junitParser,
  jestParser,
  mochaParser,
  goTestParser,
  tapParser,
  trxParser,
  playwrightParser,
  pytestJsonParser
].map(bomTolerant);
function detectParser(content) {
  for (const parser of parsers) {
    try {
      if (parser.sniff(content)) return parser;
    } catch {
    }
  }
  return null;
}
function reportScope(file, cwd, scopes) {
  const relative = path9.relative(cwd, file);
  const matching = new Set(
    Object.entries(scopes).filter(([glob]) => matchesReportGlob(relative, glob)).map(([, scope]) => scope)
  );
  if (matching.size > 1)
    throw new Error(`reportScopes overlap for ${file}; use one scope per report`);
  return [...matching][0];
}
function validateReportScopes(files, cwd, scopes) {
  if (!scopes) return;
  for (const file of files) reportScope(file, cwd, scopes);
}
function parseReport(parser, content, file, cwd, scopes = {}) {
  const scope = reportScope(file, cwd, scopes);
  const parsed = parser.parse(content, file, cwd);
  if (scope !== void 0) {
    for (const result of parsed.results) {
      result.reportScope = scope;
      result.testId = createHash3("sha256").update(JSON.stringify(["report-scope", scope, result.testId])).digest("hex").slice(0, 16);
    }
  }
  if (!parser.reconcileFilelessRows) return parsed;
  const missingFile = /* @__PURE__ */ new Map();
  for (const result of parsed.results) {
    if (result.file !== void 0 || result.playwrightProject !== void 0) continue;
    const duplicates = missingFile.get(result.testId);
    if (duplicates) duplicates.push(result);
    else missingFile.set(result.testId, [result]);
  }
  const redundant = /* @__PURE__ */ new Set();
  let ambiguous = 0;
  for (const rows of missingFile.values()) {
    const winner = rows.reduce(
      (best, row) => statusSeverity[row.status] > statusSeverity[best.status] ? row : best
    );
    if (!rows.some((row) => row.status !== winner.status)) continue;
    ambiguous++;
    for (const row of rows) if (row !== winner) redundant.add(row);
  }
  if (ambiguous > 0) {
    parsed.results = parsed.results.filter((row) => !redundant.has(row));
    parsed.warnings.push(
      `${file}: ${ambiguous} test identit${ambiguous === 1 ? "y has" : "ies have"} conflicting rows without file information. Kept the strongest result. Include test file paths or split the tests into separately scoped reports.`
    );
  }
  return parsed;
}
function unrecognizedReason(content) {
  const body = stripBom(content);
  if (body.trim() === "") return "empty report file";
  if (body.charCodeAt(0) === 31 && (body.charCodeAt(1) === 65533 || body.charCodeAt(1) === 139)) {
    return "gzip-compressed report \u2014 decompress it first (e.g. gunzip)";
  }
  if (body.slice(0, 512).includes("\0")) {
    return "binary or undecoded UTF-16 content (NUL characters) \u2014 save the report as UTF-8";
  }
  const trimmed = body.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = parseJson(trimmed);
    if ("error" in parsed) {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() !== "");
      const jsonLines = lines.length > 1 && lines.every((l) => l.trimStart().startsWith("{")) && "doc" in parseJson(lines[0]);
      if (!jsonLines) return `truncated/invalid JSON (${parsed.error})`;
      return "unrecognized report format (JSON lines, but not go test -json or node:test events)";
    }
    return "unrecognized report format (valid JSON, but no supported report shape)";
  }
  if (trimmed.startsWith("<")) {
    return "unrecognized report format (XML without <testsuite>/<testsuites> or <TestRun>)";
  }
  return "unrecognized report format";
}

// src/util/read-text.ts
import { closeSync as closeSync2, constants, fstatSync as fstatSync2, openSync as openSync2, readSync as readSync2 } from "fs";
import { gunzipSync } from "zlib";
var MAX_REPORT_BYTES = 128 * 1024 * 1024;
function reportTooLarge(limit, size, decompressed = false) {
  const limitText = limit % (1024 * 1024) === 0 ? `${limit / (1024 * 1024)} MiB` : `${limit} bytes`;
  const subject = decompressed ? "decompressed report" : "report";
  const actual = size === void 0 ? "" : ` (${size} bytes)`;
  return new Error(
    `${subject}${actual} exceeds the size limit of ${limitText} \u2014 split it into smaller reports`
  );
}
function decodeText(buf, maxBytes = MAX_REPORT_BYTES) {
  if (buf.length > maxBytes) throw reportTooLarge(maxBytes, buf.length);
  while (buf.length >= 2 && buf[0] === 31 && buf[1] === 139) {
    try {
      buf = gunzipSync(buf, { maxOutputLength: maxBytes });
    } catch (err) {
      if (err.code === "ERR_BUFFER_TOO_LARGE") {
        throw reportTooLarge(maxBytes, void 0, true);
      }
      break;
    }
  }
  if (buf.length >= 3 && buf[0] === 239 && buf[1] === 187 && buf[2] === 191) {
    return buf.subarray(3).toString("utf8");
  }
  if (buf.length >= 2 && buf[0] === 255 && buf[1] === 254) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 254 && buf[1] === 255) {
    return swap16(buf.subarray(2)).toString("utf16le");
  }
  const probe = Math.min(buf.length, 512) & ~1;
  if (probe >= 4) {
    let evenNul = 0;
    let oddNul = 0;
    for (let i = 0; i < probe; i += 2) {
      if (buf[i] === 0) evenNul++;
      if (buf[i + 1] === 0) oddNul++;
    }
    const pairs = probe / 2;
    if (oddNul > pairs * 0.4 && evenNul === 0) return buf.toString("utf16le");
    if (evenNul > pairs * 0.4 && oddNul === 0) return swap16(buf).toString("utf16le");
  }
  return buf.toString("utf8");
}
function swap16(buf) {
  const out = Buffer.from(buf.subarray(0, buf.length & ~1));
  out.swap16();
  return out;
}
function readTextFile(file, maxBytes = MAX_REPORT_BYTES) {
  const fd = openSync2(file, constants.O_RDONLY | constants.O_NONBLOCK);
  let buffer;
  let bytes = 0;
  try {
    const stat = fstatSync2(fd);
    if (!stat.isFile()) throw new Error("report path is not a regular file");
    if (stat.size > maxBytes) throw reportTooLarge(maxBytes, stat.size);
    buffer = Buffer.allocUnsafe(stat.size + 1);
    for (; ; ) {
      const count = readSync2(fd, buffer, bytes, buffer.length - bytes, null);
      if (count === 0) break;
      bytes += count;
      if (bytes > maxBytes) throw reportTooLarge(maxBytes);
      if (bytes === buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(64 * 1024, bytes * 2)));
        buffer.copy(grown);
        buffer = grown;
      }
    }
  } finally {
    closeSync2(fd);
  }
  return decodeText(buffer.subarray(0, bytes), maxBytes);
}

// src/application/ingest-reports.ts
function executionEnvironment(env = process.env) {
  const label = env.FLAKEFINDER_ENVIRONMENT?.trim();
  if (!label) return void 0;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(label) || redact(label) !== label) {
    throw new Error(
      "FLAKEFINDER_ENVIRONMENT must be a non-sensitive label of 1\u2013128 letters, digits, dots, underscores or hyphens, starting with a letter or digit"
    );
  }
  return label;
}
function reportDiagnosticMessage(diagnostic, live = false) {
  switch (diagnostic.kind) {
    case "read":
      return `cannot read ${live ? "report " : ""}${diagnostic.file}: ${diagnostic.message}`;
    case "unrecognized":
      return `${diagnostic.message} \u2014 skipped ${diagnostic.file}`;
    case "parser":
      return live ? `${diagnostic.parser}: ${diagnostic.message}` : diagnostic.message;
    case "parse-failed":
      return `${diagnostic.parser}: failed to parse ${diagnostic.file} \u2014 skipped (${diagnostic.message})`;
    case "empty":
      return `${diagnostic.parser}: no test results in ${diagnostic.file}`;
  }
}
function ingestReports(files, {
  cwd,
  reportScopes,
  env = process.env,
  parser: forcedParser,
  timestamp = (/* @__PURE__ */ new Date()).toISOString(),
  ...context
}) {
  const environment = executionEnvironment(env);
  validateReportScopes(files, cwd, reportScopes);
  const reports = [];
  const diagnostics = [];
  let observations = 0;
  for (const file of files) {
    let content;
    try {
      content = readTextFile(file);
    } catch (err) {
      diagnostics.push({ kind: "read", file, message: err.message });
      continue;
    }
    const parser = forcedParser ?? detectParser(content);
    if (!parser) {
      diagnostics.push({ kind: "unrecognized", file, message: unrecognizedReason(content) });
      continue;
    }
    let parsed;
    try {
      parsed = parseReport(parser, content, file, cwd, reportScopes);
    } catch (err) {
      diagnostics.push({
        kind: "parse-failed",
        file,
        parser: parser.name,
        message: err.message
      });
      continue;
    }
    for (const message of parsed.warnings) {
      diagnostics.push({ kind: "parser", file, parser: parser.name, message });
    }
    if (parsed.results.length === 0) {
      diagnostics.push({ kind: "empty", file, parser: parser.name });
    }
    observations += parsed.results.length;
    reports.push({
      file,
      record: {
        ...context,
        timestamp,
        parsedFrom: parser.name,
        ...environment === void 0 ? {} : { environment },
        ...parser.recordSourceFile ? { reportFile: testFileScope(file, cwd) } : {},
        results: parsed.results
      }
    });
  }
  return { reports, diagnostics, observations };
}

// src/engine/diff.ts
function computeNewFlakes(current, previous) {
  const prevFlaky = new Set((previous ?? []).filter((v) => isFlakyVerdict(v)).map((v) => v.testId));
  return current.filter((v) => isFlakyVerdict(v) && !prevFlaky.has(v.testId));
}

// src/report/markdown.ts
var PR_COMMENT_MARKER = "<!-- flakefinder:report -->";
function escapeMarkdownInline(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[[\]]/g, "\\$&").replace(/@(?=[A-Za-z0-9_-])/g, "@\u200D").replace(/\|/g, "\\|");
}
function cell(s, max = 80) {
  if (!s) return "";
  const oneLine = escapeControlChars(redact(s).replace(/\r?\n/g, " "));
  return escapeMarkdownInline(truncateCodePoints(oneLine, max));
}
function fenceFor(content) {
  let longest = 0;
  for (const m of content.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}
function isFailure(v) {
  return CLASS_META[v.classification]?.failure === true;
}
function table(rows) {
  const lines = [
    "| Test | Suite | Class | Score | Conf | \u0394 |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  for (const { v, delta } of rows) {
    lines.push(
      `| ${cell(v.name, 60)} | ${cell(v.suite, 40)} | ${CLASS_META[v.classification].markdown} | ${v.flakeScore} | ${v.confidence}% | ${delta} |`
    );
  }
  return lines.join("\n");
}
function flakeRows(verdicts) {
  return verdicts.filter(isFlakyVerdict).sort((a, b) => b.flakeScore - a.flakeScore).map((v) => ({ v, delta: "" }));
}
function renderMarkdown(verdicts, opts) {
  const flaky = flakeRows(verdicts);
  const failing = verdicts.filter(isFailure);
  const sections = ["## flakefinder report", ""];
  if (flaky.length > 0) {
    sections.push(`**Flaky tests: ${flaky.length}**`, "", table(flaky), "");
  } else {
    sections.push("\u2705 no flakes detected", "");
  }
  if (failing.length > 0) {
    sections.push(
      `**Deterministic failures: ${failing.length}**`,
      "",
      table(failing.map((v) => ({ v, delta: "" }))),
      ""
    );
  }
  if (opts.allRows) {
    const other = verdicts.filter((v) => OTHER_CLASSES.includes(v.classification));
    if (other.length > 0) {
      sections.push("**Other tracked tests**", "", table(other.map((v) => ({ v, delta: "" }))), "");
    }
  }
  if (!opts.flakesOnly) {
    const passing = verdicts.filter((v) => v.classification === "passing").length;
    sections.push(`_tracked: ${verdicts.length} tests \xB7 ${passing} passing_`, "");
  }
  return sections.join("\n");
}
var PR_COMMENT_MAX_ROWS = 50;
var PR_COMMENT_MAX_CHARS = 6e4;
function buildPrComment(verdicts, previous, opts = {}) {
  const maxRows = opts.maxRows ?? PR_COMMENT_MAX_ROWS;
  const maxChars = opts.maxChars ?? PR_COMMENT_MAX_CHARS;
  const prevFlaky = new Set((previous ?? []).filter(isFlakyVerdict).map((v) => v.testId));
  const prevScore = new Map((previous ?? []).map((v) => [v.testId, v.flakeScore]));
  const flaky = verdicts.filter(isFlakyVerdict).sort((a, b) => b.flakeScore - a.flakeScore);
  const newFlakes = flaky.filter((v) => !prevFlaky.has(v.testId));
  const failing = verdicts.filter(isFailure);
  const deltaOf = (v) => {
    if (!previous) return "\u2014";
    if (!prevFlaky.has(v.testId)) return "**new**";
    const d = v.flakeScore - (prevScore.get(v.testId) ?? 0);
    return d === 0 ? "=" : d > 0 ? `\u2191${d}` : `\u2193${-d}`;
  };
  const head = [PR_COMMENT_MARKER, "## \u{1F40D} flakefinder", ""];
  const noFlakes = failing.length === 0 ? "\u2705" : `**${failing.length} failing** \xB7`;
  const summary = flaky.length === 0 ? `${noFlakes} no flakes detected among ${verdicts.length} tracked tests` : `**${flaky.length} flaky** (${newFlakes.length} new \xB7 ${flaky.length - newFlakes.length} known) \xB7 ${failing.length} failing \xB7 ${verdicts.length} tracked`;
  head.push(summary);
  if (previous === null && flaky.length > 0) head.push("_first run \u2014 building history_");
  head.push("");
  const dashboard = opts.dashboardArtifact;
  const footer = [
    "---",
    dashboard ? `_\u{1F4CA} HTML dashboard uploaded as artifact \`${dashboard}\` \xB7 docs: \`docs/github-action.md\`_` : "_docs: `docs/github-action.md`_"
  ];
  const seeMore = dashboard ? " \u2014 see the dashboard artifact" : "";
  const size = (lines) => lines.reduce((n, l) => n + l.length + 1, 0);
  let budget = maxChars - size(head) - size(footer) - 400;
  const body = [];
  if (flaky.length > 0) {
    const tableLines = table([]).split("\n");
    budget -= size(tableLines);
    let shown = 0;
    for (const v of flaky) {
      if (shown >= maxRows) break;
      const row = table([{ v, delta: deltaOf(v) }]).split("\n")[2];
      if (row.length + 1 > budget) break;
      tableLines.push(row);
      budget -= row.length + 1;
      shown++;
    }
    body.push(...tableLines);
    if (flaky.length > shown) {
      body.push(
        "",
        `_\u2026and ${flaky.length - shown} more flaky test(s) not shown in this table${seeMore}._`
      );
    }
    body.push("");
  }
  let detailCount = 0;
  for (const v of newFlakes.slice(0, 5)) {
    const message = truncateCodePoints(
      redact(v.lastMessage ?? "(no failure message recorded)"),
      400
    );
    const fence = fenceFor(message);
    const block = [
      `<details><summary><code>${cell(v.name, 60)}</code> \u2014 score ${v.flakeScore}</summary>`,
      "",
      `${fence}text`,
      message,
      fence,
      "",
      "Quarantine it:",
      "",
      "```bash",
      `flakefinder quarantine add ${v.testId}`,
      "```",
      "",
      "</details>",
      ""
    ];
    if (size(block) > budget) break;
    body.push(...block);
    budget -= size(block);
    detailCount++;
  }
  if (newFlakes.length > detailCount) {
    body.push(
      `_\u2026and ${newFlakes.length - detailCount} more new flake(s)${seeMore || " without details here"}._`,
      ""
    );
  }
  return [...head, ...body, ...footer].join("\n");
}

// src/util/comment-request.ts
import { setTimeout as sleep } from "timers/promises";
var API_TIMEOUT_MS = 15e3;
var MAX_ATTEMPTS = 3;
var INITIAL_RETRY_DELAY_MS = 250;
var MAX_RETRY_DELAY_MS = 5e3;
var TRANSIENT_STATUSES = /* @__PURE__ */ new Set([408, 429, 500, 502, 503, 504]);
var TRANSIENT_FETCH_ERRORS = /* @__PURE__ */ new Set(["TypeError", "TimeoutError", "AbortError"]);
function isRateLimited(response) {
  return response.status === 429 || response.status === 403 && (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0");
}
function isTransientCommentResponse(response) {
  return TRANSIENT_STATUSES.has(response.status) || isRateLimited(response);
}
function retryAfterMs(header, now) {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1e3;
  if (!/^[a-z]{3},? /i.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now()) : null;
}
function commentRequest(fetchImpl, timeoutMs, hooks = {}) {
  const wait = hooks.sleep ?? sleep;
  const now = hooks.now ?? Date.now;
  return async (url, init = {}) => {
    const method = init.method ?? "GET";
    const attempts = method === "GET" || method === "PATCH" || method === "PUT" ? MAX_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt++) {
      const retryDelay = INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1);
      let response;
      try {
        response = await fetchImpl(url, {
          ...init,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        if (attempt === attempts || !(error instanceof Error) || !TRANSIENT_FETCH_ERRORS.has(error.name)) {
          throw error;
        }
        await wait(retryDelay);
        continue;
      }
      const result = { response, attempts: attempt };
      if (attempt === attempts || !isTransientCommentResponse(response)) return result;
      const retryAfter = retryAfterMs(response.headers.get("retry-after"), now);
      if (retryAfter === null && response.status === 403) return result;
      const delay = retryAfter ?? retryDelay;
      if (delay > MAX_RETRY_DELAY_MS) return result;
      void response.body?.cancel().catch(() => {
      });
      await wait(delay);
    }
  };
}

// src/integrations/gitlab.ts
function gitlabEnvFromProcess(env = process.env) {
  if (env.GITLAB_CI !== "true") return null;
  const apiV4 = env.CI_API_V4_URL;
  const projectId = env.CI_PROJECT_ID;
  const mrIid = env.CI_MERGE_REQUEST_IID;
  const token = env.GITLAB_TOKEN;
  if (!apiV4 || !projectId || !mrIid || !token) return null;
  return { apiV4, projectId, mrIid, token };
}
async function upsertMrNote(gl, body, fetchImpl = fetch, warn = (m) => console.warn(`flakefinder: ${m}`), timeoutMs = API_TIMEOUT_MS, retry) {
  const call = commentRequest(fetchImpl, timeoutMs, retry);
  const headers = {
    "PRIVATE-TOKEN": gl.token,
    "Content-Type": "application/json"
  };
  const mrUrl = `${gl.apiV4}/projects/${encodeURIComponent(gl.projectId)}/merge_requests/${encodeURIComponent(gl.mrIid)}`;
  const notesUrl = `${mrUrl}/notes`;
  try {
    const { response: userRes } = await call(`${gl.apiV4}/user`, { headers });
    if (!userRes.ok) {
      warn(`GitLab: resolving the token's user failed: HTTP ${userRes.status}`);
      return "unavailable";
    }
    const me = await userRes.json();
    if (typeof me.id !== "number") return "unavailable";
    const existing = await findOwnNote(call, headers, notesUrl, me.id, warn);
    if (existing === "unavailable") return "unavailable";
    if (existing) {
      const { response: res2 } = await call(`${mrUrl}/notes/${existing.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ body })
      });
      if (res2.ok) return "updated";
      warn(`GitLab: updating MR note ${existing.id} failed: HTTP ${res2.status}`);
      return "unavailable";
    }
    const { response: res } = await call(notesUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ body })
    });
    if (res.ok) return "created";
    warn(`GitLab: creating MR note failed: HTTP ${res.status}`);
    return "unavailable";
  } catch (err) {
    const e = err;
    warn(`GitLab: MR note request failed (${e.name}: ${e.message})`);
    return "unavailable";
  }
}
var NOTES_PER_PAGE = 100;
var MAX_NOTE_PAGES = 50;
async function findOwnNote(call, headers, notesUrl, myId, warn) {
  for (let page = 1; page <= MAX_NOTE_PAGES; ) {
    const url = `${notesUrl}?order_by=created_at&sort=asc&per_page=${NOTES_PER_PAGE}&page=${page}`;
    const { response: res } = await call(url, { headers });
    if (!res.ok) {
      warn(`GitLab: listing MR notes failed: HTTP ${res.status}`);
      return "unavailable";
    }
    const notes = await res.json();
    if (!Array.isArray(notes)) return "unavailable";
    const hit = notes.find(
      (n) => n?.author?.id === myId && (n.body ?? "").includes(PR_COMMENT_MARKER)
    );
    if (hit) return hit;
    const nextHeader = res.headers.get("x-next-page");
    let next;
    if (nextHeader === null) {
      next = notes.length >= NOTES_PER_PAGE ? page + 1 : null;
    } else {
      const n = Number.parseInt(nextHeader, 10);
      next = Number.isInteger(n) && n > page ? n : null;
    }
    if (next === null) return void 0;
    page = next;
  }
  warn(
    `GitLab: no flakefinder note in the first ${MAX_NOTE_PAGES * NOTES_PER_PAGE} MR notes \u2014 posting a new one`
  );
  return void 0;
}

// src/engine/scoring-version.ts
var SCORING_VERSION = 1;

// src/report/json.ts
var JSON_SCHEMA_VERSION = 1;
function redactScopes(scopes) {
  const entries = Object.entries(scopes).map(([glob, scope]) => ({
    glob,
    safeGlob: redact(glob),
    safeScope: redact(scope)
  }));
  const used = new Set(
    entries.filter(({ glob, safeGlob }) => glob === safeGlob).map(({ glob }) => glob)
  );
  return Object.fromEntries(
    entries.map(({ glob, safeGlob, safeScope }) => {
      if (glob === safeGlob) return [glob, safeScope];
      let key = safeGlob;
      let suffix = 2;
      while (used.has(key)) key = `${safeGlob}#${suffix++}`;
      used.add(key);
      return [key, safeScope];
    })
  );
}
function exportConfig(cfg) {
  return {
    reports: cfg.reports.map(redact),
    storeDir: redact(cfg.storeDir),
    maxRuns: cfg.maxRuns,
    minRuns: cfg.minRuns,
    liveRetries: cfg.liveRetries,
    flakeScoreThreshold: cfg.flakeScoreThreshold,
    slowThresholdMs: cfg.slowThresholdMs,
    slowMultiplier: cfg.slowMultiplier,
    quarantineFile: redact(cfg.quarantineFile),
    runner: cfg.runner,
    failOnFlakes: cfg.failOnFlakes,
    retryMode: cfg.retryMode,
    timeoutSeconds: cfg.timeoutSeconds,
    ...cfg.reportScopes === void 0 ? {} : { reportScopes: redactScopes(cfg.reportScopes) }
  };
}
function renderJson(verdicts, cfg, evaluatedAt) {
  const payload = {
    schemaVersion: JSON_SCHEMA_VERSION,
    scoringVersion: SCORING_VERSION,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    ...evaluatedAt === void 0 ? {} : { evaluatedAt: new Date(evaluatedAt).toISOString() },
    flakefinderVersion: FLAKEFINDER_VERSION,
    config: exportConfig(cfg),
    verdicts: verdicts.map((v) => {
      const name = redact(v.name);
      const suite = redact(v.suite);
      const file = v.file === void 0 ? void 0 : redact(v.file);
      const reportScope2 = v.reportScope === void 0 ? void 0 : redact(v.reportScope);
      const lastMessage = v.lastMessage ? redact(v.lastMessage) : v.lastMessage;
      const environments = v.environments?.map((entry) => ({
        ...entry,
        environment: entry.environment === null ? null : redact(entry.environment)
      }));
      if (name === v.name && suite === v.suite && file === v.file && reportScope2 === v.reportScope && lastMessage === v.lastMessage && environments === void 0)
        return v;
      return {
        ...v,
        name,
        suite,
        file,
        reportScope: reportScope2,
        lastMessage,
        ...environments === void 0 ? {} : { environments }
      };
    })
  };
  return JSON.stringify(payload, null, 2);
}

// src/report/terminal.ts
function makeColor(enabled) {
  return (code, s) => enabled ? `\x1B[${code}m${s}\x1B[0m` : s;
}
function fmtMs(ms) {
  if (ms == null) return "\u2014";
  if (ms >= 6e4) return `${(ms / 6e4).toFixed(1)}m`;
  if (ms >= 1e3) return `${(ms / 1e3).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}
function truncateMiddle(s, max) {
  if (s.length <= max) return s;
  const cps = Array.from(s);
  if (cps.length <= max) return s;
  const half = Math.floor((max - 1) / 2);
  return `${cps.slice(0, half).join("")}\u2026${cps.slice(cps.length - half).join("")}`;
}
function renderTerminal(allVerdicts, opts) {
  const color = makeColor(opts.color);
  const bold = (s) => color("1", s);
  const dim = (s) => color("2", s);
  const lines = [];
  const beforeFilter = allVerdicts.length;
  const verdicts = opts.threshold == null ? allVerdicts : allVerdicts.filter(
    (v) => v.classification !== "flaky-suspected" || v.flakeScore >= opts.threshold
  );
  const hiddenBelowThreshold = beforeFilter - verdicts.length;
  const byClass = /* @__PURE__ */ new Map();
  for (const v of verdicts) {
    const list = byClass.get(v.classification) ?? [];
    list.push(v);
    byClass.set(v.classification, list);
  }
  const safe = (s) => escapeControlChars(redact(s));
  for (const [, list] of byClass) {
    list.sort((a, b) => b.flakeScore - a.flakeScore || a.name.localeCompare(b.name));
  }
  const problemCount = PROBLEM_CLASSES.reduce((n, c) => n + (byClass.get(c)?.length ?? 0), 0);
  if (allVerdicts.length === 0) {
    lines.push(
      `${bold("flakefinder")} \u2014 no test history yet.`,
      "",
      "Collect history first:",
      `  ${color("36", "flakefinder run -- <test command>")}    run with retry-based flake detection`,
      `  ${color("36", "flakefinder ingest <report files>")}    ingest existing report files`
    );
    return lines.join("\n");
  }
  lines.push(
    // "tracked" is the whole history — it must not change with --threshold;
    // only the "need attention" rows are filtered (and the hidden ones counted)
    bold(`flakefinder \u2014 ${allVerdicts.length} tracked test(s), ${problemCount} need attention`),
    ""
  );
  if (hiddenBelowThreshold > 0) {
    lines.push(
      dim(
        `${hiddenBelowThreshold} flaky-suspected test(s) hidden below score ${opts.threshold} \u2014 show them with --all or a lower --threshold`
      ),
      ""
    );
  }
  for (const cls of PROBLEM_CLASSES) {
    const list = byClass.get(cls);
    if (!list || list.length === 0) continue;
    const meta = CLASS_META[cls].terminal;
    lines.push(color(meta.colorCode, bold(`${meta.label} \u2014 ${list.length}`)));
    for (const v of list) {
      const score = String(v.flakeScore).padStart(3);
      const conf = `${v.confidence}%`.padStart(4);
      const runs = String(v.runsObserved).padStart(3);
      const pass = `${Math.round(v.passRate * 100)}%`.padStart(4);
      const med = fmtMs(v.medianDurationMs).padStart(6);
      const tags = v.tags.length > 0 ? dim(` [${safe(v.tags.join(", "))}]`) : "";
      const environment = v.environmentSpecificFailure ? dim(" [environment-specific failure]") : "";
      lines.push(
        `  ${color(meta.colorCode, score)}  conf ${conf}  runs ${runs}  pass ${pass}  med ${med}  ${safe(v.suite)} ${dim("::")} ${bold(truncateMiddle(safe(v.name), 48))}${tags}${environment}`
      );
    }
    lines.push("");
  }
  if (opts.allRows) {
    for (const cls of OTHER_CLASSES) {
      const list = byClass.get(cls);
      if (!list || list.length === 0) continue;
      const meta = CLASS_META[cls].terminal;
      lines.push(dim(`${meta.label} \u2014 ${list.length}`));
      const shown = cls === "passing" ? list.slice(0, 20) : list;
      for (const v of shown) {
        const med = fmtMs(v.medianDurationMs).padStart(6);
        const tags = v.tags.length > 0 ? dim(` [${safe(v.tags.join(", "))}]`) : "";
        lines.push(
          `  ${dim(String(v.flakeScore).padStart(3))}  runs ${String(v.runsObserved).padStart(3)}  med ${med}  ${safe(v.suite)} ${dim("::")} ${truncateMiddle(safe(v.name), 48)}${tags}`
        );
      }
      if (cls === "passing" && list.length > 20) lines.push(dim(`  \u2026and ${list.length - 20} more`));
      lines.push("");
    }
  }
  if (!opts.flakesOnly) {
    const passing = byClass.get("passing")?.length ?? 0;
    const skipped = byClass.get("skipped")?.length ?? 0;
    const gone = byClass.get("gone")?.length ?? 0;
    lines.push(
      dim(`ok: ${passing} passing \xB7 ${skipped} skipped \xB7 ${gone} gone from recent runs`),
      ""
    );
  }
  let worst;
  for (const [first] of byClass.values()) {
    if (first && isFlakyVerdict(first) && (!worst || first.flakeScore > worst.flakeScore)) {
      worst = first;
    }
  }
  if (worst) {
    lines.push("next steps:");
    lines.push(`  ${dim("\u2022")} quarantine the worst offender:`);
    lines.push(`      ${color("36", `flakefinder quarantine add ${safe(worst.testId)}`)}`);
    lines.push(`  ${dim("\u2022")} full interactive report: ${color("36", "flakefinder html")}`);
  }
  return lines.join("\n");
}

// src/store/baseline-store.ts
import { randomUUID } from "crypto";
import {
  existsSync as existsSync5,
  mkdirSync as mkdirSync2,
  readdirSync as readdirSync2,
  readFileSync as readFileSync5,
  rmSync as rmSync3,
  statSync as statSync5,
  writeFileSync as writeFileSync3
} from "fs";
import path10 from "path";
function baselinePath(storeDir) {
  return path10.join(storeDir, "action-baseline.json");
}
var LEGACY_SCORING_VERSION = 1;
function validBaselineEntry(value) {
  if (!value || typeof value !== "object") return false;
  const entry = value;
  return typeof entry.runId === "string" && (entry.previous === null || usableVerdicts(entry.previous));
}
function writeJsonAtomically(file, value) {
  const temporary = `${file}.tmp-${randomUUID()}`;
  try {
    writeFileSync3(temporary, JSON.stringify(value), { encoding: "utf8", flag: "wx" });
    renameOverSync(temporary, file);
  } finally {
    rmSync3(temporary, { force: true });
  }
}
function scoringVersionOf({
  scoringVersion = LEGACY_SCORING_VERSION
}) {
  return scoringVersion;
}
function comparison(previous, source, warnings, version = previous?.[0] ? scoringVersionOf(previous[0]) : SCORING_VERSION) {
  if (previous === null) return { previous, source, warnings };
  if (!Number.isSafeInteger(version) || version < 1 || source !== "earlier-attempt" && previous.some((row) => scoringVersionOf(row) !== version)) {
    warnings.push("unreadable or mixed scoring versions \u2014 treating this as a first run");
    return { previous: null, source, warnings };
  }
  if (version === SCORING_VERSION) return { previous, source, warnings };
  warnings.push(
    `scoring version changed from ${version} to ${SCORING_VERSION} \u2014 establishing a fresh baseline; no flakes counted as new this run`
  );
  return { previous, source, warnings, incompatibleScoringVersion: version };
}
function readJson(file) {
  if (!existsSync5(file)) return null;
  try {
    return { ok: true, value: JSON.parse(readFileSync5(file, "utf8")) };
  } catch {
    return { ok: false };
  }
}
function usableVerdicts(value) {
  return Array.isArray(value) && value.every(
    (v) => v !== null && typeof v === "object" && typeof v.testId === "string" && typeof v.classification === "string" && Number.isFinite(v.flakeScore)
  );
}
function compactBaseline(previous) {
  return previous?.filter(isFlakyVerdict).map(({ testId, classification, flakeScore: flakeScore2 }) => ({ testId, classification, flakeScore: flakeScore2 })) ?? null;
}
function resolveBaseline(storeDir, runId, file = baselinePath(storeDir)) {
  const warnings = [];
  let previous = null;
  let source = "none";
  const recorded = readJson(file);
  const rec = recorded?.ok ? recorded.value : null;
  if (recorded && (!rec || typeof rec !== "object" || typeof rec.runId !== "string")) {
    warnings.push("recorded baseline unreadable; treating this as a first run");
  } else if (runId !== "" && rec?.runId === runId) {
    if (validBaselineEntry(rec)) {
      return comparison(rec.previous, "earlier-attempt", warnings, scoringVersionOf(rec));
    } else {
      warnings.push("recorded baseline unreadable; treating this as a first run");
    }
  } else {
    const earlier = runId !== "" && Array.isArray(rec?.recent) ? rec.recent.find((entry) => validBaselineEntry(entry) && entry.runId === runId) : void 0;
    if (earlier)
      return comparison(earlier.previous, "earlier-attempt", warnings, scoringVersionOf(earlier));
    const snap = readJson(snapshotPath(storeDir));
    if (snap?.ok && usableVerdicts(snap.value)) {
      previous = snap.value;
      source = "snapshot";
    } else if (snap !== null) {
      warnings.push("previous verdict snapshot unreadable \u2014 treating this as a first run");
    }
  }
  return comparison(previous, source, warnings);
}
function recordBaseline(storeDir, runId, previous, file = baselinePath(storeDir), keepRecent = 0, scoringVersion = SCORING_VERSION) {
  if (runId === "") return;
  mkdirSync2(path10.dirname(file), { recursive: true });
  const record = { runId, scoringVersion, previous: compactBaseline(previous) };
  if (keepRecent > 0) {
    const saved = readJson(file);
    if (saved?.ok && validBaselineEntry(saved.value)) {
      const prior = saved.value;
      const recent = [
        prior,
        ...Array.isArray(prior.recent) ? prior.recent.filter(validBaselineEntry) : []
      ];
      record.recent = recent.filter((entry) => entry.runId !== runId).slice(0, keepRecent).map((entry) => ({
        runId: entry.runId,
        scoringVersion: scoringVersionOf(entry),
        previous: compactBaseline(entry.previous)
      }));
    }
  }
  writeJsonAtomically(file, record);
}
function readLegacySnapshot(file, warnings) {
  if (!existsSync5(file)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync5(file, "utf8"));
  } catch (err) {
    warnings.push(
      `ignoring unreadable verdict snapshot ${file} (${err.message}) \u2014 no baseline this run, every current flake counts as new; it is rewritten below`
    );
    return null;
  }
  if (!Array.isArray(parsed)) {
    warnings.push(
      `ignoring verdict snapshot ${file}: expected an array \u2014 no baseline this run, every current flake counts as new; it is rewritten below`
    );
    return null;
  }
  return parsed.filter(
    (v) => typeof v === "object" && v !== null && typeof v.testId === "string" && typeof v.classification === "string" && Number.isFinite(v.flakeScore)
  );
}
var GITLAB_BASELINE = /^gitlab-[a-f0-9]{64}$/;
function pruneWorkflowBaselines(dir, maxRuns, runId) {
  const gitlab = GITLAB_BASELINE.test(runId);
  const baselines = readdirSync2(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map(({ name }) => name.slice(0, -5)).filter((name) => gitlab ? GITLAB_BASELINE.test(name) : /^\d+$/.test(name));
  if (baselines.length <= maxRuns) return;
  let sorted;
  if (gitlab) {
    const older = baselines.filter((name) => name !== runId).map((name) => ({ name, modified: statSync5(path10.join(dir, `${name}.json`)).mtimeMs }));
    older.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
    sorted = [runId, ...older.map(({ name }) => name)];
  } else {
    sorted = baselines.sort((a, b) => b.length - a.length || b.localeCompare(a));
  }
  for (const name of sorted.slice(maxRuns)) rmSync3(path10.join(dir, `${name}.json`), { force: true });
}
function updateVerdictState(options, records, classify2) {
  const { storeDir, runId, source, maxRuns } = options;
  const store = new HistoryStore(storeDir);
  const snapshot = snapshotPath(storeDir);
  const gitlab = GITLAB_BASELINE.test(runId);
  const cliDirectory = path10.join(storeDir, "ci-baselines", gitlab ? "gitlab" : "");
  return store.commitVerdicts(
    records,
    maxRuns,
    () => {
      const recordedFile = source === "action" ? baselinePath(storeDir) : gitlab || /^\d+$/.test(runId) ? path10.join(cliDirectory, `${runId}.json`) : void 0;
      const warnings = [];
      const baseline = recordedFile ? resolveBaseline(storeDir, runId, recordedFile) : comparison(readLegacySnapshot(snapshot, warnings), "none", warnings);
      if (recordedFile && baseline.source !== "earlier-attempt") {
        recordBaseline(
          storeDir,
          runId,
          baseline.previous,
          recordedFile,
          source === "action" ? maxRuns - 1 : 0,
          baseline.incompatibleScoringVersion
        );
        if (source === "cli") pruneWorkflowBaselines(cliDirectory, maxRuns, runId);
      }
      return baseline;
    },
    (baseline, history, warnings) => {
      const verdicts = classify2(history);
      return {
        snapshot: JSON.stringify(verdicts.map((v) => ({ ...v, scoringVersion: SCORING_VERSION }))),
        result: {
          // Both the gate and PR/MR comments must use the same fresh comparison.
          baseline: baseline.incompatibleScoringVersion ? { ...baseline, previous: verdicts } : baseline,
          verdicts,
          history,
          warnings
        }
      };
    }
  );
}

// src/cli/context.ts
import { spawnSync as spawnSync2 } from "child_process";
import path11 from "path";
function resolveCfg(g, overrides = {}) {
  if (g.config) {
    return resolveConfig(readConfigFile(path11.resolve(g.cwd, g.config)), overrides);
  }
  const { config } = loadConfig(g.cwd);
  return resolveConfig(config, overrides);
}
var SHA_RE = /^[0-9a-f]{7,64}$/i;
function ciCommitSha(cwd, env = process.env) {
  for (const key of ["GITHUB_SHA", "CI_COMMIT_SHA"]) {
    const v = env[key]?.trim();
    if (v && SHA_RE.test(v)) return v.toLowerCase();
  }
  const git2 = spawnSync2("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return git2.status === 0 ? git2.stdout.trim() : void 0;
}
function storeFor(g, cfg) {
  return new HistoryStore(path11.resolve(g.cwd, cfg.storeDir));
}
function printStoreWarnings(store) {
  for (const w of store.warnings) console.warn(`flakefinder: ${w}`);
}
function flagInt(flag, value, min, max, unit = "") {
  const n = parseStrictInt(value, min, max);
  if (n === null) {
    console.error(`flakefinder: ${flag} must be an integer ${min}\u2013${max}${unit} (got ${value})`);
  }
  return n;
}

// src/cli/commands/ci.ts
function ciRunId(env = process.env) {
  const github = env.GITHUB_RUN_ID?.trim();
  if (github && /^\d+$/.test(github)) return github;
  if (env.GITLAB_CI?.trim().toLowerCase() !== "true") return "";
  const project = (env.CI_PROJECT_ID ?? env.CI_PROJECT_PATH)?.trim();
  const pipeline = env.CI_PIPELINE_ID?.trim();
  const job = env.CI_JOB_NAME?.trim();
  if (!project || !pipeline || !job) return "";
  const tuple = [
    (env.CI_SERVER_URL ?? env.CI_SERVER_HOST)?.trim() ?? "",
    project,
    pipeline,
    job,
    env.CI_NODE_INDEX?.trim() ?? ""
  ];
  return `gitlab-${createHash4("sha256").update(JSON.stringify(tuple)).digest("hex")}`;
}
function ghEscape(s) {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function registerCi(program, globals, setExitCode) {
  program.command("ci").description(
    "CI one-shot: ingest configured reports, report, GitHub annotations, snapshot diff"
  ).option(
    "--fail-on-new-flakes",
    "exit 1 when flakes appear that were not flaky in the previous snapshot"
  ).option(
    "--json-out <file>",
    "write the JSON report to this file (default: flakefinder-report.json)"
  ).option("--no-json-out", "do not write a JSON report file").action(async (opts) => {
    const g = globals();
    const cfg = resolveCfg(g);
    const targets = discoverReportFiles(g.cwd, cfg.reports);
    if (targets.length === 0) {
      console.error(
        'flakefinder ci: no report files matched \u2014 configure "reports" globs (flakefinder init)'
      );
      console.error(reportDiscoveryHint(g.cwd, cfg.reports));
      setExitCode(2);
      return;
    }
    let reportPath = opts.jsonOut === false ? void 0 : path12.join(g.cwd, "flakefinder-report.json");
    if (typeof opts.jsonOut === "string") {
      if (opts.jsonOut.trim() === "") {
        console.error("flakefinder ci: --json-out needs a file path (got an empty string)");
        setExitCode(2);
        return;
      }
      const outputPath = path12.resolve(g.cwd, opts.jsonOut);
      const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
      const pathIsWithin = (candidate, directory) => {
        const relative = path12.relative(directory, candidate);
        return relative === "" || relative !== ".." && !relative.startsWith(`..${path12.sep}`) && !path12.isAbsolute(relative);
      };
      const configPath = path12.resolve(g.cwd, g.config ?? "flakefinder.config.json");
      const storePath = path12.resolve(g.cwd, cfg.storeDir);
      const protectedFiles = [
        path12.join(storePath, "history.jsonl"),
        `${path12.join(storePath, "history.jsonl")}.lock`,
        snapshotPath(storePath),
        baselinePath(storePath)
      ];
      const protectedDirs = [
        path12.join(storePath, PENDING_CI_DIR),
        path12.join(storePath, "ci-baselines")
      ];
      const targetsProtectedStore = protectedFiles.some((file) => samePath(outputPath, file)) || protectedDirs.some((dir) => pathIsWithin(outputPath, dir));
      if (targets.some((target) => samePath(outputPath, path12.resolve(target))) || samePath(outputPath, configPath) || samePath(outputPath, path12.resolve(g.cwd, cfg.quarantineFile)) || targetsProtectedStore) {
        console.error(
          "flakefinder ci: --json-out must not overwrite an input report or project state"
        );
        setExitCode(2);
        return;
      }
      reportPath = outputPath;
    }
    const runId = randomUUID2();
    const batch = ingestReports(targets, {
      cwd: g.cwd,
      reportScopes: cfg.reportScopes,
      runId,
      attempt: 1,
      source: "action",
      commitSha: ciCommitSha(g.cwd)
    });
    for (const diagnostic of batch.diagnostics) {
      console.warn(`flakefinder: ${reportDiagnosticMessage(diagnostic)}`);
    }
    const usable = batch.reports.filter(({ record }) => record.results.length > 0);
    const ingestedFiles = usable.length;
    if (opts.failOnNewFlakes && ingestedFiles === 0) {
      console.error("flakefinder ci: no usable report data for the new-flakes gate");
      setExitCode(2);
      return;
    }
    const { baseline, verdicts, warnings } = updateVerdictState(
      {
        storeDir: path12.resolve(g.cwd, cfg.storeDir),
        runId: ciRunId(),
        source: "cli",
        maxRuns: cfg.maxRuns
      },
      usable.map(({ record }) => record),
      (history) => classifyAll(history, cfg, (message) => console.warn(`flakefinder: ${message}`))
    );
    for (const warning of warnings) console.warn(`flakefinder: ${warning}`);
    console.log(renderTerminal(verdicts, { color: false, flakesOnly: false }));
    if (process.env.GITHUB_ACTIONS === "true") {
      for (const v of verdicts.filter(isFlakyVerdict)) {
        console.log(
          `::warning title=flakefinder::${ghEscape(escapeControlChars(`${redact(v.suite)} :: ${redact(v.name)} (${v.classification}, score ${v.flakeScore})`))}`
        );
      }
    }
    if (reportPath) {
      mkdirSync3(path12.dirname(reportPath), { recursive: true });
      writeFileSync4(reportPath, renderJson(verdicts, cfg), "utf8");
      console.log(`json report \u2192 ${reportPath}`);
    }
    for (const warning of baseline.warnings) console.warn(`flakefinder: ${warning}`);
    const previous = baseline.previous;
    const newFlakes = computeNewFlakes(verdicts, previous);
    const gl = gitlabEnvFromProcess();
    if (gl) {
      try {
        const noteVerdict = await upsertMrNote(gl, buildPrComment(verdicts, previous));
        if (noteVerdict === "unavailable") {
          console.warn(
            "flakefinder: GitLab MR note could not be posted (check GITLAB_TOKEN scope)"
          );
        } else {
          console.log(`gitlab: MR note ${noteVerdict}`);
        }
      } catch (err) {
        console.warn(`flakefinder: GitLab MR note failed: ${err.message}`);
      }
    }
    if (opts.failOnNewFlakes && newFlakes.length > 0) {
      console.error(`flakefinder ci: ${newFlakes.length} NEW flake(s):`);
      for (const v of newFlakes)
        console.error(
          `  ${escapeControlChars(redact(v.suite))} :: ${escapeControlChars(redact(v.name))} (score ${v.flakeScore})`
        );
      setExitCode(1);
    }
  });
}

// src/cli/commands/ingest.ts
import { randomUUID as randomUUID3 } from "crypto";
var RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var PARSER_NAMES = parsers.map(({ name }) => name).join(", ");
function registerIngest(program, globals, setExitCode) {
  program.command("ingest").description("parse report files into the history store").argument("[files...]", "report files (omit to use configured globs)").option("--attempt <n>", "attempt number to record", "1").option("--source <source>", "live | report | action", "report").option("--format <parser>", `override format detection for every file (${PARSER_NAMES})`).option("--timestamp <ISO>", "record a run date and time with a timezone (default: now)").option(
    "--run-id <id>",
    "share a runId across ingests so fail\u2192pass counts as a retry rescue (e.g. per CI job)"
  ).action((files, opts) => {
    const g = globals();
    const attempt = flagInt("ingest --attempt", opts.attempt, 1, 1e6);
    if (attempt === null) {
      setExitCode(2);
      return;
    }
    const parser = parsers.find(({ name }) => name === opts.format);
    if (opts.format !== void 0 && parser === void 0) {
      console.error(
        `flakefinder: --format must be one of ${PARSER_NAMES} (got "${escapeControlChars(opts.format)}")`
      );
      setExitCode(2);
      return;
    }
    let timestamp;
    if (opts.timestamp !== void 0) {
      const parsed = parseIsoTimestamp(opts.timestamp);
      if (parsed === void 0) {
        console.error(
          `flakefinder: --timestamp must be an ISO date and time with a timezone, e.g. 2026-01-01T12:00:00Z (got "${escapeControlChars(opts.timestamp)}")`
        );
        setExitCode(2);
        return;
      }
      timestamp = new Date(parsed).toISOString();
    }
    const cfg = resolveCfg(g);
    if (!["live", "report", "action"].includes(opts.source)) {
      console.error(`flakefinder: --source must be live|report|action (got ${opts.source})`);
      setExitCode(2);
      return;
    }
    const targets = discoverReportFiles(g.cwd, cfg.reports, files);
    if (targets.length === 0) {
      console.error(
        'flakefinder: no report files matched \u2014 pass files explicitly or set "reports" globs (see flakefinder init)'
      );
      console.error(reportDiscoveryHint(g.cwd, cfg.reports));
      setExitCode(2);
      return;
    }
    let runId = randomUUID3();
    if (opts.runId != null) {
      if (!RUN_ID_RE.test(opts.runId)) {
        console.error(
          `flakefinder: --run-id must be 1\u2013128 characters of letters, digits, '.', '_' or '-', starting with a letter or digit \u2014 e.g. a UUID or "$GITHUB_RUN_ID" (got "${escapeControlChars(opts.runId)}")`
        );
        setExitCode(2);
        return;
      }
      runId = opts.runId;
    }
    const store = storeFor(g, cfg);
    const batch = ingestReports(targets, {
      cwd: g.cwd,
      reportScopes: cfg.reportScopes,
      parser,
      timestamp,
      runId,
      attempt,
      source: opts.source,
      commitSha: ciCommitSha(g.cwd)
    });
    const diagnostics = batch.diagnostics;
    let warnings = diagnostics.length;
    for (const diagnostic of diagnostics) {
      console.warn(`flakefinder: ${reportDiagnosticMessage(diagnostic)}`);
    }
    store.appendBatch(
      batch.reports.map(({ record }) => record).filter((record) => record.results.length > 0)
    );
    const used = batch.reports.length;
    if (used === 0) {
      console.error(
        `flakefinder: none of the ${targets.length} report file(s) could be read and parsed \u2014 nothing ingested`
      );
      setExitCode(2);
      return;
    }
    if (batch.observations > 0) store.prune(cfg.maxRuns);
    printStoreWarnings(store);
    const environment = batch.reports[0]?.record.environment;
    reconcileReportResults(
      store.runs().filter(
        (r) => r.runId === runId && r.attempt === attempt && r.environment === environment
      ),
      (message) => {
        warnings++;
        console.warn(`flakefinder: ${message}`);
      }
    );
    console.log(
      `ingested ${batch.observations} test result(s) from ${used}/${targets.length} file(s) (${warnings} warning(s)) \u2192 ${store.path}`
    );
  });
}

// src/cli/commands/quarantine.ts
import path13 from "path";
var esc = escapeControlChars;
function isIssueLink(value) {
  if (!/^https?:\/\/[^\s/]/i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}
function registerQuarantine(program, globals, setExitCode) {
  program.command("quarantine").description("manage the quarantine list (tests excluded from runs)").argument("<action>", "list | add | remove | prune").argument("[testId]", "testId for add/remove").option("--reason <text>", "reason recorded with the entry", "flaky").option("--owner <text>", "person or team responsible for the quarantined test").option("--issue <url>", "HTTP or HTTPS link to the tracking issue").option("--expires <ISO>", "stop excluding the test at this date and time with a timezone").action((action, testId, opts, cmd) => {
    if (action !== "list" && action !== "add" && action !== "remove" && action !== "prune") {
      console.error(
        `flakefinder: unknown quarantine action "${esc(action)}" (list|add|remove|prune)`
      );
      setExitCode(2);
      return;
    }
    if (action === "add" && !testId) {
      console.error("flakefinder: quarantine add requires a testId (see flakefinder report)");
      setExitCode(2);
      return;
    }
    if (action === "remove" && !testId) {
      console.error("flakefinder: quarantine remove requires a testId");
      setExitCode(2);
      return;
    }
    if ((action === "list" || action === "prune") && testId !== void 0) {
      console.error(`flakefinder: quarantine ${action} does not accept a testId`);
      setExitCode(2);
      return;
    }
    for (const key of ["reason", "owner", "issue", "expires"]) {
      if (action !== "add" && cmd.getOptionValueSource(key) === "cli") {
        console.error(`flakefinder: --${key} is only valid for quarantine add`);
        setExitCode(2);
        return;
      }
    }
    const owner = opts.owner?.trim();
    if (owner === "") {
      console.error("flakefinder: --owner must be non-empty");
      setExitCode(2);
      return;
    }
    if (opts.issue !== void 0 && !isIssueLink(opts.issue)) {
      console.error("flakefinder: --issue must be an HTTP or HTTPS URL without credentials");
      setExitCode(2);
      return;
    }
    const deadline = opts.expires === void 0 ? void 0 : parseIsoTimestamp(opts.expires);
    if (opts.expires !== void 0 && deadline === void 0) {
      console.error("flakefinder: --expires needs an ISO 8601 timestamp with a timezone");
      setExitCode(2);
      return;
    }
    const g = globals();
    const cfg = resolveCfg(g);
    const qPath = path13.resolve(g.cwd, cfg.quarantineFile);
    const qm = new QuarantineManager(qPath);
    if (action === "list") {
      const entries = qm.list();
      if (entries.length === 0) {
        console.log("quarantine is empty");
        return;
      }
      const now = Date.now();
      const active = qm.active(now);
      const expired = entries.length - active.length;
      console.log(
        `${active.length} quarantined test(s)${expired ? `, ${expired} expired` : ""}:`
      );
      for (const e of entries) {
        const details = [
          e.owner && `owner: ${esc(String(e.owner))}`,
          e.issue && `issue: ${esc(String(e.issue))}`,
          e.expiresAt && `${isQuarantineActive(e, now) ? "expires" : "expired"}: ${e.expiresAt}`
        ].filter(Boolean);
        console.log(
          [
            `  ${esc(e.testId)}  ${esc(e.suite)} :: ${esc(e.name)}  (score ${e.flakeScore}, ${esc(String(e.reason))})`,
            ...details
          ].join("  ")
        );
      }
      if (active.length === 0) return;
      const runner = cfg.runner === "auto" ? detectRunner(g.cwd) : cfg.runner;
      if (runnerCatalog[runner].quarantine === "none") {
        console.log(
          `note: runner "${runner}" has no per-test exclusion \u2014 entries are informational only`
        );
      } else if (runner === "mocha") {
        console.log("next run will apply quarantine alongside your Mocha filters");
      } else {
        console.log(`next run will add: ${esc(exclusionArgs(runner, active, g.cwd).join(" "))}`);
      }
      return;
    }
    if (action === "add") {
      const id = testId;
      const history = storeFor(g, cfg).runs();
      const verdicts = classifyAll(history, cfg);
      const v = verdicts.find((x) => x.testId === id);
      if (!v) {
        console.error(
          `flakefinder: testId ${esc(id)} not in history \u2014 run "flakefinder report --format json" to list testIds`
        );
        setExitCode(1);
        return;
      }
      const runner = cfg.runner === "auto" ? detectRunner(g.cwd) : cfg.runner;
      if (runnerCatalog[runner].quarantine === "names" && ambiguousQuarantineName([v.name], history)) {
        console.error(
          `flakefinder: quarantine cannot exclude ${JSON.stringify(v.name)} in only one file or report scope with ${runner}`
        );
        setExitCode(2);
        return;
      }
      qm.add({
        testId: id,
        suite: v.suite,
        name: v.name,
        reason: opts.reason,
        ...owner !== void 0 && { owner },
        ...opts.issue !== void 0 && { issue: opts.issue },
        ...deadline !== void 0 && { expiresAt: new Date(deadline).toISOString() },
        quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
        flakeScore: v.flakeScore
      });
      qm.save();
      const status = qm.active().some((entry) => entry.testId === id) ? "quarantined" : "recorded expired quarantine for";
      console.log(
        `${status} ${esc(v.suite)} :: ${esc(v.name)} (${v.classification}, score ${v.flakeScore})`
      );
      console.log(`quarantine list: ${qPath}`);
      return;
    }
    if (action === "remove") {
      const id = testId;
      if (qm.remove(id)) {
        qm.save();
        console.log(`removed ${esc(id)} from quarantine`);
      } else {
        console.error(`flakefinder: ${esc(id)} is not quarantined`);
        setExitCode(1);
      }
      return;
    }
    const runs = storeFor(g, cfg).runs();
    const removed = qm.prune(classifyAll(runs, cfg), runs);
    if (removed.length === 0) {
      console.log("nothing to prune");
      return;
    }
    qm.save();
    console.log(`pruned ${removed.length} entr${removed.length === 1 ? "y" : "ies"}:`);
    for (const e of removed) console.log(`  ${esc(e.suite)} :: ${esc(e.name)}`);
  });
}

// src/runner/wrap.ts
import { spawn, spawnSync as spawnSync4 } from "child_process";
import { createHash as createHash6, randomUUID as randomUUID4 } from "crypto";
import { closeSync as closeSync4, constants as constants2, existsSync as existsSync7, openSync as openSync4, readSync as readSync4, statSync as statSync7 } from "fs";
import path17 from "path";

// src/runner/git-state.ts
import { spawnSync as spawnSync3 } from "child_process";
import { createHash as createHash5 } from "crypto";
import { closeSync as closeSync3, lstatSync as lstatSync3, openSync as openSync3, readlinkSync, readSync as readSync3, realpathSync as realpathSync3 } from "fs";
import path14 from "path";
var GIT_TIMEOUT_MS = 15e3;
function git(cwd, args) {
  const r = spawnSync3("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024
  });
  return r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
}
function real(p) {
  try {
    return realpathSync3.native(p);
  } catch {
    const parent = path14.dirname(p);
    return parent === p ? p : path14.join(real(parent), path14.basename(p));
  }
}
function parsePorcelainZ(out) {
  const files = [];
  const tokens = out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length < 4) continue;
    const xy = t.slice(0, 2);
    files.push(t.slice(3));
    if (xy[0] === "R" || xy[0] === "C") i++;
  }
  return files;
}
function detectCodeState(cwd, exclude = []) {
  const head = git(cwd, ["rev-parse", "HEAD"])?.trim();
  if (!head) return { commitSha: void 0, dirtyFiles: [] };
  const status = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=no"]);
  const top = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (status === null || !top) return { commitSha: void 0, dirtyFiles: [], uncertain: true };
  const root = real(top);
  const excluded = exclude.map((p) => real(path14.resolve(cwd, p)));
  const isExcluded = (abs) => excluded.some((e) => abs === e || abs.startsWith(e + path14.sep));
  const dirtyFiles = parsePorcelainZ(status).filter((rel) => !isExcluded(path14.join(root, rel))).sort();
  if (dirtyFiles.length === 0) return { commitSha: head, dirtyFiles };
  const h = createHash5("sha256");
  const buffer = Buffer.allocUnsafe(128 * 1024);
  for (const rel of dirtyFiles) {
    const abs = path14.join(root, rel);
    h.update(rel).update("\0");
    try {
      const st = lstatSync3(abs);
      if (st.isSymbolicLink()) {
        h.update("symlink\0").update(readlinkSync(abs, { encoding: "buffer" }));
      } else if (st.isFile()) {
        const fd = openSync3(abs, "r");
        try {
          for (; ; ) {
            const size = readSync3(fd, buffer, 0, buffer.length, null);
            if (size === 0) break;
            h.update(buffer.subarray(0, size));
          }
        } finally {
          closeSync3(fd);
        }
      } else {
        return { commitSha: void 0, dirtyFiles, uncertain: true };
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        return { commitSha: void 0, dirtyFiles, uncertain: true };
      }
      h.update("[deleted]");
    }
    h.update("\0");
  }
  return { commitSha: `${head}-dirty-${h.digest("hex").slice(0, 12)}`, dirtyFiles };
}

// src/runner/prepare-attempt.ts
import { rmSync as rmSync5 } from "fs";

// src/runner/mocha-adapter.ts
import { mkdtempSync as mkdtempSync2, rmdirSync as rmdirSync2, rmSync as rmSync4, writeFileSync as writeFileSync5 } from "fs";
import { tmpdir } from "os";
import path15 from "path";
function createMochaFilter() {
  let file;
  return {
    prepare(args) {
      if (args[0] !== "--grep" || args[1] === void 0) return args;
      file ??= path15.join(mkdtempSync2(path15.join(tmpdir(), "ff-mocha-")), "filter.cjs");
      writeFileSync5(
        file,
        `const allowed = new RegExp(${JSON.stringify(args[1])});
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { Runner } = createRequire(resolve(process.argv[1] || "mocha.cjs"))("mocha");
const grep = Runner.prototype.grep;
Runner.prototype.grep = function (pattern, invert) {
  const combined = /(?:)/;
  combined.test = title => Boolean(pattern.test(title)) !== Boolean(invert) && allowed.test(title);
  return grep.call(this, combined, false);
};
`,
        "utf8"
      );
      return ["--require", file];
    },
    cleanup() {
      if (!file) return;
      rmSync4(file, { force: true });
      rmdirSync2(path15.dirname(file));
    }
  };
}

// src/runner/pytest-adapter.ts
import { existsSync as existsSync6, mkdtempSync as mkdtempSync3, statSync as statSync6, writeFileSync as writeFileSync6 } from "fs";
import { tmpdir as tmpdir2 } from "os";
import path16 from "path";
function setUpExactDeselect(flags) {
  const ids = deselectedNodeIds(flags);
  if (ids.length === 0) return null;
  try {
    const dir = mkdtempSync3(path16.join(tmpdir2(), "flakefinder-pytest-"));
    writeFileSync6(path16.join(dir, `${PYTEST_EXACT_PLUGIN_MODULE}.py`), PYTEST_EXACT_PLUGIN_SOURCE);
    return { env: pytestExactDeselectEnv(ids, dir), dir };
  } catch {
    return null;
  }
}
function argvDisablesCache(tokens) {
  return tokens.some(
    (t, i) => t === "-pno:cacheprovider" || t === "-p=no:cacheprovider" || t === "no:cacheprovider" && tokens[i - 1] === "-p"
  );
}
var PYTEST_CONFIGS = [
  { file: "pytest.ini", section: /^\[pytest\]\s*$/ },
  { file: ".pytest.ini", section: /^\[pytest\]\s*$/ },
  { file: "pyproject.toml", section: /^\[tool\.pytest(?:\.ini_options)?\]\s*$/ },
  { file: "tox.ini", section: /^\[pytest\]\s*$/ },
  { file: "setup.cfg", section: /^\[tool:pytest\]\s*$/ }
];
function pytestSection(text2, header) {
  const lines = text2.split(/\r?\n/);
  const start = lines.findIndex((l) => header.test(l.trim()));
  if (start < 0) return null;
  const body = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\[[^\]]+\]\s*$/.test(l)) break;
    if (/^\s*[#;]/.test(l)) continue;
    body.push(l);
  }
  return body.join("\n");
}
function readIfFile(file) {
  try {
    return statSync6(file).isFile() ? readTextFile(file) : null;
  } catch {
    return null;
  }
}
function sectionDisablesCache(section) {
  return /-p\s*["',\s]*=?\s*["']?no:cacheprovider/.test(section);
}
function pytestCacheDisabled(command, cwd, env = process.env) {
  if (argvDisablesCache(command)) return true;
  if (argvDisablesCache((env.PYTEST_ADDOPTS ?? "").split(/\s+/).filter(Boolean))) return true;
  if (cwd === void 0) return false;
  let explicit;
  command.forEach((t, i) => {
    if ((t === "-c" || t === "--config-file") && command[i + 1]) explicit = command[i + 1];
    else if (t.startsWith("--config-file=")) explicit = t.slice("--config-file=".length);
  });
  if (explicit !== void 0) {
    const text2 = readIfFile(path16.resolve(cwd, explicit));
    if (text2 === null) return false;
    const header = PYTEST_CONFIGS.find((c) => explicit.endsWith(c.file))?.section;
    const section = header ? pytestSection(text2, header) : null;
    return sectionDisablesCache(section ?? text2);
  }
  let dir = path16.resolve(cwd);
  for (; ; ) {
    for (const { file, section: header } of PYTEST_CONFIGS) {
      const text2 = readIfFile(path16.join(dir, file));
      if (text2 === null) continue;
      const section = pytestSection(text2, header);
      if (section !== null) return sectionDisablesCache(section);
      if (file === "pytest.ini" || file === ".pytest.ini") return false;
    }
    const parent = path16.dirname(dir);
    if (parent === dir || existsSync6(path16.join(dir, ".git"))) return false;
    dir = parent;
  }
}

// src/runner/prepare-attempt.ts
var SELECTOR_BUDGET_CHARS = process.platform === "win32" ? 6e3 : 32768;
function createAttemptAdapter(runner, command, cwd, quarantineFlags) {
  const exact = runner === "pytest" ? setUpExactDeselect(quarantineFlags) : null;
  const mocha = runner === "mocha" ? createMochaFilter() : void 0;
  return {
    prepare(failed, quarantined, mode) {
      let args = quarantineFlags;
      let note = "";
      let warning;
      if (failed !== void 0 && mode !== "full") {
        const cacheDisabled = runner === "pytest" && failed.length > 0 && pytestCacheDisabled(command, cwd);
        let targeted = cacheDisabled ? null : failedOnlyArgs(runner, failed, quarantined);
        if (runner === "pytest" && targeted) targeted = [...quarantineFlags, ...targeted];
        const chars = targeted?.reduce((n, arg) => n + arg.length + 1, 0) ?? 0;
        if (targeted && chars > SELECTOR_BUDGET_CHARS) {
          note = `full re-run (${failed.length} failures: selector would be ${chars} chars, over the ${SELECTOR_BUDGET_CHARS}-char budget)`;
        } else if (targeted) {
          args = targeted;
          note = `targeted: re-running ${failed.length} failed test(s)`;
        } else if (failed.length === 0) {
          note = "full re-run (no failures recorded)";
        } else if (cacheDisabled) {
          note = "full re-run (-p no:cacheprovider disables pytest --lf)";
        } else {
          if (mode === "failed") {
            warning = `flakefinder: no targeted-rerun adapter for runner "${runner}" \u2014 falling back to a full re-run`;
          }
          note = "full re-run (no targeted adapter)";
        }
      }
      return { args: mocha?.prepare(args) ?? args, env: exact?.env, note, warning };
    },
    cleanup() {
      if (exact) rmSync5(exact.dir, { recursive: true, force: true });
      mocha?.cleanup();
    }
  };
}

// src/runner/wrap.ts
function statOf(file) {
  try {
    const s = statSync7(file);
    if (!s.isFile()) return null;
    return { size: s.size, mtimeMs: s.mtimeMs };
  } catch {
    return null;
  }
}
function shaOf(file, fileSize, buffer) {
  try {
    const fd = openSync4(file, constants2.O_RDONLY | constants2.O_NONBLOCK);
    try {
      const hash = createHash6("sha256");
      let remaining = fileSize;
      while (remaining > 0) {
        const size = readSync4(fd, buffer, 0, Math.min(buffer.length, remaining), null);
        if (size === 0) break;
        hash.update(buffer.subarray(0, size));
        remaining -= size;
      }
      return hash.digest("hex");
    } finally {
      closeSync4(fd);
    }
  } catch {
    return null;
  }
}
function snapshotReports(cwd, cfg) {
  const snapshot = /* @__PURE__ */ new Map();
  const buffer = Buffer.allocUnsafe(128 * 1024);
  for (const file of discoverReportFiles(cwd, cfg.reports)) {
    const stat = statOf(file);
    if (!stat) continue;
    snapshot.set(file, { ...stat, sha: shaOf(file, stat.size, buffer) });
  }
  return snapshot;
}
function needsShell(command) {
  return command.some(isShellOperator);
}
function isShellOperator(token) {
  return /^(?:\|\|?|\|&|&&?|;|&>>?|\d*(?:<<?|>>?|>\||<>)(?:&(?:\d+|-))?)$/.test(token);
}
var RUNNER_BINS = /^(?:jest|vitest|mocha|pytest|py\.test|go|npm|npx|yarn|pnpm|bun|bunx)$/;
var RUNNER_WORDS = /^(?:jest|vitest|mocha|pytest|py\.test)$/;
var SCRIPT_HOSTS = /^(?:node|python3?|deno)$/;
function commandBase(token) {
  return token.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.(?:cmd|exe|bat)$/, "");
}
function shellSegments(command) {
  const segments = [];
  let start = 0;
  for (let i = 0; i <= command.length; i++) {
    if (i < command.length && !isControlOperator(command[i])) continue;
    let cmd = start;
    while (cmd < i && /^[A-Za-z_][A-Za-z0-9_]*=/.test(command[cmd])) cmd++;
    let end = cmd;
    while (end < i && !isShellOperator(command[end])) end++;
    if (cmd < end) segments.push({ cmd, end });
    start = i + 1;
  }
  return segments;
}
var POSIX_SHELL_BUILTINS = /* @__PURE__ */ new Set([
  ...[".", ":", "[", "alias", "bg", "bind", "break", "builtin", "caller", "cd", "command"],
  ...["compgen", "complete", "compopt", "continue", "declare", "dirs", "disown", "echo"],
  ...["enable", "eval", "exec", "exit", "export", "false", "fc", "fg", "getopts", "hash"],
  ...["help", "history", "jobs", "kill", "let", "local", "logout", "mapfile", "popd"],
  ...["printf", "pushd", "pwd", "read", "readarray", "readonly", "return", "set", "shift"],
  ...["shopt", "source", "suspend", "test", "times", "trap", "true", "type", "typeset"],
  ...["ulimit", "umask", "unalias", "unset", "wait", "if", "then", "elif", "else", "fi"],
  ...["for", "while", "until", "do", "done", "case", "esac", "select", "function", "time"],
  ...["coproc", "!", "{", "}", "(", ")"]
]);
var CMD_SHELL_BUILTINS = /* @__PURE__ */ new Set([
  ...["assoc", "break", "call", "cd", "chdir", "cls", "color", "copy", "date", "del"],
  ...["dir", "dpath", "echo", "endlocal", "erase", "exit", "for", "ftype", "goto", "if"],
  ...["md", "mkdir", "mklink", "move", "path", "pause", "popd", "prompt", "pushd", "rd"],
  ...["rem", "ren", "rename", "rmdir", "set", "setlocal", "shift", "start", "time", "title"],
  ...["type", "ver", "verify", "vol"]
]);
function commandResolvable(word, cwd, env = process.env, platform = process.platform) {
  const builtins = platform === "win32" ? CMD_SHELL_BUILTINS : POSIX_SHELL_BUILTINS;
  if (builtins.has(platform === "win32" ? word.toLowerCase() : word)) return true;
  if (/[$`*?~{(]/.test(word)) return true;
  const exts = platform === "win32" ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const isFile = (p) => {
    try {
      return statSync7(p).isFile();
    } catch {
      return false;
    }
  };
  if (/[\\/]/.test(word)) return exts.some((e) => isFile(path17.resolve(cwd, word + e)));
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":");
  if (platform === "win32") dirs.unshift(cwd);
  return dirs.some((d) => d !== "" && exts.some((e) => isFile(path17.join(d, word + e))));
}
function missingCommandWord(command, cwd) {
  for (const seg of shellSegments(command)) {
    const word = command[seg.cmd];
    if (!commandResolvable(word, cwd)) return word;
  }
  return void 0;
}
function runnerSegment(command) {
  const segments = shellSegments(command);
  const words = (seg) => command.slice(seg.cmd, seg.end).map(commandBase);
  return segments.find((seg) => {
    const w = words(seg);
    return RUNNER_BINS.test(w[0]) || w.some((t) => RUNNER_WORDS.test(t));
  }) ?? segments.find((seg) => SCRIPT_HOSTS.test(words(seg)[0])) ?? segments[0] ?? { cmd: 0, end: command.length };
}
function insertRunnerArgs(command, args) {
  if (args.length === 0) return [...command];
  const seg = runnerSegment(command);
  const hasSeparator = command.slice(seg.cmd + 1, seg.end).includes("--");
  const runnerCommand = command.slice(seg.cmd);
  const separator = isPackageManagerWrapper(runnerCommand) && commandBase(runnerCommand[0]) !== "pnpm" && !hasSeparator ? ["--"] : [];
  return [...command.slice(0, seg.end), ...separator, ...args, ...command.slice(seg.end)];
}
var USE_PROCESS_GROUP = process.platform !== "win32";
var groupLeaders = /* @__PURE__ */ new WeakSet();
function interactiveStdin() {
  return USE_PROCESS_GROUP && process.stdin.isTTY === true;
}
function processTree(pid) {
  const r = spawnSync4("ps", ["-A", "-o", "pid=", "-o", "ppid="], {
    encoding: "utf8",
    timeout: 5e3
  });
  if (r.status !== 0 || typeof r.stdout !== "string") return [pid];
  const children2 = /* @__PURE__ */ new Map();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const [c, p] = [Number(m[1]), Number(m[2])];
    const list = children2.get(p);
    if (list) list.push(c);
    else children2.set(p, [c]);
  }
  const out = [pid];
  for (let i = 0; i < out.length; i++) {
    for (const c of children2.get(out[i]) ?? []) if (!out.includes(c)) out.push(c);
  }
  return out;
}
function signalTree(child2, signal, known = []) {
  if (child2.pid === void 0) return known;
  if (groupLeaders.has(child2)) {
    try {
      process.kill(-child2.pid, signal);
      return known;
    } catch {
    }
  }
  const alive = child2.exitCode === null && child2.signalCode === null;
  const pids = [
    .../* @__PURE__ */ new Set([...alive && USE_PROCESS_GROUP ? processTree(child2.pid) : [], ...known])
  ];
  for (const pid of pids) {
    if (pid === child2.pid) continue;
    try {
      process.kill(pid, signal);
    } catch {
    }
  }
  try {
    child2.kill(signal);
  } catch {
  }
  return pids;
}
function killTree(child2, signal = "SIGTERM") {
  if (child2.pid === void 0) return;
  if (process.platform === "win32") {
    const r = spawnSync4("taskkill", ["/pid", String(child2.pid), "/T", "/F"], { stdio: "ignore" });
    if (r.error || r.status !== 0) child2.kill();
    return;
  }
  const pids = signalTree(child2, signal);
  const escalated = setTimeout(() => signalTree(child2, "SIGKILL", pids), 3e3);
  escalated.unref();
}
function interruptTree(child2, signal) {
  if (signal !== "SIGINT" || groupLeaders.has(child2) || process.platform === "win32") {
    killTree(child2, signal);
    return;
  }
  const grace = setTimeout(() => {
    if (child2.exitCode === null && child2.signalCode === null) killTree(child2, "SIGTERM");
  }, INTERRUPT_GRACE_MS);
  grace.unref();
}
var INTERRUPT_GRACE_MS = 2e3;
var SPAWN_FAILED = -2;
var SHELL_NOT_FOUND_CODES = process.platform === "win32" ? [1, 9009] : [127];
function spawnCommand(command, cwd, timeoutSeconds, currentChild, env = process.env) {
  const shellArgv = shellArgvFor(command, cwd);
  return new Promise((resolve) => {
    const done = (code) => {
      if (currentChild.ref) currentChild.ref = null;
      resolve(code);
    };
    let directNotFound = false;
    const start = (argv, useShell2) => {
      let abandoned = false;
      let timedOut = false;
      let child2;
      try {
        const ownGroup = USE_PROCESS_GROUP && !interactiveStdin();
        child2 = spawn(argv[0], argv.slice(1), {
          shell: useShell2,
          cwd,
          env,
          detached: ownGroup,
          stdio: "inherit"
        });
        if (ownGroup) groupLeaders.add(child2);
      } catch (err) {
        if (!useShell2) {
          start(shellArgv, true);
          return;
        }
        console.error(`flakefinder: failed to start command: ${err.message}`);
        done(SPAWN_FAILED);
        return;
      }
      currentChild.ref = child2;
      const timer = timeoutSeconds != null ? setTimeout(() => {
        timedOut = true;
        console.error(
          `flakefinder: attempt timed out after ${timeoutSeconds}s \u2014 killing the process tree`
        );
        killTree(child2);
      }, timeoutSeconds * 1e3) : null;
      const finish = (code) => {
        if (timer) clearTimeout(timer);
        done(timedOut ? 124 : code);
      };
      child2.on("error", (err) => {
        if (!useShell2 && (err.code === "ENOENT" || err.code === "EINVAL")) {
          abandoned = true;
          if (err.code === "ENOENT") directNotFound = true;
          if (timer) clearTimeout(timer);
          start(shellArgv, true);
          return;
        }
        if (err.code === "ENOENT") {
          console.error(
            `flakefinder: command not found: ${argv[0]} \u2014 is it installed and on PATH?`
          );
        } else {
          console.error(`flakefinder: failed to start command: ${err.message}`);
        }
        if (timer) clearTimeout(timer);
        done(SPAWN_FAILED);
      });
      child2.on("close", (code) => {
        if (abandoned) return;
        const missing = useShell2 && code !== null && SHELL_NOT_FOUND_CODES.includes(code) && !timedOut && (code !== 1 || shellSegments(command).length === 1) ? missingCommandWord(command, cwd) ?? // code 1 is also cmd.exe's ordinary failure code; only the
        // definitive 9009 may stand in for a command word we cannot
        // judge statically (a `$VAR` that expanded to nothing)
        (directNotFound && (process.platform !== "win32" || code === 9009) ? command[shellSegments(command)[0]?.cmd ?? 0] : void 0) : void 0;
        if (missing !== void 0) {
          if (timer) clearTimeout(timer);
          console.error(
            `flakefinder: command not found: ${missing} \u2014 is it installed and on PATH?`
          );
          done(SPAWN_FAILED);
          return;
        }
        finish(code ?? 1);
      });
    };
    const useShell = needsShell(command);
    start(useShell ? shellArgv : command, useShell);
  });
}
async function runLive(command, cfg, opts) {
  const cwd = path17.resolve(opts.cwd);
  const environment = executionEnvironment();
  const runId = randomUUID4();
  const storeDir = path17.resolve(cwd, cfg.storeDir);
  const { commitSha, dirtyFiles, uncertain } = detectCodeState(cwd, [
    ...[
      "history.jsonl",
      "history.jsonl.lock",
      "history.jsonl.tmp",
      PENDING_CI_DIR,
      "verdicts-snapshot.json",
      "action-baseline.json",
      "action-streams",
      "ci-baselines"
    ].map((name) => path17.join(storeDir, name)),
    cfg.quarantineFile,
    "flakefinder.config.json",
    ...discoverReportFiles(cwd, cfg.reports)
  ]);
  if (uncertain)
    console.warn(
      "flakefinder: could not verify the Git code state \u2014 recording without a commit SHA"
    );
  if (dirtyFiles.length > 0 && commitSha) {
    console.log(
      `flakefinder: working tree has uncommitted changes (${dirtyFiles.length} file(s)) \u2014 recording code state ${commitSha.replace(/^([0-9a-f]{7})[0-9a-f]*/, "$1")}, distinct from HEAD`
    );
  }
  const runner = cfg.runner === "auto" ? detectRunner(cwd) : cfg.runner;
  let quarantineFlags = [];
  let quarantinedNames = [];
  let quarantinedIds = /* @__PURE__ */ new Set();
  const exclusionKind = runnerCatalog[runner].quarantine;
  if (opts.applyQuarantine) {
    const entries = loadQuarantine(path17.resolve(cwd, cfg.quarantineFile));
    quarantinedIds = new Set(entries.map((e) => e.testId));
    if (exclusionKind !== "none") {
      if (entries.length > 0) {
        if (exclusionKind === "names") {
          const runs = new HistoryStore(storeDir, opts.onStoreWarning).runs();
          const ambiguous = ambiguousQuarantineName(
            entries.map((e) => e.name),
            runs
          );
          if (ambiguous !== void 0) {
            throw new Error(
              `quarantine cannot exclude ${JSON.stringify(ambiguous)} in only one file or report scope with ${runner}; remove the entry or run with --no-quarantine`
            );
          }
        }
        quarantineFlags = exclusionArgs(runner, entries, cwd);
        quarantinedNames = entries.map((e) => e.name);
        console.log(
          `flakefinder: quarantine active \u2014 excluding ${entries.length} quarantined test(s) via runner flags`
        );
      }
    } else {
      if (entries.length > 0) {
        console.log(
          `flakefinder: quarantine has entries but runner "${runner}" has no per-test exclusion \u2014 report only`
        );
      }
    }
  }
  if (cfg.reports.length === 0) {
    console.warn(
      `flakefinder: no report globs configured \u2014 per-test detection disabled. Run ${"`flakefinder init`"} to set up report parsing.`
    );
  }
  const attempts = [];
  const usedReportFiles = /* @__PURE__ */ new Set();
  const exitCodes = [];
  let snapshot = snapshotReports(cwd, cfg);
  const maxAttempts = Math.max(1, opts.retries + 1);
  const currentChild = { ref: null };
  let interrupted = false;
  let warnedSelectorClash = false;
  let notedSelectorMerge = false;
  const adapter = createAttemptAdapter(runner, command, cwd, quarantineFlags);
  const onInterrupt = (signal) => {
    interrupted = true;
    if (currentChild.ref) interruptTree(currentChild.ref, signal);
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const previous = attempt > 1 && cfg.retryMode !== "full" ? attempts.filter((record) => record.attempt === attempt - 1) : void 0;
      const failed = previous && failedNamesOf(reconcileReportResults(previous)).filter(
        (name) => !quarantinedNames.includes(name)
      );
      const prepared = adapter.prepare(failed, quarantinedNames, cfg.retryMode);
      if (prepared.warning) console.warn(prepared.warning);
      let extraArgs = prepared.args;
      const note = prepared.note;
      const merged = mergeUserSelector(command, extraArgs);
      if (merged.userPatterns.length > 0 && !notedSelectorMerge) {
        notedSelectorMerge = true;
        console.log(
          `flakefinder: combined your own ${extraArgs[0]} filter with flakefinder's selector (both must match)`
        );
      }
      const runCommand = merged.command;
      extraArgs = merged.extraArgs;
      if (!warnedSelectorClash && userSelectorClash(runCommand, extraArgs)) {
        warnedSelectorClash = true;
        console.warn(
          `flakefinder: your command already passes a name selector; flakefinder's injected ${extraArgs[0]} (quarantine exclusion / targeted re-run) is appended after it and most runners keep only the LAST one \u2014 combine them yourself or use --no-quarantine / --retry-mode full`
        );
      }
      const built = insertRunnerArgs(runCommand, extraArgs);
      const attemptLine = `flakefinder: attempt ${attempt}/${maxAttempts}${note ? ` (${note})` : ""} \u2192 ${truncateForLog(built.join(" "))}`;
      console.log(opts.color ? `\x1B[2m${attemptLine}\x1B[0m` : attemptLine);
      let code = await spawnCommand(built, cwd, cfg.timeoutSeconds, currentChild, prepared.env);
      if (code === SPAWN_FAILED) {
        if (attempt === 1) {
          return {
            attempts: [],
            finalExitCode: 2,
            verdicts: [],
            usedReportFiles: [],
            suiteFlake: false
          };
        }
        code = 1;
        exitCodes.push(code);
        break;
      }
      if (code === 127 || code === 9009) {
        console.error(
          `flakefinder: exit ${code} usually means the command was not found \u2014 check spelling and PATH`
        );
      }
      exitCodes.push(code);
      const after = snapshotReports(cwd, cfg);
      const changedFiles = [];
      for (const [file, stamp] of after) {
        const prev = snapshot.get(file);
        if (prev !== void 0 && prev.mtimeMs === stamp.mtimeMs && prev.size === stamp.size && prev.sha === stamp.sha) {
          continue;
        }
        changedFiles.push(file);
      }
      const batch = ingestReports(changedFiles, {
        cwd,
        env: { FLAKEFINDER_ENVIRONMENT: environment },
        reportScopes: cfg.reportScopes,
        runId,
        attempt,
        source: "live",
        commitSha
      });
      for (const diagnostic of batch.diagnostics) {
        if (diagnostic.kind !== "empty") {
          console.warn(`flakefinder: ${reportDiagnosticMessage(diagnostic, true)}`);
        }
      }
      for (const { file, record } of batch.reports) {
        attempts.push(record);
        usedReportFiles.add(file);
      }
      snapshot = after;
      if (interrupted) break;
      if (code === 0) break;
    }
  } finally {
    adapter.cleanup();
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
  const store = new HistoryStore(storeDir, opts.onStoreWarning);
  const observed = attempts.filter((record) => record.results.length > 0);
  store.appendBatch(observed);
  if (observed.length > 0) store.prune(cfg.maxRuns);
  const environmentRuns = store.runs().filter((record) => record.environment === environment);
  const all = classifyAll(
    environmentRuns,
    cfg,
    (message) => console.warn(`flakefinder: ${message}`)
  );
  const invocationIds = new Set(attempts.flatMap((r) => r.results.map((t) => t.testId)));
  const verdicts = all.filter((v) => invocationIds.has(v.testId));
  const suiteFlake = invocationIds.size === 0 && exitCodes.some((c) => c === 0) && exitCodes.some((c) => c !== 0);
  if (suiteFlake) {
    console.warn(
      "flakefinder: no usable test results \u2014 suite-level verdict only (exits varied across attempts)."
    );
  }
  const lastExit = exitCodes[exitCodes.length - 1] ?? 1;
  const lastRealStatus = /* @__PURE__ */ new Map();
  for (const record of reconcileReportResults(
    [...attempts].sort((a, b) => a.attempt - b.attempt)
  )) {
    for (const test of record.results) {
      const status = executedOutcome(test);
      if (status !== void 0 && status !== "skip") lastRealStatus.set(test.testId, status);
    }
  }
  const gated = verdicts.filter(
    (v) => lastRealStatus.has(v.testId) && !quarantinedIds.has(v.testId)
  );
  const deterministicFail = gated.some((v) => {
    const last = lastRealStatus.get(v.testId);
    return (v.classification === "failing" || v.classification === "new-failure") && (last === "fail" || last === "error");
  });
  let finalExitCode = deterministicFail || lastExit !== 0 ? 1 : 0;
  if (cfg.failOnFlakes && (gated.some(isFlakyVerdict) || suiteFlake)) {
    finalExitCode = 1;
  }
  if (interrupted) finalExitCode = 130;
  return {
    attempts,
    finalExitCode,
    verdicts,
    usedReportFiles: [...usedReportFiles],
    suiteFlake
  };
}
var SELECTOR_ALIASES = {
  "-t": ["-t", "--testNamePattern"],
  "-run": ["-run", "--run"]
};
function mergeUserSelector(command, extraArgs) {
  const unchanged = { command, extraArgs, userPatterns: [] };
  const flag = extraArgs[0];
  const ours = extraArgs[1];
  if (flag !== "-t" || ours === void 0 || !ours.startsWith("^")) {
    return unchanged;
  }
  const aliases = SELECTOR_ALIASES[flag];
  const { cmd, end } = runnerSegment(command);
  const kept = command.slice(0, cmd + 1);
  const userPatterns = [];
  for (let i = cmd + 1; i < end; i++) {
    const t = command[i];
    const alias = aliases.find((a) => t === a || t.startsWith(`${a}=`));
    if (!alias) {
      kept.push(t);
      continue;
    }
    let value;
    if (t === alias) {
      value = command[i + 1];
      if (value === void 0 || i + 1 >= end) {
        kept.push(t);
        continue;
      }
      i++;
    } else {
      value = t.slice(alias.length + 1);
    }
    userPatterns.push(value);
  }
  if (userPatterns.length === 0) return unchanged;
  const lookaheads = userPatterns.map((p) => `(?=[\\s\\S]*?(?:${p}))`).join("");
  return {
    command: [...kept, ...command.slice(end)],
    extraArgs: [flag, `^${lookaheads}${ours.slice(1)}`, ...extraArgs.slice(2)],
    userPatterns
  };
}
function userSelectorClash(command, extraArgs) {
  const aliases = SELECTOR_ALIASES[extraArgs[0] ?? ""];
  if (!aliases) return false;
  const { cmd, end } = runnerSegment(command);
  const segment = command.slice(cmd + 1, end);
  return segment.some((t) => aliases.some((a) => t === a || t.startsWith(`${a}=`)));
}
function loadQuarantine(file) {
  try {
    return new QuarantineManager(file).active();
  } catch (err) {
    console.warn(
      `flakefinder: ${err.message} \u2014 running WITHOUT quarantine exclusions (see \`flakefinder doctor\`)`
    );
    return [];
  }
}
function truncateForLog(line, max = 400) {
  return line.length <= max ? line : `${line.slice(0, max)}\u2026 (+${line.length - max} chars)`;
}
function isPackageManagerWrapper(command) {
  const first = commandBase(command[0] ?? "");
  return first === "npm" || first === "yarn" || first === "pnpm" || first === "bun";
}
var POSIX_SAFE = /^[A-Za-z0-9_\-+=.,/:@%]+$/;
var CMD_SAFE = /^[A-Za-z0-9_\-+./:@]+$/;
var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function shellQuote(s, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform === "win32") {
    if (CMD_SAFE.test(s)) return s;
    let a = s.replace(/(\\*)"/g, '$1$1\\"');
    a = a.replace(/(\\*)$/, "$1$1");
    a = `"${a}"`.replace(CMD_META, "^$1");
    return opts.doubleEscape ? a.replace(CMD_META, "^$1") : a;
  }
  if (POSIX_SAFE.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
function isControlOperator(token) {
  return /^(?:\|\|?|\|&|&&?|;)$/.test(token);
}
function takesRedirectTarget(token) {
  return isShellOperator(token) && !isControlOperator(token) && !/&(?:\d+|-)$/.test(token);
}
function isBatchCommand(cmd, cwd, env = process.env) {
  if (/\.(?:cmd|bat)$/i.test(cmd)) return true;
  if (path17.extname(cmd) !== "") return false;
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const hasDir = /[\\/]/.test(cmd);
  const dirs = hasDir ? [""] : [cwd, ...(env.PATH ?? env.Path ?? "").split(";").filter(Boolean)];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = dir ? path17.join(dir, cmd + ext) : path17.resolve(cwd, cmd + ext);
      if (existsSync7(candidate)) return /^\.(?:cmd|bat)$/i.test(ext);
    }
  }
  return false;
}
function shellArgvFor(command, cwd, platform = process.platform) {
  if (platform !== "win32") {
    return command.map((t) => isShellOperator(t) ? t : shellQuote(t, { platform }));
  }
  const out = [];
  let expectCommand = true;
  let redirectTarget = false;
  let batch = false;
  for (const t of command) {
    if (isShellOperator(t)) {
      out.push(t);
      if (isControlOperator(t)) expectCommand = true;
      redirectTarget = takesRedirectTarget(t);
      continue;
    }
    if (redirectTarget) {
      out.push(shellQuote(t, { platform }));
      redirectTarget = false;
    } else if (expectCommand) {
      batch = isBatchCommand(t, cwd);
      out.push(shellQuote(t, { platform }));
      expectCommand = false;
    } else {
      out.push(shellQuote(t, { platform, doubleEscape: batch }));
    }
  }
  return out;
}

// src/cli/commands/run.ts
var RETRIES_MAX = 10;
function registerRun(program, globals, setExitCode) {
  program.command("run").description("run a test command with automatic retry-based flake detection").allowUnknownOption().option("-R, --retries <n>", "extra attempts after the first (default: config.liveRetries)").option("--fail-on-flake", "exit non-zero when flakes (not just failures) are detected").option("--no-quarantine", "run everything, ignoring the quarantine list").option(
    "--retry-mode <mode>",
    "auto (targeted re-runs when possible) | failed (force targeted) | full (always re-run everything)"
  ).option(
    "--timeout <seconds>",
    "kill the attempt after N seconds (default: config timeoutSeconds, itself unlimited)"
  ).argument("<command...>", "the test command, placed after --").action(
    async (command, opts) => {
      const g = globals();
      let retries;
      if (opts.retries != null) {
        const n = flagInt("run -R/--retries", opts.retries, 0, RETRIES_MAX);
        if (n === null) {
          setExitCode(2);
          return;
        }
        retries = n;
      }
      if (opts.retryMode != null && !["auto", "failed", "full"].includes(opts.retryMode)) {
        console.error(
          `flakefinder: --retry-mode must be auto|failed|full (got "${opts.retryMode}")`
        );
        setExitCode(2);
        return;
      }
      const overrides = {};
      if (opts.failOnFlake) overrides.failOnFlakes = true;
      if (retries != null) overrides.liveRetries = retries;
      if (opts.retryMode != null) {
        overrides.retryMode = opts.retryMode;
      }
      if (opts.timeout != null) {
        const seconds = flagInt(
          "run --timeout",
          opts.timeout,
          1,
          TIMEOUT_MAX_SECONDS,
          " (seconds)"
        );
        if (seconds === null) {
          setExitCode(2);
          return;
        }
        overrides.timeoutSeconds = seconds;
      }
      const cfg = resolveCfg(g, overrides);
      const storeWarnings = [];
      const color = shouldColor(g.color, process.stdout);
      const result = await runLive(command, cfg, {
        retries: retries ?? cfg.liveRetries,
        cwd: g.cwd,
        applyQuarantine: opts.quarantine !== false,
        color,
        onStoreWarning: (warning) => storeWarnings.push(warning)
      });
      const printRunStoreWarnings = () => {
        for (const w of new Set(storeWarnings)) console.warn(`flakefinder: ${w}`);
      };
      if (result.finalExitCode === 2 && result.attempts.length === 0) {
        printRunStoreWarnings();
        setExitCode(2);
        return;
      }
      console.log(
        renderTerminal(result.verdicts, {
          color,
          flakesOnly: false
        })
      );
      printRunStoreWarnings();
      setExitCode(result.finalExitCode);
    }
  );
}

// src/cli/open.ts
import { spawn as spawn2 } from "child_process";
var OPEN_PATH_ENV = "FLAKEFINDER_OPEN_PATH";
function browserCommand(file, platform) {
  const base = { detached: true, stdio: "ignore" };
  if (platform === "win32") {
    return {
      command: "cmd.exe",
      args: ["/d", "/v:off", "/c", `start "" "%${OPEN_PATH_ENV}%"`],
      options: {
        ...base,
        windowsHide: true,
        windowsVerbatimArguments: true,
        env: { ...process.env, [OPEN_PATH_ENV]: file }
      }
    };
  }
  if (platform === "darwin") return { command: "open", args: [file], options: base };
  return { command: "xdg-open", args: [file], options: base };
}
function openInBrowser(file, warn = (m) => console.warn(m), platform = process.platform) {
  const { command, args, options } = browserCommand(file, platform);
  const hint = `open ${file} manually`;
  try {
    const child2 = spawn2(command, args, options);
    child2.on("error", (err) => {
      warn(`flakefinder: could not open a browser (${command}: ${err.message}) \u2014 ${hint}`);
    });
    child2.unref();
  } catch (err) {
    warn(`flakefinder: could not open a browser (${err.message}) \u2014 ${hint}`);
  }
}

// src/cli/report-formats.ts
var PROBLEM_ALWAYS = [
  "flaky-confirmed",
  "flaky-retry",
  "failing",
  "new-failure"
];
var reportFormats = /* @__PURE__ */ new Map([
  [
    "table",
    ({ verdicts, color, flakesOnly, allRows, threshold }) => renderTerminal(verdicts, { color, flakesOnly, allRows, threshold })
  ],
  ["json", ({ verdicts, cfg, asOf }) => renderJson(verdicts, cfg, asOf)],
  [
    "md",
    ({ verdicts, allRows, threshold }) => {
      const rows = threshold === void 0 ? verdicts : verdicts.filter(
        (v) => PROBLEM_ALWAYS.includes(v.classification) || v.classification === "flaky-suspected" && v.flakeScore >= threshold
      );
      return renderMarkdown(rows, { flakesOnly: !allRows, allRows });
    }
  ]
]);
var reportFormatNames = [...reportFormats.keys()];

// src/cli/index.ts
function checkCwd(dir) {
  let isDir = false;
  try {
    isDir = statSync8(dir).isDirectory();
  } catch {
    throw new Error(`--cwd ${dir} does not exist`);
  }
  if (!isDir) throw new Error(`--cwd ${dir} is not a directory`);
}
function hasCommand(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config" || a === "--cwd") {
      if (i + 1 === argv.length) return true;
      i++;
      continue;
    }
    if (a.startsWith("--config=") || a.startsWith("--cwd=") || a === "--no-color") continue;
    return true;
  }
  return false;
}
async function main(argv) {
  let exitCode = 0;
  const setExitCode = (code) => {
    exitCode = code;
  };
  const program = new Command();
  program.name("flakefinder").description("Detect, track, and quarantine flaky tests \u2014 locally and in CI.").version(FLAKEFINDER_VERSION).option("--config <path>", "explicit path to flakefinder.config.json").option("--cwd <dir>", "working directory (where config/reports live; default: .)").option(
    "--no-color",
    "disable ANSI colors (also off with NO_COLOR or when output is not a terminal)"
  ).exitOverride().hook("preAction", () => {
    checkCwd(globals().cwd);
  });
  const globals = () => {
    const o = program.opts();
    return { config: o.config, cwd: path18.resolve(o.cwd ?? "."), color: o.color !== false };
  };
  program.command("init").description("detect your test runner and create flakefinder.config.json").option("--force", "overwrite an existing config").option(
    "--runner <runner>",
    "explicit runner: pytest|jest|mocha|go|generic (auto = detect, the default)"
  ).action((opts) => {
    const g = globals();
    const RUNNERS = RUNNER_NAMES;
    if (opts.runner != null && !RUNNERS.includes(opts.runner)) {
      console.error(
        `flakefinder: --runner must be one of ${RUNNERS.join("|")} (got "${opts.runner}")`
      );
      exitCode = 2;
      return;
    }
    const explicit = opts.runner === "auto" ? void 0 : opts.runner;
    const runner = explicit ?? detectRunner(g.cwd);
    if (runner === "generic" && !explicit) {
      console.error(
        "flakefinder: could not detect a test runner \u2014 re-run with --runner <pytest|jest|mocha|go|generic>"
      );
      exitCode = 2;
      return;
    }
    const configPath = path18.join(g.cwd, CONFIG_FILE_NAME);
    if (existsSync8(configPath) && !opts.force) {
      console.error(`flakefinder: ${configPath} already exists (use --force to overwrite)`);
      exitCode = 2;
      return;
    }
    const cfg = { reports: [...runnerCatalog[runner].reports], runner };
    writeFileSync7(configPath, `${JSON.stringify(cfg, null, 2)}
`, "utf8");
    console.log(`created ${configPath} (runner: ${runner})`);
    console.log(
      `
next step \u2014 make your runner emit machine-readable reports:
${runnerCatalog[runner].hint}`
    );
  });
  registerRun(program, globals, setExitCode);
  registerIngest(program, globals, setExitCode);
  program.command("report").description("show flake verdicts from accumulated history").option("--format <fmt>", reportFormatNames.join(" | "), "table").option("--flakes-only", "problem classes only").option("--all", "include passing/skipped/gone entries").option("--threshold <n>", "minimum score for suspected flakes", void 0).option("--as-of <timestamp>", "use retained history and score it at an ISO 8601 timestamp").action((opts) => {
    const g = globals();
    const render = reportFormats.get(opts.format);
    if (!render) {
      console.error(
        `flakefinder: unknown format "${escapeControlChars(opts.format)}" (${reportFormatNames.join("|")})`
      );
      exitCode = 2;
      return;
    }
    let threshold;
    if (opts.threshold != null) {
      const n = flagInt("report --threshold", opts.threshold, 0, 100);
      if (n === null) {
        exitCode = 2;
        return;
      }
      threshold = n;
    }
    const asOf = opts.asOf === void 0 ? void 0 : parseIsoTimestamp(opts.asOf);
    if (opts.asOf !== void 0 && asOf === void 0) {
      console.error("flakefinder: report --as-of needs an ISO 8601 timestamp with a timezone");
      exitCode = 2;
      return;
    }
    const cfg = resolveCfg(g);
    const store = storeFor(g, cfg);
    const runs = store.runs();
    const verdicts = classifyAll(
      asOf === void 0 ? runs : runs.filter((run) => Date.parse(run.timestamp) <= asOf),
      cfg,
      (message) => console.warn(`flakefinder: ${message}`),
      asOf
    );
    printStoreWarnings(store);
    console.log(
      render({
        verdicts,
        cfg,
        asOf,
        color: shouldColor(g.color, process.stdout),
        flakesOnly: opts.flakesOnly === true,
        allRows: opts.all === true,
        threshold: opts.all === true ? void 0 : threshold ?? cfg.flakeScoreThreshold
      })
    );
  });
  program.command("html").description("generate the self-contained HTML dashboard").option("-o, --out <file>", "output file", "flakefinder-report.html").option("--open", "open the dashboard in your browser").action((opts) => {
    const g = globals();
    if (opts.out.trim() === "") {
      console.error("flakefinder: html -o/--out needs a file path (got an empty string)");
      exitCode = 2;
      return;
    }
    const cfg = resolveCfg(g);
    const store = storeFor(g, cfg);
    const verdicts = classifyAll(
      store.runs(),
      cfg,
      (message) => console.warn(`flakefinder: ${message}`)
    );
    printStoreWarnings(store);
    const runs = summarizeRuns(store.runs(), 50);
    const html = renderDashboard({
      generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      flakefinderVersion: FLAKEFINDER_VERSION,
      verdicts,
      runs
    });
    const out = path18.resolve(g.cwd, opts.out);
    try {
      mkdirSync4(path18.dirname(out), { recursive: true });
      writeFileSync7(out, html, "utf8");
    } catch (err) {
      const e = err;
      console.error(
        `flakefinder: cannot write the dashboard to ${out}${e.code === "EISDIR" ? " \u2014 it is a directory" : ` (${e.code ?? e.message})`}`
      );
      exitCode = 2;
      return;
    }
    console.log(
      `dashboard written \u2192 ${out} (${verdicts.length} tests, ${runs.length} ${runs.length === 1 ? "run" : "runs"})`
    );
    if (opts.open) openInBrowser(out);
  });
  registerQuarantine(program, globals, setExitCode);
  registerCi(program, globals, setExitCode);
  program.command("doctor").description("check the setup: config, runner, reports, history, git, quarantine").action(() => {
    const g = globals();
    const { lines, ok } = runDoctor(g.cwd, { configPath: g.config });
    const tag = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]", info: "[info]" };
    const color = shouldColor(g.color, process.stdout);
    for (const line of lines) {
      const code = line.status === "fail" ? "31" : line.status === "warn" ? "33" : null;
      const paint = (s) => color && code ? `\x1B[${code}m${s}\x1B[0m` : s;
      console.log(`${paint(tag[line.status])} ${line.message}`);
      if (line.hint) console.log(`        ${paint("\u2192")} ${line.hint}`);
    }
    console.log(ok ? "" : "doctor: problems found (see FAIL lines above)");
    exitCode = ok ? 0 : 1;
  });
  program.helpCommand(false);
  program.command("help").description("display help for a command (or for flakefinder)").argument("[command]", "the command to describe").action((name) => {
    if (name == null) {
      program.outputHelp();
      return;
    }
    const sub = program.commands.find((c) => c.name() === name || c.aliases().includes(name));
    if (!sub) {
      console.error(
        `flakefinder: unknown command "${escapeControlChars(name)}" \u2014 run "flakefinder help" for the list`
      );
      exitCode = 2;
      return;
    }
    sub.outputHelp();
  });
  program.command("version").description("print the flakefinder version").action(() => {
    console.log(FLAKEFINDER_VERSION);
  });
  if (!hasCommand(argv)) {
    program.outputHelp();
    return 0;
  }
  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (err) {
    const e = err;
    if (e.code === "commander.help" || e.code === "commander.version" || e.code === "commander.helpDisplayed") {
      return 0;
    }
    if (e.code?.startsWith("commander.")) return 2;
    console.error(`flakefinder: ${e.message ?? "unknown error"}`);
    return 2;
  }
  return exitCode;
}

// src/cli/entry.ts
main(process.argv.slice(2)).then((code) => {
  if (code !== 0) process.exitCode = code;
}).catch((err) => {
  console.error(`flakefinder: ${err.message}`);
  process.exitCode = 2;
});
