import Testing
@testable import UIComponents

@MainActor
@Suite("New Year garland sparks and break")
struct GarlandDamageTests {
    private static let frame: Float = 1.0 / 60
    // The middle bulb, away from the box
    private static let bulb = 6

    /// Lowest thresholds: sparks from snap 3, the break on snap 6
    private func lowestDamage() -> GarlandDamage {
        GarlandDamage(randomInt: { $0.lowerBound })
    }

    /// Pulls the bulb far down until it snaps back, and lets go
    private func overpull(_ simulation: GarlandSimulation, bulb: Int = Self.bulb) {
        let k = simulation.ropeCount + bulb
        let x = simulation.x[k]
        let y = simulation.y[k]
        simulation.pointerDown(x: x, y: y)
        simulation.pointerMove(x: x, y: y + 8)
        simulation.pointerMove(x: x, y: y + 400)
        simulation.advance(Self.frame)
        simulation.pointerUp()
    }

    private func advance(_ simulation: GarlandSimulation, seconds: Float) {
        for _ in 0..<Int(seconds / Self.frame) { simulation.advance(Self.frame) }
    }

    @Test func thresholdsStayInTheirRangesWithTwoSnapsBetweenTheFirstSparksAndTheBreak() {
        let lowest = lowestDamage()
        #expect(lowest.sparkAt == 3)
        #expect(lowest.breakAt == 6)
        let highest = GarlandDamage(randomInt: { $0.upperBound })
        #expect(highest.sparkAt == 15)
        #expect(highest.breakAt == 25)
        for _ in 0..<500 {
            let damage = GarlandDamage()
            #expect((3...15).contains(damage.sparkAt))
            #expect((5...25).contains(damage.breakAt))
            #expect(damage.breakAt - damage.sparkAt >= 3)
        }
    }

    @Test func theWireSparksFromSnapSparkAtWhileTheBulbsStillWork() {
        let damage = lowestDamage()
        let simulation = GarlandSimulation(damage: damage)
        for _ in 0..<2 { overpull(simulation) }
        advance(simulation, seconds: 1)
        #expect(!simulation.isSparking)
        #expect(simulation.sparkCount == 0)

        overpull(simulation)
        #expect(simulation.isSparking)
        #expect(simulation.sparkCount > 0)
        #expect(!simulation.isBroken)
    }

    @Test func theWireBreaksOnSnapBreakAtAndTheBulbsGoDark() {
        let damage = lowestDamage()
        let simulation = GarlandSimulation(damage: damage)
        simulation.lightUp()
        for _ in 0..<5 { overpull(simulation) }
        #expect(!simulation.isBroken)

        overpull(simulation)
        #expect(simulation.isBroken)
        // The bulb hangs closer to the left end, so the link on its right breaks
        #expect(damage.breakLinks == [simulation.attach[Self.bulb]])
        // The burst flickers for 0.8 s, and the last sparks dripping off the torn ends burn out by 1.42 s
        advance(simulation, seconds: 1.5)
        #expect(simulation.intensity.allSatisfy { $0 == 0 })
        #expect(simulation.ledLevel == 0)
        #expect(simulation.sparkCount == 0)

        let mode = simulation.mode
        simulation.pointerDown(x: GarlandSimulation.boxX, y: GarlandSimulation.boxY)
        simulation.pointerUp()
        #expect(simulation.mode == mode)
    }

    @Test func aNewGarlandOfABrokenWireHangsBrokenWithoutABurst() {
        let damage = lowestDamage()
        let first = GarlandSimulation(damage: damage)
        for _ in 0..<6 { overpull(first) }
        #expect(first.isBroken)

        let second = GarlandSimulation(damage: damage)
        second.lightUp()
        second.advance(Self.frame)
        #expect(second.isBroken)
        #expect(second.brokenLinks == damage.breakLinks)
        #expect(second.sparkCount == 0)
        #expect(second.flashCount == 0)
        #expect(second.intensity.allSatisfy { $0 == 0 })
    }

