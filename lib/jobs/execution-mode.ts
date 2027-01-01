import 'server-only';
import { IntelligenceError } from '@/lib/intelligence/service';

export type CollectionExecutionMode = 'inline' | 'queued';

const DEFAULT_EXECUTION_MODE: CollectionExecutionMode = 'inline';

// Transitional switch between the legacy inline collection execution and the
// queue-driven worker execution. Defaults to inline so existing behavior is
// preserved until workers are enabled deliberately.
export function collectionExecutionMode(): CollectionExecutionMode {
  const raw = (process.env.COLLECTION_EXECUTION_MODE ?? DEFAULT_EXECUTION_MODE)
    .trim()
    .toLowerCase();
  if (raw === '' || raw === 'inline') return 'inline';
  if (raw === 'queued') return 'queued';
  throw new IntelligenceError(
    500,
    'INVALID_COLLECTION_EXECUTION_MODE',
    `Unsupported COLLECTION_EXECUTION_MODE "${raw}". Use "inline" or "queued".`
  );
}
