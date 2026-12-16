import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FAKE_FORGE_BANNER,
  FAKE_FORGE_CONTROLS_KEY,
} from "../src/testing/fake-forge/fake-forge-factory";
import {
  computeBuildId,
  parsePrecacheManifest,
} from "./precache-manifest";
import { buildModeFacts, FAKE_ANALYTICS_ENDPOINT } from "./build-mode";
import {
  ANDROID_VISIT_NEEDLES,
  IOS_VISIT_NEEDLES,
  LINUX_VISIT_NEEDLES,
  NATIVE_CORE_NEEDLES,
  PROD_LEAK_NEEDLES,
} from "./bundle-needles";
import { buildCsp, inlineScriptHashes, type CspTarget } from "./csp";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "../src/testing/fake-forge/fake-native-storage";
import { LARGE_TREE_REPO_KEY } from "../src/testing/sample-notes-repo/large-tree-source";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

async function findOccurrences(
  dir: string,
  needles: readonly string[],
): Promise<Array<{ readonly file: string; readonly needle: string }>> {
  const files = await collectFiles(dir);
  const hits: Array<{ readonly file: string; readonly needle: string }> = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const needle of needles) {
      if (text.includes(needle)) {
        hits.push({ file, needle });
      }
    }
  }
  return hits;
}

interface ManifestImage {
  readonly src: string;
}

interface WebManifest {
  readonly icons?: readonly ManifestImage[];
  readonly screenshots?: readonly ManifestImage[];
  readonly shortcuts?: ReadonlyArray<{ readonly icons?: readonly ManifestImage[] }>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function linkHrefs(html: string, rel: string): string[] {
  const hrefs: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
    if (tag.includes(`rel="${rel}"`)) {
      const href = tag.match(/\shref="([^"]+)"/)?.[1];
      if (href !== undefined) {
        hrefs.push(href);
      }
    }
  }
  return hrefs;
}

async function findManifestProblems(
  distDir: string,
  label: string,
): Promise<string[]> {
  const manifestPath = join(distDir, "manifest.webmanifest");
  if (!(await exists(manifestPath))) {
    return [`${label}/manifest.webmanifest is missing`];
  }
  let manifest: WebManifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8")) as WebManifest;
  } catch {
    return [`${label}/manifest.webmanifest is not valid JSON`];
  }

  const problems: string[] = [];
  const references: Array<{ readonly from: string; readonly src: string }> = [
    ...(manifest.icons ?? []),
    ...(manifest.screenshots ?? []),
    ...(manifest.shortcuts ?? []).flatMap((shortcut) => shortcut.icons ?? []),
  ].map(({ src }) => ({ from: `${label}/manifest.webmanifest`, src }));

  const html = await readFile(join(distDir, "index.html"), "utf8");
  for (const rel of ["manifest", "apple-touch-icon"]) {
    const hrefs = linkHrefs(html, rel);
    if (hrefs.length === 0) {
      problems.push(`${label}/index.html has no rel="${rel}" link`);
    }
    references.push(
      ...hrefs.map((src) => ({ from: `${label}/index.html`, src })),
    );
  }

  for (const { from, src } of references) {
    const target = resolve(distDir, src);
    if (!(await exists(target))) {
      problems.push(`${from} references ${src}, but ${target} is missing`);
    }
  }
  return problems;
}

