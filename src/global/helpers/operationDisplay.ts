import type { ApiOperation, ApiOperationState } from '../../api/types';

import { isOperationOutcomeUnknown } from './operationState';

/** The ring of an operation that just started still reads as a ring */
export const OPERATION_RING_MIN_PROGRESS = 0.12;

/** A running step counts as half done, so the progress moves when a step starts */
const RUNNING_STEP_SHARE = 0.5;

export type OperationPhase =
  | 'inProgress'
  /** Waits for the user, who continues it with the action */
  | 'needsAction'
  | 'completed'
  /** Stopped; the status says where the funds it moved are */
  | 'failed';

export type OperationTone = 'secondary' | 'accent' | 'positive' | 'negative';

export type OperationStepState =
  | 'pending'
  | 'active'
  /** The step waits for the user */
  | 'needsAction'
  | 'done'
  | 'failed'
  /** The operation stopped at the step without knowing whether the step went through */
  | 'unknown';

export interface OperationStep {
  id: string;
  /** The kind's name of the step, empty when it names none */
  title: string;
  /** What the kind tells of the step under its name on the operation's screen, such as what it swaps and where */
  detail?: string;
  state: OperationStepState;
}

/** How a long operation reads on its toast, its banner and its card, whatever its kind */
export interface OperationDisplayData {
  id: string;
  phase: OperationPhase;
  title: string;
  /** What the operation is about, such as the market a buy is in */
  subtitle: string;
  /** What is happening now, or how it ended */
  status: string;
  /** The share of its steps done, from 0 to 1 */
  progress: number;
  image?: string;
  /** The button of its card in this phase */
  actionTitle?: string;
  /**
   * It stopped where what it did may have gone through. It then reads as while it ran, tells where to look, and offers
   * no Retry, as a retry could repeat what already went through, and no Hide, as the backend may still follow it.
   */
  isOutcomeUnknown?: true;
  /** The plan of a long operation, one entry per step in order; absent from what has no plan */
  steps?: OperationStep[];
}

/** What a kind of operation says of one; the shared rules pick among it by how the operation stands */
export interface OperationKindTexts {
  /** The title while it runs, also while it waits for the user and once it stops with an unknown outcome */
  titles: Record<Exclude<OperationPhase, 'needsAction'>, string>;
  subtitle: string;
  status: string;
  image?: string;
  /** The buttons of its cards by phase, such as the one that finishes it while it waits for the user */
  actionTitles?: Partial<Record<OperationPhase, string>>;
  /** The names of its steps, by step ID */
  stepTitles?: Partial<Record<string, string>>;
  /** The line under each step's name on the operation's screen, by step ID */
  stepDetails?: Partial<Record<string, string>>;
}

/** The shared reading of a long operation: its phase, progress and plan, with what its kind says of it */
export function buildOperationDisplayData(operation: ApiOperation, texts: OperationKindTexts): OperationDisplayData {
  const phase = getOperationPhase(operation.state);
  const isOutcomeUnknown = phase === 'failed' && isOperationOutcomeUnknown(operation);
  const {
    titles, actionTitles, stepTitles, stepDetails, ...rest
  } = texts;

  return {
    ...rest,
    id: operation.id,
    phase,
    title: phase === 'needsAction' || isOutcomeUnknown ? titles.inProgress : titles[phase],
    progress: getOperationProgress(operation),
    // Neither Retry nor Hide for what may have gone through, on any surface
    actionTitle: isOutcomeUnknown ? undefined : actionTitles?.[phase],
    isOutcomeUnknown: isOutcomeUnknown || undefined,
    steps: buildOperationSteps(operation, stepTitles, stepDetails),
  };
}

/** The phase its glyph and status color show: one whose outcome is unknown shows as waiting for a look */
export function getOperationShownPhase(
  { phase, isOutcomeUnknown }: Pick<OperationDisplayData, 'phase' | 'isOutcomeUnknown'>,
): OperationPhase {
  return isOutcomeUnknown ? 'needsAction' : phase;
}

/** The color of the status line in a shown phase */
export function getOperationStatusTone(phase: OperationPhase): OperationTone {
  switch (phase) {
    case 'inProgress': return 'secondary';
    case 'needsAction': return 'accent';
    case 'completed': return 'positive';
    default: return 'negative';
  }
}

/**
 * A toast that tells how an operation ended holds its banner back until the toast goes. The banner of one whose
 * outcome is unknown stays beside that toast, as the banner of one waiting for the user stays beside the toast that
 * asks to finish it.
 */
export function isBannerHeldByToast(operation: ApiOperation) {
  const phase = getOperationPhase(operation.state);

  return phase === 'completed' || (phase === 'failed' && !isOperationOutcomeUnknown(operation));
}

/** Running, waiting and a state this version doesn't know read as in progress */
export function getOperationPhase(state: ApiOperationState): OperationPhase {
  switch (state) {
    case 'needsAuthorization':
      return 'needsAction';
    case 'completed':
      return 'completed';
    case 'needsAttention':
    case 'failed':
    case 'cancelled':
      return 'failed';
    default:
      return 'inProgress';
  }
}

function getOperationProgress({ state, steps }: ApiOperation) {
  if (state === 'completed' || !steps.length) return 1;

  const done = steps.reduce((sum, step) => (
    sum + (step.state === 'done' ? 1 : step.state === 'running' ? RUNNING_STEP_SHARE : 0)
  ), 0);

  return done / steps.length;
}

/** The steps run in order: those before the first one not done are done, and those after it are still to come */
function buildOperationSteps(
  operation: ApiOperation,
  titles: Partial<Record<string, string>> = {},
  details: Partial<Record<string, string>> = {},
): OperationStep[] {
  const { steps } = operation;
  const stopIndex = operation.state === 'completed' ? -1 : steps.findIndex(({ state }) => state !== 'done');

  return steps.map(({ id }, index): OperationStep => {
    let state: OperationStepState;
    if (stopIndex === -1 || index < stopIndex) {
      state = 'done';
    } else if (index > stopIndex) {
      state = 'pending';
    } else {
      state = getStopStepState(operation);
    }

    const detail = details[id];
    return { id, title: titles[id] ?? '', state, ...(detail && { detail }) };
  });
}

function getStopStepState(operation: ApiOperation): OperationStepState {
  switch (operation.state) {
    case 'needsAuthorization':
      return 'needsAction';
    case 'needsAttention':
    case 'failed':
    case 'cancelled':
      return isOperationOutcomeUnknown(operation) ? 'unknown' : 'failed';
    default:
      return 'active';
  }
}
