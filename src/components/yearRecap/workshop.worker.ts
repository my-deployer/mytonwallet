import './artwork/chain';
import './artwork/cover';
import './artwork/finale';
import './artwork/gifts';
import './artwork/peak';
import './artwork/staking';
import './artwork/stars';
import './artwork/swaps';
import './artwork/transfers';

import type { WorkshopAnswer, WorkshopOrder } from './glass/workshop';

import { fillOrder } from './glass/workshop';

self.onmessage = ({ data: order }: MessageEvent<WorkshopOrder>) => {
  void fillOrder(order, send);
};
send({});

function send(answer: WorkshopAnswer, memory: Transferable[] = []) {
  self.postMessage(answer, { transfer: memory });
}
