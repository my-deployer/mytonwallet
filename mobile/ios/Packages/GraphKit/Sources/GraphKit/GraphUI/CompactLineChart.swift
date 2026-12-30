import UIKit

public struct CompactLineChartPoint: Equatable, Sendable {
    public let timestamp: TimeInterval
    public let value: Double

    public init(timestamp: TimeInterval, value: Double) {
        self.timestamp = timestamp
        self.value = value
    }
}

public struct CompactLineChartSelection: Equatable, Sendable {
    public let point: CompactLineChartPoint
    public let index: Int

    public init(point: CompactLineChartPoint, index: Int) {
        self.point = point
        self.index = index
    }
}

public struct CompactLineChartMarker {
    /// Unix seconds, as the points
    public let timestamp: TimeInterval
    public let value: Double
    public let color: UIColor
    public let details: CompactLineChartMarkerDetails?

    public init(timestamp: TimeInterval, value: Double, color: UIColor, details: CompactLineChartMarkerDetails? = nil) {
        self.timestamp = timestamp
        self.value = value
        self.color = color
        self.details = details
    }
}

/// What a touch next to the marker tells about it
public struct CompactLineChartMarkerDetails: Equatable {
    /// Unix seconds
    public let timestamp: TimeInterval
    public let title: String
    public let value: String
    public let valueColor: UIColor

    public init(timestamp: TimeInterval, title: String, value: String, valueColor: UIColor) {
        self.timestamp = timestamp
        self.title = title
        self.value = value
        self.valueColor = valueColor
    }
}

/// The dot or the numbered cluster next to the touched point
public struct CompactLineChartMarkerSelection: Equatable {
    /// The newest first
    public let details: [CompactLineChartMarkerDetails]
    /// Where the grown dot or cluster is drawn, in the coordinates of the chart's `mainView`
    public let frame: CGRect

    public init(details: [CompactLineChartMarkerDetails], frame: CGRect) {
        self.details = details
        self.frame = frame
    }
}

public struct CompactLineChartLevel {
    public let value: Double
    public let label: String
    public let color: UIColor
    public let labelBackgroundColor: UIColor

    public init(value: Double, label: String, color: UIColor, labelBackgroundColor: UIColor) {
        self.value = value
        self.label = label
        self.color = color
        self.labelBackgroundColor = labelBackgroundColor
    }
}

public struct CompactLineChartStyle {
    public var lineColor: UIColor
    public var backgroundColor: UIColor
    public var rangeTintColor: UIColor
    public var rangeCropImage: UIImage?
    public var fillTopAlpha: CGFloat
    public var fillOpacity: CGFloat
    public var lineAlphaAfterSelection: CGFloat

    public init(
        lineColor: UIColor,
        backgroundColor: UIColor,
        rangeTintColor: UIColor,
        rangeCropImage: UIImage?,
        fillTopAlpha: CGFloat = 0.2,
        fillOpacity: CGFloat = 1,
        lineAlphaAfterSelection: CGFloat = 0.25
    ) {
        self.lineColor = lineColor
        self.backgroundColor = backgroundColor
        self.rangeTintColor = rangeTintColor
        self.rangeCropImage = rangeCropImage
        self.fillTopAlpha = fillTopAlpha
        self.fillOpacity = fillOpacity
        self.lineAlphaAfterSelection = lineAlphaAfterSelection
    }
}

public final class CompactLineChartView: UIView {
    fileprivate let chartView = ChartView()
    fileprivate var colorAppearanceDidChange: (() -> Void)?

    override public init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        chartView.chartInsets = .zero
        chartView.contentMode = .redraw
        addSubview(chartView)
        if #available(iOS 17.0, *) {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
                self.colorAppearanceDidChange?()
            }
        }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        chartView.frame = bounds
    }

    public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)

        guard #unavailable(iOS 17.0),
              traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) else {
            return
        }
        colorAppearanceDidChange?()
    }

    public func snapshotFrame(padding: CGFloat = 0) -> CGRect {
        layoutIfNeeded()
        return chartView.chartFrame.insetBy(dx: -padding, dy: -padding)
    }

    public func snapshotImage(padding: CGFloat = 0) -> UIImage {
        let originalAlpha = alpha
        let originalIsHidden = isHidden
        alpha = 1
        isHidden = false
        defer {
            alpha = originalAlpha
            isHidden = originalIsHidden
        }

        layoutIfNeeded()
        chartView.setNeedsDisplay()
        chartView.layer.displayIfNeeded()

        let imageBounds = snapshotFrame(padding: padding)
        guard imageBounds.width > 0, imageBounds.height > 0 else { return UIImage() }
        return UIGraphicsImageRenderer(bounds: imageBounds).image { context in
            layer.render(in: context.cgContext)
        }
    }
}

public final class CompactLineChartRangeView: UIView {
    fileprivate let rangeView = RangeChartView()
    private let horizontalInteractionBlocker = HorizontalInteractionBlockerGestureRecognizer()

    public var horizontalInteractionBlockingGestureRecognizer: UIGestureRecognizer {
        horizontalInteractionBlocker
    }

    override public init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        rangeView.chartView.contentMode = .redraw
        addSubview(rangeView)
        horizontalInteractionBlocker.shouldBlockTouch = { [weak self] point in
            guard let self else { return false }
            return self.rangeView.isEnabled && self.bounds.contains(point)
        }
        addGestureRecognizer(horizontalInteractionBlocker)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        rangeView.frame = bounds
    }

    public func setRange(_ range: ClosedRange<CGFloat>, animated: Bool) {
        rangeView.setRange(range, animated: animated)
    }
}

private final class CompactLineSelectionRenderer: BaseChartRenderer {
    var coordinate: CGPoint? {
        didSet { setNeedsDisplay() }
    }
    var color: UIColor = .tintColor {
        didSet { setNeedsDisplay() }
    }
    var backgroundColor: UIColor = .systemBackground {
        didSet { setNeedsDisplay() }
    }

    override func render(context: CGContext, bounds: CGRect, chartFrame: CGRect) {
        guard isEnabled, let coordinate else { return }
        let chartAlpha = chartAlphaAnimator.current
        guard chartAlpha > 0 else { return }
        let point = transform(toChartCoordinate: coordinate, chartFrame: chartFrame)

        context.saveGState()
        context.setAlpha(chartAlpha)
        defer { context.restoreGState() }

        if point.x < chartFrame.maxX - 0.5 {
            context.saveGState()
            context.setLineWidth(1)
            context.setLineDash(phase: 0, lengths: [5, 3])
            context.move(to: point)
            context.addLine(to: CGPoint(x: point.x, y: chartFrame.minY + 8))
            context.move(to: point)
            context.addLine(to: CGPoint(x: point.x, y: chartFrame.maxY - 8))
            context.replacePathWithStrokedPath()
            context.clip()

            let colors = [color.cgColor, color.withAlphaComponent(0).cgColor] as CFArray
            if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                context.drawLinearGradient(
                    gradient,
                    start: point,
                    end: CGPoint(x: point.x, y: chartFrame.minY),
                    options: []
                )
                context.drawLinearGradient(
                    gradient,
                    start: point,
                    end: CGPoint(x: point.x, y: chartFrame.maxY),
                    options: []
                )
            }
            context.restoreGState()
        }

        context.setFillColor(backgroundColor.cgColor)
        context.fillEllipse(in: CGRect(x: point.x - 4, y: point.y - 4, width: 8, height: 8))
        context.setFillColor(color.cgColor)
        context.fillEllipse(in: CGRect(x: point.x - 3, y: point.y - 3, width: 6, height: 6))
    }
}

private final class CompactLineAnnotationRenderer: BaseChartRenderer {
    enum Layer {
        case lines
        case labelsAndMarkers
    }

    private enum PinnedDirection {
        case up
        case down
    }

    private struct PlacedLevel {
        let level: CompactLineChartLevel
        let lineY: CGFloat?
        let labelY: CGFloat
        let pinnedDirection: PinnedDirection?
    }

    private struct Growth {
        let start: CGFloat
        let end: CGFloat
    }

    /// Markers too close to stand apart, at the place of the middle one. A lone marker is a cluster of its own.
    struct Cluster {
        /// Oldest first
        var markers: [CompactLineChartMarker]
        var center: CGPoint
        /// Where the oldest and the newest of the markers stand
        var span: ClosedRange<CGFloat>

        /// The place of a marker is on the line, which a place between two markers can miss
        var middle: CompactLineChartMarker { markers[markers.count / 2] }
    }

    // A lone marker is a dot, and a cluster is a larger one with the number of its markers. The selected one grows.
    private static let dotSize: CGFloat = 8
    private static let dotGrowth: CGFloat = 0.375
    private static let clusterSize: CGFloat = 18
    private static let clusterGrowth: CGFloat = 0.2
    private static let clusterPadding: CGFloat = 4
    private static let clusterFont = UIFont.systemFont(ofSize: 11, weight: .bold)
    private static let maxClusterCount = 99
    private static let ringWidth: CGFloat = 2
    private static let dimmedMarkerAlpha: CGFloat = 0.35
    private static let growthDuration: TimeInterval = 0.2
    private static let labelHeight: CGFloat = 16
    private static let labelSpacing: CGFloat = 18
    private static let labelInset: CGFloat = 16
    private static let labelPadding: CGFloat = 6
    private static let labelFont = UIFont.systemFont(ofSize: 11, weight: .semibold)

