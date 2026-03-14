#!/usr/bin/env bun

import path from "node:path";

import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";

import {resolveStoryboardFrames} from "./frames";
import {
  closeBrowsers,
  listCompositionsForProject,
  renderStillFromSelection,
  renderStillBuffer,
  resolveProject,
  selectCompositionForRender,
  writeOutputFile,
} from "./runtime";
import {ensureObject} from "./utils";

const jsonObjectSchema = z
  .record(z.string(), z.any())
  .optional()
  .describe("JSON object passed to Remotion inputProps.");

const sharedProjectSchema = {
  projectRoot: z
    .string()
    .optional()
    .describe("Root of the Remotion project. Defaults to the current working directory."),
  entryPoint: z
    .string()
    .optional()
    .describe("Path to the Remotion entry file that calls registerRoot()."),
  serveUrl: z
    .string()
    .optional()
    .describe("Optional hosted Remotion bundle URL. If provided, local bundling is skipped."),
  forceBundle: z
    .boolean()
    .optional()
    .describe("If true, rebundles the local project instead of using the in-memory bundle cache."),
  webpackOverridePath: z
    .string()
    .optional()
    .describe("Optional path to a module exporting a webpackOverride function."),
  browserExecutable: z
    .string()
    .optional()
    .describe("Optional absolute path to the Chrome/Chromium executable Remotion should use."),
  logLevel: z
    .enum(["error", "warn", "info", "verbose"])
    .default("info")
    .describe('Remotion log level. Default is "info".'),
};

const discoverProjectParamsSchema = z.object(sharedProjectSchema);
const listCompositionsParamsSchema = z.object({
  ...sharedProjectSchema,
  inputProps: jsonObjectSchema,
});
const screenshotParamsSchema = z.object({
  ...sharedProjectSchema,
  compositionId: z.string().describe("Composition or Still ID to render."),
  inputProps: jsonObjectSchema,
  frame: z
    .number()
    .int()
    .optional()
    .describe("Frame number to render. Defaults to frame 0."),
  imageFormat: z
    .enum(["png", "jpeg", "webp"])
    .default("png")
    .describe('Image format for the render. Default is "png".'),
  jpegQuality: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe("JPEG quality from 0 to 100. Only applies when imageFormat is jpeg."),
  scale: z
    .number()
    .positive()
    .optional()
    .describe("Optional Remotion render scale."),
  outputPath: z
    .string()
    .optional()
    .describe("Optional path to also save the rendered image on disk."),
});
const storyboardParamsSchema = z.object({
  ...sharedProjectSchema,
  compositionId: z.string().describe("Composition or Still ID to sample."),
  inputProps: jsonObjectSchema,
  frames: z
    .array(z.number().int())
    .max(8)
    .optional()
    .describe("Explicit list of frame numbers to render. Max 8."),
  sampleCount: z
    .number()
    .int()
    .min(1)
    .max(8)
    .default(4)
    .describe("How many frames to sample when frames is omitted. Max 8."),
  rangeStart: z
    .number()
    .int()
    .optional()
    .describe("Optional first frame of the sampled range."),
  rangeEnd: z
    .number()
    .int()
    .optional()
    .describe("Optional last frame of the sampled range."),
  imageFormat: z
    .enum(["png", "jpeg", "webp"])
    .default("png")
    .describe('Image format for the storyboard renders. Default is "png".'),
  jpegQuality: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe("JPEG quality from 0 to 100. Only applies when imageFormat is jpeg."),
  scale: z
    .number()
    .positive()
    .optional()
    .describe("Optional Remotion render scale."),
  outputDir: z
    .string()
    .optional()
    .describe("Optional directory to save each sampled frame."),
});

const server = new McpServer({
  name: "remotion-vision-mcp",
  version: "0.1.0",
});

server.registerTool(
  "discover_remotion_project",
  {
    title: "Discover a Remotion project",
    description:
      "Auto-detect a local Remotion entry point or validate a provided serveUrl before rendering.",
    inputSchema: sharedProjectSchema,
  },
  async (params: z.infer<typeof discoverProjectParamsSchema>) => {
    const resolvedProject = await resolveProject(params);

    const lines = [
      `Project root: ${resolvedProject.projectRoot}`,
      `Mode: ${resolvedProject.usingServeUrlInput ? "serveUrl" : "local bundle"}`,
      `Resolved serve target: ${resolvedProject.usingServeUrlInput ? resolvedProject.serveUrl : resolvedProject.entryPoint}`,
    ];

    if (!resolvedProject.usingServeUrlInput && resolvedProject.detectedEntryPointCandidates.length > 1) {
      lines.push(
        `Detected entry candidates: ${resolvedProject.detectedEntryPointCandidates.join(", ")}`,
      );
    }

    if (resolvedProject.packageName) {
      lines.push(`Package: ${resolvedProject.packageName}`);
    }

    if (resolvedProject.remotionVersion) {
      lines.push(`Remotion version: ${resolvedProject.remotionVersion}`);
    }

    return {
      content: [
        {
          type: "text" as const,
          text: lines.join("\n"),
        },
      ],
      structuredContent: resolvedProject,
    };
  },
);

