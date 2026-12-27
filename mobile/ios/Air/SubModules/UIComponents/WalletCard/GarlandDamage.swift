import Foundation

/// The wear of the New Year garland, one for every card of the app and kept in memory only, so a relaunch brings back a
/// whole garland with new thresholds: from snap `sparkAt` of an overpulled bulb the wire sparks, on snap `breakAt` it
/// breaks, and every few snaps after that it tears again
@MainActor
final class GarlandDamage {
    enum SnapOutcome { case quiet, spark, breaks, tears }

    static let shared = GarlandDamage()

    static let sparkAtRange = 3...15
    static let breakAtMin = 5
    static let breakAtMax = 25
    // At least two snaps pass between the first sparks and the break
    static let breakAfterSpark = 3
    static let tearAgainRange = 2...5
    // Most sparks come out by the bulbs that were pulled until they snapped, the rest by any bulb
    static let sparkAtPulled: Float = 0.9

    let sparkAt: Int
    let breakAt: Int
    private(set) var snapCount = 0
    /// The snap on which the wire breaks next: `breakAt`, then a few snaps after each break
    private(set) var nextBreakAt: Int
    /// The bulbs that snapped back at least once, in the order of their first snap
    private(set) var pulledBulbs: [Int] = []
    /// The rope links that broke, as the indices of their first nodes, in the order they broke
    private(set) var breakLinks: [Int] = []
    private let randomInt: (ClosedRange<Int>) -> Int
    private let random: () -> Float

    var isBroken: Bool { !breakLinks.isEmpty }
    var isSparking: Bool { !isBroken && snapCount >= sparkAt }

    /// `randomInt` picks a number in a closed range, and `random` one in 0..<1
    init(
        randomInt: @escaping (ClosedRange<Int>) -> Int = { Int.random(in: $0) },
        random: @escaping () -> Float = { Float.random(in: 0..<1) }
    ) {
        self.randomInt = randomInt
        self.random = random
        let sparkAt = randomInt(Self.sparkAtRange)
        self.sparkAt = sparkAt
        breakAt = randomInt(max(Self.breakAtMin, sparkAt + Self.breakAfterSpark)...Self.breakAtMax)
        nextBreakAt = breakAt
    }

    /// Counts the snap of an overpulled bulb
    func recordSnap(of bulb: Int) -> SnapOutcome {
        if !pulledBulbs.contains(bulb) { pulledBulbs.append(bulb) }
        snapCount += 1
        if snapCount >= nextBreakAt { return isBroken ? .tears : .breaks }
        return isSparking ? .spark : .quiet
    }

    func markBroken(link: Int) {
        breakLinks.append(link)
        nextBreakAt = snapCount + randomInt(Self.tearAgainRange)
    }

    /// The bulb of the next sparks: one of the pulled bulbs mostly, any of `bulbCount` bulbs otherwise
    func sparkBulb(bulbCount: Int) -> Int {
        guard !pulledBulbs.isEmpty, random() < Self.sparkAtPulled else { return randomInt(0...(bulbCount - 1)) }
        return pulledBulbs[randomInt(0...(pulledBulbs.count - 1))]
    }
}