    let layer: Layer
    /// Oldest first, so a later trade draws over an earlier one at the same place
    var markers: [CompactLineChartMarker] = [] {
        didSet { setNeedsDisplay() }
    }
    var levels: [CompactLineChartLevel] = [] {
        didSet { setNeedsDisplay() }
    }
    var selectedX: CGFloat? {
        didSet { setNeedsDisplay() }
    }
    var backgroundColor: UIColor = .systemBackground {
        didSet { setNeedsDisplay() }
    }
    /// The color of a cluster whose markers differ in theirs
    var mixedColor: UIColor = .systemBlue {
        didSet { setNeedsDisplay() }
    }
    private var grownTimestamp: TimeInterval?
    /// Where the growth of the clusters that are not at rest starts and ends, by the time of the middle marker
    private var growths: [TimeInterval: Growth] = [:]
    private lazy var growthAnimator = AnimationController<CGFloat>(current: 1, refreshClosure: refreshClosure)

    init(layer: Layer) {
        self.layer = layer
        super.init()
    }

    override func render(context: CGContext, bounds: CGRect, chartFrame: CGRect) {
        guard isEnabled, verticalRange.current.distance > 0, horizontalRange.current.distance > 0 else { return }
        let chartAlpha = chartAlphaAnimator.current
        guard chartAlpha > 0 else { return }

        context.saveGState()
        UIGraphicsPushContext(context)
        defer {
            UIGraphicsPopContext()
            context.restoreGState()
        }
        context.setAlpha(chartAlpha)

        let placedLevels = placeLevels(chartFrame: chartFrame)
        switch layer {
        case .lines:
            renderLines(placedLevels, context: context, chartFrame: chartFrame)
        case .labelsAndMarkers:
            renderLabels(placedLevels, chartFrame: chartFrame)
            renderMarkers(context: context, bounds: bounds, chartFrame: chartFrame, chartAlpha: chartAlpha)
        }
    }

    private func placeLevels(chartFrame: CGRect) -> [PlacedLevel] {
        let range = verticalRange.current
        let middle = (range.lowerBound + range.upperBound) / 2
        let byDistance = levels.sorted { abs(CGFloat($0.value) - middle) > abs(CGFloat($1.value) - middle) }
        var placed: [PlacedLevel] = []
        for level in byDistance {
            let value = CGFloat(level.value)
            let pinnedDirection: PinnedDirection? = value > range.upperBound ? .up : (value < range.lowerBound ? .down : nil)
            let clampedY = transform(
                toChartCoordinateVertical: min(max(value, range.lowerBound), range.upperBound),
                chartFrame: chartFrame
            )
            var labelY = clampedY
            for other in placed where abs(other.labelY - labelY) < Self.labelSpacing {
                labelY = labelY > chartFrame.midY ? other.labelY - Self.labelSpacing : other.labelY + Self.labelSpacing
            }
            placed.append(PlacedLevel(
                level: level,
                lineY: pinnedDirection == nil ? clampedY : nil,
                labelY: labelY,
                pinnedDirection: pinnedDirection
            ))
        }
        return placed.reversed()
    }

    private func renderLines(_ placedLevels: [PlacedLevel], context: CGContext, chartFrame: CGRect) {
        context.setLineWidth(1)
        context.setLineDash(phase: 0, lengths: [4, 4])
        for placed in placedLevels {
            guard let lineY = placed.lineY else { continue }
            context.setStrokeColor(placed.level.color.cgColor)
            context.move(to: CGPoint(x: chartFrame.minX, y: lineY))
            context.addLine(to: CGPoint(x: chartFrame.maxX, y: lineY))
            context.strokePath()
        }
    }

    private func renderLabels(_ placedLevels: [PlacedLevel], chartFrame: CGRect) {
        for placed in placedLevels {
            let text = NSAttributedString(string: placed.level.label, attributes: [
                .font: Self.labelFont,
                .foregroundColor: placed.level.color,
            ])
            let textSize = text.size()
            let chevron = placed.pinnedDirection.flatMap { direction in
                UIImage(
                    systemName: direction == .up ? "chevron.up" : "chevron.down",
                    withConfiguration: UIImage.SymbolConfiguration(pointSize: 8, weight: .bold)
                )?.withTintColor(placed.level.color, renderingMode: .alwaysOriginal)
            }
            let chevronWidth = chevron.map { $0.size.width + 2 } ?? 0
            let rect = CGRect(
                x: chartFrame.minX + Self.labelInset,
                y: placed.labelY - Self.labelHeight / 2,
                width: ceil(textSize.width) + chevronWidth + Self.labelPadding * 2,
                height: Self.labelHeight
            )
            let path = UIBezierPath(roundedRect: rect, cornerRadius: Self.labelHeight / 2)
            backgroundColor.setFill()
            path.fill()
            placed.level.labelBackgroundColor.setFill()
            path.fill()

            var textX = rect.minX + Self.labelPadding
            if let chevron {
                chevron.draw(at: CGPoint(x: textX, y: rect.midY - chevron.size.height / 2))
                textX += chevronWidth
            }
            text.draw(at: CGPoint(x: textX, y: rect.midY - textSize.height / 2))
        }
    }

    /// The clusters as they stand now, the oldest first
    func clusters(chartFrame: CGRect) -> [Cluster] {
        var clusters: [Cluster] = []
        for marker in markers {
            let position = self.position(of: marker, chartFrame: chartFrame)
            if var last = clusters.last, position.x - last.center.x < Self.clusterSize {
                last.markers.append(marker)
                last.center = self.position(of: last.middle, chartFrame: chartFrame)
                last.span = last.span.lowerBound...max(last.span.lowerBound, position.x)
                clusters[clusters.count - 1] = last
            } else {
                clusters.append(Cluster(markers: [marker], center: position, span: position.x...position.x))
            }
        }
        return clusters
    }

    private func position(of marker: CompactLineChartMarker, chartFrame: CGRect) -> CGPoint {
        transform(toChartCoordinate: CGPoint(x: CGFloat(marker.timestamp), y: CGFloat(marker.value)), chartFrame: chartFrame)
    }

    private func renderMarkers(context: CGContext, bounds: CGRect, chartFrame: CGRect, chartAlpha: CGFloat) {
        let clusters = self.clusters(chartFrame: chartFrame)
        // The grown one lies over those next to it
        let ordered = clusters.filter { growth(of: $0) == 0 } + clusters.filter { growth(of: $0) > 0 }
        for cluster in ordered {
            let growth = growth(of: cluster)
            let rect = self.rect(of: cluster, growth: growth, bounds: bounds)

            // The ring parts the marker from the line, also while the marker is dimmed
            context.setAlpha(chartAlpha)
            backgroundColor.setFill()
            UIBezierPath(
                roundedRect: rect.insetBy(dx: -Self.ringWidth, dy: -Self.ringWidth),
                cornerRadius: rect.height / 2 + Self.ringWidth
            ).fill()
            let isDimmed = selectedX.map { CGFloat(cluster.middle.timestamp) > $0 } ?? false
            context.setAlpha(isDimmed ? chartAlpha * Self.dimmedMarkerAlpha : chartAlpha)
            color(of: cluster).setFill()
            UIBezierPath(roundedRect: rect, cornerRadius: rect.height / 2).fill()
            guard let text = countText(of: cluster, growth: growth) else { continue }

            context.setAlpha(chartAlpha)
            let textSize = text.size()
            text.draw(at: CGPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2))
        }
        context.setAlpha(chartAlpha)
    }

    /// Where a cluster and its ring are drawn once it has grown
    func grownFrame(of cluster: Cluster, bounds: CGRect) -> CGRect {
        rect(of: cluster, growth: 1, bounds: bounds).insetBy(dx: -Self.ringWidth, dy: -Self.ringWidth)
    }

    /// Where a cluster is drawn without its ring, inside the chart's sides
    private func rect(of cluster: Cluster, growth: CGFloat, bounds: CGRect) -> CGRect {
        let scale = scale(of: cluster, growth: growth)
        let height = (cluster.markers.count == 1 ? Self.dotSize : Self.clusterSize) * scale
        let textWidth = countText(of: cluster, growth: growth).map { $0.size().width + 2 * Self.clusterPadding * scale } ?? 0
        let width = max(height, textWidth)
        let sideInset = width / 2 + Self.ringWidth
        let centerX = min(max(cluster.center.x, bounds.minX + sideInset), bounds.maxX - sideInset)
        return CGRect(x: centerX - width / 2, y: cluster.center.y - height / 2, width: width, height: height)
    }

    private func scale(of cluster: Cluster, growth: CGFloat) -> CGFloat {
        1 + (cluster.markers.count == 1 ? Self.dotGrowth : Self.clusterGrowth) * growth
    }

    /// A lone marker has no number
    private func countText(of cluster: Cluster, growth: CGFloat) -> NSAttributedString? {
        let count = cluster.markers.count
        guard count > 1 else { return nil }
        return NSAttributedString(
            string: count > Self.maxClusterCount ? "\(Self.maxClusterCount)+" : "\(count)",
            attributes: [
                .font: Self.clusterFont.withSize(Self.clusterFont.pointSize * scale(of: cluster, growth: growth)),
                .foregroundColor: UIColor.white,
            ]
        )
    }

    private func color(of cluster: Cluster) -> UIColor {
        // Dynamic colors are equal only once they are resolved
        let colors = Set(cluster.markers.map { $0.color.resolvedColor(with: .current) })
        return colors.count == 1 ? cluster.middle.color : mixedColor
    }

    /// Grows the cluster whose middle marker is at `timestamp` and shrinks the one that was grown
    func growCluster(at timestamp: TimeInterval?) {
        guard timestamp != grownTimestamp else { return }
        var newGrowths: [TimeInterval: Growth] = [:]
        if let grownTimestamp {
            newGrowths[grownTimestamp] = Growth(start: growth(at: grownTimestamp), end: 0)
        }
        if let timestamp {
            newGrowths[timestamp] = Growth(start: growth(at: timestamp), end: 1)
        }
        growths = newGrowths
        grownTimestamp = timestamp
        growthAnimator.set(current: 0)
        growthAnimator.animate(to: 1, duration: Self.growthDuration)
    }

    /// How far a cluster has grown, from 0 at rest to 1 while it is selected
    private func growth(of cluster: Cluster) -> CGFloat {
        growth(at: cluster.middle.timestamp)
    }

    private func growth(at timestamp: TimeInterval) -> CGFloat {
        guard let growth = growths[timestamp] else { return 0 }
        return growth.start + (growth.end - growth.start) * growthAnimator.current
    }
}

