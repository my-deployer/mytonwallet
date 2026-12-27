//
//  Haptics.swift
//  UIComponents
//
//  Centralized haptic feedback utility for consistent tactile feedback across the app.
//

import CoreHaptics
import UIKit

/// Standardized haptic feedback types used throughout the app.
public enum HapticType {
    /// Light "tick" for selection changes (pickers, carousels, menus)
    case selection
    
    /// Light tap for copy actions and soft confirmations
    case lightTap
    
    /// UI state transitions (expand/collapse, modal present)
    case transition
    
    /// Drag and drop, reordering operations
    case drag
    
    case chartSelection

    /// One of a row of light ticks, such as those of a number counting up. `strength` is from 0 to 1.
    case tick(strength: CGFloat)

    /// A dull blow, such as a firework going off. `strength` is from 0 to 1.
    case thump(strength: CGFloat)

    /// Something heavy coming down, stronger than any single blow. `strength` is from 0 to 1.
    case landing(strength: CGFloat)

    /// Successful completion of an action
    case success
    
    /// Error or failure notification
    case error
}

/// Centralized haptic feedback manager for consistent tactile feedback.
@MainActor
public enum Haptics {
    
    // MARK: - Prepared Generators
    
    private static let selectionGenerator = UISelectionFeedbackGenerator()
    private static let softImpactGenerator = UIImpactFeedbackGenerator(style: .soft)
    private static let rigidImpactGenerator = UIImpactFeedbackGenerator(style: .rigid)
    private static let lightImpactGenerator = UIImpactFeedbackGenerator(style: .light)
    private static let heavyImpactGenerator = UIImpactFeedbackGenerator(style: .heavy)
    private static let notificationGenerator = UINotificationFeedbackGenerator()
    
    /// Prepare generators ahead of time for lower latency feedback
    public static func prepare(_ type: HapticType) {
        switch type {
        case .selection:
            selectionGenerator.prepare()
            
        case .lightTap:
            softImpactGenerator.prepare()
            
        case .transition:
            softImpactGenerator.prepare()
            
        case .drag:
            rigidImpactGenerator.prepare()
            
        case .chartSelection, .tick:
            lightImpactGenerator.prepare()

        case .thump:
            heavyImpactGenerator.prepare()

        case .landing:
            LandingHaptic.prepare()

        case .success:
            notificationGenerator.prepare()

        case .error:
            notificationGenerator.prepare()
        }
    }
    
    // MARK: - Play Haptic
    
    /// Play the specified haptic feedback type
    @MainActor
    public static func play(_ type: HapticType) {
        switch type {
        case .selection:
            selectionGenerator.selectionChanged()
            
        case .lightTap:
            softImpactGenerator.impactOccurred()
            
        case .transition:
            softImpactGenerator.impactOccurred(intensity: 0.75)
            
        case .drag:
            rigidImpactGenerator.impactOccurred()

        case .chartSelection:
            lightImpactGenerator.impactOccurred(intensity: 0.75)

        case .tick(let strength):
            lightImpactGenerator.impactOccurred(intensity: strength)

        case .thump(let strength):
            heavyImpactGenerator.impactOccurred(intensity: strength)

        case .landing(let strength):
            if !LandingHaptic.play(strength: Float(strength)) { heavyImpactGenerator.impactOccurred(intensity: strength) }

        case .success:
            notificationGenerator.notificationOccurred(.success)
            
        case .error:
            notificationGenerator.notificationOccurred(.error)
        }
    }
}

/// The hardest blow with a rumble that dies down after it, which the system's generators do not have
@MainActor
private enum LandingHaptic {
    private static let rumbleDuration: TimeInterval = 0.3

    private static let engine: CHHapticEngine? = {
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics, let engine = try? CHHapticEngine() else { return nil }
        // Leaves the sound of other apps alone
        engine.playsHapticsOnly = true
        engine.isAutoShutdownEnabled = true
        return engine
    }()

    static func prepare() {
        engine?.start(completionHandler: nil)
    }

    /// Returns false where the device cannot play it
    static func play(strength: Float) -> Bool {
        guard let engine else { return false }
        func event(_ type: CHHapticEvent.EventType, intensity: Float, sharpness: Float, duration: TimeInterval) -> CHHapticEvent {
            CHHapticEvent(eventType: type, parameters: [
                CHHapticEventParameter(parameterID: .hapticIntensity, value: intensity * strength),
                CHHapticEventParameter(parameterID: .hapticSharpness, value: sharpness),
            ], relativeTime: 0, duration: duration)
        }
        let fading = CHHapticParameterCurve(parameterID: .hapticIntensityControl, controlPoints: [
            .init(relativeTime: 0, value: 1), .init(relativeTime: 0.1, value: 0.6), .init(relativeTime: rumbleDuration, value: 0),
        ], relativeTime: 0)
        do {
            let pattern = try CHHapticPattern(events: [
                event(.hapticTransient, intensity: 1, sharpness: 0.4, duration: 0),
                event(.hapticContinuous, intensity: 1, sharpness: 0.1, duration: rumbleDuration),
            ], parameterCurves: [fading])
            try engine.start()
            try engine.makePlayer(with: pattern).start(atTime: CHHapticTimeImmediate)
            return true
        } catch {
            return false
        }
    }
}
