import {clamp, dedupeNumbers} from "./utils";

export const resolveStoryboardFrames = ({
  durationInFrames,
  frames,
  sampleCount,
  rangeStart,
  rangeEnd,
}: {
  durationInFrames: number;
  frames?: number[];
  sampleCount?: number;
  rangeStart?: number;
  rangeEnd?: number;
}): number[] => {
  const maxFrame = durationInFrames - 1;

  if (maxFrame < 0) {
    throw new Error("Composition duration must be at least 1 frame.");
  }

  if (frames && frames.length > 0) {
    return dedupeNumbers(frames.map((frame) => clamp(frame, 0, maxFrame))).sort(
      (left, right) => left - right,
    );
  }

  const requestedCount = clamp(sampleCount ?? 4, 1, 8);
  const start = clamp(rangeStart ?? 0, 0, maxFrame);
  const end = clamp(rangeEnd ?? maxFrame, start, maxFrame);

  if (requestedCount === 1 || start === end) {
    return [start];
  }

  const span = end - start;
  const resolved = Array.from({length: requestedCount}, (_, index) => {
    const progress = index / (requestedCount - 1);
    return Math.round(start + span * progress);
  });

  return dedupeNumbers(resolved).sort((left, right) => left - right);
};
