import {createHash} from "node:crypto";

import type {JsonObject, JsonValue} from "./types";

export const stableStringify = (value: JsonValue): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }

  const entries = Object.entries(value).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(",")}}`;
};

export const makeCacheKey = (value: JsonObject): string => {
  return createHash("sha1").update(stableStringify(value)).digest("hex");
};

export const ensureObject = (value: unknown): JsonObject => {
  if (value === undefined) {
    return {};
  }

  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new Error("Expected a JSON object.");
  }

  return value as JsonObject;
};

export const clamp = (value: number, min: number, max: number): number => {
  return Math.min(Math.max(value, min), max);
};

export const dedupeNumbers = (values: number[]): number[] => {
  return [...new Set(values)];
};
