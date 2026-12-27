import React, { memo } from '../../lib/teact/teact';

import type { NewYearGarlandProps } from './NewYearGarland';

import { createChunkLoader } from '../../util/chunkLoading';

import useChunk from '../../hooks/useChunk';

const loadNewYearGarland = createChunkLoader(() => import('./NewYearGarland').then((module) => module.default));

function NewYearGarlandAsync(props: NewYearGarlandProps) {
  const NewYearGarland = useChunk(loadNewYearGarland, true);

  return NewYearGarland && <NewYearGarland {...props} />;
}

export default memo(NewYearGarlandAsync);
