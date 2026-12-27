import Testing
@testable import UISwap

@Suite("Swap sheet dismissal")
@MainActor
struct SwapDismissalTests {
    @Test(arguments: [true, false])
    func `swiping down during confirmation waits for the outcome and reports it once`(isSent: Bool) async {
        let dismissal = SwapDismissal()
        var reports: [Bool] = []
        dismissal.beginConfirmation()

        let outcome = await withCheckedContinuation { completion in
            Task { @MainActor in
                dismissal.report { reports.append($0) }
                #expect(reports.isEmpty)
                completion.resume(returning: isSent)
            }
        }
        dismissal.resolve(isSent: outcome)

        #expect(reports == [isSent])
    }

    @Test(arguments: [true, false])
    func `dismissing after confirmation reports the known outcome immediately`(isSent: Bool) {
        let dismissal = SwapDismissal()
        dismissal.beginConfirmation()
        dismissal.resolve(isSent: isSent)

        var reports: [Bool] = []
        dismissal.report { reports.append($0) }
        #expect(reports == [isSent])
    }

    @Test
    func `leaving without confirming reports no swap immediately`() {
        let dismissal = SwapDismissal()
        var reports: [Bool] = []
        dismissal.report { reports.append($0) }
        #expect(reports == [false])
    }
}