server.registerTool(
  "list_remotion_compositions",
  {
    title: "List Remotion compositions",
    description:
      "Bundle a Remotion project if needed and return the available compositions and stills.",
    inputSchema: {
      ...sharedProjectSchema,
      inputProps: jsonObjectSchema,
    },
  },
  async (params: z.infer<typeof listCompositionsParamsSchema>) => {
    const resolvedProject = await resolveProject(params);
    const inputProps = ensureObject(params.inputProps);
    const result = await listCompositionsForProject({
      resolvedProject,
      inputProps,
      request: params,
    });

    const summaryLines = [
      `Found ${result.compositions.length} composition(s).`,
      `Serve URL: ${result.serveUrl}`,
    ];

    if (result.browserLogs.length > 0) {
      summaryLines.push(
        `Browser logs during discovery: ${result.browserLogs
          .slice(0, 5)
          .map((log) => `[${log.type}] ${log.text}`)
          .join(" | ")}`,
      );
    }

    const normalized = result.compositions.map((composition) => ({
      id: composition.id,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      durationInFrames: composition.durationInFrames,
      defaultCodec: composition.defaultCodec,
      defaultProps: composition.defaultProps,
      props: composition.props,
    }));

    return {
      content: [
        {
          type: "text" as const,
          text: summaryLines.join("\n"),
        },
      ],
      structuredContent: {
        ...resolvedProject,
        serveUrl: result.serveUrl,
        compositions: normalized,
      },
    };
  },
);

server.registerTool(
  "take_remotion_screenshot",
  {
    title: "Take a Remotion screenshot",
    description:
      "Render a specific frame from a Remotion composition and return it as an MCP image for vision validation loops.",
    inputSchema: screenshotParamsSchema.shape,
  },
  async (params: z.infer<typeof screenshotParamsSchema>) => {
    const resolvedProject = await resolveProject(params);
    const inputProps = ensureObject(params.inputProps);
    const result = await renderStillBuffer({
      resolvedProject,
      compositionId: params.compositionId,
      inputProps,
      request: params,
      frame: params.frame,
      imageFormat: params.imageFormat,
      jpegQuality: params.jpegQuality,
      scale: params.scale,
    });

    const content = [
      {
        type: "text" as const,
        text: [
          `Rendered ${params.compositionId} at frame ${params.frame ?? 0}.`,
          `Dimensions: ${result.composition.width}x${result.composition.height}`,
          `Serve URL: ${result.serveUrl}`,
          result.browserLogs.length > 0
            ? `Browser logs: ${result.browserLogs
                .slice(0, 5)
                .map((log) => `[${log.type}] ${log.text}`)
                .join(" | ")}`
            : null,
          params.outputPath
            ? `Saved image to ${path.resolve(
                params.projectRoot ?? process.cwd(),
                params.outputPath,
              )}`
            : null,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      {
        type: "image" as const,
        data: Buffer.from(result.buffer).toString("base64"),
        mimeType: result.contentType,
      },
    ];

    if (params.outputPath) {
      const absoluteOutputPath = path.isAbsolute(params.outputPath)
        ? params.outputPath
        : path.resolve(params.projectRoot ?? process.cwd(), params.outputPath);

      await writeOutputFile({
        outputPath: absoluteOutputPath,
        buffer: result.buffer,
      });
    }

    return {
      content,
      structuredContent: {
        ...resolvedProject,
        compositionId: params.compositionId,
        frame: params.frame ?? 0,
        imageFormat: params.imageFormat,
        contentType: result.contentType,
        width: result.composition.width,
        height: result.composition.height,
      },
    };
  },
);

server.registerTool(
  "render_remotion_storyboard",
  {
    title: "Render a Remotion storyboard",
    description:
      "Render several frames from one composition so an agent can evaluate a broader slice of the animation in a vision loop.",
    inputSchema: storyboardParamsSchema.shape,
  },
  async (params: z.infer<typeof storyboardParamsSchema>) => {
    const resolvedProject = await resolveProject(params);
    const inputProps = ensureObject(params.inputProps);
    const selection = await selectCompositionForRender({
      resolvedProject,
      compositionId: params.compositionId,
      inputProps,
      request: params,
    });

    const frames = resolveStoryboardFrames({
      durationInFrames: selection.composition.durationInFrames,
      frames: params.frames,
      sampleCount: params.sampleCount,
      rangeStart: params.rangeStart,
      rangeEnd: params.rangeEnd,
    });

    const outputDir = params.outputDir
      ? path.isAbsolute(params.outputDir)
        ? params.outputDir
        : path.resolve(params.projectRoot ?? process.cwd(), params.outputDir)
      : null;

    const images: Array<{type: "image"; data: string; mimeType: string}> = [];
    const savedFiles: string[] = [];

    for (const frame of frames) {
      const render = await renderStillFromSelection({
        selection,
        inputProps,
        request: params,
        frame,
        imageFormat: params.imageFormat,
        jpegQuality: params.jpegQuality,
        scale: params.scale,
      });

      if (outputDir) {
        const fileName = `${params.compositionId}-frame-${String(frame).padStart(4, "0")}.${params.imageFormat}`;
        const absolutePath = path.join(outputDir, fileName);
        await writeOutputFile({
          outputPath: absolutePath,
          buffer: render.buffer,
        });
        savedFiles.push(absolutePath);
      }

      images.push({
        type: "image",
        data: Buffer.from(render.buffer).toString("base64"),
        mimeType: render.contentType,
      });
    }

    return {
      content: [
        {
          type: "text" as const,
          text: [
            `Rendered storyboard for ${params.compositionId}.`,
            `Frames: ${frames.join(", ")}`,
            outputDir ? `Saved files under ${outputDir}` : null,
          ]
            .filter(Boolean)
            .join("\n"),
        },
        ...images,
      ],
      structuredContent: {
        ...resolvedProject,
        compositionId: params.compositionId,
        frames,
        outputDir,
        savedFiles,
        width: selection.composition.width,
        height: selection.composition.height,
        durationInFrames: selection.composition.durationInFrames,
      },
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);

const shutdown = async () => {
  await closeBrowsers();
};

process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
