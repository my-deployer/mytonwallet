import Testing
@testable import UIComponents

@MainActor
@Suite("New Year garland touches")
struct GarlandTouchTests {
    // The middle bulb, away from the box
    private static let bulb = 6

    @Test func aTouchUnderTheGlassBetweenTwoBulbsBelongsToTheGarland() {
        let simulation = GarlandSimulation(damage: GarlandDamage(randomInt: { $0.upperBound }))
        let left = simulation.ropeCount + Self.bulb - 1
        let right = simulation.ropeCount + Self.bulb
        // Halfway between the bulbs and below their glass, out of reach of either bulb and of the wire
        let x = (simulation.x[left] + simulation.x[right]) / 2
        let y = max(simulation.y[left], simulation.y[right]) + 13
        #expect(simulation.hitTest(x: x, y: y))
        #expect(!simulation.hitTest(x: x, y: y + 30))
    }
}
