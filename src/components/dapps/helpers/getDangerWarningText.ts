import type { ApiDappTransferDangerTitle } from '../../../api/types';
import type { LangFn } from '../../../hooks/useLang';

/**
 * The text of a dangerous request's warning: what the SDK tells makes it dangerous as the heading, and that the
 * transaction is most likely a scam
 */
export function getDangerWarningText(lang: LangFn, dangerTitle: ApiDappTransferDangerTitle | undefined) {
  const scamWarning = lang('$dangerous_transaction_warning');

  return dangerTitle ? `**${lang(dangerTitle)}** ${scamWarning}` : `**${scamWarning}**`;
}
