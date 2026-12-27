import type { WindowMethodArgs, WindowMethodResponse, WindowMethods } from '../../util/windowProvider/types';
import type { AirWindow } from '../types/air';
import { ApiCommonError } from '../types';

let nativeCallNumber = 0;

export const airAppCallWindow = <T extends keyof WindowMethods>(methodName: T, ...args: WindowMethodArgs<T>) => {
  const airWindow = window as AirWindow;
  const bridge = airWindow.airBridge;
  return new Promise<Awaited<WindowMethodResponse<T>>>((resolve, reject) => {
    nativeCallNumber++;
    const requestNumber = nativeCallNumber;
    const hasDeadline = methodName.startsWith('airInstallation');
    const timeout = hasDeadline ? setTimeout(() => {
      delete bridge.nativeCallCallbacks[requestNumber];
      reject(new Error('Installation service timed out'));
    }, 5000) : undefined;
    bridge.nativeCallCallbacks[requestNumber] = (response) => {
      clearTimeout(timeout);
      delete bridge.nativeCallCallbacks[requestNumber];
      if (!response.ok) reject(new Error(ApiCommonError.Unexpected));
      else resolve(response.result as Awaited<WindowMethodResponse<T>>);
    };
    try {
      if (airWindow.webkit) {
        airWindow.webkit?.messageHandlers.nativeCall.postMessage({
          requestNumber, methodName, arg0: args[0], arg1: args[1],
        });
      } else {
        const [arg0, arg1] = args;
        // The second argument can be a whole stored value, so it goes as the payload, unescaped
        const header = JSON.stringify(['nativeCall', requestNumber, methodName, arg0]);
        const payload = arg1 === undefined || typeof arg1 === 'string' ? arg1 : JSON.stringify(arg1);
        airWindow.androidApp!.postMessage(payload === undefined ? header : `${header}\n${payload}`);
      }
    } catch (error) {
      clearTimeout(timeout);
      delete bridge.nativeCallCallbacks[requestNumber];
      reject(error);
    }
  });
};
