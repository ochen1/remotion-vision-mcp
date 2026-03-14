export type JsonPrimitive = string | number | boolean | null;

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | {
      [key: string]: JsonValue;
    };

export type JsonObject = {
  [key: string]: JsonValue;
};

export type ProjectRequest = {
  projectRoot?: string;
  entryPoint?: string;
  serveUrl?: string;
  forceBundle?: boolean;
  webpackOverridePath?: string;
  browserExecutable?: string;
  logLevel?: "error" | "warn" | "info" | "verbose";
};

export type ResolvedProject = {
  projectRoot: string;
  entryPoint: string | null;
  serveUrl: string;
  usingServeUrlInput: boolean;
  packageName: string | null;
  remotionVersion: string | null;
  cacheKey: string;
  detectedEntryPointCandidates: string[];
};
