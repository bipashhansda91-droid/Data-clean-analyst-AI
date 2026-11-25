export interface ProcessingStageItem {
  id: string;
  label: string;
  detail: string;
}

export interface ProcessingProgressState {
  active: boolean;
  title: string;
  fileName?: string;
  fileSizeBytes?: number;
  stages: ProcessingStageItem[];
  currentStageIndex: number;
  percent: number;
  elapsedMs: number;
  error?: string | null;
}

export const MIN_PROCESSING_DURATION_MS = 5000;

export const DEFAULT_PROCESSING_STAGES: ProcessingStageItem[] = [
  { id: 'upload', label: 'Uploading File', detail: 'Validating format, size, and encoding' },
  { id: 'read', label: 'Reading Data', detail: 'Extracting rows, sheets, and headers' },
  { id: 'analyze', label: 'Analyzing Data', detail: 'Detecting column types, stats, and anomalies' },
  { id: 'clean', label: 'Cleaning Data', detail: 'Checking duplicates, missing cells, and formats' },
  { id: 'generate', label: 'Generating Results', detail: 'Computing quality score and summaries' },
  { id: 'preview', label: 'Preparing Preview', detail: 'Formatting interactive workspace preview' },
];

export const ANALYST_PROCESSING_STAGES: ProcessingStageItem[] = [
  { id: 'upload', label: 'Uploading File', detail: 'Validating dataset integrity' },
  { id: 'read', label: 'Reading Data', detail: 'Loading tabular records and headers' },
  { id: 'analyze', label: 'Analyzing Data', detail: 'Computing totals, averages, ranges & types' },
  { id: 'patterns', label: 'Detecting Patterns', detail: 'Identifying real trends, outliers & shares' },
  { id: 'charts', label: 'Generating Results', detail: 'Building charts & data-grounded insights' },
  { id: 'preview', label: 'Preparing Preview', detail: 'Opening interactive analytics dashboard' },
];

export const ENTRY_PROCESSING_STAGES: ProcessingStageItem[] = [
  { id: 'upload', label: 'Uploading File', detail: 'Checking file compatibility and size' },
  { id: 'read', label: 'Reading Data', detail: 'Reading columns and structured records' },
  { id: 'types', label: 'Analyzing Data', detail: 'Auto-detecting column types & formats' },
  { id: 'validate', label: 'Validating Entries', detail: 'Scanning for missing or invalid cells' },
  { id: 'generate', label: 'Generating Results', detail: 'Structuring editable spreadsheet grid' },
  { id: 'preview', label: 'Preparing Preview', detail: 'Ready for review, editing & export' },
];

/**
 * Runs real async work concurrently with a minimum staged processing duration (default 5000ms).
 * - Never pretends completion before `work()` resolves: if `work()` takes 9s, animation stays
 *   in the final working stage until the real work finishes.
 * - If `work()` finishes quickly (e.g. 400ms), smoothly completes the minimum 5-second visual
 *   stages before returning the real result.
 * - If `work()` rejects, aborts the timer immediately and rethrows the real error so the UI
 *   can show a helpful error message and safe Retry button.
 */
export async function runWithMinProcessingStages<T>(options: {
  work: () => Promise<T>;
  stages?: ProcessingStageItem[];
  minDurationMs?: number;
  tickMs?: number;
  onProgress?: (update: {
    currentStageIndex: number;
    percent: number;
    elapsedMs: number;
  }) => void;
}): Promise<T> {
  const stages = options.stages && options.stages.length > 0 ? options.stages : DEFAULT_PROCESSING_STAGES;
  const minDurationMs = Math.max(0, options.minDurationMs ?? MIN_PROCESSING_DURATION_MS);
  const tickMs = Math.max(50, options.tickMs ?? 150);
  const startedAt = Date.now();

  let workSettled = false;
  let workError: unknown = null;
  let workSucceeded = false;

  const emitProgress = () => {
    const elapsedMs = Date.now() - startedAt;
    const minRatio = minDurationMs > 0 ? Math.min(1, elapsedMs / minDurationMs) : 1;
    // Cap at 92% while real work is still in flight beyond minDurationMs
    const effectiveRatio = workSucceeded
      ? minRatio
      : Math.min(0.92, minRatio * 0.92);
    const stageIdx = Math.min(
      stages.length - 1,
      Math.floor(effectiveRatio * stages.length)
    );
    options.onProgress?.({
      currentStageIndex: stageIdx,
      percent: Math.round(effectiveRatio * 100),
      elapsedMs,
    });
  };

  emitProgress();
  const intervalId = setInterval(emitProgress, tickMs);

  let delayTimerId: ReturnType<typeof setTimeout> | null = null;
  const minDelayPromise = new Promise<void>((resolve) => {
    delayTimerId = setTimeout(resolve, minDurationMs);
  });

  try {
    const workPromise = options.work().then(
      (res) => {
        workSucceeded = true;
        workSettled = true;
        return res;
      },
      (err) => {
        workError = err;
        workSettled = true;
        throw err;
      }
    );

    // Wait for real work first; if it throws, fail immediately without waiting out remaining animation
    const result = await workPromise;
    // Real work succeeded — ensure minimum processing duration has elapsed before showing preview
    await minDelayPromise;

    clearInterval(intervalId);
    options.onProgress?.({
      currentStageIndex: stages.length - 1,
      percent: 100,
      elapsedMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    clearInterval(intervalId);
    if (delayTimerId) clearTimeout(delayTimerId);
    throw workSettled && workError !== null ? workError : err;
  }
}