@MainActor
public final class CompactLineChart {
    public let mainView = CompactLineChartView()
    public let previewView = CompactLineChartView()
    public let rangeView = CompactLineChartRangeView()

    public var selectionDidChange: ((CompactLineChartSelection?) -> Void)?
    /// The markers with details next to the selected point, nil when there are none
    public var markerSelectionDidChange: ((CompactLineChartMarkerSelection?) -> Void)?
    public var rangeDidChange: ((ClosedRange<CGFloat>) -> Void)?
    /// Each frame of a morph: the time window the line is shown in, and how far the morph has eased from 0 to 1.
    /// It ends with the new series' window at 1, unless another morph takes over from the current frame.
    public var morphDidUpdate: ((_ horizontalRange: ClosedRange<CGFloat>, _ progress: CGFloat) -> Void)?

    private let mainRenderer = LinesChartRenderer()
    /// Draws the previous series while the line morphs into a new one
    private let morphRenderer = LinesChartRenderer()
    private let previewRenderer = LinesChartRenderer()
    private let rangeRenderer = LinesChartRenderer()
    private let selectionRenderer = CompactLineSelectionRenderer()
    private let levelLineRenderer = CompactLineAnnotationRenderer(layer: .lines)
    private let annotationRenderer = CompactLineAnnotationRenderer(layer: .labelsAndMarkers)
    private let feedbackGenerator = UISelectionFeedbackGenerator()
    private var points: [CompactLineChartPoint] = []
    private var markers: [CompactLineChartMarker] = []
    private var previewPoints: [CompactLineChartPoint] = []
    private var selectedRange: ClosedRange<CGFloat> = 0...1
    private var visibleIndices: ClosedRange<Int> = 0...0
    private var selectedIndex: Int?
    private var isShowingDetails = false
    private var markerSelection: CompactLineChartMarkerSelection? {
        didSet {
            if markerSelection != oldValue { markerSelectionDidChange?(markerSelection) }
        }
    }
    private var style: CompactLineChartStyle?
    private var dimmedBefore: TimeInterval?
    private let dimmedAlpha: CGFloat = 0.4
    private static let markerHitRadius: CGFloat = 10
    private var morph: TimeframeMorph?
    private var morphDisplayLink: CADisplayLink?
    private var morphStartTime: CFTimeInterval = 0
    /// The line at other resolutions, which a morph across a large zoom passes through
    private var morphLevels: [[CGPoint]] = []
    /// Draw the levels between the previous series and the new one while the line morphs
    private var levelRenderers: [LinesChartRenderer] = []
    /// Draws the span two series share while the line morphs, as one line between their shapes
    private let blendRenderer = LinesChartRenderer()

    /// The main chart's renderers, back to front
    private var mainRenderers: [ChartViewRenderer] {
        [levelLineRenderer, morphRenderer] + levelRenderers + [blendRenderer, mainRenderer, selectionRenderer, annotationRenderer]
    }

    public init() {
        mainRenderer.lineWidth = 2
        mainRenderer.interpolation = .cubicBezier
        mainRenderer.cubicIntensity = Self.cubicIntensity
        mainRenderer.optimizationLevel = BaseConstants.linesChartOptimizationLevel
        morphRenderer.lineWidth = 2
        morphRenderer.interpolation = .cubicBezier
        morphRenderer.cubicIntensity = Self.cubicIntensity
        morphRenderer.optimizationLevel = BaseConstants.linesChartOptimizationLevel
        morphRenderer.isEnabled = false
        blendRenderer.lineWidth = 2
        blendRenderer.interpolation = .cubicBezier
        blendRenderer.cubicIntensity = Self.cubicIntensity
        blendRenderer.optimizationLevel = BaseConstants.linesChartOptimizationLevel
        blendRenderer.isEnabled = false
        previewRenderer.lineWidth = 1
        previewRenderer.interpolation = .cubicBezier
        previewRenderer.optimizationLevel = BaseConstants.previewLinesChartOptimizationLevel
        rangeRenderer.lineWidth = 1
        rangeRenderer.interpolation = .cubicBezier
        rangeRenderer.optimizationLevel = BaseConstants.previewLinesChartOptimizationLevel

        mainView.chartView.chartInsets = UIEdgeInsets(top: 10, left: 0, bottom: 10, right: 4)
        mainView.chartView.renderers = mainRenderers
        previewView.chartView.chartInsets = UIEdgeInsets(top: 10, left: 10, bottom: 10, right: 10)
        previewView.chartView.renderers = [previewRenderer]
        previewView.isUserInteractionEnabled = false
        rangeView.rangeView.chartView.renderers = [rangeRenderer]
        rangeView.rangeView.chartView.chartInsets = UIEdgeInsets(top: 2, left: 10, bottom: 2, right: 10)
        rangeView.rangeView.minimumRangeDistance = 0.05

        mainView.colorAppearanceDidChange = { [weak self] in
            self?.refreshStyle()
        }

        mainView.chartView.minimumPressDuration = 0
        mainView.chartView.userDidSelectCoordinateClosure = { [weak self] point in
            self?.select(at: point.x)
        }
        mainView.chartView.userDidDeselectCoordinateClosure = { [weak self] in
            self?.finishSelection()
        }
        rangeView.rangeView.rangeDidChangeClosure = { [weak self] range in
            guard let self else { return }
            self.setRange(range, animated: false, updateRangeView: false)
            self.rangeDidChange?(range)
        }
    }

    /// Points earlier than `dimmedBefore` are drawn translucent, up to the first point at or after it.
    /// With `animated`, the shown line morphs into the new series over a shared time axis instead of being replaced.
    /// `morphLevels` are the same line at other resolutions, such as the other periods of a price chart: a morph
    /// across a large zoom passes through those whose spans lie between the two series.
    public func setData(
        _ points: [CompactLineChartPoint],
        previewPoints: [CompactLineChartPoint]? = nil,
        dimmedBefore: TimeInterval? = nil,
        morphLevels: [[CompactLineChartPoint]] = [],
        animated: Bool = false
    ) {
        let runningMorph = animated ? morph : nil
        let runningMorphStartTime = morphStartTime
        let currentSource = animated ? currentMorphSource() : nil
        // The next morph, if any, takes over from the current frame
        finishMorph(notifies: false)
        self.dimmedBefore = dimmedBefore
        self.points = points
            .filter { $0.timestamp.isFinite && $0.value.isFinite }
            .sorted { $0.timestamp < $1.timestamp }
        self.previewPoints = (previewPoints ?? points)
            .filter { $0.timestamp.isFinite && $0.value.isFinite }
            .sorted { $0.timestamp < $1.timestamp }
        self.morphLevels = morphLevels.map { level in
            level
                .filter { $0.timestamp.isFinite && $0.value.isFinite }
                .sorted { $0.timestamp < $1.timestamp }
                .map { CGPoint(x: $0.timestamp, y: $0.value) }
        }
        selectedRange = 0...1
        rangeView.setRange(selectedRange, animated: false)

        let lineColor = style?.lineColor ?? .tintColor
        mainRenderer.setLines(lines: makeLines(self.points, color: lineColor), animated: false)
        let previewLines = makeLines(self.previewPoints, color: lineColor)
        previewRenderer.setLines(lines: previewLines, animated: false)
        rangeRenderer.setLines(lines: previewLines, animated: false)
        levelLineRenderer.isEnabled = !self.points.isEmpty
        annotationRenderer.isEnabled = !self.points.isEmpty

        guard !self.points.isEmpty else {
            visibleIndices = 0...0
            setup(renderers: [mainRenderer, previewRenderer, rangeRenderer, selectionRenderer, levelLineRenderer, annotationRenderer],
                  horizontalRange: 0...1, verticalRange: 0...1)
            selectionRenderer.coordinate = nil
            selectedIndex = nil
            isShowingDetails = false
            showDetails(of: nil)
            return
        }

        let totalHorizontalRange = previewHorizontalRange()
        let totalVerticalRange = previewVerticalRange()
        for renderer in [previewRenderer, rangeRenderer] {
            renderer.setup(horizontalRange: totalHorizontalRange, animated: false)
            renderer.setup(verticalRange: totalVerticalRange, animated: false)
        }
        setRange(selectedRange, animated: false, updateRangeView: false)
        // A refresh of the series being morphed into keeps the running morph and only changes its destination
        if let runningMorph, runningMorph.hasSameSpan(asTargetRange: mainRenderer.horizontalRange.end) {
            startMorph(from: runningMorph.source, startTime: runningMorphStartTime)
        } else if let currentSource {
            startMorph(from: currentSource, startTime: CACurrentMediaTime())
        }
    }