async function findServiceWorkerProblems(
  outDir: string,
  label: string,
): Promise<{ readonly problems: string[]; readonly fileCount: number | null }> {
  const swPath = join(outDir, "sw.js");
  if (!(await exists(swPath))) {
    return { problems: [`${label}/sw.js is missing`], fileCount: null };
  }
  const sw = await readFile(swPath);

  const killSwitchPath = join(rootDir, "public", "sw.js");
  if (await exists(killSwitchPath)) {
    const killSwitch = await readFile(killSwitchPath);
    return {
      problems: sw.equals(killSwitch)
        ? []
        : [
            `${label}/sw.js differs from public/sw.js, which must be shipped unchanged`,
          ],
      fileCount: null,
    };
  }

  const manifest = parsePrecacheManifest(sw.toString("utf8"));
  if (manifest === null) {
    return {
      problems: [`${label}/sw.js has no valid precache manifest`],
      fileCount: null,
    };
  }

  const problems: string[] = [];
  const listed = new Set(manifest.files);
  const emitted = new Set(
    (await collectFiles(outDir))
      .map((file) => relative(outDir, file).split("\\").join("/"))
      .filter((file) => file !== "sw.js"),
  );
  for (const file of [...emitted].sort()) {
    if (!listed.has(file)) {
      problems.push(`${label}/sw.js precache list is missing emitted file ${file}`);
    }
  }
  for (const file of [...listed].sort()) {
    if (!emitted.has(file)) {
      problems.push(`${label}/sw.js precache list contains ${file}, which was not emitted`);
    }
  }

  const required = ["index.html", "manifest.webmanifest"];
  try {
    const webManifest = JSON.parse(
      await readFile(join(outDir, "manifest.webmanifest"), "utf8"),
    ) as WebManifest;
    for (const { src } of webManifest.icons ?? []) {
      required.push(relative(outDir, resolve(outDir, src)).split("\\").join("/"));
    }
  } catch {
    problems.push(`${label}/manifest.webmanifest cannot be read to check its icons`);
  }
  for (const file of required) {
    if (!listed.has(file)) {
      problems.push(`${label}/sw.js precache list does not include ${file}`);
    }
  }

  const contents: Array<{ path: string; content: Uint8Array }> = [];
  for (const path of manifest.files) {
    if (emitted.has(path)) {
      contents.push({ path, content: await readFile(join(outDir, path)) });
    }
  }
  const actualBuildId = computeBuildId(contents);
  if (problems.length === 0 && actualBuildId !== manifest.buildId) {
    problems.push(
      `${label}/sw.js build id ${manifest.buildId} does not match the files on disk (${actualBuildId})`,
    );
  }
  return { problems, fileCount: manifest.files.length };
}

const LANDING_TEXT_BUDGET_BYTES = 45_056;
const PRIVACY_TEXT_BUDGET_BYTES = 20_480;
const PRIVACY_PAGE = "privacy.html";
const LANDING_PAGES = ["index.html", PRIVACY_PAGE] as const;
const LANDING_PNG_BUDGET_BYTES = 409_600;

function toPosix(path: string): string {
  return path.split("\\").join("/");
}

function readCspMeta(html: string): string | undefined {
  return html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1];
}

async function findExactCspProblems(
  htmlPath: string,
  label: string,
  target: CspTarget,
  mode: string,
): Promise<string[]> {
  const file = `${label}/${basename(htmlPath)}`;
  if (!(await exists(htmlPath))) {
    return [`${file} is missing`];
  }
  const html = await readFile(htmlPath, "utf8");
  const policy = readCspMeta(html);
  if (policy === undefined) {
    return [`${file} has no Content-Security-Policy meta tag`];
  }
  const expected = buildCsp(
    target,
    inlineScriptHashes(html),
    buildModeFacts(mode),
  );
  return policy === expected
    ? []
    : [
        `${file} CSP does not match the expected ${target} policy\n    expected: ${expected}\n    actual:   ${policy}`,
      ];
}

async function findLandingProblems(
  siteDir: string,
  name: string,
  mode: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const page of LANDING_PAGES) {
    const htmlPath = join(siteDir, page);
    if (!(await exists(htmlPath))) {
      problems.push(`${name}/${page} is missing`);
      continue;
    }
    const html = await readFile(htmlPath, "utf8");
    const cspTags = html.match(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/g,
    );
    if (cspTags === null || cspTags.length !== 1) {
      problems.push(
        `${name}/${page} must contain exactly one Content-Security-Policy meta tag, found ${cspTags?.length ?? 0}`,
      );
    } else {
      problems.push(
        ...(await findExactCspProblems(htmlPath, name, "landing", mode)),
      );
    }
    if (linkHrefs(html, "manifest").length > 0) {
      problems.push(`${name}/${page} has a rel="manifest" link`);
    }
  }
  if (!(await exists(join(siteDir, "social.png")))) {
    problems.push(`${name}/social.png is missing`);
  }

  for (const leaked of ["manifest.webmanifest", "icons"]) {
    if (await exists(join(siteDir, leaked))) {
      problems.push(`${name}/${leaked} exists; app files belong under ${name}/app/`);
    }
  }
  return problems;
}