    @Test func mostSparksComeOutByThePulledBulbsInEqualShares() {
        // Picks from ranges of each size run through them in turn, and exactly 9 of every 10 draws fall under 0.9
        var picks: [Int: Int] = [:]
        var draws = 0
        let damage = GarlandDamage(
            randomInt: { range in
                let pick = picks[range.count, default: 0]
                picks[range.count] = pick + 1
                return range.lowerBound + pick % range.count
            },
            random: {
                draws += 1
                return Float(draws % 10) / 10
            }
        )
        for bulb in [2, 9] { _ = damage.recordSnap(of: bulb) }
        var counts = [Int](repeating: 0, count: GarlandSimulation.bulbCount)
        for _ in 0..<1000 { counts[damage.sparkBulb(bulbCount: GarlandSimulation.bulbCount)] += 1 }
        // 900 by the pulled bulbs, half by each, and the other 100 by every bulb in turn, 16 of them by the pulled ones
        #expect(counts[2] == 458)
        #expect(counts[9] == 458)
        #expect(counts.reduce(0, +) - counts[2] - counts[9] == 84)
    }

    @Test func theWireTearsAgainTwoToFiveSnapsAfterEachBreak() {
        let lowest = lowestDamage()
        let lowestOutcomes = (1...10).map { _ in
            let outcome = lowest.recordSnap(of: Self.bulb)
            if outcome == .breaks || outcome == .tears { lowest.markBroken(link: 1) }
            return outcome
        }
        #expect(lowestOutcomes == [.quiet, .quiet, .spark, .spark, .spark, .breaks, .quiet, .tears, .quiet, .tears])

        let highest = GarlandDamage(randomInt: { $0.upperBound })
        var highestBreaks: [Int] = []
        for snap in 1...35 {
            let outcome = highest.recordSnap(of: Self.bulb)
            guard outcome == .breaks || outcome == .tears else { continue }
            highest.markBroken(link: 1)
            highestBreaks.append(snap)
        }
        #expect(highestBreaks == [25, 30, 35])
    }

    @Test func aWireHeldOnBothSidesOfThePulledBulbTearsTowardsTheFartherHold() {
        let damage = lowestDamage()
        let simulation = GarlandSimulation(damage: damage)
        for _ in 0..<6 { overpull(simulation) }
        // The right part hangs on two hooks and the right end, and bulb 9 is closer to the hook on its left than to the
        // right end
        let bulb = 9
        for _ in 0..<2 { overpull(simulation, bulb: bulb) }
        #expect(simulation.brokenLinks == [simulation.attach[Self.bulb], simulation.attach[bulb]])
        advance(simulation, seconds: 0.5)
        #expect(simulation.opacity.allSatisfy { $0 == 1 })
    }

    @Test func aWireHeldOnOneSideOfThePulledBulbTearsTowardsItAndDropsWhatHangsFree() {
        let damage = lowestDamage()
        let simulation = GarlandSimulation(damage: damage)
        for _ in 0..<6 { overpull(simulation) }
        // The bulb now hangs at the free end of the left part
        for _ in 0..<2 { overpull(simulation) }
        let socket = simulation.attach[Self.bulb]
        #expect(simulation.brokenLinks == [socket, socket - 1])

        let k = simulation.ropeCount + Self.bulb
        advance(simulation, seconds: 0.2)
        #expect(simulation.opacity[k] > 0 && simulation.opacity[k] < 1)
        #expect(simulation.opacity[socket] == simulation.opacity[k])
        advance(simulation, seconds: 0.3)
        #expect(simulation.opacity[k] == 0)
        #expect(simulation.opacity[socket] == 0)
        #expect(simulation.opacity.indices.filter { simulation.opacity[$0] < 1 } == [socket, k])
    }

    @Test func aNewGarlandAppliesEveryBreakAndDroppedPartAtOnce() {
        let damage = lowestDamage()
        let first = GarlandSimulation(damage: damage)
        for _ in 0..<8 { overpull(first) }
        #expect(first.brokenLinks.count == 2)

        let second = GarlandSimulation(damage: damage)
        #expect(second.brokenLinks == damage.breakLinks)
        let socket = second.attach[Self.bulb]
        let k = second.ropeCount + Self.bulb
        #expect(second.opacity.indices.filter { second.opacity[$0] < 1 } == [socket, k])
        #expect(second.opacity[k] == 0)
        #expect(second.sparkCount == 0)
        #expect(second.flashCount == 0)
    }

    @Test func aReleaseWithoutASnapIsNotCounted() {
        let damage = lowestDamage()
        let simulation = GarlandSimulation(damage: damage)
        let k = simulation.ropeCount + Self.bulb
        let x = simulation.x[k]
        let y = simulation.y[k]
        simulation.pointerDown(x: x, y: y)
        simulation.pointerMove(x: x, y: y + 8)
        simulation.pointerMove(x: x, y: y + 30)
        simulation.advance(Self.frame)
        simulation.pointerUp()
        #expect(damage.snapCount == 0)
    }
}