    /// Whether the line is morphing between two series
    public var isMorphing: Bool {
        morph != nil
    }

    /// The time left in the running morph, nil when the line is not morphing
    public var morphTimeRemaining: TimeInterval? {
        guard let morph else { return nil }
        return max(0, morph.duration - (CACurrentMediaTime() - morphStartTime))
    }

    public func setRange(_ range: ClosedRange<CGFloat>, animated: Bool) {
        // Re-applying the current range keeps a running morph
        if morph != nil, range == selectedRange { return }
        setRange(range, animated: animated, updateRangeView: true)
    }

    public func setAnnotations(markers: [CompactLineChartMarker], levels: [CompactLineChartLevel]) {
        self.markers = markers
        levelLineRenderer.levels = levels
        annotationRenderer.levels = levels
        guard !points.isEmpty else { return }
        annotationRenderer.markers = visibleMarkers(for: visibleIndices)
        setup(renderers: [mainRenderer, selectionRenderer, levelLineRenderer, annotationRenderer],
              horizontalRange: horizontalRange(for: visibleIndices), verticalRange: verticalRange(for: visibleIndices))
        // A running morph goes on from its current frame
        if let morph {
            applyMorph(morph, time: CGFloat(max(0, min(1, (CACurrentMediaTime() - morphStartTime) / morph.duration))))
        }
        if isShowingDetails, let selectedIndex, points.indices.contains(selectedIndex) {
            showDetails(of: cluster(near: points[selectedIndex]))
        }
    }

    public func apply(style: CompactLineChartStyle) {
        self.style = style
        refreshStyle()
    }

    private func refreshStyle() {
        guard let style else { return }
        let resolvedLineColor = style.lineColor.resolvedColor(with: mainView.traitCollection)
        let resolvedBackgroundColor = style.backgroundColor.resolvedColor(with: mainView.traitCollection)
        let fillGradient = LinesChartRenderer.FillGradient(
            top: resolvedLineColor.withAlphaComponent(style.fillTopAlpha * style.fillOpacity),
            bottom: resolvedLineColor.withAlphaComponent(0),
            locationRange: 0.4...1
        )

        mainRenderer.fillGradient = fillGradient
        morphRenderer.fillGradient = fillGradient
        levelRenderers.forEach { $0.fillGradient = fillGradient }
        blendRenderer.fillGradient = fillGradient
        mainRenderer.lineAlphaAfterSelection = style.lineAlphaAfterSelection
        previewRenderer.fillGradient = fillGradient
        rangeRenderer.fillGradient = fillGradient
        selectionRenderer.color = resolvedLineColor
        selectionRenderer.backgroundColor = resolvedBackgroundColor
        annotationRenderer.backgroundColor = resolvedBackgroundColor
        annotationRenderer.mixedColor = resolvedLineColor

        if !points.isEmpty {
            let mainLines = makeLines(visibleIndices.map { points[$0] }, color: resolvedLineColor)
            let previewLines = makeLines(previewPoints, color: resolvedLineColor)
            mainRenderer.setLines(lines: mainLines, animated: false)
            previewRenderer.setLines(lines: previewLines, animated: false)
            rangeRenderer.setLines(lines: previewLines, animated: false)
        }

        let detailsTheme = ChartTheme.extractedTheme(for: mainView.traitCollection.userInterfaceStyle)
        let theme = ChartTheme(
            chartTitleColor: resolvedLineColor,
            actionButtonColor: resolvedLineColor,
            chartBackgroundColor: resolvedBackgroundColor,
            chartLabelsColor: resolvedLineColor,
            chartHelperLinesColor: .clear,
            chartStrongLinesColor: .clear,
            barChartStrongLinesColor: .clear,
            chartDetailsTextColor: detailsTheme.chartDetailsTextColor,
            chartDetailsArrowColor: detailsTheme.chartDetailsArrowColor,
            chartDetailsViewColor: resolvedBackgroundColor,
            rangeViewFrameColor: .clear,
            rangeViewTintColor: style.rangeTintColor,
            rangeViewMarkerColor: resolvedBackgroundColor,
            rangeCropImage: style.rangeCropImage
        )
        rangeView.rangeView.apply(theme: theme, strings: .defaultStrings, animated: false)
    }

    private func setRange(_ range: ClosedRange<CGFloat>, animated: Bool, updateRangeView: Bool) {
        finishMorph()
        selectedRange = max(0, min(range.lowerBound, 1))...max(0, min(range.upperBound, 1))
        if updateRangeView {
            rangeView.setRange(selectedRange, animated: animated)
        }
        guard !points.isEmpty else { return }

        let segmentsCount = CGFloat(points.count - 1)
        let lowerIndex = max(0, min(points.count - 1, Int(floor(selectedRange.lowerBound * segmentsCount))))
        let upperIndex = max(lowerIndex, min(points.count - 1, Int(ceil(selectedRange.upperBound * segmentsCount))))
        visibleIndices = lowerIndex...upperIndex
        annotationRenderer.markers = visibleMarkers(for: visibleIndices)

        let horizontalRange = horizontalRange(for: visibleIndices)
        let verticalRange = verticalRange(for: visibleIndices)
        mainRenderer.setLines(lines: makeLines(visibleIndices.map { points[$0] }, color: resolvedLineColor), animated: false)
        setup(renderers: [mainRenderer, selectionRenderer, levelLineRenderer, annotationRenderer],
              horizontalRange: horizontalRange, verticalRange: verticalRange, animated: animated)
        select(index: upperIndex, notifies: false)
        selectionDidChange?(nil)
    }

    private func select(at horizontalFraction: CGFloat) {
        guard !points.isEmpty else { return }
        finishMorph()
        let horizontalRange = mainRenderer.horizontalRange.current
        let targetTimestamp = horizontalRange.lowerBound + horizontalRange.distance * max(0, min(horizontalFraction, 1))
        let closestIndex = visibleIndices.min { lhs, rhs in
            abs(points[lhs].timestamp - targetTimestamp) < abs(points[rhs].timestamp - targetTimestamp)
        } ?? visibleIndices.upperBound
        select(index: closestIndex, notifies: true)
    }

    private func select(index: Int, notifies: Bool) {
        guard points.indices.contains(index) else { return }
        if notifies, selectedIndex != index {
            feedbackGenerator.selectionChanged()
        }
        selectedIndex = index
        isShowingDetails = notifies
        let point = points[index]
        let cluster = notifies ? self.cluster(near: point) : nil
        selectionRenderer.color = isDimmed(point) ? resolvedLineColor.withAlphaComponent(dimmedAlpha) : resolvedLineColor
        mainRenderer.selectedX = point.timestamp
        annotationRenderer.selectedX = CGFloat(max(point.timestamp, cluster?.middle.timestamp ?? point.timestamp))
        selectionRenderer.coordinate = CGPoint(x: point.timestamp, y: point.value)
        showDetails(of: cluster)
        if notifies {
            selectionDidChange?(CompactLineChartSelection(point: point, index: index))
        }
    }

    /// The nearest of the clusters whose markers stand next to `point`
    private func cluster(near point: CompactLineChartPoint) -> CompactLineAnnotationRenderer.Cluster? {
        guard mainRenderer.horizontalRange.current.distance > 0 else { return nil }
        let chartFrame = mainView.chartView.chartFrame
        let pointX = mainRenderer.transform(toChartCoordinateHorizontal: CGFloat(point.timestamp), chartFrame: chartFrame)
        let radius = max(Self.markerHitRadius, chartFrame.width / CGFloat(max(1, visibleIndices.count - 1)) / 2)
        return annotationRenderer.clusters(chartFrame: chartFrame)
            .filter { cluster in
                cluster.markers.contains { $0.details != nil }
                    && pointX >= cluster.span.lowerBound - radius && pointX <= cluster.span.upperBound + radius
            }
            .min { abs($0.center.x - pointX) < abs($1.center.x - pointX) }
    }

