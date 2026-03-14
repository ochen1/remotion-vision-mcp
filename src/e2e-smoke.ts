import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

const projectRoot = path.resolve(
  process.cwd(),
  "upstream-remotion/packages/template-still",
);
const outputRoot = path.resolve(process.cwd(), "tmp/e2e-smoke");

const transport = new StdioClientTransport({
  command: "bun",
  args: ["run", path.resolve(process.cwd(), "src/index.ts")],
  cwd: process.cwd(),
  stderr: "pipe",
});

const stderrChunks: string[] = [];
if (transport.stderr) {
  transport.stderr.on("data", (chunk) => {
    stderrChunks.push(chunk.toString());
  });
}

const client = new Client(
  {
    name: "remotion-vision-mcp-smoke",
    version: "0.1.0",
  },
  {
    capabilities: {},
  },
);

type ToolResult = Awaited<ReturnType<typeof client.callTool>>;
type ImageContent = {
  type: "image";
  data: string;
  mimeType: string;
};

const callTool = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({
    name,
    arguments: args,
  });

  assert.ok(!("isError" in result) || !result.isError, `${name} returned an MCP error`);
  assert.ok("content" in result, `${name} did not return MCP content`);
  return result;
};

try {
  await fs.rm(outputRoot, {recursive: true, force: true});
  await fs.mkdir(outputRoot, {recursive: true});

  await client.connect(transport);

  const tools = await client.listTools();
  const toolNames = tools.tools.map((tool) => tool.name).sort();
  assert.deepEqual(toolNames, [
    "discover_remotion_project",
    "list_remotion_compositions",
    "render_remotion_storyboard",
    "take_remotion_screenshot",
  ]);

  const discover = await callTool("discover_remotion_project", {
    projectRoot,
    entryPoint: "./src/index.ts",
    logLevel: "warn",
  });
  const discoverStructured = discover.structuredContent as
    | {
        usingServeUrlInput?: boolean;
      }
    | undefined;
  assert.equal(discoverStructured?.usingServeUrlInput, false);

  const list = await callTool("list_remotion_compositions", {
    projectRoot,
    entryPoint: "./src/index.ts",
    logLevel: "warn",
    inputProps: {},
  });
  const listStructured = list.structuredContent as
    | {
        compositions?: Array<{id: string}>;
      }
    | undefined;
  const compositions = (listStructured?.compositions ?? []) as Array<{
    id: string;
  }>;
  assert.ok(compositions.some((composition) => composition.id === "PreviewCard"));

  const screenshotOutputPath = path.join(outputRoot, "preview-card.png");
  const screenshot = await callTool("take_remotion_screenshot", {
    projectRoot,
    entryPoint: "./src/index.ts",
    logLevel: "warn",
    compositionId: "PreviewCard",
    inputProps: {
      title: "Smoke test title",
      description: "End-to-end MCP render validation",
      color: "#0B84F3",
    },
    outputPath: screenshotOutputPath,
  });
  const screenshotContent = (screenshot as ToolResult & {content: Array<{type: string}>}).content;
  const screenshotImages = screenshotContent.filter(
    (item): item is ImageContent => item.type === "image",
  );
  assert.equal(screenshotImages.length, 1);
  const screenshotStats = await fs.stat(screenshotOutputPath);
  assert.ok(screenshotStats.size > 1000, "Saved screenshot file was unexpectedly small");

  const storyboardOutputDir = path.join(outputRoot, "storyboard");
  const storyboard = await callTool("render_remotion_storyboard", {
    projectRoot,
    entryPoint: "./src/index.ts",
    logLevel: "warn",
    compositionId: "PreviewCard",
    inputProps: {
      title: "Storyboard smoke test",
      description: "Checks multiple screenshots over MCP",
      color: "#16A34A",
    },
    sampleCount: 3,
    outputDir: storyboardOutputDir,
  });
  const storyboardContent = (storyboard as ToolResult & {content: Array<{type: string}>}).content;
  const storyboardImages = storyboardContent.filter(
    (item): item is ImageContent => item.type === "image",
  );
  assert.equal(storyboardImages.length, 1, "A Still should yield one storyboard frame");
  const storyboardFiles = await fs.readdir(storyboardOutputDir);
  assert.equal(storyboardFiles.length, 1);

  console.log("MCP smoke test passed.");
  console.log(`Tools: ${toolNames.join(", ")}`);
  console.log(`Screenshot: ${screenshotOutputPath}`);
  console.log(`Storyboard dir: ${storyboardOutputDir}`);
} finally {
  await client.close().catch(() => undefined);
  await transport.close().catch(() => undefined);

  if (stderrChunks.length > 0) {
    const stderrOutput = stderrChunks.join("").trim();
    if (stderrOutput.length > 0) {
      console.error(stderrOutput);
    }
  }
}
