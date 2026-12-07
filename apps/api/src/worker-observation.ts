import { Logger } from '@nestjs/common';

type Worker = 'bus-care' | 'bus-refunds' | 'ticket-corrections' | 'trip-suspensions' | 'subscriptions';

// Never log provider/database exceptions or business payloads from a background task.
export function reportWorkerFailure(worker: Worker) {
  Logger.warn('Background worker failed; existing recovery policy remains in effect.', worker);
}