    private func showDetails(of cluster: CompactLineAnnotationRenderer.Cluster?) {
        annotationRenderer.growCluster(at: cluster?.middle.timestamp)
        // The place is the cluster's, so a popup by it holds still while the finger moves over the points next to it
        markerSelection = cluster.map { cluster in
            CompactLineChartMarkerSelection(
                details: cluster.markers.compactMap(\.details).reversed(),
                frame: annotationRenderer.grownFrame(of: cluster, bounds: mainView.bounds)
            )
        }
    }

    private func finishSelection() {
        guard !points.isEmpty else { return }
        select(index: visibleIndices.upperBound, notifies: false)
        selectionDidChange?(nil)
    }

    private func horizontalRange<C: BidirectionalCollection>(for indices: C) -> ClosedRange<CGFloat> where C.Element == Int {
        horizontalRange(
            lower: indices.first.map { points[$0].timestamp },
            upper: indices.last.map { points[$0].timestamp }
        )
    }

    private func verticalRange<C: BidirectionalCollection>(for indices: C) -> ClosedRange<CGFloat> where C.Element == Int {
        let markerValues = visibleMarkers(for: indices).map { CGFloat($0.value) }
        return paddedRange(values: indices.map { CGFloat(points[$0].value) } + markerValues)
    }

    private func visibleMarkers<C: BidirectionalCollection>(for indices: C) -> [CompactLineChartMarker] where C.Element == Int {
        guard let first = indices.first, let last = indices.last else { return [] }
        let lowerBound = points[first].timestamp
        let lastTimestamp = points[last].timestamp
        let upperBound = last == points.count - 1 ? TimeInterval.infinity : lastTimestamp
        return markers
            .filter { (lowerBound...upperBound).contains($0.timestamp) }
            .sorted { $0.timestamp < $1.timestamp }
            .map {
                CompactLineChartMarker(timestamp: min($0.timestamp, lastTimestamp), value: $0.value, color: $0.color,
                                       details: $0.details)
            }
    }

    private func previewHorizontalRange() -> ClosedRange<CGFloat> {
        horizontalRange(lower: previewPoints.first?.timestamp, upper: previewPoints.last?.timestamp)
    }

    private func previewVerticalRange() -> ClosedRange<CGFloat> {
        paddedRange(values: previewPoints.map { CGFloat($0.value) })
    }

    private func horizontalRange(lower: TimeInterval?, upper: TimeInterval?) -> ClosedRange<CGFloat> {
        guard let lower, let upper else { return 0...1 }
        let lowerValue = CGFloat(lower)
        let upperValue = CGFloat(upper)
        return lowerValue == upperValue ? lowerValue...(lowerValue + 1) : lowerValue...upperValue
    }

    private func paddedRange(values: [CGFloat]) -> ClosedRange<CGFloat> {
        guard let lower = values.min(), let upper = values.max() else { return 0...1 }
        return Self.paddedRange(lower: lower, upper: upper)
    }

    nonisolated fileprivate static func paddedRange(lower: CGFloat, upper: CGFloat) -> ClosedRange<CGFloat> {
        let padding = lower == upper ? max(abs(lower) * 0.1, 1) : (upper - lower) * 0.1
        return (lower - padding)...(upper + padding)
    }

    private func isDimmed(_ point: CompactLineChartPoint) -> Bool {
        dimmedBefore.map { point.timestamp < $0 } ?? false
    }

    private func makeLines(_ points: [CompactLineChartPoint], color: UIColor) -> [LinesChartRenderer.LineData] {
        makeLines(points.map { CGPoint(x: $0.timestamp, y: $0.value) }, color: color)
    }

    private func makeLines(_ chartPoints: [CGPoint], color: UIColor) -> [LinesChartRenderer.LineData] {
        guard let dimmedBefore, chartPoints.first.map({ $0.x < dimmedBefore }) == true else {
            return [LinesChartRenderer.LineData(color: color, points: chartPoints)]
        }
        guard let firstRegularIndex = chartPoints.firstIndex(where: { $0.x >= dimmedBefore }) else {
            return [LinesChartRenderer.LineData(color: color, points: chartPoints, alpha: dimmedAlpha)]
        }
        // The translucent line ends on the first regular point, so the two lines join without a gap
        return [
            LinesChartRenderer.LineData(color: color, points: Array(chartPoints[...firstRegularIndex]), alpha: dimmedAlpha),
            LinesChartRenderer.LineData(color: color, points: Array(chartPoints[firstRegularIndex...])),
        ]
    }

    // MARK: - Timeframe morph

    private static let cubicIntensity: CGFloat = 0.2

    private func currentMorphSource() -> TimeframeMorph.Series? {
        guard !points.isEmpty, mainView.window != nil, mainView.bounds.width > 0 else { return nil }
        let visiblePoints = visibleIndices.map { points[$0] }
        return TimeframeMorph.Series(
            lines: makeLines(visiblePoints, color: resolvedLineColor),
            points: visiblePoints.map { CGPoint(x: $0.timestamp, y: $0.value) },
            horizontalRange: mainRenderer.horizontalRange.current,
            verticalRange: mainRenderer.verticalRange.current,
            selection: selectionRenderer.coordinate
        )
    }

    private func startMorph(from source: TimeframeMorph.Series, startTime: CFTimeInterval) {
        let target = TimeframeMorph.Series(
            lines: [],
            points: visibleIndices.map { CGPoint(x: points[$0].timestamp, y: points[$0].value) },
            horizontalRange: mainRenderer.horizontalRange.end,
            verticalRange: mainRenderer.verticalRange.end,
            selection: selectionRenderer.coordinate
        )
        let levels = TimeframeMorph.levels(morphLevels, between: source, and: target).map { level in
            TimeframeMorph.Series(
                lines: makeLines(level.points, color: resolvedLineColor),
                points: level.points,
                horizontalRange: level.range,
                verticalRange: target.verticalRange,
                selection: nil
            )
        }
        let morph = TimeframeMorph(source: source, levels: levels, target: target, chartWidth: mainView.chartView.chartFrame.width)
        self.morph = morph
        // The markers sit on the new line, which takes its shape only at the end
        annotationRenderer.setVisible(false, animated: false)
        morphRenderer.setLines(lines: source.lines, animated: false)
        morphRenderer.isEnabled = true
        prepareLevelRenderers(count: levels.count)
        for (renderer, level) in zip(levelRenderers, levels) {
            renderer.setLines(lines: level.lines, animated: false)
            renderer.isEnabled = true
        }
        morphStartTime = startTime
        let time = (CACurrentMediaTime() - startTime) / morph.duration
        applyMorph(morph, time: CGFloat(max(0, min(1, time))))

        let displayLink = CADisplayLink(target: MorphDisplayLinkTarget(chart: self), selector: #selector(MorphDisplayLinkTarget.tick))
        displayLink.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        displayLink.add(to: .main, forMode: .common)
        morphDisplayLink = displayLink
    }

    fileprivate func morphTick(_ displayLink: CADisplayLink) {
        guard let morph else {
            finishMorph()
            return
        }
        let time = (displayLink.targetTimestamp - morphStartTime) / morph.duration
        guard time < 1 else {
            finishMorph()
            return
        }
        applyMorph(morph, time: CGFloat(max(0, time)))
    }

    private func applyMorph(_ morph: TimeframeMorph, time: CGFloat) {
        let frame = morph.frame(at: time)
        // The chain's renderers: the source's, one per level, and the target's
        let chainRenderers = [morphRenderer] + levelRenderers.prefix(morph.chain.count - 2) + [mainRenderer]
        var rangeRenderers: [BaseChartRenderer] = chainRenderers
        rangeRenderers += [blendRenderer, selectionRenderer, levelLineRenderer, annotationRenderer]
        for renderer in rangeRenderers {
            renderer.horizontalRange.set(current: frame.horizontalRange)
            renderer.verticalRange.set(current: frame.verticalRange)
        }
        for (renderer, layer) in zip(chainRenderers, frame.layers) {
            // A series that does not show draws nothing; the target's renderer stays on for the chart's end state
            renderer.crossfadeRegion = layer?.region
                ?? .init(range: frame.horizontalRange, strokeAlpha: 0, fillAlpha: 0, outsideAlpha: 0)
            renderer.cubicIntensity = Self.cubicIntensity * (layer?.curvature ?? 1)
        }
        if let blend = frame.blend {
            blendRenderer.setLines(lines: makeLines(blend.points, color: resolvedLineColor), animated: false)
            blendRenderer.crossfadeRegion = blend.region
            blendRenderer.cubicIntensity = Self.cubicIntensity * blend.curvature
            blendRenderer.isEnabled = true
        } else {
            blendRenderer.isEnabled = false
        }
        if let selection = frame.selection {
            selectionRenderer.coordinate = selection
        }
        morphDidUpdate?(frame.horizontalRange, morphTimingCurve(time))
    }

    /// Makes sure there is a renderer for each level, drawn between the source's and the target's
    private func prepareLevelRenderers(count: Int) {
        guard levelRenderers.count < count else { return }
        while levelRenderers.count < count {
            let renderer = LinesChartRenderer()
            renderer.lineWidth = 2
            renderer.interpolation = .cubicBezier
            renderer.cubicIntensity = Self.cubicIntensity
            renderer.optimizationLevel = BaseConstants.linesChartOptimizationLevel
            renderer.fillGradient = morphRenderer.fillGradient
            renderer.isEnabled = false
            levelRenderers.append(renderer)
        }
        mainView.chartView.renderers = mainRenderers
    }

    private func finishMorph(notifies: Bool = true) {
        morphDisplayLink?.invalidate()
        morphDisplayLink = nil
        guard let morph else { return }
        defer {
            if notifies {
                morphDidUpdate?(morph.target.horizontalRange, 1)
            }
        }
        self.morph = nil
        for renderer in [morphRenderer, blendRenderer] + levelRenderers {
            renderer.isEnabled = false
            renderer.crossfadeRegion = nil
            renderer.setLines(lines: [], animated: false)
        }
        mainRenderer.crossfadeRegion = nil
        mainRenderer.cubicIntensity = Self.cubicIntensity
        for renderer in [mainRenderer, selectionRenderer, levelLineRenderer, annotationRenderer] as [BaseChartRenderer] {
            renderer.horizontalRange.set(current: morph.target.horizontalRange)
            renderer.verticalRange.set(current: morph.target.verticalRange)
        }
        selectionRenderer.coordinate = morph.target.selection
        annotationRenderer.setVisible(true, animated: true)
    }

    private var resolvedLineColor: UIColor {
        (style?.lineColor ?? .tintColor).resolvedColor(with: mainView.traitCollection)
    }

    private func setup(
        renderers: [BaseChartRenderer],
        horizontalRange: ClosedRange<CGFloat>,
        verticalRange: ClosedRange<CGFloat>,
        animated: Bool = false
    ) {
        for renderer in renderers {
            renderer.setup(horizontalRange: horizontalRange, animated: animated)
            renderer.setup(verticalRange: verticalRange, animated: animated)
        }
    }
}

private func morphSmoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ value: CGFloat) -> CGFloat {
    let x = max(0, min(1, (value - edge0) / (edge1 - edge0)))
    return x * x * (3 - 2 * x)
}

