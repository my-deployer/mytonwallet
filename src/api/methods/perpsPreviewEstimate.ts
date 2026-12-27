import type { ApiPerpsEstimatePositionRequest, ApiPerpsQuote } from '../types';

import { pause } from '../../util/schedulers';
import { isPerpsSwapFunding } from '../common/perps';
import { SEC } from '../constants';
import { perpsEstimatePosition } from './perps';

type PreviewKind = ApiPerpsQuote['kind'] | 'draft';
type Estimate = ReturnType<typeof perpsEstimatePosition>;

export type PerpsPreviewEstimate = {
  sequence: number;
  estimate: typeof perpsEstimatePosition;
};

type Preview = {
  cooldown?: Promise<void>;
  last?: { key: string; result: Estimate; expiresAt: number };
  latest: Map<PreviewKind, number>;
  waiting: Map<PreviewKind, { key: string; result: Estimate }>;
  usedAt: number;
};

const SWAP_DEPOSIT_PREVIEW_TTL = 10 * SEC;
const previews = new Map<string, Preview>();
let sequence = 0;

/** Only display quotes share a result. Review calls the endpoint directly with freshly read state. */
export function createPerpsPreviewEstimate(accountId: string, kind: PreviewKind): PerpsPreviewEstimate {
  // A slower account or book read from an earlier edit can finish after the newest edit.
  const order = ++sequence;
  return { sequence: order, estimate: (request) => estimatePerpsPreview(accountId, kind, order, request) };
}

function estimatePerpsPreview(
  accountId: string, kind: PreviewKind, order: number, request: ApiPerpsEstimatePositionRequest,
): Estimate {
  const now = Date.now();
  for (const [id, preview] of previews) {
    if (!preview.waiting.size && !preview.cooldown && now - preview.usedAt >= 60 * SEC) previews.delete(id);
  }
  const id = JSON.stringify([accountId, request.address, request.asset]);
  const preview: Preview = previews.get(id) ?? { latest: new Map(), waiting: new Map(), usedAt: now };
  previews.set(id, preview);
  preview.usedAt = now;
  if (preview.last && now >= preview.last.expiresAt) preview.last = undefined;
  const key = JSON.stringify(request);
  const waiting = preview.waiting.get(kind);
  if (order < (preview.latest.get(kind) ?? 0)) {
    if (waiting?.key === key) return waiting.result;
    if (preview.last?.key === key) return preview.last.result;
    return Promise.reject(new Error('PerpsReviewChanged'));
  }
  preview.latest.set(kind, order);
  if (waiting?.key === key) return waiting.result;
  preview.waiting.delete(kind);
  if (preview.last?.key === key) return preview.last.result;

  if (!preview.cooldown) return send();
  const result = waitToSend();
  preview.waiting.set(kind, { key, result });
  return result;

  async function waitToSend() {
    while (preview.cooldown) {
      await preview.cooldown;
      if (preview.waiting.get(kind)?.result !== result) throw new Error('PerpsReviewChanged');
    }
    preview.waiting.delete(kind);
    return send();
  }

  function send() {
    preview.cooldown = pause(SEC).then(() => {
      preview.cooldown = undefined;
    });
    const result = perpsEstimatePosition(request);
    const last = { key, result, expiresAt: Infinity };
    preview.last = last;

    function forget() {
      if (preview.last === last) preview.last = undefined;
    }
    void result.then((estimate) => {
      if ('error' in estimate) forget();
      else if (isPerpsSwapFunding(request.fundingSource)) last.expiresAt = Date.now() + SWAP_DEPOSIT_PREVIEW_TTL;
    }, forget);
    return result;
  }
}
