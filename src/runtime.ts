import fs from "node:fs/promises";
import {existsSync} from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";

import {bundle, type BundleOptions, type WebpackOverrideFn} from "@remotion/bundler";
import {
  type BrowserLog,
  getCompositions,
  openBrowser,
  renderStill,
  selectComposition,
} from "@remotion/renderer";

import {makeCacheKey} from "./utils";
import type {JsonObject, ProjectRequest, ResolvedProject} from "./types";

const ENTRY_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

const bundleCache = new Map<string, Promise<string>>();
const browserCache = new Map<string, ReturnType<typeof openBrowser>>();

const safelyReadJson = async (
  filePath: string,
): Promise<Record<string, unknown> | null> => {
  try {
    const contents = await fs.readFile(filePath, "utf8");
    return JSON.parse(contents) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const resolvePathFromRoot = (projectRoot: string, filePath: string): string => {
  return path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
};

const loadWebpackOverride = async (
  projectRoot: string,
  webpackOverridePath?: string,
): Promise<WebpackOverrideFn | undefined> => {
  if (!webpackOverridePath) {
    return undefined;
  }

  const absolutePath = resolvePathFromRoot(projectRoot, webpackOverridePath);
  const mod = (await import(pathToFileURL(absolutePath).href)) as {
    default?: WebpackOverrideFn;
    webpackOverride?: WebpackOverrideFn;
  };

  const override = mod.webpackOverride ?? mod.default;

  if (!override) {
    throw new Error(
      `Could not find a default export or named export "webpackOverride" in ${absolutePath}.`,
    );
  }

  return override;
};

const findRegisterRootEntries = async (projectRoot: string): Promise<string[]> => {
  const results: string[] = [];

  const visit = async (directory: string) => {
    const entries = await fs.readdir(directory, {withFileTypes: true});

    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) {
          continue;
        }

        await visit(absolutePath);
        continue;
      }

      if (!ENTRY_EXTENSIONS.has(path.extname(entry.name))) {
        continue;
      }

      const contents = await fs.readFile(absolutePath, "utf8");

      if (contents.includes("registerRoot(")) {
        results.push(absolutePath);
      }
    }
  };

  await visit(projectRoot);
  return results.sort((left, right) => left.localeCompare(right));
};

const findConventionalEntryCandidates = (projectRoot: string): string[] => {
  const candidates = [
    "src/index.ts",
    "src/index.tsx",
    "src/remotion/index.ts",
    "src/remotion/index.tsx",
    "remotion/index.ts",
    "remotion/index.tsx",
    "app/remotion/index.ts",
    "app/remotion/index.tsx",
  ];

  return candidates
    .map((candidate) => path.join(projectRoot, candidate))
    .filter((candidate) => existsSync(candidate));
};

const detectEntryPoint = async (
  projectRoot: string,
): Promise<{entryPoint: string; candidates: string[]}> => {
  const registerRootMatches = await findRegisterRootEntries(projectRoot);
  const conventionalCandidates = findConventionalEntryCandidates(projectRoot);
  const allCandidates = [...new Set([...registerRootMatches, ...conventionalCandidates])];

  if (allCandidates.length === 0) {
    throw new Error(
      `Could not auto-detect a Remotion entry point inside ${projectRoot}. Pass an explicit entryPoint.`,
    );
  }

  if (registerRootMatches.length === 1) {
    return {
      entryPoint: registerRootMatches[0],
      candidates: allCandidates,
    };
  }

  if (registerRootMatches.length > 1) {
    const preferred =
      registerRootMatches.find((candidate) => candidate.includes(`${path.sep}src${path.sep}`)) ??
      registerRootMatches[0];

    return {
      entryPoint: preferred,
      candidates: allCandidates,
    };
  }

  return {
    entryPoint: allCandidates[0],
    candidates: allCandidates,
  };
};

