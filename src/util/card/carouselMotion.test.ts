import { getCoverFlowNeighborDistance, getCoverFlowPose } from './carouselMotion';

function expectMatrix(matrix: number[], expected: number[]) {
  expect(matrix).toHaveLength(16);
  matrix.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 6));
}

// A 144 px card is the 144 pt tile of the native `NftDetailsCoverFlow`, so the turns are its own transforms
describe('NFT cover flow of the iOS app', () => {
  // The outer edge of a card turned by 15 degrees projects 70.733 px from its centre, and 65.075 px once shrunk to 0.92
  it('places a neighbour so that its turned and shrunk outer edge peeks out by the given width', () => {
    expect(getCoverFlowNeighborDistance(144, 10)).toBeCloseTo(16.925468, 5);
    expect(getCoverFlowNeighborDistance(288, 20)).toBeCloseTo(33.850936, 5);
  });

  it.each([[0, 1], [0.5, 0.96], [1, 0.92], [2, 0.92], [-0.25, 0.98], [-3, 0.92]])(
    'scales a card %s steps away to %s', (cardOffset, scale) => {
      expect(getCoverFlowPose(cardOffset, 144, 30).scale).toBeCloseTo(scale, 9);
    },
  );

  it.each([[0, 0], [0.5, 15], [1, 30], [2, 30], [3, 30], [-0.25, -7.5], [-2, -30]])(
    'centres a card %s steps away %s px from the middle', (cardOffset, center) => {
      expect(getCoverFlowPose(cardOffset, 144, 30).center).toBeCloseTo(center, 9);
    },
  );

  it.each([[0, 1], [0.5, 0.75], [1, 0.5], [1.5, 0.25], [2, 0], [3, 0], [-1, 0.5], [-1.75, 0.125]])(
    'shows a card %s steps away with an opacity of %s', (cardOffset, opacity) => {
      expect(getCoverFlowPose(cardOffset, 144, 30).opacity).toBeCloseTo(opacity, 9);
    },
  );

  // `CATransform3DTranslate(CATransform3DRotate(CATransform3DTranslate(P, 86.4, 0, 0), -15°, 0, 1, 0), -86.4, 0, 0)`,
  // where `P` is the identity with `m34` = -1/150
  it('turns the next card as the native transform does', () => {
    expectMatrix(getCoverFlowPose(1, 144, 30).matrix, [
      0.965925826, 0, 0.258819045, -0.00172546,
      0, 1, 0, 0,
      -0.258819045, 0, 0.965925826, -0.006439506,
      2.944008609, 0, -22.361965497, 1.14907977,
    ]);
  });

  it('turns a card halfway to the next step by 12.75 degrees', () => {
    expectMatrix(getCoverFlowPose(0.5, 144, 30).matrix, [
      0.975342321, 0, 0.220697435, -0.001471316,
      0, 1, 0, 0,
      -0.220697435, 0, 0.975342321, -0.006502282,
      2.130423508, 0, -19.068258386, 1.127121723,
    ]);
  });
});
