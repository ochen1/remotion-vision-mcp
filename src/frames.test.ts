import {expect, test} from "bun:test";

import {resolveStoryboardFrames} from "./frames";

test("resolveStoryboardFrames spreads samples across a duration", () => {
  expect(
    resolveStoryboardFrames({
      durationInFrames: 100,
      sampleCount: 4,
    }),
  ).toEqual([0, 33, 66, 99]);
});

test("resolveStoryboardFrames clamps custom frames into bounds", () => {
  expect(
    resolveStoryboardFrames({
      durationInFrames: 20,
      frames: [-10, 0, 19, 50],
    }),
  ).toEqual([0, 19]);
});
