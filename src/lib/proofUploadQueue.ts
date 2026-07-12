import { useCallback, useRef, useState } from 'react';

// A small, component-scoped upload queue for proof photos — not a global
// singleton and not persisted (no AsyncStorage), since it only needs to
// survive as long as the courier delivery detail screen that owns it is
// open. "No offline mode yet" (Phase 6.1 scope) means this smooths over
// poor/intermittent connectivity while the screen is open, not app restarts
// or airplane mode.
//
// Single-concurrency by design: only one task uploads at a time, and queued
// tasks wait their turn. This is deliberate for a courier likely on a weak
// cellular connection — saturating it with parallel uploads would make
// every one of them more likely to time out, not less.

export type UploadQueueStatus = 'queued' | 'uploading' | 'retrying' | 'completed' | 'failed';

export interface UploadQueueTask<TResult> {
  taskId: string;
  dedupeKey: string;
  status: UploadQueueStatus;
  attempts: number;
  error: string | null;
  result: TResult | null;
}

const MAX_AUTO_RETRIES = 3;
const RETRY_DELAYS_MS = [1500, 4000, 9000];

interface InternalTask<TResult> extends UploadQueueTask<TResult> {
  run: () => Promise<{ result?: TResult; error?: string }>;
}

export function useUploadQueue<TResult>() {
  const [tasks, setTasks] = useState<UploadQueueTask<TResult>[]>([]);
  const tasksRef = useRef<Map<string, InternalTask<TResult>>>(new Map());
  const processingRef = useRef(false);

  const publish = useCallback(() => {
    setTasks(
      Array.from(tasksRef.current.values()).map(({ taskId, dedupeKey, status, attempts, error, result }) => ({
        taskId,
        dedupeKey,
        status,
        attempts,
        error,
        result,
      }))
    );
  }, []);

  const processQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;

    // `run()` is caller-supplied (PhotoCaptureCard's create/upload/finalize
    // chain) and is expected to report failure via a returned `{ error }`,
    // never a thrown/rejected promise. But if it ever does throw — a bug in
    // the caller, an unexpected native-module rejection, anything — this
    // try/finally is what stops that from permanently wedging the queue:
    // without it, an uncaught throw here would skip the
    // `processingRef.current = false` reset below and silently block every
    // subsequent enqueue for the rest of the component's lifetime, since
    // `enqueue`'s call to processQueue() would keep no-op'ing on the "already
    // processing" guard above.
    try {
      for (;;) {
        const next = Array.from(tasksRef.current.values()).find(
          (task) => task.status === 'queued' || task.status === 'retrying'
        );
        if (!next) break;

        next.status = 'uploading';
        publish();

        let outcome: { result?: TResult; error?: string };
        try {
          outcome = await next.run();
        } catch (err) {
          outcome = { error: err instanceof Error ? err.message : 'Upload failed unexpectedly.' };
        }

        // The task may have been cancelled/removed while its upload was in
        // flight — re-check it still exists before mutating.
        if (!tasksRef.current.has(next.taskId)) continue;

        if (outcome.error) {
          next.attempts += 1;
          next.error = outcome.error;

          if (next.attempts <= MAX_AUTO_RETRIES) {
            next.status = 'retrying';
            publish();
            const delay = RETRY_DELAYS_MS[Math.min(next.attempts - 1, RETRY_DELAYS_MS.length - 1)];
            await new Promise((resolve) => setTimeout(resolve, delay));
          } else {
            next.status = 'failed';
            publish();
          }
          continue;
        }

        next.status = 'completed';
        next.result = outcome.result ?? null;
        next.error = null;
        publish();
      }
    } finally {
      processingRef.current = false;
    }
  }, [publish]);

  // Deduplicates by `dedupeKey` (the caller's choice — PhotoCaptureCard uses
  // the photo's content hash) against any non-failed task already queued for
  // this key, so the same photo can't be enqueued twice by an accidental
  // double-tap. Failed tasks are excluded from the dedupe check so a manual
  // retry-by-re-adding still works.
  const enqueue = useCallback(
    (dedupeKey: string, run: () => Promise<{ result?: TResult; error?: string }>): string => {
      const existing = Array.from(tasksRef.current.values()).find(
        (task) => task.dedupeKey === dedupeKey && task.status !== 'failed'
      );
      if (existing) return existing.taskId;

      const taskId = `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      tasksRef.current.set(taskId, {
        taskId,
        dedupeKey,
        status: 'queued',
        attempts: 0,
        error: null,
        result: null,
        run,
      });
      publish();
      processQueue();
      return taskId;
    },
    [processQueue, publish]
  );

  // Only a task still 'queued' or 'retrying' (i.e. not currently uploading)
  // can be cancelled — once a task is 'uploading' its network request is
  // already in flight; this queue does not implement request abortion.
  const cancel = useCallback(
    (taskId: string) => {
      const task = tasksRef.current.get(taskId);
      if (!task || task.status === 'uploading') return;
      tasksRef.current.delete(taskId);
      publish();
    },
    [publish]
  );

  const retry = useCallback(
    (taskId: string) => {
      const task = tasksRef.current.get(taskId);
      if (!task || task.status !== 'failed') return;
      task.status = 'queued';
      task.attempts = 0;
      task.error = null;
      publish();
      processQueue();
    },
    [processQueue, publish]
  );

  // Dismisses a completed or permanently-failed task from the visible list
  // (does not affect anything already persisted server-side).
  const dismiss = useCallback(
    (taskId: string) => {
      const task = tasksRef.current.get(taskId);
      if (!task || task.status === 'uploading' || task.status === 'queued' || task.status === 'retrying') return;
      tasksRef.current.delete(taskId);
      publish();
    },
    [publish]
  );

  return { tasks, enqueue, cancel, retry, dismiss };
}
