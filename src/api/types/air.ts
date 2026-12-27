import type { bigintReviver } from '../../util/bigint';
import type { WindowMethodResponse, WindowMethods } from '../../util/windowProvider/types';
import type { callApi, handleInstallationStateChange, initApi } from '../providers/direct/connector';

type NativeCallbackResponse =
  | { ok: false }
  | { ok: true; result: Awaited<WindowMethodResponse<keyof WindowMethods>> };

interface AirBridge {
  initApi: typeof initApi;
  callApi: typeof callApi;
  handleInstallationStateChange: typeof handleInstallationStateChange;
  bigintReviver: typeof bigintReviver;
  nativeCallCallbacks: Record<number, (response: NativeCallbackResponse) => void>;
}

interface AndroidAppBridge {
  /**
   * Takes a JSON array that names the call and holds its short arguments, then, after a line break, an optional
   * payload that the bridge passes on unparsed, such as an update or a stored value. Only the main frame of the
   * bundled SDK page is heard.
   */
  postMessage(message: string): void;
}

export type AirWindow = Window & typeof globalThis & {
  airBridge: AirBridge;
  webkit?: any;
  androidApp?: AndroidAppBridge;
};
