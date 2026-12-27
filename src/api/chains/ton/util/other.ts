import type { Cell, TupleReader } from '@ton/core';
import { sha256_sync } from '@ton/crypto';

import safeExec from '../../../../util/safeExec';

export function sha256BigInt(s: string): bigint {
  return BigInt(`0x${sha256_sync(s).toString('hex')}`);
}

export function readCellOpt(stack: TupleReader): Cell | undefined {
  return safeExec(() => stack.readCellOpt(), {
    shouldIgnoreError: true,
  }) ?? undefined;
}