async function findLandingBudgetProblems(
  siteDir: string,
  name: string,
): Promise<{
  readonly problems: string[];
  readonly textBytes: number;
  readonly privacyBytes: number;
}> {
  const problems: string[] = [];
  let textBytes = 0;
  let privacyBytes = 0;
  for (const file of await collectFiles(siteDir)) {
    const rel = toPosix(relative(siteDir, file));
    if (rel.startsWith("app/")) {
      continue;
    }
    const { size } = await stat(file);
    if (rel === PRIVACY_PAGE) {
      privacyBytes = size;
    } else if (/\.(html|css|js)$/.test(rel)) {
      textBytes += size;
    } else if (rel.endsWith(".png") && size > LANDING_PNG_BUDGET_BYTES) {
      problems.push(
        `${name}/${rel} is ${size} bytes, over the ${LANDING_PNG_BUDGET_BYTES} byte image budget`,
      );
    }
  }
  if (textBytes > LANDING_TEXT_BUDGET_BYTES) {
    problems.push(
      `landing html, css and js in ${name}/ total ${textBytes} bytes, over the ${LANDING_TEXT_BUDGET_BYTES} byte budget`,
    );
  }
  if (privacyBytes > PRIVACY_TEXT_BUDGET_BYTES) {
    problems.push(
      `${name}/${PRIVACY_PAGE} is ${privacyBytes} bytes, over the ${PRIVACY_TEXT_BUDGET_BYTES} byte budget`,
    );
  }
  return { problems, textBytes, privacyBytes };
}

