import { useEffect, useMemo, useState } from '../../../lib/teact/teact';

import { withTimeout } from '../../../util/schedulers';

import useLastCallback from '../../../hooks/useLastCallback';

export const SEARCH_REQUEST_TIMEOUT_MS = 5000;

const REQUEST_DELAY_MS = 250;

/** A result shows only under the query it was found for, and a failed or a late request finds nothing */
export default function useSearchRequest<T>(query: string, load: (query: string) => Promise<T | undefined>) {
  const request = useMemo(() => (query ? { query } : undefined), [query]);
  const [answer, setAnswer] = useState<{ request: typeof request; result?: T }>();
  const loadLast = useLastCallback(load);

  useEffect(() => {
    if (!request) return undefined;

    let isCurrent = true;
    const timeout = window.setTimeout(async () => {
      const result = await withTimeout(loadLast(request.query), SEARCH_REQUEST_TIMEOUT_MS, undefined);
      if (isCurrent) setAnswer({ request, result });
    }, REQUEST_DELAY_MS);

    return () => {
      isCurrent = false;
      window.clearTimeout(timeout);
    };
  }, [request, loadLast]);

  const currentAnswer = request && answer?.request === request ? answer : undefined;

  return { result: currentAnswer?.result, isPending: Boolean(request) && !currentAnswer };
}