/// cubic-bezier(0.42, 0, 0.58, 1), the system ease-in-out: the zoom gathers and loses speed evenly, with no burst
private func morphTimingCurve(_ time: CGFloat) -> CGFloat {
    let (x1, y1, x2, y2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0.42, 0, 0.58, 1)
    func bezier(_ t: CGFloat, _ p1: CGFloat, _ p2: CGFloat) -> CGFloat {
        3 * (1 - t) * (1 - t) * t * p1 + 3 * (1 - t) * t * t * p2 + t * t * t
    }
    func slope(_ t: CGFloat, _ p1: CGFloat, _ p2: CGFloat) -> CGFloat {
        3 * (1 - t) * (1 - t) * p1 + 6 * (1 - t) * t * (p2 - p1) + 3 * t * t * (1 - p2)
    }
    var t = time
    for _ in 0..<8 {
        let error = bezier(t, x1, x2) - time
        let derivative = slope(t, x1, x2)
        guard abs(error) > 1e-5, derivative != 0 else { break }
        t = max(0, min(1, t - error / derivative))
    }
    return bezier(t, y1, y2)
}

@MainActor
private final class MorphDisplayLinkTarget: NSObject {
    private weak var chart: CompactLineChart?

    init(chart: CompactLineChart) {
        self.chart = chart
    }

    @objc func tick(_ displayLink: CADisplayLink) {
        guard let chart else {
            displayLink.invalidate()
            return
        }
        chart.morphTick(displayLink)
    }
}

/// One line turning into another of a different timeframe. The series share the time axis, so the
/// window zooms between their spans (geometrically, anchored at the latest point) while the plot keeps
/// fitting what is visible.
///
/// A zoom across several timeframes passes through the same line at the resolutions in between (levels), like map
/// tiles. At any moment two neighbors of the chain show: the coarser where only it has data, and over the span both
/// cover a single line that deforms from the coarser shape into the finer one as the window narrows (geomorphing),
/// so detail grows out of the line instead of a second line fading in over it.
private struct TimeframeMorph {
    struct Series {
        let lines: [LinesChartRenderer.LineData]
        let points: [CGPoint]
        /// The window the series is shown in; for a level, its own span before any spliced tail
        let horizontalRange: ClosedRange<CGFloat>
        let verticalRange: ClosedRange<CGFloat>
        let selection: CGPoint?
    }

    struct Layer {
        let region: LinesChartRenderer.CrossfadeRegion
        /// 1 keeps the usual curves, 0 draws straight segments between points
        let curvature: CGFloat
    }

    /// The span two neighbors share, drawn as one line between their shapes
    struct Blend {
        let points: [CGPoint]
        let region: LinesChartRenderer.CrossfadeRegion
        let curvature: CGFloat
    }

    struct Frame {
        let horizontalRange: ClosedRange<CGFloat>
        let verticalRange: ClosedRange<CGFloat>
        /// One per series of the chain, nil for a series that does not show
        let layers: [Layer?]
        let blend: Blend?
        let selection: CGPoint?
    }

    private enum Zoom {
        case zoomingIn
        case zoomingOut
        case none
    }

    let source: Series
    let target: Series
    /// The source, the levels between, and the target, in the order the zoom meets them
    let chain: [Series]
    let duration: CFTimeInterval
    private let spans: [CGFloat]
    /// The time between neighboring points of each series of the chain, within its own span
    private let pointIntervals: [CGFloat]
    /// For each pair of neighbors in the chain, the time span both cover, nil where they do not meet
    private let overlaps: [ClosedRange<CGFloat>?]
    private let zoom: Zoom
    private let chartWidth: CGFloat
    private var sourceFitCorrection: (lower: CGFloat, upper: CGFloat) = (0, 0)
    private var targetFitCorrection: (lower: CGFloat, upper: CGFloat) = (0, 0)
    /// The plot's value range through the morph, evenly in time; see `smoothedRanges`
    private var rangeSamples: [ClosedRange<CGFloat>] = []
    private static let rangeSampleCount = 64

    init(source: Series, levels: [Series], target: Series, chartWidth: CGFloat) {
        self.source = source
        self.target = target
        self.chartWidth = max(chartWidth, 1)
        let chain = [source] + levels + [target]
        self.chain = chain
        spans = chain.map { Self.span($0.horizontalRange) }
        pointIntervals = chain.map { series in
            let count = series.points.lazy.filter { series.horizontalRange.contains($0.x) }.count
            return Self.span(series.horizontalRange) / CGFloat(max(count - 1, 1))
        }
        overlaps = zip(chain, chain.dropFirst()).map { Self.overlap($0.points, $1.points) }

        let ratio = Self.span(target.horizontalRange) / Self.span(source.horizontalRange)
        zoom = ratio < 0.95 ? .zoomingIn : ratio > 1.05 ? .zoomingOut : .none
        let zoomFactor = max(ratio, 1 / ratio)
        // A zoom across several timeframes takes up to a second, so the window never narrows too fast to follow
        duration = zoom == .none ? 0.4 : min(1, 0.5 + 0.045 * log2(zoomFactor))

        rangeSamples = smoothedRanges()
        // The range lands exactly on the ones the chart shows before and after the morph
        if let first = rangeSamples.first, let last = rangeSamples.last {
            sourceFitCorrection = (source.verticalRange.lowerBound - first.lowerBound, source.verticalRange.upperBound - first.upperBound)
            targetFitCorrection = (target.verticalRange.lowerBound - last.lowerBound, target.verticalRange.upperBound - last.upperBound)
        }
    }

    /// The fitted range at even steps of time, smoothed so the plot never resizes in a jerk: each bound takes the
    /// widest fit within a short stretch of time around it (so it always holds the line), and then the average of
    /// those over the same stretch (so it moves smoothly). The plot makes room a little before the line needs it and
    /// gives it back a little after.
    private func smoothedRanges() -> [ClosedRange<CGFloat>] {
        let count = Self.rangeSampleCount
        var lowers: [CGFloat] = []
        var uppers: [CGFloat] = []
        for step in 0...count {
            let progress = morphTimingCurve(CGFloat(step) / CGFloat(count))
            let window = horizontalRange(at: progress)
            let fit = fittedRange(in: window, state: state(progress: progress, window: window))
                ?? ClosedRange<CGFloat>.valueBetween(start: source.verticalRange, end: target.verticalRange, offset: Double(progress))
            lowers.append(fit.lowerBound)
            uppers.append(fit.upperBound)
        }
        let radius = count / 10
        func neighbors(_ index: Int) -> ClosedRange<Int> {
            max(0, index - radius)...min(count, index + radius)
        }
        func smoothed(_ values: [CGFloat], widest: (CGFloat, CGFloat) -> CGFloat) -> [CGFloat] {
            let envelope = values.indices.map { index in values[neighbors(index)].reduce(values[index], widest) }
            return envelope.indices.map { index in
                let nearby = envelope[neighbors(index)]
                return nearby.reduce(0, +) / CGFloat(nearby.count)
            }
        }
        return zip(smoothed(lowers, widest: min), smoothed(uppers, widest: max)).map { lower, upper in
            lower < upper ? lower...upper : lower...(lower + 1)
        }
    }

