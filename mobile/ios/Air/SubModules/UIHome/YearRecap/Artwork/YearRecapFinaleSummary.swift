import CoreGraphics
import Foundation
import Metal
import simd
import WalletContext

private let PANEL_SECTION = SIMD2<Float>(352, 56)
/// The panel is laid out as a section of the app's lists, on glass that the sky shows through. Its corners are those of Home's banners.
private let PANEL_CORNER: Float = 26
private let PANEL_RIM: Float = 20
/// Over the first row and under the last one
private let PANEL_INSET: Float = 7
private let PANEL_COLOR = SIMD3<Float>(0.15, 0.36, 0.98)
private let PANEL_TINT = GlassTint(light: PANEL_COLOR, dark: PANEL_COLOR, edge: PANEL_COLOR)
private let PANEL_OPACITY: Float = 0.6
private let PANEL_RISE: Float = 330
private let PANEL_RISE_DURATION: TimeInterval = 0.7

/// The heading over the panel is that of a section of the app's lists: its size, how far from the panel's side it starts, how high
/// over the panel it stands, and how opaque it is
private let HEADING_SIZE: CGFloat = 17
private let HEADING_INSET: Float = 17
private let HEADING_GAP: Float = 12
private let HEADING_OPACITY: Float = 0.75

private let ROW_HEIGHT: Float = 52
/// The most the rows take together, where they stand closer to each other
private let ROWS_HEIGHT: Float = 264
private let ROW_INSET: Float = 16
/// The rows' icons lie on tiles in the shape and the colors of the icons in the app's settings
private let BADGE_SIZE: Float = 28
/// In halves of the tile's side
private let BADGE_DEPTH: Float = 0.08
private let MARK_SIZE: Float = 16.5
private let MARK_GAP: Float = 12
private let TEXT_SIZE: CGFloat = 16
/// How far the mark of a value's unit is from the value
private let UNIT_GAP: Float = 5
private let UNIT_OPACITY: Float = 0.8
/// The least between the title and the value
private let TEXT_GAP: Float = 14
/// How far toward its end a row starts, still over the panel
private let ROW_SHIFT: Float = 12
private let ROWS_START: TimeInterval = 0.28
private let ROW_DELAY: TimeInterval = 0.1

/// What the wallet did in rows on a panel, with a heading over it
@MainActor final class YearRecapFinaleSummary {
    struct Row {
        let mark: CGImage?
        /// The color of the tile under the mark
        let badge: Badge
        let title: String
        let value: String
        /// A flat mark of the value's unit, before the value
        var unit: CGImage?
        /// How tall that mark is
        var unitHeight: Float = 11
    }

    enum Badge {
        case orange, red, green, purple, yellow, blue

        fileprivate var tint: GlassTint {
            let (top, bottom): (SIMD3<Float>, SIMD3<Float>) = switch self {
            case .orange: (SIMD3(1, 0.663, 0.302), SIMD3(1, 0.525, 0.008))
            case .red: (SIMD3(1, 0.345, 0.384), SIMD3(1, 0.008, 0.188))
            case .green: (SIMD3(0.184, 0.875, 0.463), SIMD3(0.004, 0.796, 0.282))
            case .purple: (SIMD3(0.675, 0.486, 1), SIMD3(0.576, 0.333, 0.996))
            case .yellow: (SIMD3(1, 0.86, 0.22), SIMD3(1, 0.70, 0))
            case .blue: (SIMD3(0.004, 0.671, 1), SIMD3(0.004, 0.549, 1))
            }
            return GlassTint(light: top, dark: bottom, edge: bottom * 0.8)
        }
    }

    private struct Line {
        let mark: GlassText?
        let tint: GlassTint
        let title: GlassText
        let value: GlassText
        let unit: GlassText?
        /// The middles of the texts on the panel and their scales
        let titlePose: GlassPose
        let valuePose: GlassPose
        let unitPose: GlassPose
        /// Where the title begins, and the row's middle
        let start: Float
        let y: Float
    }

    /// The panel is laid out along x in the direction the language is read: rows begin on the left, or on the right with -1
    private static var direction: Float { Language.current.isRtl ? -1 : 1 }

    private let heading: GlassText
    private let lines: [Line]
    private let rowHeight: Float
    /// How high over the panel's middle its top is
    private let top: Float
    private let panel: GlassMesh
    private let badge: GlassMesh

    /// Up to six `rows`
    init?(renderer: GlassRenderer, heading: String, rows: [Row]) {
        let device = renderer.device
        self.heading = renderer.typesetter.row(heading, size: HEADING_SIZE, isBold: true)
        rowHeight = min(ROW_HEIGHT, ROWS_HEIGHT / Float(max(1, rows.count)))
        let panelHeight = Float(rows.count) * rowHeight + 2 * PANEL_INSET
        top = panelHeight / 2
        lines = Self.lines(rows, height: rowHeight, top: top - PANEL_INSET, typesetter: renderer.typesetter)

        let size = SIMD3(PANEL_SECTION.x, panelHeight, PANEL_SECTION.y)
        guard let panel = GlassMesh.pane(size: size, corner: PANEL_CORNER, rim: PANEL_RIM, device: device),
              let badge = GlassMesh.squircle(depth: BADGE_DEPTH, device: device) else { return nil }
        self.panel = panel
        self.badge = badge
    }

    /// The panel with the heading over it
    var height: Float { 2 * top + HEADING_GAP + heading.height }

