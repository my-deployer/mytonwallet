import type {
  ApiFuturesRouteOrderErrorCode, ApiFuturesRouteOrderOperation, ApiOperation, ApiOperationStepState,
  ApiPerpsOrderOperation, ApiPerpsOrderRoute,
} from '../types';

type RoutedOrder = ApiPerpsOrderOperation & { order: { route: ApiPerpsOrderRoute } };

/**
 * The account's operations with each Futures route order as one operation from its swap to its position. Until its
 * order starts signing, the operation is the one the backend follows: an attempt at the order keeps a record from
 * before its build, and a restart may leave that record with nothing signed. From the signature on the operation names
 * the record (`orderId`), which keeps what the swap did (`order.route`), and is told by that record alone under the
 * same id, with the same steps, so it goes on where the backend's part ended. The record itself stays listed, as the
 * order's own state is read from it.
 */
export function composeFuturesRouteOrders(orders: ApiOperation[], followed: ApiOperation[]): ApiOperation[] {
  const records = orders.filter(isRoutedOrder);
  if (!records.length) return [...orders, ...followed];

  const followedIds = new Set<string>();
  const composed = followed.map((operation) => {
    if (operation.kind !== 'futuresRouteOrder') return operation;
    followedIds.add(operation.id);

    const record = records.find(({ id, order }) => (
      id === operation.orderId && order.route.operationId === operation.id
    ));
    return record ? buildFuturesRouteOrderOfRecord(record) : operation;
  });

  // An operation the app no longer follows at the backend is told by what is left of it: the newest of its records
  const left = new Map<string, RoutedOrder>();
  for (const record of records) {
    const { operationId } = record.order.route;
    const kept = left.get(operationId);
    if (!followedIds.has(operationId) && (!kept || kept.createdAt < record.createdAt)) left.set(operationId, record);
  }

  return [...orders, ...[...left.values()].map(buildFuturesRouteOrderOfRecord), ...composed];
}

/** The order records of a Futures route order, by the operation's id */
export function findFuturesRouteOrderRecords(orders: ApiOperation[], operationId: string) {
  return orders.filter((record): record is RoutedOrder => (
    isRoutedOrder(record) && record.order.route.operationId === operationId
  ));
}

function isRoutedOrder(operation: ApiOperation): operation is RoutedOrder {
  // A stored record is read as it is, also one that keeps no order
  const order: ApiPerpsOrderOperation['order'] | undefined = operation.kind === 'perpsOrder'
    ? operation.order : undefined;
  return Boolean(order?.route);
}

/**
 * The Futures route order as its order record tells it: the swap done, and the deposit and the order where the record
 * has them. An order that moved nothing leaves the operation stopped with the native coin in the wallet, as the swap
 * before it delivered.
 */
function buildFuturesRouteOrderOfRecord(record: RoutedOrder): ApiFuturesRouteOrderOperation {
  const { order, steps } = record;
  const { operationId, price, createdAt, ...route } = order.route;
  const isUnsent = record.state === 'failed';
  const findState = (id: 'deposit' | 'trade'): ApiOperationStepState => (
    steps.find((step) => step.id === id)?.state ?? 'pending'
  );
  const error = record.error && {
    code: (isUnsent ? 'open_not_sent' : record.error.code) as ApiFuturesRouteOrderErrorCode,
    message: record.error.message,
  };

  return {
    id: operationId,
    kind: 'futuresRouteOrder',
    accountId: record.accountId,
    state: isUnsent ? 'needsAttention' : record.state,
    steps: [
      { id: 'swap', state: 'done' },
      { id: 'deposit', state: findState('deposit') },
      { id: 'trade', state: findState('trade') },
    ],
    createdAt,
    updatedAt: record.updatedAt,
    ...(error && { error }),
    route,
    order: {
      kind: order.kind === 'increase' ? 'increase' : 'open',
      assetId: order.assetId,
      side: order.side!,
      leverage: order.leverage!,
      price,
      ...(order.deposit && { fromAmount: order.deposit.amount }),
      amount: order.amount,
      ...(order.result && { result: order.result }),
    },
    orderId: record.id,
  };
}