    /// The candidates whose spans lie between those of the source and the target, in the order the zoom meets them.
    /// A level cached a while ago ends before the others, so its tail continues with the narrower series: every
    /// level reaches as far as the freshest data, and `range` keeps its own span.
    static func levels(
        _ candidates: [[CGPoint]],
        between source: Series,
        and target: Series
    ) -> [(points: [CGPoint], range: ClosedRange<CGFloat>)] {
        let sourceSpan = span(source.horizontalRange)
        let targetSpan = span(target.horizontalRange)
        let minimumSpan = min(sourceSpan, targetSpan) * 1.2
        let maximumSpan = max(sourceSpan, targetSpan) / 1.2
        var picked: [(points: [CGPoint], range: ClosedRange<CGFloat>, span: CGFloat)] = []
        for points in candidates {
            guard let first = points.first, let last = points.last, points.count > 1 else { continue }
            let range = first.x...last.x
            let levelSpan = span(range)
            guard levelSpan > minimumSpan, levelSpan < maximumSpan,
                  !picked.contains(where: { max($0.span, levelSpan) / min($0.span, levelSpan) < 1.2 }) else { continue }
            picked.append((points, range, levelSpan))
        }
        picked.sort { $0.span < $1.span }

        // From the narrowest end of the morph outward, each level takes the tails of all narrower series
        var narrower = [sourceSpan < targetSpan ? source.points : target.points]
        var levels: [(points: [CGPoint], range: ClosedRange<CGFloat>)] = []
        for level in picked {
            var points = level.points
            for tail in narrower.reversed() {
                guard let last = points.last?.x else { break }
                points += tail.drop(while: { $0.x <= last })
            }
            levels.append((points, level.range))
            narrower.append(level.points)
        }
        return targetSpan < sourceSpan ? levels.reversed() : levels
    }

    func hasSameSpan(asTargetRange range: ClosedRange<CGFloat>) -> Bool {
        let ratio = Self.span(range) / Self.span(target.horizontalRange)
        return ratio > 0.8 && ratio < 1.25
    }

    /// The morph at `time`, from 0 to 1 of its duration
    func frame(at time: CGFloat) -> Frame {
        let progress = morphTimingCurve(time)
        let window = horizontalRange(at: progress)
        let state = state(progress: progress, window: window)
        var selection: CGPoint?
        if let from = source.selection, let to = target.selection {
            selection = CGPoint.valueBetween(start: from, end: to, offset: Double(progress))
        }
        var layers = [Layer?](repeating: nil, count: chain.count)
        var blend: Blend?
        let shared = overlaps[state.index].map { blendPoints(state: state, overlap: $0, window: window) }
        if let overlap = overlaps[state.index], let shared {
            // Each line shows only where the other has no data; the shared span is the blend
            layers[state.coarse] = Layer(
                region: .init(range: overlap, strokeAlpha: 0, fillAlpha: 0, outsideAlpha: state.coarseOutside),
                curvature: state.coarseCurvature
            )
            layers[state.fine] = Layer(region: .init(range: overlap, strokeAlpha: 0, fillAlpha: 0, outsideAlpha: 1), curvature: 1)
            blend = Blend(
                points: shared,
                region: .init(range: overlap, strokeAlpha: 1, fillAlpha: 1, outsideAlpha: 0),
                curvature: state.coarseCurvature + (1 - state.coarseCurvature) * state.detail
            )
        } else {
            // Series that share no span crossfade over the window
            let crossfade = state.coarse == state.index ? state.detail : 1 - state.detail
            layers[state.index] = Layer(
                region: .init(range: window, strokeAlpha: 1 - crossfade, fillAlpha: 1 - crossfade, outsideAlpha: 1 - crossfade),
                curvature: state.index == state.coarse ? state.coarseCurvature : 1
            )
            layers[state.index + 1] = Layer(
                region: .init(range: window, strokeAlpha: crossfade, fillAlpha: crossfade, outsideAlpha: crossfade),
                curvature: state.index + 1 == state.coarse ? state.coarseCurvature : 1
            )
        }
        return Frame(
            horizontalRange: window,
            verticalRange: verticalRange(at: time, progress: progress),
            layers: layers,
            blend: blend,
            selection: selection
        )
    }

    private func horizontalRange(at progress: CGFloat) -> ClosedRange<CGFloat> {
        let sourceSpan = Self.span(source.horizontalRange)
        let span = sourceSpan * pow(Self.span(target.horizontalRange) / sourceSpan, progress)
        let upper = source.horizontalRange.upperBound + (target.horizontalRange.upperBound - source.horizontalRange.upperBound) * progress
        return (upper - span)...upper
    }

    /// The two neighbors of the chain that show, and how
    private struct State {
        /// The first of the two in the chain; the second follows it
        let index: Int
        /// The chain indices of the coarser and the finer of the two
        let coarse: Int
        let fine: Int
        /// 0 draws the shared span in the coarser shape, 1 in the finer
        let detail: CGFloat
        let coarseOutside: CGFloat
        let coarseCurvature: CGFloat
    }

    private func state(progress: CGFloat, window: ClosedRange<CGFloat>) -> State {
        let windowSpan = Self.span(window)
        let index = pairIndex(windowSpan: windowSpan)
        let (coarse, fine) = zoom == .zoomingOut ? (index + 1, index) : (index, index + 1)
        guard zoom != .none else {
            return State(index: index, coarse: coarse, fine: fine, detail: progress, coarseOutside: 1, coarseCurvature: 1)
        }
        let stretch = spans[coarse] / windowSpan
        let spacing = pointIntervals[coarse] / windowSpan * chartWidth
        return State(
            index: index,
            coarse: coarse,
            fine: fine,
            detail: Self.detailWeight(stretch: stretch, ratio: spans[coarse] / spans[fine]),
            coarseOutside: Self.coarseOutsideAlpha(spacing: spacing),
            coarseCurvature: Self.coarseCurvature(stretch: stretch, spacing: spacing)
        )
    }

    /// The pair whose spans enclose the window's, the first such in the chain at a shared boundary
    private func pairIndex(windowSpan: CGFloat) -> Int {
        for index in 0..<(chain.count - 1) {
            let lower = min(spans[index], spans[index + 1])
            let upper = max(spans[index], spans[index + 1])
            if windowSpan >= lower * 0.9999, windowSpan <= upper * 1.0001 {
                return index
            }
        }
        let isPastSource = zoom == .zoomingOut ? windowSpan < spans[0] : windowSpan > spans[0]
        return isPastSource ? 0 : chain.count - 2
    }

    /// How far the shared span has turned from the coarser shape into the finer one, spread over the whole zoom
    /// between their spans, so detail grows at an even pace instead of in a burst. Half of it eases in and out, so
    /// the pace changes gently where one pair of neighbors hands over to the next.
    private static func detailWeight(stretch: CGFloat, ratio: CGFloat) -> CGFloat {
        guard ratio > 1.0001 else { return stretch > 1 ? 1 : 0 }
        let position = max(0, min(1, log(max(stretch, 1)) / log(ratio)))
        return (position + morphSmoothstep(0, 1, position)) / 2
    }

    /// Stretched sparse points are joined by straight segments: curves between them would invent swings
    private static func coarseCurvature(stretch: CGFloat, spacing: CGFloat) -> CGFloat {
        1 - morphSmoothstep(1.15, 2, stretch) * morphSmoothstep(2, 5, spacing)
    }

    /// Outside the shared span the coarse series is the only line, so it fades out only once very sparse
    private static func coarseOutsideAlpha(spacing: CGFloat) -> CGFloat {
        1 - morphSmoothstep(24, 48, spacing)
    }