    /// The panel comes up from below at the start of `moment` and stands on `line`
    func add(to frame: inout GlassFrame, at moment: GlassMoment, on line: Float) {
        guard moment.time > 0 else { return }
        let entry = moment.progress(from: 0, duration: PANEL_RISE_DURATION), middle = line + top
        let pose = GlassPose(SIMD3(0, middle - (1 - entry) * PANEL_RISE, 0))
        frame.add(GlassBody(mesh: panel, pose: pose, tint: PANEL_TINT, surface: .pane, opacity: PANEL_OPACITY, castsShadow: false))
        let place = SIMD3(Self.direction * ((heading.width - PANEL_SECTION.x) / 2 + HEADING_INSET), top + HEADING_GAP + heading.height / 2, 0)
        frame.add(GlassFigures(text: heading, pose: pose.placing(GlassPose(place)), opacity: HEADING_OPACITY))
        addLines(on: pose, at: moment, to: &frame)
    }

    /// Slides the rows over the panel one after another
    private func addLines(on panel: GlassPose, at moment: GlassMoment, to frame: inout GlassFrame) {
        let face = PANEL_SECTION.y / 2 + 0.5, edge = Self.direction * (PANEL_SECTION.x / 2 - ROW_INSET)
        // They are nearer to the viewer than the panel's outline, so they would look lower on it the lower the panel is
        let rows = panel.placing(GlassPose(SIMD3(0, -panel.position.y * face / EYE_DISTANCE, face)))
        for (index, line) in lines.enumerated() {
            let start = ROWS_START + ROW_DELAY * Double(index), entry = moment.spring(from: start)
            let opacity = moment.progress(from: start, duration: 0.4)
            if index > 0 {
                let ends = [line.start, edge].map { rows.point(SIMD3($0, line.y + rowHeight / 2, 0)) }
                frame.add(GlassLine(points: ends, width: 0.6, glow: 0, opacity: 0.25 * opacity))
            }
            let slid = rows.placing(GlassPose(SIMD3(Self.direction * ROW_SHIFT * (1 - entry), 0, 0)))
            func add(_ text: GlassText, at pose: GlassPose, opacity: Float = opacity) {
                frame.add(GlassFigures(text: text, pose: slid.placing(pose), opacity: opacity))
            }
            if let mark = line.mark {
                let place = SIMD3(Self.direction * BADGE_SIZE / 2 - edge, line.y, 2)
                let pose = slid.placing(GlassPose(place, scale: BADGE_SIZE / 2 * entry))
                frame.add(GlassBody(mesh: badge, pose: pose, tint: line.tint, surface: .tile, opacity: opacity, castsShadow: false))
                add(mark, at: GlassPose(place + SIMD3(0, 0, 1), scale: entry))
            }
            add(line.title, at: line.titlePose)
            add(line.value, at: line.valuePose)
            if let unit = line.unit { add(unit, at: line.unitPose, opacity: UNIT_OPACITY * opacity) }
        }
    }

    // MARK: - Building

    /// Lays the rows out from `top` down, their titles at the start and the values at the end. All of them have one size, in which
    /// the longest fits.
    private static func lines(_ rows: [Row], height: Float, top: Float, typesetter: GlassTypesetter) -> [Line] {
        let edge = PANEL_SECTION.x / 2 - ROW_INSET
        // The width of a value is with its unit
        let parts = rows.map { row -> (mark: GlassText?, title: GlassText, value: GlassText, unit: GlassText?, width: Float, start: Float) in
            let mark = row.mark.map(trimmed).flatMap { image in
                typesetter.mark(image, size: CGFloat(MARK_SIZE) * min(1, CGFloat(image.height) / CGFloat(image.width)))
            }
            let value = typesetter.row(row.value, size: TEXT_SIZE, isBold: true)
            let unit = row.unit.flatMap { typesetter.mark($0, size: CGFloat(row.unitHeight)) }
            return (mark, typesetter.row(row.title, size: TEXT_SIZE), value, unit, value.width + (unit.map { $0.width + UNIT_GAP } ?? 0),
                    mark == nil ? -edge : -edge + BADGE_SIZE + MARK_GAP)
        }
        let scale = parts.reduce(1) { min($0, (edge - $1.start) / ($1.title.width + TEXT_GAP + $1.width)) }
        return parts.enumerated().map { index, part in
            let y = top - (Float(index) + 0.5) * height
            func pose(at x: Float) -> GlassPose { GlassPose(SIMD3(x, y, 0), scale: scale) }
            // The unit stands on the left of the value in every language
            let valueMiddle = direction * (edge - part.width / 2 * scale), inset = (part.width - part.value.width) / 2 * scale
            let unitInset = (part.width - (part.unit?.width ?? 0)) / 2 * scale
            return Line(mark: part.mark, tint: rows[index].badge.tint, title: part.title, value: part.value, unit: part.unit,
                        titlePose: pose(at: direction * (part.start + part.title.width / 2 * scale)), valuePose: pose(at: valueMiddle + inset),
                        unitPose: pose(at: valueMiddle - unitInset), start: direction * part.start, y: y)
        }
    }
}

/// `image` without the empty margins around its shape
private func trimmed(_ image: CGImage) -> CGImage {
    let width = image.width, height = image.height
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue)
    guard let context, let alpha = context.data else { return image }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    let filled = withExtendedLifetime(context) {
        UnsafeRawBufferPointer(start: alpha, count: width * height).enumerated().filter { $0.element > 0 }.map(\.offset)
    }
    let columns = filled.map { $0 % width }, rows = filled.map { $0 / width }
    guard let left = columns.min(), let right = columns.max(), let top = rows.min(), let bottom = rows.max() else { return image }
    return image.cropping(to: CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)) ?? image
}
