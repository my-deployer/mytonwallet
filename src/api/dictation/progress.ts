import { createSignal } from '../../util/signals';

export interface DictationProgress {
  received: number;
  total: number;
  percent: number;
  isWaiting: boolean;
}

// The window owns the downloads. Reading progress must not load the model manager into the main chunk.
export const [getDictationProgress, setDictationProgress] = createSignal<DictationProgress | undefined>();