const getPackageMetadata = async (
  projectRoot: string,
): Promise<{packageName: string | null; remotionVersion: string | null}> => {
  const packageJson = await safelyReadJson(path.join(projectRoot, "package.json"));

  if (!packageJson) {
    return {
      packageName: null,
      remotionVersion: null,
    };
  }

  const dependencies = [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.peerDependencies,
  ].filter(Boolean) as Array<Record<string, string>>;

  const remotionVersion =
    dependencies.find((dependencyMap) => typeof dependencyMap.remotion === "string")
      ?.remotion ?? null;

  return {
    packageName: typeof packageJson.name === "string" ? packageJson.name : null,
    remotionVersion,
  };
};

export const resolveProject = async (
  request: ProjectRequest,
): Promise<ResolvedProject> => {
  const projectRoot = path.resolve(request.projectRoot ?? process.cwd());

  if (request.serveUrl) {
    const {packageName, remotionVersion} = await getPackageMetadata(projectRoot);
    const cacheKey = makeCacheKey({
      projectRoot,
      serveUrl: request.serveUrl,
      browserExecutable: request.browserExecutable ?? null,
      webpackOverridePath: request.webpackOverridePath ?? null,
    });

    return {
      projectRoot,
      entryPoint: null,
      serveUrl: request.serveUrl,
      usingServeUrlInput: true,
      packageName,
      remotionVersion,
      cacheKey,
      detectedEntryPointCandidates: [],
    };
  }

  const explicitEntryPoint = request.entryPoint
    ? resolvePathFromRoot(projectRoot, request.entryPoint)
    : null;

  const detected = explicitEntryPoint
    ? {entryPoint: explicitEntryPoint, candidates: [explicitEntryPoint]}
    : await detectEntryPoint(projectRoot);

  const {packageName, remotionVersion} = await getPackageMetadata(projectRoot);
  const cacheKey = makeCacheKey({
    projectRoot,
    entryPoint: detected.entryPoint,
    browserExecutable: request.browserExecutable ?? null,
    webpackOverridePath: request.webpackOverridePath ?? null,
  });

  return {
    projectRoot,
    entryPoint: detected.entryPoint,
    serveUrl: detected.entryPoint,
    usingServeUrlInput: false,
    packageName,
    remotionVersion,
    cacheKey,
    detectedEntryPointCandidates: detected.candidates,
  };
};

export const getServeUrl = async (
  request: ProjectRequest,
  resolvedProject: ResolvedProject,
): Promise<string> => {
  if (resolvedProject.usingServeUrlInput) {
    return resolvedProject.serveUrl;
  }

  if (!resolvedProject.entryPoint) {
    throw new Error("A local entry point is required to bundle the project.");
  }

  if (request.forceBundle) {
    bundleCache.delete(resolvedProject.cacheKey);
  }

  let cached = bundleCache.get(resolvedProject.cacheKey);

  if (!cached) {
    const webpackOverride = await loadWebpackOverride(
      resolvedProject.projectRoot,
      request.webpackOverridePath,
    );

    const bundleOptions: BundleOptions = {
      entryPoint: resolvedProject.entryPoint,
      webpackOverride,
    };

    cached = bundle(bundleOptions);

    bundleCache.set(resolvedProject.cacheKey, cached);
  }

  const serveUrl = bundleCache.get(resolvedProject.cacheKey);

  if (!serveUrl) {
    throw new Error("Bundle cache entry disappeared unexpectedly.");
  }

  return serveUrl;
};

export const getSharedBrowser = async ({
  browserExecutable,
  logLevel,
}: {
  browserExecutable?: string;
  logLevel?: "error" | "warn" | "info" | "verbose";
}) => {
  const cacheKey = browserExecutable ?? "__default__";

  let browser = browserCache.get(cacheKey);

  if (!browser) {
    browser = openBrowser("chrome", {
      browserExecutable: browserExecutable ?? null,
      logLevel,
    }).catch((error) => {
      browserCache.delete(cacheKey);
      throw error;
    });

    browserCache.set(cacheKey, browser);
  }

  return browser;
};