async function findEndpointProblems(
  distDir: string,
  fakeDistDir: string,
): Promise<string[]> {
  const endpoint = buildModeFacts("production").analyticsEndpoint;
  if (endpoint === null) {
    return [];
  }
  const problems: string[] = [];
  for (const [name, assetsDir] of [
    ["landing page", join(distDir, "assets")],
    ["app", join(distDir, "app", "assets")],
  ] as const) {
    if ((await findOccurrences(assetsDir, [endpoint])).length === 0) {
      problems.push(`The production ${name} never sends visits to ${endpoint}`);
    }
  }
  for (const hit of await findOccurrences(fakeDistDir, [endpoint])) {
    problems.push(
      `The fake build sends visits to the production endpoint: "${hit.needle}" found in ${hit.file}`,
    );
  }
  return problems;
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const distDir = join(rootDir, "dist");
  const fakeDistDir = join(rootDir, "dist-fake");

  const forbiddenInProd = await findOccurrences(distDir, PROD_LEAK_NEEDLES);
  if (forbiddenInProd.length > 0) {
    for (const hit of forbiddenInProd) {
      console.error(
        `dist/ leaks fake forge fixture data: "${hit.needle}" found in ${hit.file}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  const fakeHits = await findOccurrences(fakeDistDir, [
    FAKE_FORGE_BANNER,
    FAKE_FORGE_CONTROLS_KEY,
    LARGE_TREE_REPO_KEY,
    FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
    new URL(FAKE_ANALYTICS_ENDPOINT).hostname,
  ]);
  if (!fakeHits.some((hit) => hit.needle === new URL(FAKE_ANALYTICS_ENDPOINT).hostname)) {
    console.error(
      `dist-fake/ does not contain the fake analytics host ("${new URL(FAKE_ANALYTICS_ENDPOINT).hostname}"); the check cannot prove it can detect a leak`,
    );
    process.exitCode = 1;
    return;
  }

  if (!fakeHits.some((hit) => hit.needle === FAKE_FORGE_BANNER)) {
    console.error(
      `dist-fake/ does not contain the test-mode banner ("${FAKE_FORGE_BANNER}"); the check cannot prove it can detect a leak`,
    );
    process.exitCode = 1;
    return;
  }

  if (!fakeHits.some((hit) => hit.needle === FAKE_FORGE_CONTROLS_KEY)) {
    console.error(
      `dist-fake/ does not contain the test controls key ("${FAKE_FORGE_CONTROLS_KEY}"); the check cannot prove it can detect a leak`,
    );
    process.exitCode = 1;
    return;
  }

  if (!fakeHits.some((hit) => hit.needle === LARGE_TREE_REPO_KEY)) {
    console.error(
      `dist-fake/ does not contain the large tree fixture key ("${LARGE_TREE_REPO_KEY}"); the check cannot prove it can detect a leak`,
    );
    process.exitCode = 1;
    return;
  }

  if (!fakeHits.some((hit) => hit.needle === FAKE_NATIVE_SAMPLE_NOTES_REPO_ID)) {
    console.error(
      `dist-fake/ does not contain the fake native notes repo ID ("${FAKE_NATIVE_SAMPLE_NOTES_REPO_ID}"); the check cannot prove it can detect a leak`,
    );
    process.exitCode = 1;
    return;
  }

  const layoutProblems: string[] = [];
  for (const [siteDir, name, mode] of [
    [distDir, "dist", "production"],
    [fakeDistDir, "dist-fake", "fake-forge"],
  ] as const) {
    layoutProblems.push(...(await findLandingProblems(siteDir, name, mode)));
    layoutProblems.push(
      ...(await findExactCspProblems(
        join(siteDir, "app", "index.html"),
        `${name}/app`,
        "web",
        mode,
      )),
    );
  }
  if (layoutProblems.length > 0) {
    fail(
      `Site layout check failed:\n${layoutProblems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
    return;
  }

  const manifestProblems = [
    ...(await findManifestProblems(join(distDir, "app"), "dist/app")),
    ...(await findManifestProblems(join(fakeDistDir, "app"), "dist-fake/app")),
  ];
  if (manifestProblems.length > 0) {
    fail(
      `The app does not ship a complete web app manifest:\n${manifestProblems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
    return;
  }

  const serviceWorkers: string[] = [];
  const swProblems: string[] = [];
  for (const [dir, label] of [
    [join(distDir, "app"), "dist/app"],
    [join(fakeDistDir, "app"), "dist-fake/app"],
  ] as const) {
    const result = await findServiceWorkerProblems(dir, label);
    swProblems.push(...result.problems);
    serviceWorkers.push(
      result.fileCount === null
        ? "kill-switch service worker shipped"
        : `${result.fileCount} precached files`,
    );
  }
  if (swProblems.length > 0) {
    fail(
      `Service worker check failed:\n${swProblems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
    return;
  }

  const budget = await findLandingBudgetProblems(distDir, "dist");
  if (budget.problems.length > 0) {
    fail(
      `Landing size budget check failed:\n${budget.problems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
    return;
  }

  for (const [platform, needles] of [
    ["iOS", IOS_VISIT_NEEDLES],
    ["Linux", LINUX_VISIT_NEEDLES],
    ["Android", ANDROID_VISIT_NEEDLES],
  ] as const) {
    const visitInWeb = [
      ...(await findOccurrences(distDir, needles)),
      ...(await findOccurrences(fakeDistDir, needles)),
    ];
    if (visitInWeb.length > 0) {
      for (const hit of visitInWeb) {
        console.error(
          `A web bundle ships the ${platform} visit: "${hit.needle}" found in ${hit.file}`,
        );
      }
      process.exitCode = 1;
      return;
    }
  }

  const nativeCoreInWeb = [
    ...(await findOccurrences(distDir, NATIVE_CORE_NEEDLES)),
    ...(await findOccurrences(fakeDistDir, NATIVE_CORE_NEEDLES)),
  ];
  if (nativeCoreInWeb.length > 0) {
    for (const hit of nativeCoreInWeb) {
      console.error(
        `A web bundle ships the native core: "${hit.needle}" found in ${hit.file}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  const endpointProblems = await findEndpointProblems(distDir, fakeDistDir);
  if (endpointProblems.length > 0) {
    for (const problem of endpointProblems) console.error(problem);
    process.exitCode = 1;
    return;
  }

  console.log(
    `Bundle check passed: production build never ships fake forge fixtures, no web build contains the native core, the production landing page and app send visits to the configured endpoint, and serves the landing page at the root and the app under app/ with a complete web app manifest and service worker (${serviceWorkers.join("; ")}); landing html, css and js total ${budget.textBytes} of ${LANDING_TEXT_BUDGET_BYTES} bytes; the privacy page is ${budget.privacyBytes} of ${PRIVACY_TEXT_BUDGET_BYTES} bytes.`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
