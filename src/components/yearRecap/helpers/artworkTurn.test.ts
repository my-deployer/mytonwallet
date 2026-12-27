import { ArtworkTurn } from './artworkTurn';

const FRAME = 1 / 60;

describe('ArtworkTurn', () => {
  it('follows the finger from the place where it was taken', () => {
    const turn = new ArtworkTurn();

    turn.drag({ x: 20, y: 5 }, 0);
    expect(turn.value).toEqual([0, 0]);

    // 30 pixels are 0.2 radians, which the limit of 0.45 makes 0.45 * tanh(0.2 / 0.45)
    turn.drag({ x: 50, y: 5 }, 16);
    expect(turn.value[0]).toBeCloseTo(0.1878, 4);
    expect(turn.value[1]).toBe(0);
  });

  it('never turns farther than its limit', () => {
    const turn = new ArtworkTurn();

    turn.drag({ x: 0, y: 0 }, 0);
    turn.drag({ x: -2000, y: 2000 }, 16);

    expect(turn.value[0]).toBeCloseTo(-0.45, 4);
    expect(turn.value[1]).toBeCloseTo(0.2, 4);
  });

  it('stays while the finger holds it, and swings back past its place once let go', () => {
    const turn = new ArtworkTurn();
    turn.drag({ x: 0, y: 0 }, 0);
    turn.drag({ x: 60, y: 0 }, 16);
    const [held] = turn.value;

    expect(play(turn, 1).every(([aside]) => aside === held)).toBe(true);

    turn.release(1000);
    const way = play(turn, 3).map(([aside]) => aside);
    expect(Math.max(...way)).toBeLessThan(held);
    expect(Math.min(...way)).toBeLessThan(-0.01);
    expect(turn.value).toEqual([0, 0]);
  });

  it('goes on the way the finger threw it, unless it stopped before it let go', () => {
    const [thrown, stopped] = [30, 500].map((releaseTime) => {
      const turn = new ArtworkTurn();
      turn.drag({ x: 0, y: 0 }, 0);
      turn.drag({ x: 15, y: 0 }, 16);
      turn.drag({ x: 30, y: 0 }, 30);
      turn.release(releaseTime);
      const start = turn.value[0];

      return play(turn, 0.1)[0][0] - start;
    });

    expect(thrown).toBeGreaterThan(0);
    expect(stopped).toBeLessThan(0);
  });

  it('does not jump when it is taken on its way back', () => {
    const turn = new ArtworkTurn();
    turn.drag({ x: 0, y: 0 }, 0);
    turn.drag({ x: 60, y: 0 }, 16);
    turn.release(1000);
    play(turn, 0.1);
    const before = turn.value;

    turn.drag({ x: -40, y: 12 }, 1100);

    expect(before[0]).toBeGreaterThan(0.05);
    expect(turn.value).toEqual(before);
  });
});

/** The turns of each frame in the next `duration` seconds */
function play(turn: ArtworkTurn, duration: number) {
  return Array.from({ length: Math.round(duration / FRAME) }, () => {
    turn.advance(FRAME);
    return turn.value;
  });
}
