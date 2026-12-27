import SwiftUI
import UIKit
import WalletResources
import XCTest
@testable import UISend

@MainActor
final class SendCommentInputTests: XCTestCase {
    func testFocusedFieldShowsOnlyTheAcceptedComment() async throws {
        _ = WalletResourcesBundle.bundle.load()
        var comment = ""
        let section = SendPayloadInputSection(
            isCommentRequired: false,
            isEncryptedMessageAvailable: false,
            binaryPayload: nil,
            stateInit: nil,
            isMessageEncrypted: .constant(false),
            comment: Binding(
                get: { comment },
                set: { comment = TransferPayloadPolicy.sanitizeComment($0) }
            )
        )
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = UIHostingController(rootView: section)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let editor = try XCTUnwrap(findEditor(in: window))
        XCTAssertTrue(editor.becomeFirstResponder())

        // The family emoji occupies 25 bytes and fits exactly at the end of the comment
        let expected = String(repeating: "a", count: 4975) + "👨‍👩‍👧‍👦"
        editor.insertText(expected + "я")
        try await assertVisibleComment(expected, in: editor)
        XCTAssertEqual(comment, expected)

        editor.insertText("!")
        try await assertVisibleComment(expected, in: editor)
        XCTAssertTrue(editor.isFirstResponder)
    }

    private func assertVisibleComment(_ expected: String, in editor: UITextView) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while editor.text != expected && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(editor.text == expected, "Expected \(expected.utf8.count) bytes, found \(editor.text.utf8.count)")
    }

    private func findEditor(in view: UIView) -> UITextView? {
        if let editor = view as? UITextView { return editor }
        for subview in view.subviews {
            if let editor = findEditor(in: subview) { return editor }
        }
        return nil
    }
}
