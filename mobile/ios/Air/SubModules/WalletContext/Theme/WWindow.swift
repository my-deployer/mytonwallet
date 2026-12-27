//
//  UIWindowUtils.swift
//  UIComponents
//
//  Created by Sina on 6/30/24.
//

import UIKit

/// Wallet navigation stays in its own window, including when a sheet finishes under the lock.
@MainActor
public final class AppLockWindow: UIWindow {
    weak var walletWindow: UIWindow?
    private let wasAccessibilityHidden: Bool
    private let wasInteractionEnabled: Bool

    public init(over walletWindow: UIWindow) {
        self.walletWindow = walletWindow
        wasAccessibilityHidden = walletWindow.accessibilityElementsHidden
        wasInteractionEnabled = walletWindow.isUserInteractionEnabled
        if let scene = walletWindow.windowScene {
            super.init(windowScene: scene)
        } else {
            super.init(frame: walletWindow.bounds)
        }
        windowLevel = .alert
        // The launch screen's color, which the passcode screen fades in from
        backgroundColor = .systemBackground
        overrideUserInterfaceStyle = walletWindow.overrideUserInterfaceStyle
        tintColor = walletWindow.tintColor
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(walletDidBecomeKey),
            name: UIWindow.didBecomeKeyNotification,
            object: walletWindow
        )
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public func show(_ root: UIViewController) {
        walletWindow?.endEditing(true)
        walletWindow?.isUserInteractionEnabled = false
        walletWindow?.accessibilityElementsHidden = true
        rootViewController = root
        makeKeyAndVisible()
    }

    public func hide() {
        let restoreKey = isKeyWindow
        isHidden = true
        rootViewController = nil
        walletWindow?.isUserInteractionEnabled = wasInteractionEnabled
        walletWindow?.accessibilityElementsHidden = wasAccessibilityHidden
        if restoreKey { walletWindow?.makeKey() }
    }

    /// A sheet that closes under the lock gives focus back to the field it covered. UIKit then makes the wallet's window
    /// key and opens its keyboard over the passcode keypad.
    @objc private func walletDidBecomeKey() {
        guard !isHidden else { return }
        walletWindow?.endEditing(true)
        makeKey()
    }
}

public final class WWindow: UIWindow, WSensitiveDataProtocol {

    /// Runs when the phone is shaken and no responder in front of the window has taken the shake
    public var onShake: (() -> Void)?

    public override init(windowScene: UIWindowScene) {
        super.init(windowScene: windowScene)
        backgroundColor = .black
    }
    
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
    
    public override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake {
            onShake?()
        }
        super.motionEnded(motion, with: event)
    }

    @MainActor
    public func updateTheme() {
        if tintColor != AirTintColor {
            tintColor = AirTintColor
        }
        NotificationCenter.default.post(name: .updateTheme, object: self)
    }

    public func updateSensitiveData() {
        if let rootViewController {
            Self.updateSensitiveData(in: rootViewController)
        }
        resetSensitiveDataReveals()
    }

    public func resetSensitiveDataReveals() {
        NotificationCenter.default.post(name: .updateSensitiveData, object: self)
    }

    static func updateSensitiveData(in rootViewController: UIViewController) {
        var visited: Set<ObjectIdentifier> = []

        func _updateView(_ view: UIView) {
            // Container controllers and their children can reach the same view subtree.
            guard visited.insert(ObjectIdentifier(view)).inserted else { return }
            if let view = view as? WSensitiveDataProtocol {
                view.updateSensitiveData()
            }
            for subview in view.subviews {
                _updateView(subview)
            }
        }

        func _updateViewController(_ vc: UIViewController) {
            guard vc.isViewLoaded else { return }
            guard nil == visited.update(with: ObjectIdentifier(vc)) else { return }
            
            if let vc = vc as? WSensitiveDataProtocol {
                vc.updateSensitiveData()
            }
            _updateView(vc.view)
            if let presented = vc.presentedViewController {
                _updateViewController(presented)
            }
            if let vc = vc as? UITabBarController {
                for tabVC in vc.viewControllers ?? [] {
                    _updateViewController(tabVC)
                }
            }
            if let vc = vc as? UINavigationController {
                for navChildVC in vc.viewControllers {
                    _updateViewController(navChildVC)
                }
            }
            for vc in vc.children {
                _updateViewController(vc)
            }
        }
        
        _updateViewController(rootViewController)
    }
}

public extension Notification.Name {
    static let updateTheme = Notification.Name("updateTheme")
    static let updateSensitiveData = Notification.Name("updateSensitiveData")
}
