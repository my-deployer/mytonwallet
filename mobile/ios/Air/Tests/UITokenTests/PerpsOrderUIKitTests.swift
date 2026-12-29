import Dependencies
import Testing
import UIKit
import WalletCore
import WalletContext
import WalletResources
@testable import UIComponents
@testable import UIToken

@MainActor @Suite(.serialized)
struct PerpsOrderUIKitTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test(arguments: [false, true])
    func tokenEquivalentIsReadOnlyAndDoesNotReserveSpaceForAnArrow(_ isEditing: Bool) throws {
        // Without a mark price the capsule keeps zero under the shine and cannot switch the unit
        var data = order(amount: "5")
        if isEditing {
            data.editingPosition = .init(id: "position", currentInput: .init(text: "10"), currentCollateral: "10", currentAmount: "$10",
                currentLeverage: 5, change: .reduce)
        }
        var requests: [PerpsOrderRequest] = []
        let content = PerpsOrderView(state: .init(data: data, onRequest: { requests.append($0) }), selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        content.layoutIfNeeded()
        let conversion = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_conversion" } as? TradeConversionControl)
        #expect(!conversion.isUserInteractionEnabled)
        #expect(conversion.accessibilityTraits == .staticText)
        let zero = PerpsFormatting.quantity("0", symbol: "ETH")
        #expect(conversion.accessibilityValue == zero)
        #expect(conversion.content.alpha == 1)
        let images = descendants(conversion).compactMap { $0 as? UIImageView }
        #expect(images.allSatisfy { $0.isHidden })
        conversion.sendActions(for: .touchUpInside)
        #expect(requests.isEmpty)
        #expect(content.amountField.accessibilityLabel?.hasSuffix("USD") == true)

        let selectable = TradeConversionControl(frame: .zero)
        selectable.update(text: zero, isTokenAmount: false, isStale: false, isEnabled: true, animated: false)
        #expect(selectable.isUserInteractionEnabled)
        #expect(selectable.intrinsicContentSize.width == conversion.intrinsicContentSize.width + 16)
    }

    @Test(arguments: [CGFloat(320), 390, 600])
    func quoteUpdatesRetainEditingAndKeepThePaymentRowReachable(_ width: CGFloat) async throws {
        var data = order(amount: "5")
        data.availableCollateral = .init(text: "100")
        data.status = .ready
        var request: PerpsOrderRequest?
        let state = PerpsOrderState(data: data) { request = $0 }
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.view = content
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 480))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { content.endEditing(true); window.isHidden = true }
        window.layoutIfNeeded()
        let field = content.amountField
        field.becomeFirstResponder()
        field.selectedTextRange = field.textRange(from: field.endOfDocument, to: field.endOfDocument)
        field.insertText("0")
        let edit = try #require(request)
        #expect(edit.input.amount.text == "50")
        var response = state.data
        response.status = .ready
        response.paymentAmount = "50.20"
        response.positionSize = "$100"
        #expect(state.update(data: response, for: edit))
        try await Task.sleep(for: .milliseconds(100))
        content.layoutIfNeeded()
        #expect(content.amountField === field)
        #expect(field.isFirstResponder)
        let selection = try #require(field.selectedTextRange)
        #expect(field.offset(from: field.beginningOfDocument, to: selection.start) == 2)
        let scroll = content.scrollView
        let bottom = max(0, scroll.contentSize.height - scroll.bounds.height)
        scroll.contentOffset.y = bottom
        content.setNeedsLayout()
        content.layoutIfNeeded()
        #expect(scroll.contentOffset.y == bottom)
        #expect(content.method.frame.maxY <= scroll.bounds.maxY)
        #expect(!scroll.delaysContentTouches)
        #expect(!scroll.showsVerticalScrollIndicator)
    }

    @Test(arguments: [-25, -5, 5, 25, 0])
    func animateAmountLayoutWhenCurrentAmountAppearsAndDisappears(_ percentage: Int) async throws {
        var data = order(amount: "100")
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100",
            currentAmount: "$100", currentLeverage: 5, liquidationPrice: "$1 500")
        data.positionSize = "$500"
        let state = PerpsOrderState(data: data, onRequest: { _ in })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.view = content
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 740))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { content.endEditing(true); window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        try #require(TradeMotion.enabled)
        let amount = content.amountField
        let initialAmountPosition = amount.layer.position
        let initialConversionPosition = content.conversion.layer.position
        let current = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_current" } as? UIControl)
        if percentage == 0 {
            amount.selectedTextRange = amount.textRange(from: amount.endOfDocument, to: amount.endOfDocument)
            amount.insertText("0")
        } else {
            let index = try #require([-25, -5, 5, 25].firstIndex(of: percentage))
            guard case .action(let action) = try #require(content.percentMenuConfiguration).rootPage.items[index] else {
                Issue.record("Not an action")
                return
            }
            #expect(!action.dismissesMenu)
            action.handler?()
        }
        try await Task.sleep(for: .milliseconds(50))
        #expect(state.hasPositionChanges)
        #expect(amount.layer.position.y < initialAmountPosition.y)
        #expect(content.conversion.layer.position.y < initialConversionPosition.y)
        #expect(amount.layer.animation(forKey: "position") != nil)
        #expect(content.conversion.layer.animation(forKey: "position") != nil)
        try await Task.sleep(for: .milliseconds(400))
        current.sendActions(for: .touchUpInside)
        try await Task.sleep(for: .milliseconds(50))
        #expect(!state.hasPositionChanges)
        #expect(amount.layer.position == initialAmountPosition)
        #expect(content.conversion.layer.position == initialConversionPosition)
        #expect(amount.layer.animation(forKey: "position") != nil)
        #expect(content.conversion.layer.animation(forKey: "position") != nil)
    }

    @Test(arguments: [false, true], ["funds", "unavailable"])
    func animateWarningsAlongsideAmountChanges(_ isDelayed: Bool, _ kind: String) async throws {
        var data = order(amount: "100")
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100",
            currentAmount: "$100", currentLeverage: 5, liquidationPrice: "$1 500")
        data.positionSize = "$500"
        var request: PerpsOrderRequest?
        let state = PerpsOrderState(data: data, onRequest: { request = $0 })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.view = content
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 640))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { content.endEditing(true); window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        try #require(TradeMotion.enabled)
        let initialCardHeight = content.amountCard.bounds.height
        let initialPaymentPosition = content.method.layer.position
        let views = descendants(content)
        let current = try #require(views.first { $0.accessibilityIdentifier == "futures_order_current" } as? UIControl)
        let notice = try #require(views.first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        let presence = try #require(notice.superview?.superview as? TradePresenceView)
        state.editAmount(.init(text: "125"))
        if isDelayed { try await Task.sleep(for: .milliseconds(100)) }
        var response = state.data
        response.status = .unavailable("The minimum position amount is $150.")
        if kind == "funds" { response.fundingRequirement = fundingRequirement(kind) }
        #expect(state.update(data: response, for: try #require(request)))
        try await Task.sleep(for: .milliseconds(50))
        #expect(state.hasPositionChanges)
        #expect(presence.showsContent)
        #expect(presence.content.layer.animation(forKey: "opacity") != nil)
        #expect(content.amountField.layer.animation(forKey: "position") != nil)
        #expect(content.conversion.layer.animation(forKey: "position") != nil)
        #expect(content.amountCard.bounds.height > initialCardHeight)
        #expect(content.amountCard.layer.animation(forKey: "bounds.size") != nil,
                "Card animations: \(content.amountCard.layer.animationKeys() ?? [])")
        #expect(content.method.layer.position.y > initialPaymentPosition.y)
        #expect(content.method.layer.animation(forKey: "position") != nil)
        let currentFrame = current.convert(current.bounds, to: content.amountCard)
        #expect(currentFrame.maxY <= presence.frame.minY)
        #expect(presence.frame.maxY <= content.amountCard.bounds.height)
        try await Task.sleep(for: .milliseconds(400))
        current.sendActions(for: .touchUpInside)
        #expect(state.update(data: data, for: try #require(request)))
        try await Task.sleep(for: .milliseconds(50))
        #expect(!state.hasPositionChanges)
        #expect(!presence.showsContent)
        #expect(presence.content.layer.animation(forKey: "opacity") != nil)
        #expect(content.amountCard.bounds.height == initialCardHeight)
        #expect(content.amountCard.layer.animation(forKey: "bounds.size") != nil,
                "Card animations: \(content.amountCard.layer.animationKeys() ?? [])")
        #expect(content.method.layer.position == initialPaymentPosition)
        #expect(content.method.layer.animation(forKey: "position") != nil)
    }

    @Test func noticeOfAnEditStaysInPlaceWhileTheNextAmountIsEstimated() throws {
        var data = order(amount: "80")
        data.input.isMargin = true
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100",
            currentAmount: "$100", currentLeverage: 5, liquidationPrice: "$1 500")
        data.status = .unavailable("Keep at least $95 as margin.")
        let state = PerpsOrderState(data: data, onRequest: { _ in })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 402, height: 640)
        content.layoutIfNeeded()
        let views = descendants(content)
        let notice = try #require(views.first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        let presence = try #require(notice.superview?.superview as? TradePresenceView)
        let percent = try #require(views.first { $0.accessibilityIdentifier == "futures_order_percent" })
        let frames = [presence.frame, percent.frame]
        #expect(presence.showsContent)

        state.request(.fraction(-25))
        content.refreshContent()
        #expect(state.data.status == .loading)
        #expect(presence.showsContent)
        #expect([presence.frame, percent.frame] == frames)

        state.request(.resetAmount)
        content.refreshContent()
        #expect(!presence.showsContent)
    }

    @Test func noticeOfANewOrderStaysInPlaceWhileTheNextAmountIsEstimated() throws {
        var data = order(amount: "20")
        data.status = .unavailable("Futures are unavailable. Please try again later.")
        var request: PerpsOrderRequest?
        let state = PerpsOrderState(data: data, onRequest: { request = $0 })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 402, height: 640)
        content.layoutIfNeeded()
        let views = descendants(content)
        let notice = try #require(views.first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        let presence = try #require(notice.superview?.superview as? TradePresenceView)
        let leverage = try #require(views.first { $0.accessibilityIdentifier == "futures_order_leverage" })
        let leverageFrame = leverage.convert(leverage.bounds, to: content)
        #expect(presence.showsContent)

        state.editAmount(.init(text: "205"))
        content.refreshContent()
        #expect(state.data.status == .loading)
        #expect(presence.showsContent)
        #expect(leverage.convert(leverage.bounds, to: content) == leverageFrame)

        var response = state.data
        response.status = .ready
        #expect(state.update(data: response, for: try #require(request)))
        content.refreshContent()
        #expect(!presence.showsContent)
    }

    @Test func networkFeeStaysWhileTheNextAmountIsEstimatedAndGoesAsAnotherSourcePays() throws {
        var data = order(amount: "20")
        data.hyperliquidBalance = "30"
        data.status = .ready
        data.networkFee = "0.73 USDC"
        data.showsPaymentFee = true
        let state = PerpsOrderState(data: data, onRequest: { _ in })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 402, height: 640)
        content.layoutIfNeeded()
        let fee = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_network_fee" })
        let presence = try #require(fee.superview?.superview as? TradePresenceView)
        #expect(presence.showsContent)

        state.editAmount(.init(text: "25"))
        content.refreshContent()
        #expect(state.data.status == .loading)
        #expect(presence.showsContent)

        state.selectFunding(.balance)
        content.refreshContent()
        #expect(state.data.status == .loading)
        #expect(!presence.showsContent)
    }

    @Test func networkFeeOfAnIncreaseGoesAsTheAmountBecomesSmallerThanTheCurrentOne() throws {
        var data = order(amount: "120")
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100",
            currentAmount: "$100", currentLeverage: 5, change: .increase)
        data.status = .ready
        data.networkFee = "0.3 GRAM"
        data.showsPaymentFee = true
        let state = PerpsOrderState(data: data, onRequest: { _ in })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 402, height: 640)
        content.layoutIfNeeded()
        let fee = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_network_fee" })
        let presence = try #require(fee.superview?.superview as? TradePresenceView)

        state.editAmount(.init(text: "130"))
        content.refreshContent()
        #expect(presence.showsContent)

        state.editAmount(.init(text: "80"))
        content.refreshContent()
        #expect(state.data.status == .loading)
        #expect(!presence.showsContent)
    }

    @Test func positionEditingUsesTheSharedUIKitControlsWithoutHostingTheForm() throws {
        var data = order(amount: "5")
        data.direction = .short
        data.editingPosition = .init(id: "position", currentInput: .init(text: "10"), currentCollateral: "10", currentAmount: "$10",
            currentLeverage: 5, change: .reduce)
        data.status = .ready
        let controller = PerpsOrderVC(data: data, onRequest: { _ in })
        controller.loadViewIfNeeded()
        #expect(controller.children.isEmpty)
        let views = descendants(controller.view)
        #expect(views.contains { $0 is NativeTradeEntryView })
        let field = try #require(views.compactMap { $0 as? TradeTextField }.first)
        #expect(!field.showsClearButton)
        #expect(views.contains { $0 is NativeTradeInputControls })
        #expect(views.contains { $0 is TradePaymentControl })
        #expect(views.contains { $0 is TradeKeypad })
    }

    @Test func unavailableReasonWrapsOutsideTheDisabledAction() throws {
        var data = order(amount: "10")
        let reason = "You already have a position in this market. Edit that position instead."
        data.status = .unavailable(reason)
        let content = PerpsOrderView(state: .init(data: data, onRequest: { _ in }), selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 320, height: 480)
        content.layoutIfNeeded()
        let notice = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        notice.superview?.layoutIfNeeded()
        #expect(notice.bounds.height >= notice.sizeThatFits(CGSize(width: notice.bounds.width, height: .greatestFiniteMagnitude)).height)
        #expect(descendants(notice).contains { $0.accessibilityLabel?.contains(reason) == true })
        let button = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_review" } as? WButton)
        #expect(!button.isEnabled)
        #expect(button.accessibilityLabel != reason)
    }

    @Test(arguments: [CGSize(width: 402, height: 844), CGSize(width: 375, height: 667)], [
        "Required: 3.01 USDC including fees. Available on Hyperliquid: 0.5 USDC.",
        "Нужно: 3,01 USDC с учётом комиссий. Доступно на Hyperliquid: 0,5 USDC.",
    ])
    func keepPaymentAccessibleWhenAnEditWarningAppears(size: CGSize, reason: String) throws {
        var data = order(amount: "14.95")
        data.editingPosition = .init(id: "position", currentInput: .init(text: "11.96"), currentCollateral: "11.96",
            currentAmount: "$11.96", currentLeverage: 5, change: .increase, liquidationPrice: "$335.00")
        data.positionSize = "$74.75"
        data.paymentAmount = "3.01"
        data.status = .unavailable(reason)
        let content = PerpsOrderView(state: .init(data: data, onRequest: { _ in }), selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(origin: .zero, size: size)
        content.layoutIfNeeded()
        if size.height < 800 {
            content.scrollView.contentOffset.y = max(0, content.scrollView.contentSize.height - content.scrollView.bounds.height)
            content.setNeedsLayout()
            content.layoutIfNeeded()
        }
        let payment = content.method.convert(content.method.bounds, to: content)
        let keypad = content.keypad.convert(content.keypad.bounds, to: content)
        #expect(payment.maxY <= keypad.minY - 88)
        #expect(payment.minY >= 0)
        let leverage = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_leverage" })
        let presence = try #require(leverage.superview?.superview as? TradePresenceView)
        #expect(!presence.showsContent)
        #expect(presence.content.alpha == 0)
        #expect(!presence.isUserInteractionEnabled)
        #expect(presence.accessibilityElementsHidden)
    }

    @Test(arguments: zip([CGFloat(64), 0], [CGFloat(0), 64]))
    func scrolledContentStaysInPlaceWhenTheBarAboveItChangesHeight(from: CGFloat, to: CGFloat) throws {
        var data = order(amount: "15")
        data.fundingRequirement = fundingRequirement("funds")
        let content = PerpsOrderView(state: PerpsOrderState(data: data, onRequest: { _ in }), selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.view = content
        controller.additionalSafeAreaInsets.top = from
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let scroll = content.scrollView
        let maxOffset = scroll.contentSize.height - scroll.bounds.height
        try #require(maxOffset > -scroll.contentInset.top + 20)
        scroll.contentOffset.y = -scroll.contentInset.top + 20
        let payment = content.method.convert(content.method.bounds, to: window)

        controller.additionalSafeAreaInsets.top = to
        window.layoutIfNeeded()
        #expect(content.method.convert(content.method.bounds, to: window) == payment)
    }

    @Test(arguments: [UIEdgeInsets(top: 0, left: 0, bottom: 20, right: 86), UIEdgeInsets(top: 0, left: 86, bottom: 20, right: 0)])
    func formKeepsClearOfTheNavigationButtonsBesideIt(_ insets: UIEdgeInsets) throws {
        var data = order(amount: "15")
        data.positionSize = "$100"
        let content = PerpsOrderView(state: PerpsOrderState(data: data, onRequest: { _ in }), selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.additionalSafeAreaInsets = insets
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 466, height: 678))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        content.install(in: controller.view)
        window.layoutIfNeeded()
        let positionSize = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_position_size" })
        let views: [UIView] = [content, positionSize, content.amountField, content.method, content.keypad]
        for view in views {
            let frame = view.convert(view.bounds, to: controller.view)
            #expect(frame.minX >= insets.left)
            #expect(frame.maxX <= 466 - insets.right)
        }
        #expect(content.frame.height == 678)
    }

    @Test(arguments: [CGFloat(320), 402])
    func fundingUpdatesRetainTheAmountEditorAndReflowTheFooter(_ width: CGFloat) async throws {
        var data = order(amount: "15")
        data.fundingRequirement = fundingRequirement("funds")
        let state = PerpsOrderState(data: data, onRequest: { _ in })
        let content = PerpsOrderView(state: state, selectFunding: {}, selectLeverage: {})
        let controller = UIViewController()
        controller.view = content
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 600))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { content.endEditing(true); window.isHidden = true }
        window.layoutIfNeeded()
        let field = content.amountField
        field.becomeFirstResponder()
        field.selectedTextRange = field.textRange(from: field.endOfDocument, to: field.endOfDocument)
        let notice = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)

        data.fundingRequirement = fundingRequirement("eth")
        #expect(state.update(data: data))
        try await Task.sleep(for: .milliseconds(100))
        content.layoutIfNeeded()
        #expect(notice.configuration?.title == data.fundingRequirement?.title)
        #expect(notice.bounds.height >= notice.sizeThatFits(CGSize(width: notice.bounds.width, height: .greatestFiniteMagnitude)).height)
        #expect(content.amountField === field)
        #expect(field.isFirstResponder)

        data.fundingRequirement = nil
        data.status = .ready
        data.positionSize = "$30"
        #expect(state.update(data: data))
        try await Task.sleep(for: .milliseconds(100))
        content.layoutIfNeeded()
        #expect(field.isFirstResponder)
        #expect(state.data.input.amount.text == "15")
        let selection = try #require(field.selectedTextRange)
        #expect(field.offset(from: field.beginningOfDocument, to: selection.start) == 2)
        let leverage = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_leverage" })
        #expect(try #require(leverage.superview?.superview as? TradePresenceView).showsContent)
        let review = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_review" } as? WButton)
        #expect(review.isEnabled)
    }

    @Test(arguments: [("funds", PerpsOrderRequest.Action.receiveUsdc), ("usdc", .buyUsdc), ("eth", .buyEth)])
    func fundingNoticeReplacesMetricsAndOffersTheMissingAsset(_ kind: String, expectedAction: PerpsOrderRequest.Action) throws {
        let requirement = fundingRequirement(kind)
        var data = order()
        data.fundingRequirement = requirement
        data.positionSize = "$20"
        data.availableCollateral = .init(text: "100")
        var requests: [PerpsOrderRequest] = []
        let content = PerpsOrderView(state: .init(data: data, onRequest: { requests.append($0) }), selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: 402, height: 844)
        content.layoutIfNeeded()
        let views = descendants(content)
        let notice = try #require(views.first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        let presence = try #require(notice.superview?.superview as? TradePresenceView)
        presence.layoutIfNeeded()
        let card = try #require(presence.superview)
        #expect(presence.frame.minX == 16)
        #expect(card.bounds.width - presence.frame.maxX == 16)
        #expect(card.bounds.height - presence.frame.maxY == 16)
        #expect(notice.bounds.height >= 78)
        #expect(notice.configuration?.title == requirement.title)
        #expect(notice.configuration?.message == requirement.message)
        for id in ["futures_order_leverage", "futures_order_liquidation_price", "futures_order_position_size"] {
            let metric = try #require(views.first { $0.accessibilityIdentifier == id })
            #expect(try #require(metric.superview?.superview as? TradePresenceView).showsContent == false)
        }
        let review = try #require(views.first { $0.accessibilityIdentifier == "futures_order_review" } as? WButton)
        #expect(!review.isEnabled)
        #expect(review.accessibilityLabel == requirement.buttonTitle)
        let action = try #require(descendants(notice).first { $0.accessibilityLabel == requirement.actionTitle } as? UIButton)
        action.sendActions(for: .touchUpInside)
        #expect(requests.last?.action == expectedAction)
        #expect(requests.last?.input.amount.text == "")
    }

    @Test(arguments: [CGFloat(320), 402], [
        ("Not enough USDC", "You need at least 10.3 USDC on Arbitrum to open a position.", "Buy USDC"),
        ("Недостаточно USDC", "Чтобы открыть позицию, нужно не менее 10.3 USDC в Arbitrum.", "Купить USDC"),
    ])
    func fitSimplifiedFundingHintAndBuyAction(width: CGFloat, copy: (title: String, message: String, action: String)) throws {
        let requirement = PerpsOrderDisplayData.FundingRequirement(title: copy.title, message: copy.message,
            buttonTitle: copy.title, actionTitle: copy.action, action: .buyUsdc)
        var data = order()
        data.fundingRequirement = requirement
        let content = PerpsOrderView(state: .init(data: data, onRequest: { _ in }), selectFunding: {}, selectLeverage: {})
        content.frame = CGRect(x: 0, y: 0, width: width, height: 844)
        content.layoutIfNeeded()
        let notice = try #require(descendants(content).first { $0.accessibilityIdentifier == "futures_order_unavailable" } as? NativeTradeNoticeView)
        notice.superview?.layoutIfNeeded()
        #expect(notice.configuration?.message == requirement.message)
        #expect(notice.bounds.height >= notice.sizeThatFits(CGSize(width: notice.bounds.width, height: .greatestFiniteMagnitude)).height)
        let label = try #require(descendants(notice).first { $0.accessibilityLabel?.contains(requirement.message) == true } as? UILabel)
        let action = try #require(descendants(notice).first { $0.accessibilityLabel == requirement.actionTitle } as? UIButton)
        let textFrame = label.convert(label.bounds, to: notice)
        let actionFrame = action.convert(action.bounds, to: notice)
        #expect(notice.bounds.contains(textFrame))
        #expect(notice.bounds.contains(actionFrame))
        #expect(!textFrame.intersects(actionFrame))
        #expect(label.bounds.height >= label.sizeThatFits(CGSize(width: label.bounds.width, height: .greatestFiniteMagnitude)).height)
    }

    @Test func returningToTheOrderRefreshesFundingWithTheUnchangedDraft() throws {
        var data = order(amount: "15")
        data.fundingRequirement = fundingRequirement("usdc")
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })
        controller.loadViewIfNeeded()
        controller.viewDidAppear(false)
        let initial = try #require(requests.last)
        #expect(initial.action == .refreshFunding)
        controller.viewDidAppear(false)
        #expect(requests.count == 1)
        controller.refreshFunding()
        let returning = try #require(requests.last)
        #expect(returning.action == .refreshFunding)
        #expect(returning.input.amount.text == "15")
        #expect(!controller.update(data: data, for: initial))
        data.fundingRequirement = nil
        #expect(controller.update(data: data, for: returning))
    }

    @Test(arguments: ["", "15"])
    func failedFundingRefreshOffersRetryWithoutChangingTheDraft(_ amount: String) async throws {
        var data = order(amount: amount)
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })
        controller.loadViewIfNeeded()
        controller.viewDidAppear(false)
        let initial = try #require(requests.last)
        data.status = .unavailable("Unable to refresh balances")
        #expect(controller.update(data: data, for: initial))
        try await Task.sleep(for: .milliseconds(100))
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        controller.view.layoutIfNeeded()
        let notice = try #require(descendants(controller.view).first {
            $0.accessibilityIdentifier == "futures_order_unavailable"
        } as? NativeTradeNoticeView)
        #expect(notice.configuration?.actionTitle == lang("Retry"))
        let retry = try #require(descendants(notice).first {
            $0.accessibilityLabel == lang("Retry")
        } as? UIButton)
        retry.sendActions(for: .touchUpInside)
        let request = try #require(requests.last)
        #expect(request.id != initial.id)
        #expect(request.action == .refreshFunding)
        #expect(request.input == data.input)
        retry.sendActions(for: .touchUpInside)
        #expect(requests.count == 2)
        #expect(!controller.update(data: data, for: initial))
    }

    @Test(arguments: [false, true])
    func balanceUpdatesDoNotSupersedeFundedEditingOrReview(_ isReview: Bool) throws {
        var data = order(amount: "15")
        data.status = .ready
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })
        controller.loadViewIfNeeded()
        controller.refreshBlockedFunding()
        #expect(requests.isEmpty)
        let views = descendants(controller.view)
        if isReview {
            let review = try #require(views.first { $0.accessibilityIdentifier == "futures_order_review" } as? WButton)
            review.sendActions(for: .touchUpInside)
        } else {
            let field = try #require(views.compactMap { $0 as? TradeTextField }.first)
            field.onChange?(.init(text: "20"))
        }
        let request = try #require(requests.last)
        #expect(request.action == (isReview ? .review : .amountChanged))
        controller.refreshBlockedFunding()
        #expect(requests.count == 1)
        data.input = request.input
        #expect(controller.update(data: data, for: request))
    }

    @Test func balanceUpdatesRefreshAFundedEmptyOpeningForm() throws {
        var data = order()
        data.availableCollateral = .init(text: "100")
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })
        controller.loadViewIfNeeded()

        controller.refreshBlockedFunding()
        let refresh = try #require(requests.last)
        #expect(refresh.action == .refreshFunding)
        #expect(refresh.input == data.input)
        controller.refreshBlockedFunding()
        #expect(requests.count == 1)

        #expect(controller.update(data: data, for: refresh))
        let maximum = try #require(descendants(controller.view).first {
            $0.accessibilityIdentifier == "futures_order_fraction_100"
        } as? UIControl)
        maximum.sendActions(for: .touchUpInside)
        #expect(requests.last?.input.fraction == 100)
        #expect(requests.last?.input.amount.text == "100")
        controller.refreshBlockedFunding()
        #expect(requests.count == 2)
    }

    @Test(arguments: [false, true])
    func balanceUpdatesRecheckBlockedFundingWithTheSameDraft(_ hasRefreshError: Bool) throws {
        var data = order(amount: "15")
        data.fundingRequirement = fundingRequirement("eth")
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })
        controller.refreshFunding()
        let initial = try #require(requests.last)
        if hasRefreshError {
            data.fundingRequirement = nil
            data.status = .unavailable("Unable to refresh balances")
        }
        #expect(controller.update(data: data, for: initial))
        controller.refreshBlockedFunding()
        let refresh = try #require(requests.last)
        #expect(requests.count == 2)
        #expect(refresh.id != initial.id)
        #expect(refresh.action == .refreshFunding)
        #expect(refresh.input == data.input)
        #expect(!controller.update(data: data, for: initial))
    }

    @Test func balanceUpdatesRecheckBlockedFundingAfterTheSheetCloses() {
        var data = order(amount: "15")
        data.status = .unavailable("Not enough to pay", isDepositShortfall: true)
        var requests: [PerpsOrderRequest] = []
        let controller = PerpsOrderVC(data: data, onRequest: { requests.append($0) })

        controller.setEstimateRefreshSuspended(true)
        controller.refreshBlockedFunding()
        controller.refreshBlockedFunding()
        #expect(requests.isEmpty)

        controller.setEstimateRefreshSuspended(false)
        #expect(requests.map(\.action) == [.refreshFunding])
        #expect(requests.first?.input == data.input)
    }

    @Test func payWithOffersZeroBalanceTokensOnlyOnSupportedChains() throws {
        let account = MAccount(id: UUID().uuidString + "-mainnet", title: "Test", type: .mnemonic,
                               byChain: [.arbitrum: .init(address: "test"), .ton: .init(address: "test")])
        let gram = ApiPerpsDepositAsset(tokenId: "ton:native", symbol: "GRAM", name: "Gram", decimals: 9, blockchain: "ton")
        var data = order(amount: "15")
        data.account = account
        data.hyperliquidBalance = "12"
        data.depositAssets = [
            gram,
            .init(tokenId: "solana:native", symbol: "SOL", name: "Solana", decimals: 9, blockchain: "solana"),
        ]

        try withDependencies {
            $0.context = .live
            $0.accountStore = .makePreview(accounts: [account], selectedAccountId: account.id)
        } operation: {
            var request: PerpsOrderRequest?
            let controller = PerpsOrderVC(data: data, onRequest: { request = $0 })
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = controller
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            window.layoutIfNeeded()
            let pay = try #require(descendants(controller.view).first { $0.accessibilityIdentifier == "futures_order_payment" } as? UIControl)
            UIView.performWithoutAnimation { pay.sendActions(for: .touchUpInside) }

            let navigation = try #require(controller.presentedViewController as? UINavigationController)
            navigation.view.layoutIfNeeded()
            let picker = try #require(navigation.topViewController as? TokenSelectionVC)
            picker.view.layoutIfNeeded()
            let content = try #require(picker.view.subviews.compactMap { $0 as? TokenPickerContentView }.first)
            let pager = try #require(content.subviews.compactMap { $0 as? WSegmentedController }.first)
            let list = try #require(pager.viewControllers.first?.scrollingView as? UICollectionView)
            list.layoutIfNeeded()
            let cells = list.indexPathsForVisibleItems.sorted().compactMap { list.cellForItem(at: $0) as? TokenCell }
            try #require(cells.count == 3)
            let labels = cells.map { cell in descendants(cell).compactMap { ($0 as? UILabel)?.text } }
            #expect(labels[0].contains("12 USDC"))
            #expect(labels[1].contains("0 USDC"))
            #expect(labels[2].contains("0 GRAM"))
            cells[2].tokenSelected()
            #expect(request?.action == .fundingChanged)
            #expect(request?.input.deposit == gram)
            #expect(request?.input.amount.text == "15")
        }
    }

    @Test func editingAPositionHasNoAccountSwitcherAndCannotSelectAnotherAccount() async throws {
        var data = order(amount: "100")
        data.account = MAccount(id: "1-mainnet", title: "Wallet", type: .mnemonic,
                               byChain: [.arbitrum: .init(address: "0x1234")])
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100",
                                    currentAmount: "$100", currentLeverage: 5)
        var selectedAccounts: [String] = []
        let controller = PerpsOrderVC(data: data, onSelectAccount: { selectedAccounts.append($0) }, onRequest: { _ in })
        controller.loadViewIfNeeded()
        await controller.selectAccount("2-mainnet")
        // The info button takes the switcher's place
        let leading = try #require(controller.navigationItem.leftBarButtonItem?.customView)
        #expect(descendants(leading).contains { $0.accessibilityIdentifier == "futures_order_info" })
        #expect(!descendants(leading).contains { $0.accessibilityIdentifier == "futures_order_account" })
        #expect(selectedAccounts.isEmpty)
    }

    private func order(amount: String = "") -> PerpsOrderDisplayData {
        PerpsOrderDisplayData(token: .ETH, direction: .long, paymentToken: .ETH, input: .init(amount: amount, leverage: 5), maxLeverage: 40)
    }

    private func fundingRequirement(_ kind: String) -> PerpsOrderDisplayData.FundingRequirement {
        let title: String
        let message: String
        let button: String
        switch kind {
        case "eth":
            title = "Not enough ETH for the fee"
            message = "Fees on Arbitrum are paid in ETH. Buy 0.0001 ETH."
            button = "Not Enough ETH"
        case "usdc":
            title = "Not enough USDC"
            message = "You need at least 10.2 USDC on Arbitrum to open a position."
            button = "Not Enough USDC"
        default:
            return .init(title: "No USDC or ETH on Arbitrum",
                         message: "You need at least 10.7 USDC on Arbitrum to open a position.",
                         buttonTitle: "Not Enough Funds", actionTitle: "Receive USDC", action: .receiveUsdc)
        }
        return .init(title: title, message: message, buttonTitle: button,
            actionTitle: kind == "eth" ? "Buy ETH" : "Buy USDC", action: kind == "eth" ? .buyEth : .buyUsdc)
    }

    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }
}