    /// The shared span as one line at the points of both series, between their shapes by `detail`. Toward an edge
    /// where one of them goes on alone the blend eases into that one, so the lines join without a step; the easing
    /// fades as that edge leaves the window, so the hand-over to the next pair keeps the line in place.
    private func blendPoints(state: State, overlap: ClosedRange<CGFloat>, window: ClosedRange<CGFloat>) -> [CGPoint] {
        let coarse = chain[state.coarse].points
        let fine = chain[state.fine].points
        guard let coarseFirst = coarse.first?.x, let coarseLast = coarse.last?.x,
              let fineFirst = fine.first?.x, let fineLast = fine.last?.x else { return [] }
        let lowerEdge: CGFloat? = coarseFirst < overlap.lowerBound ? 0 : fineFirst < overlap.lowerBound ? 1 : nil
        let upperEdge: CGFloat? = coarseLast > overlap.upperBound ? 0 : fineLast > overlap.upperBound ? 1 : nil
        let easing = max(min(Self.span(window) * 28 / chartWidth, Self.span(overlap) * 0.3), .ulpOfOne)
        let lowerStrength = morphSmoothstep(0, easing, overlap.lowerBound - window.lowerBound)
        let upperStrength = morphSmoothstep(0, easing, window.upperBound - overlap.upperBound)

        var xs: [CGFloat] = []
        xs.reserveCapacity(coarse.count + fine.count)
        var c = coarse.firstIndex { $0.x >= overlap.lowerBound } ?? coarse.count
        var f = fine.firstIndex { $0.x >= overlap.lowerBound } ?? fine.count
        while true {
            let cx = c < coarse.count && coarse[c].x <= overlap.upperBound ? coarse[c].x : nil
            let fx = f < fine.count && fine[f].x <= overlap.upperBound ? fine[f].x : nil
            guard cx != nil || fx != nil else { break }
            let x = min(cx ?? .infinity, fx ?? .infinity)
            if xs.last != x { xs.append(x) }
            if cx == x { c += 1 }
            if fx == x { f += 1 }
        }
        if xs.first.map({ $0 > overlap.lowerBound }) ?? true { xs.insert(overlap.lowerBound, at: 0) }
        if xs.last.map({ $0 < overlap.upperBound }) ?? true { xs.append(overlap.upperBound) }

        var coarseCursor = 0
        var fineCursor = 0
        return xs.map { x in
            var weight = state.detail
            if let lowerEdge {
                let eased = lowerEdge + (weight - lowerEdge) * morphSmoothstep(0, easing, x - overlap.lowerBound)
                weight += (eased - weight) * lowerStrength
            }
            if let upperEdge {
                let eased = upperEdge + (weight - upperEdge) * morphSmoothstep(0, easing, overlap.upperBound - x)
                weight += (eased - weight) * upperStrength
            }
            let coarseValue = Self.value(of: coarse, at: x, cursor: &coarseCursor)
            let fineValue = Self.value(of: fine, at: x, cursor: &fineCursor)
            return CGPoint(x: x, y: coarseValue + (fineValue - coarseValue) * weight)
        }
    }

    /// The line's value at `x`, between its points; `cursor` carries the search along increasing `x`
    private static func value(of points: [CGPoint], at x: CGFloat, cursor: inout Int) -> CGFloat {
        while cursor + 1 < points.count, points[cursor + 1].x <= x {
            cursor += 1
        }
        let left = points[cursor]
        guard cursor + 1 < points.count, x > left.x else { return left.y }
        let right = points[cursor + 1]
        return left.y + (right.y - left.y) * (x - left.x) / (right.x - left.x)
    }

    private func verticalRange(at time: CGFloat, progress: CGFloat) -> ClosedRange<CGFloat> {
        guard let last = rangeSamples.indices.last else { return target.verticalRange }
        let position = max(0, min(1, time)) * CGFloat(last)
        let index = min(Int(position), last - 1)
        let fitted = ClosedRange<CGFloat>.valueBetween(
            start: rangeSamples[index],
            end: rangeSamples[index + 1],
            offset: Double(position - CGFloat(index))
        )
        let lower = fitted.lowerBound + sourceFitCorrection.lower * (1 - progress) + targetFitCorrection.lower * progress
        let upper = fitted.upperBound + sourceFitCorrection.upper * (1 - progress) + targetFitCorrection.upper * progress
        return lower < upper ? lower...upper : fitted
    }

    /// The padded value range of what shows. Every visible point counts by the opacity of its line, so all of the line
    /// stays inside the plot. The zoom moves the window's earlier edge across the data, and a peak crossing it would
    /// resize the plot in one frame, so the points just past that edge count too, the more the closer they are: the
    /// range makes room for a peak before it slides in and lets go of one gradually after it slides out. The later
    /// edge holds the latest point and needs no such margin.
    private func fittedRange(in window: ClosedRange<CGFloat>, state: State) -> ClosedRange<CGFloat>? {
        let margin = Self.span(window) * 0.15
        let sampledWindow = (window.lowerBound - margin)...window.upperBound
        var samples: [(value: CGFloat, weight: CGFloat)] = []
        func add(_ points: [CGPoint], in stretch: ClosedRange<CGFloat>, weight: CGFloat) {
            guard weight > 0 else { return }
            // Split at the window's edge, so the line's value where it leaves the plot counts in full
            let pieces = stretch.contains(window.lowerBound)
                ? [stretch.lowerBound...window.lowerBound, window.lowerBound...stretch.upperBound]
                : [stretch]
            for piece in pieces {
                Self.forEachValue(of: points, in: piece) { x, value in
                    let edgeWeight = morphSmoothstep(window.lowerBound - margin, window.lowerBound, x)
                    if edgeWeight > 0 {
                        samples.append((value, weight * edgeWeight))
                    }
                }
            }
        }
        if let overlap = overlaps[state.index] {
            for (stretch, isInside) in Self.split(sampledWindow, at: overlap) {
                if isInside {
                    add(blendPoints(state: state, overlap: overlap, window: window), in: stretch, weight: 1)
                } else {
                    add(chain[state.coarse].points, in: stretch, weight: state.coarseOutside)
                    add(chain[state.fine].points, in: stretch, weight: 1)
                }
            }
        } else {
            let crossfade = state.coarse == state.index ? state.detail : 1 - state.detail
            add(chain[state.index].points, in: sampledWindow, weight: 1 - crossfade)
            add(chain[state.index + 1].points, in: sampledWindow, weight: crossfade)
        }
        let total = samples.reduce(0) { $0 + $1.weight }
        guard total > 0 else { return nil }
        // A point in full counts with its value, a fading one is drawn toward the weighted middle
        let middle = samples.reduce(0) { $0 + $1.value * $1.weight } / total
        var lower = middle
        var upper = middle
        for sample in samples {
            let value = middle + (sample.value - middle) * sample.weight
            lower = min(lower, value)
            upper = max(upper, value)
        }
        return CompactLineChart.paddedRange(lower: lower, upper: upper)
    }

    /// The window's stretches inside and on either side of `region`
    private static func split(_ window: ClosedRange<CGFloat>, at region: ClosedRange<CGFloat>) -> [(ClosedRange<CGFloat>, Bool)] {
        var stretches: [(ClosedRange<CGFloat>, Bool)] = []
        let insideLower = max(window.lowerBound, region.lowerBound)
        let insideUpper = min(window.upperBound, region.upperBound)
        if insideLower <= insideUpper {
            stretches.append((insideLower...insideUpper, true))
        }
        if window.lowerBound < region.lowerBound {
            stretches.append((window.lowerBound...min(window.upperBound, region.lowerBound), false))
        }
        if window.upperBound > region.upperBound {
            stretches.append((max(window.lowerBound, region.upperBound)...window.upperBound, false))
        }
        return stretches
    }

    private static func span(_ range: ClosedRange<CGFloat>) -> CGFloat {
        max(range.upperBound - range.lowerBound, 1)
    }

    /// The time span both lines cover, nil when they do not meet
    private static func overlap(_ first: [CGPoint], _ second: [CGPoint]) -> ClosedRange<CGFloat>? {
        guard let firstStart = first.first?.x, let firstEnd = first.last?.x,
              let secondStart = second.first?.x, let secondEnd = second.last?.x else { return nil }
        let lower = max(firstStart, secondStart)
        let upper = min(firstEnd, secondEnd)
        return lower < upper ? lower...upper : nil
    }

    /// Calls `body` with the line's values inside `stretch`: its points there, and where it crosses the edges
    private static func forEachValue(of points: [CGPoint], in stretch: ClosedRange<CGFloat>, _ body: (CGFloat, CGFloat) -> Void) {
        guard let first = points.first, let last = points.last,
              first.x <= stretch.upperBound, last.x >= stretch.lowerBound else { return }
        func value(between left: CGPoint, and right: CGPoint, at x: CGFloat) -> CGFloat {
            right.x == left.x ? right.y : left.y + (right.y - left.y) * (x - left.x) / (right.x - left.x)
        }

        var low = 0
        var high = points.count
        while low < high {
            let middle = (low + high) / 2
            if points[middle].x < stretch.lowerBound {
                low = middle + 1
            } else {
                high = middle
            }
        }
        var index = low
        if index > 0, index < points.count {
            body(stretch.lowerBound, value(between: points[index - 1], and: points[index], at: stretch.lowerBound))
        }
        while index < points.count, points[index].x <= stretch.upperBound {
            body(points[index].x, points[index].y)
            index += 1
        }
        if index > 0, index < points.count {
            body(stretch.upperBound, value(between: points[index - 1], and: points[index], at: stretch.upperBound))
        }
    }
}
