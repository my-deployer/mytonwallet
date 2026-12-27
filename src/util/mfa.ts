import { IS_GRAMWALLET } from '../config';

export function buildMfaStartParam(id: string) {
  return `${IS_GRAMWALLET ? 'g' : 'm'}_${id}`;
}
