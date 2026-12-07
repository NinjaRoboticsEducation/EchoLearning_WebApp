import { TranscriptSegment } from '../types';

export interface ContinuousSelectionRange {
  startIndex: number;
  endIndex: number;
  ids: string[];
  segments: TranscriptSegment[];
}

export interface ContinuousSelectionUpdate {
  ids: string[];
  anchorIndex: number;
}

/**
 * Resolves any list of selected segment IDs into a guaranteed continuous range
 * [startIndex .. endIndex] over `segments`. If nothing valid is selected and
 * segments exist, falls back to `[fallbackIndex .. fallbackIndex]`.
 */
export function resolveContinuousSelection(
  segments: TranscriptSegment[],
  selectedIds: string[],
  fallbackIndex = 0
): ContinuousSelectionRange {
  if (!segments || segments.length === 0) {
    return { startIndex: -1, endIndex: -1, ids: [], segments: [] };
  }

  const idSet = new Set(selectedIds);
  let minIdx = -1;
  let maxIdx = -1;

  for (let i = 0; i < segments.length; i += 1) {
    if (idSet.has(segments[i].id)) {
      if (minIdx === -1) minIdx = i;
      maxIdx = i;
    }
  }

  if (minIdx === -1) {
    const safeIdx = Math.max(0, Math.min(fallbackIndex, segments.length - 1));
    const single = segments[safeIdx];
    return {
      startIndex: safeIdx,
      endIndex: safeIdx,
      ids: [single.id],
      segments: [single],
    };
  }

  const slice = segments.slice(minIdx, maxIdx + 1);
  return {
    startIndex: minIdx,
    endIndex: maxIdx,
    ids: slice.map((s) => s.id),
    segments: slice,
  };
}

/**
 * Pure continuous-only selection reducer:
 * - Shift+Click spans [min(anchor, clicked) .. max(anchor, clicked)].
 * - Clicking an adjacent unselected sentence (start-1 or end+1) extends the range.
 * - Clicking a non-adjacent unselected sentence moves selection cleanly to [clicked..clicked]
 *   (preventing silent gaps like sentence #1 staying selected at 00:00).
 * - Clicking an edge selected sentence shrinks that edge (always keeping >= 1 sentence).
 * - Clicking an interior selected sentence trims to [start .. clicked-1] with zero gaps.
 */
export function applyContinuousSegmentSelection(
  segments: TranscriptSegment[],
  currentIds: string[],
  clickedSegmentId: string,
  anchorIndex: number | null,
  shiftKey = false
): ContinuousSelectionUpdate {
  if (!segments || segments.length === 0) {
    return { ids: [], anchorIndex: 0 };
  }

  const clickedIdx = segments.findIndex((s) => s.id === clickedSegmentId);
  if (clickedIdx === -1) {
    const existing = resolveContinuousSelection(segments, currentIds, 0);
    return { ids: existing.ids, anchorIndex: Math.max(0, existing.startIndex) };
  }

  const current = resolveContinuousSelection(segments, currentIds, clickedIdx);
  const { startIndex, endIndex } = current;

  if (shiftKey) {
    const safeAnchor =
      anchorIndex !== null && anchorIndex >= 0 && anchorIndex < segments.length
        ? anchorIndex
        : startIndex;
    const lo = Math.min(safeAnchor, clickedIdx);
    const hi = Math.max(safeAnchor, clickedIdx);
    return {
      ids: segments.slice(lo, hi + 1).map((s) => s.id),
      anchorIndex: safeAnchor,
    };
  }

  const isSelected = clickedIdx >= startIndex && clickedIdx <= endIndex;

  if (isSelected) {
    // Always enforce at least 1 selected sentence
    if (startIndex === endIndex) {
      return {
        ids: [segments[startIndex].id],
        anchorIndex: startIndex,
      };
    }
    if (clickedIdx === startIndex) {
      const nextStart = startIndex + 1;
      return {
        ids: segments.slice(nextStart, endIndex + 1).map((s) => s.id),
        anchorIndex: nextStart,
      };
    }
    if (clickedIdx === endIndex) {
      const nextEnd = endIndex - 1;
      return {
        ids: segments.slice(startIndex, nextEnd + 1).map((s) => s.id),
        anchorIndex: nextEnd,
      };
    }
    // Interior sentence clicked: trim cleanly without leaving a gap
    const trimmedEnd = clickedIdx - 1;
    return {
      ids: segments.slice(startIndex, trimmedEnd + 1).map((s) => s.id),
      anchorIndex: trimmedEnd,
    };
  }

  // Unselected sentence clicked
  if (clickedIdx === startIndex - 1) {
    return {
      ids: segments.slice(clickedIdx, endIndex + 1).map((s) => s.id),
      anchorIndex: clickedIdx,
    };
  }
  if (clickedIdx === endIndex + 1) {
    return {
      ids: segments.slice(startIndex, clickedIdx + 1).map((s) => s.id),
      anchorIndex: clickedIdx,
    };
  }

  // Non-adjacent sentence clicked: move selection cleanly to the clicked sentence
  return {
    ids: [segments[clickedIdx].id],
    anchorIndex: clickedIdx,
  };
}