export const listCompositionsForProject = async ({
  resolvedProject,
  inputProps,
  request,
}: {
  resolvedProject: ResolvedProject;
  inputProps: JsonObject;
  request: ProjectRequest;
}) => {
  const serveUrl = await getServeUrl(request, resolvedProject);
  const browser = await getSharedBrowser({
    browserExecutable: request.browserExecutable,
    logLevel: request.logLevel,
  });

  const browserLogs: Array<{type: string; text: string}> = [];
  const compositions = await getCompositions(serveUrl, {
    inputProps,
    logLevel: request.logLevel,
    puppeteerInstance: browser,
    onBrowserLog: (log: BrowserLog) => {
      browserLogs.push({type: log.type, text: log.text});
    },
  });

  return {
    serveUrl,
    compositions,
    browserLogs,
  };
};

export const selectCompositionForRender = async ({
  resolvedProject,
  compositionId,
  inputProps,
  request,
}: {
  resolvedProject: ResolvedProject;
  compositionId: string;
  inputProps: JsonObject;
  request: ProjectRequest;
}) => {
  const serveUrl = await getServeUrl(request, resolvedProject);
  const browser = await getSharedBrowser({
    browserExecutable: request.browserExecutable,
    logLevel: request.logLevel,
  });

  const browserLogs: Array<{type: string; text: string}> = [];
  const composition = await selectComposition({
    id: compositionId,
    inputProps,
    logLevel: request.logLevel,
    puppeteerInstance: browser,
    serveUrl,
    onBrowserLog: (log: BrowserLog) => {
      browserLogs.push({type: log.type, text: log.text});
    },
  });

  return {
    serveUrl,
    composition,
    browser,
    browserLogs,
  };
};

export const renderStillFromSelection = async ({
  selection,
  inputProps,
  request,
  frame,
  imageFormat,
  jpegQuality,
  scale,
}: {
  selection: Awaited<ReturnType<typeof selectCompositionForRender>>;
  inputProps: JsonObject;
  request: ProjectRequest;
  frame?: number;
  imageFormat: "png" | "jpeg" | "webp";
  jpegQuality?: number;
  scale?: number;
}) => {
  const renderLogs = [...selection.browserLogs];
  const result = await renderStill({
    composition: selection.composition,
    frame,
    imageFormat,
    inputProps,
    jpegQuality,
    logLevel: request.logLevel,
    puppeteerInstance: selection.browser,
    scale,
    serveUrl: selection.serveUrl,
    onBrowserLog: (log: BrowserLog) => {
      renderLogs.push({type: log.type, text: log.text});
    },
  });

  if (!result.buffer) {
    throw new Error("Expected renderStill() to return a buffer.");
  }

  return {
    serveUrl: selection.serveUrl,
    composition: selection.composition,
    buffer: result.buffer,
    contentType: result.contentType,
    browserLogs: renderLogs,
  };
};

export const renderStillBuffer = async ({
  resolvedProject,
  compositionId,
  inputProps,
  request,
  frame,
  imageFormat,
  jpegQuality,
  scale,
}: {
  resolvedProject: ResolvedProject;
  compositionId: string;
  inputProps: JsonObject;
  request: ProjectRequest;
  frame?: number;
  imageFormat: "png" | "jpeg" | "webp";
  jpegQuality?: number;
  scale?: number;
}) => {
  const selection = await selectCompositionForRender({
    resolvedProject,
    compositionId,
    inputProps,
    request,
  });

  return renderStillFromSelection({
    selection,
    inputProps,
    request,
    frame,
    imageFormat,
    jpegQuality,
    scale,
  });
};

export const writeOutputFile = async ({
  outputPath,
  buffer,
}: {
  outputPath: string;
  buffer: Uint8Array;
}) => {
  await fs.mkdir(path.dirname(outputPath), {recursive: true});
  await fs.writeFile(outputPath, buffer);
};

export const closeBrowsers = async () => {
  await Promise.all(
    [...browserCache.values()].map(async (browserPromise) => {
      const browser = await browserPromise;
      await browser.close({silent: true});
    }),
  );
};
