import { clamp, lerp } from '../math';

const MAX_ROTATION_DEGREES = 15;
const ROTATION_PER_CARD_OFFSET = 1.7;
const PERSPECTIVE_PER_WIDTH = 150 / 84;
const PIVOT_PER_WIDTH = 0.6;
// The perspective of the native NFT cover flow for its 144 pt tile
const COVER_FLOW_TILE = 144;
const COVER_FLOW_PERSPECTIVE = 150;
const COVER_FLOW_NEIGHBOR_OPACITY = 0.5;
const COVER_FLOW_NEIGHBOR_SCALE = 0.92;

/**
 * The distance between the centres of a card of the cover flow and its neighbour, whose turned and shrunk outer edge
 * peeks out
 */
export function getCoverFlowNeighborDistance(width: number, peek: number) {
  const { project } = getTurn(1, width, getCoverFlowPerspective(width));
  const outerEdge = width / 2;

  return outerEdge + peek - COVER_FLOW_NEIGHBOR_SCALE * project(outerEdge);
}

/** Native cover flow `P * T(pivot) * Ry * T(-pivot)`, including projected inner-edge correction */
export function getCarouselPose(cardOffset: number, width: number) {
  const { matrix, project } = getTurn(cardOffset, width, PERSPECTIVE_PER_WIDTH * width);
  const innerEdge = cardOffset > 0 ? -width / 2 : width / 2;

  return {
    matrix,
    edgeCorrection: (innerEdge - project(innerEdge)) * Math.min(1, Math.abs(cardOffset)),
  };
}

/**
 * The centre of a card of the cover flow from the centre of the strip, and its turn, as in the native NFT cover flow.
 * A neighbour is half transparent and a little smaller. Farther cards fade out right behind it, turned and shrunk the
 * same way, so that only the neighbour peeks out. The scale applies to the turned card, about its centre.
 */
export function getCoverFlowPose(cardOffset: number, width: number, neighborDistance: number) {
  const distance = Math.abs(cardOffset);
  const nearness = Math.min(1, distance);

  return {
    center: clamp(cardOffset, -1, 1) * neighborDistance,
    matrix: getTurn(cardOffset, width, getCoverFlowPerspective(width)).matrix,
    scale: lerp(1, COVER_FLOW_NEIGHBOR_SCALE, nearness),
    opacity: lerp(lerp(1, COVER_FLOW_NEIGHBOR_OPACITY, nearness), 0, clamp(distance - 1, 0, 1)),
  };
}

function getCoverFlowPerspective(width: number) {
  return (COVER_FLOW_PERSPECTIVE * width) / COVER_FLOW_TILE;
}

function getTurn(cardOffset: number, width: number, perspective: number) {
  const angle = (-clamp(cardOffset * ROTATION_PER_CARD_OFFSET, -1, 1) * MAX_ROTATION_DEGREES * Math.PI) / 180;
  const pivot = PIVOT_PER_WIDTH * width * (cardOffset > 0 ? 1 : -1);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const translateX = pivot * (1 - cos);
  const translateZ = pivot * sin;

  function project(edge: number) {
    return (edge * cos + translateX) / ((edge * sin) / perspective + 1 - translateZ / perspective);
  }

  return {
    matrix: [
      cos, 0, -sin, sin / perspective,
      0, 1, 0, 0,
      sin, 0, cos, -cos / perspective,
      translateX, 0, translateZ, 1 - translateZ / perspective,
    ],
    project,
  };
}
