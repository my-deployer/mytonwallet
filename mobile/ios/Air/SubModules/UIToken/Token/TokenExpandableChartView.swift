//
//  TokenExpandableChartView.swift
//
//  Created by Sina on 11/11/24.
//

import CoreText
import UIKit
import GraphKit
import UIComponents
import WalletCore
import WalletContext
import SwiftUI
import Perception

fileprivate let chartAxisDateFormatter = DateFormatter()

private let rangeViewTintColor = UIColor {
    $0.userInterfaceStyle != .dark
        ? UIColor(red: 239 / 255, green: 239 / 255, blue: 244 / 255, alpha: 0.5)
        : UIColor(red: 24 / 255, green: 34 / 255, blue: 45 / 255, alpha: 0.5)
}

@MainActor
final class TokenExpandableChartView: UIView {

    private struct ChartAnimationGeometry {
        let width: CGFloat
        let height: CGFloat
        let top: CGFloat
        let trailing: CGFloat
    }

    static let collapsedHeight = CGFloat(64)
    private static let expandedChartMaxHeight = CGFloat(200)
    private static let expandedChartTrailingOffset = CGFloat(-12)
    private static let analyzeButtonSpacing = CGFloat(20)
    private var fittingChartHeight: CGFloat {
        let height = 0.36 * ((window?.bounds.width ?? screenWidth) - 32 - 6)
        return min(height, Self.expandedChartMaxHeight)
    }
    private lazy var expandedChartHeightConstraint = expandedChartShine.heightAnchor.constraint(equalToConstant: fittingChartHeight)
    private var analyzeButtonInset: CGFloat {
        onAnalyze == nil ? 0 : Self.analyzeButtonSpacing + AgentSuggestionButton.height
    }
    private var expandedHeight: CGFloat {
        60 + 12 + expandedChartHeightConstraint.constant + 12 + 36 + 16 + analyzeButtonInset
    }
    private var expandedLoadingIndicatorOffset: CGFloat {
        // Center in the plot area, excluding the time axis and controls below it.
        60 + expandedChartHeightConstraint.constant / 2 - expandedHeight / 2
    }

    private let parentProcessorQueue = DispatchQueue(label: "TokenExpandableChartView")
    private let locker = DispatchSemaphore(value: 1)
    private let onHeightChange: () -> Void

    public init(onHeightChange: @escaping () -> Void) {
        self.onHeightChange = onHeightChange
        super.init(frame: .zero)
        setupViews()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private var token: ApiToken? = nil
    private var price: Double?
    private var percentChange24h: Double?
    private var baseCurrency: MBaseCurrency = .USD
    private var priceTitle: String?
    private var displayedPeriod: ApiPriceHistoryPeriod? = nil
    private var historyData: [[Double]]? = nil
    private var backfill: ApiPriceHistoryBackfill? = nil
    private var isHistoryRestored = false
    private var historyLoadingState: TokenHistoryLoadingState = .loading
    private struct Configuration: Equatable {
        var tokenId: String
        var price: Double?
        var percentChange24h: Double?
        var baseCurrency: MBaseCurrency
        var historyData: [[Double]]?
        var backfill: ApiPriceHistoryBackfill?
        var isHistoryRestored: Bool
        var historyLoadingState: TokenHistoryLoadingState
        var isHistoryStale: Bool
        var isValueStale: Bool
        var showsAnalyze: Bool
        var showsTokenIcon: Bool
        var priceTitle: String?
    }
    private var configuration: Configuration?
    private let graph = CompactLineChart()
    private var onPeriodChange: ((ApiPriceHistoryPeriod) -> Void)? = nil
    private var onPeriodsShown: (() -> Void)?
    /// The cached history of another period: a morph between distant periods passes through the ones in between
    private var periodHistory: ((ApiPriceHistoryPeriod) -> ApiPriceHistory?)?
    private var onAnalyze: (() -> Void)?

    private var selectedRange: ClosedRange<CGFloat> = 0...1
    /// The time each date under the chart stands for
    private var timeAxisTimestamps: [TimeInterval] = []
    /// The dates under the chart while they ride the zoom of a morph
    private var timeAxisFlight: TimeAxisFlight?
    /// The chart's time window in the latest frame of its morph
    private var morphWindow: ClosedRange<CGFloat>?
    private var chartExpansionProgress: CGFloat = 0
    /// After a period switch the shown line stays until the new history arrives, then morphs into it
    private var isAwaitingPeriodMorph = false
    private var showsPeriodLoadingShine = false
    private var periodLoadingShineWorkItem: DispatchWorkItem?
    private weak var toggleChartRecognizer: UITapGestureRecognizer?

    override func tintColorDidChange() {
        super.tintColorDidChange()
        refreshChartTint()
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if traitCollection.layoutDirection != previousTraitCollection?.layoutDirection {
            setNeedsUpdateConstraints()
        }
        if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
            refreshChartTint()
        }
    }

    override var semanticContentAttribute: UISemanticContentAttribute {
        didSet { setNeedsUpdateConstraints() }
    }

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        setNeedsUpdateConstraints()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        updateChartHeight()
    }

    /// Fits the chart to a window that has changed its width, once a toggle under way has ended
    private func updateChartHeight() {
        let chartHeight = fittingChartHeight
        guard !isTogglingChart, expandedChartHeightConstraint.constant != chartHeight else { return }
        expandedChartHeightConstraint.constant = chartHeight
        guard isExpanded else { return }
        heightConstraint.constant = expandedHeight
        loadingIndicatorCenterYConstraint.constant = expandedLoadingIndicatorOffset
        // The owner lays itself out in response, which it can't do inside its own layout pass
        DispatchQueue.main.async { [weak self] in self?.onHeightChange() }
    }

    override func updateConstraints() {
        let direction = effectiveUserInterfaceLayoutDirection
        if loadingIndicatorLayoutDirection != direction {
            loadingIndicatorCenterBoundary?.isActive = false
            // Keep the indicator in the trailing half in both layout directions.
            loadingIndicatorCenterBoundary = direction == .rightToLeft
                ? loadingIndicator.centerXAnchor.constraint(lessThanOrEqualTo: centerXAnchor)
                : loadingIndicator.centerXAnchor.constraint(greaterThanOrEqualTo: centerXAnchor)
            loadingIndicatorCenterBoundary?.isActive = true
            loadingIndicatorLayoutDirection = direction
        }
        super.updateConstraints()
    }

    func configure(token: ApiToken,
                   showsTokenIcon: Bool = false,
                   historyData: [[Double]]?,
                   backfill: ApiPriceHistoryBackfill?,
                   isHistoryRestored: Bool,
                   historyLoadingState: TokenHistoryLoadingState? = nil,
                   onPeriodChange: @escaping (ApiPriceHistoryPeriod) -> Void,
                   onPeriodsShown: (() -> Void)? = nil,
                   periodHistory: ((ApiPriceHistoryPeriod) -> ApiPriceHistory?)? = nil,
                   onAnalyze: (() -> Void)?) {
        configure(token: token, price: token.price, percentChange24h: token.percentChange24h,
                  baseCurrency: TokenStore.baseCurrency, showsTokenIcon: showsTokenIcon,
                  historyData: historyData, backfill: backfill, isHistoryRestored: isHistoryRestored,
                  historyLoadingState: historyLoadingState,
                  onPeriodChange: onPeriodChange, onPeriodsShown: onPeriodsShown, periodHistory: periodHistory,
                  onAnalyze: onAnalyze)
    }

    func configure(token: ApiToken,
                   price: Double?,
                   percentChange24h: Double?,
                   baseCurrency: MBaseCurrency,
                   period: ApiPriceHistoryPeriod? = nil,
                   showsTokenIcon: Bool = true,
                   priceTitle: String? = nil,
                   historyData: [[Double]]?,
                   backfill: ApiPriceHistoryBackfill? = nil,
                   isHistoryRestored: Bool = false,
                   historyLoadingState: TokenHistoryLoadingState? = nil,
                   isHistoryStale: Bool = false,
                   isValueStale: Bool = false,
                   onPeriodChange: @escaping (ApiPriceHistoryPeriod) -> Void,
                   onPeriodsShown: (() -> Void)? = nil,
                   periodHistory: ((ApiPriceHistoryPeriod) -> ApiPriceHistory?)? = nil,
                   onAnalyze: (() -> Void)? = nil) {
        self.onPeriodChange = onPeriodChange
        self.onPeriodsShown = onPeriodsShown
        self.periodHistory = periodHistory
        self.onAnalyze = onAnalyze
        if let period, let index = timePeriods.firstIndex(of: period),
           timeFrameSwitcherView.selectedSegmentIndex != index {
            timeFrameSwitcherView.selectedSegmentIndex = index
            selectedRange = 0...1
            lastSelection = nil
            self.configuration = nil
        }
        let configuration = Configuration(
            tokenId: token.tokenId,
            price: price,
            percentChange24h: percentChange24h,
            baseCurrency: baseCurrency,
            historyData: historyData,
            backfill: backfill,
            isHistoryRestored: isHistoryRestored,
            historyLoadingState: historyLoadingState ?? (historyData == nil ? .loading : .loaded),
            isHistoryStale: isHistoryStale,
            isValueStale: isValueStale,
            showsAnalyze: onAnalyze != nil,
            showsTokenIcon: showsTokenIcon,
            priceTitle: priceTitle
        )
        guard configuration != self.configuration else { return }
        let isFirstConfiguration = self.configuration == nil && self.token == nil
        self.configuration = configuration
        self.token = token
        self.price = price
        self.percentChange24h = percentChange24h
        self.baseCurrency = baseCurrency
        self.priceTitle = priceTitle
        self.historyData = historyData
        self.backfill = backfill
        self.isHistoryRestored = isHistoryRestored
        self.historyLoadingState = configuration.historyLoadingState
        updateChartShine(animated: !isFirstConfiguration)
        priceShine.setActive(isValueStale && price != nil, animated: !isFirstConfiguration)
        tokenIconView.config(with: token, isStaking: false, isWalletView: false, shouldShowChain: false)
        tokenIconView.alpha = showsTokenIcon ? 1 : 0
        priceLeadingConstraint.constant = showsTokenIcon ? 66 : 16
        if isHistoryRestored {
            lastSelection = nil
        }
        expandedChart.isUserInteractionEnabled = isExpanded && !isHistoryRestored
        analyzeButton.configure(title: lang("Analyze it"), showsArrow: true)
        analyzeButton.isHidden = onAnalyze == nil
        analyzeButton.isUserInteractionEnabled = isExpanded && onAnalyze != nil
        timeFrameBottomConstraint.constant = -16 - analyzeButtonInset
        if isExpanded && !isTogglingChart {
            heightConstraint.constant = expandedHeight
            loadingIndicatorCenterYConstraint.constant = expandedLoadingIndicatorOffset
        }

        let hasHistory = historyData?.isEmpty == false || backfill?.points.isEmpty == false
        if isAwaitingPeriodMorph, !hasHistory, configuration.historyLoadingState == .loading {
            return
        }
        fillLabels(animated: !isFirstConfiguration)
        let morphsLine = (isAwaitingPeriodMorph || graph.isMorphing) && hasHistory && !UIAccessibility.isReduceMotionEnabled
        endAwaitingPeriodMorph()
        // A selection lasts only while a finger rests on the chart
        if lastSelection != nil {
            isHistoryDeferred = true
        } else {
            drawChart(period: nil, historyData: historyData, range: selectedRange, animated: morphsLine)
        }
        if isFirstConfiguration, showsTokenIcon, !isExpanded, !isTogglingChart {
            toggleChart(instant: true)
        }
        notifyPeriodsShownIfNeeded()
    }

    /// The owner can prepare the other periods once their switcher is on screen next to a loaded chart
    private func notifyPeriodsShownIfNeeded() {
        guard isExpanded, historyLoadingState == .loaded else { return }
        onPeriodsShown?()
    }

    func setAnnotations(markers: [CompactLineChartMarker], levels: [CompactLineChartLevel]) {
        graph.setAnnotations(markers: markers, levels: levels)
    }

    private func updateMarkPopup(_ selection: CompactLineChartMarkerSelection?) {
        guard let selection else {
            markPopup.hide()
            return
        }
        markPopup.show(
            selection.details,
            beside: graph.mainView.convert(selection.frame, to: self),
            top: expandedChartShine.frame.minY,
            in: bounds
        )
    }

    func rangeChanged(_ range: ClosedRange<CGFloat>) {
        selectedRange = range
        lastSelection = nil
        fillLabels()
    }

    private var heightConstraint: NSLayoutConstraint!
    private var priceLeadingConstraint: NSLayoutConstraint!
    private var timeFrameBottomConstraint: NSLayoutConstraint!
    private var arrowTrailingConstraint: NSLayoutConstraint!
    private var loadingIndicatorCenterYConstraint: NSLayoutConstraint!
    private var loadingIndicatorCenterBoundary: NSLayoutConstraint?
    private var loadingIndicatorLayoutDirection: UIUserInterfaceLayoutDirection?

    private var chartAnimationViewTopAnchor: NSLayoutConstraint!
    private var chartAnimationViewTrailingAnchor: NSLayoutConstraint!
    private var chartAnimationViewWidthAnchor: NSLayoutConstraint!
    private var chartAnimationViewHeightAnchor: NSLayoutConstraint!
    private var lastSelection: CompactLineChartSelection?
    /// History arrived while a finger rested on the chart: the line under it stays still and morphs into the history
    /// once the finger lifts
    private var isHistoryDeferred = false

    var height: CGFloat { heightConstraint.constant }
    var rangeInteractionBlockingGestureRecognizer: UIGestureRecognizer {
        rangeChart.horizontalInteractionBlockingGestureRecognizer
    }
    private var isExpanded = false
    private var isTogglingChart = false
    private let markPopup = TokenChartMarkPopup()
    // MARK: - Views

    private let tokenIconView = IconView(size: 40)

    private let priceTitleLabel: UILabel = {
        let lbl = UILabel()
        lbl.translatesAutoresizingMaskIntoConstraints = false
        lbl.applyTextStyle(.supporting)
        lbl.text = lang("Price")
        return lbl
    }()

    private let quoteModel = TokenQuoteModel()
    /// The price and the change, or the date of the scrubbed point, that the quote row shows
    var displayedQuote: (price: String, change: String?) {
        (quoteModel.price, quoteModel.change?.text)
    }
    private lazy var quoteView: HostingView = {
        let view = HostingView { [quoteModel] in TokenQuoteView(model: quoteModel) }
        // Taps and the long press belong to the price container
        view.isUserInteractionEnabled = false
        return view
    }()
    /// The quote's text, which sizes the price container; the hosting view keeps one width, because SwiftUI animates
    /// a resize from the center and would shift the row
    private let quoteTextGuide = UILayoutGuide()
    private lazy var quoteWidthConstraint = quoteTextGuide.widthAnchor.constraint(equalToConstant: 0)

    private let smallChartImageView: UIImageView = {
        let iv = UIImageView()
        iv.translatesAutoresizingMaskIntoConstraints = false
        return iv
    }()

    private let largeChartImageView: UIImageView = {
        let iv = UIImageView()
        iv.translatesAutoresizingMaskIntoConstraints = false
        iv.alpha = 0
        return iv
    }()

    private lazy var lineChartAnimationView = {
        let v = UIView()
        v.translatesAutoresizingMaskIntoConstraints = false
        v.isUserInteractionEnabled = false
        v.addSubview(smallChartImageView)
        v.addSubview(largeChartImageView)
        NSLayoutConstraint.activate([
            smallChartImageView.leadingAnchor.constraint(equalTo: v.leadingAnchor),
            smallChartImageView.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            smallChartImageView.topAnchor.constraint(equalTo: v.topAnchor),
            smallChartImageView.bottomAnchor.constraint(equalTo: v.bottomAnchor),
            largeChartImageView.leadingAnchor.constraint(equalTo: v.leadingAnchor),
            largeChartImageView.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            largeChartImageView.topAnchor.constraint(equalTo: v.topAnchor),
            largeChartImageView.bottomAnchor.constraint(equalTo: v.bottomAnchor),
        ])
        return v
    }()

    private lazy var collapsedChart = {
        let lineChartView = graph.previewView
        lineChartView.translatesAutoresizingMaskIntoConstraints = false
        lineChartView.alpha = 0
        lineChartView.isUserInteractionEnabled = false
        return lineChartView
    }()

    private lazy var expandedChart = {
        let lineChartView = graph.mainView
        lineChartView.translatesAutoresizingMaskIntoConstraints = false
        lineChartView.alpha = 0
        lineChartView.isHidden = true
        return lineChartView
    }()

    private lazy var loadingIndicator = {
        let indicator = WActivityIndicator()
        indicator.accessibilityIdentifier = "Token.Chart.Loading"
        return indicator
    }()

    private lazy var noPriceDataLabel = {
        let label = UILabel()
        label.translatesAutoresizingMaskIntoConstraints = false
        label.text = lang("No price data")
        label.textColor = UIColor.air.secondaryLabel
        label.applyTextStyle(.footnote)
        label.isHidden = true
        return label
    }()

    private lazy var retryButton: UIButton = {
        let button = UIButton(type: .system)
        button.translatesAutoresizingMaskIntoConstraints = false
        button.setTitle("\(lang("Error"))\n\(lang("Retry"))", for: .normal)
        button.titleLabel?.font = WTypography.uiFont(.footnote)
        button.titleLabel?.numberOfLines = 2
        button.titleLabel?.textAlignment = .center
        button.accessibilityIdentifier = "Token.Chart.Retry"
        button.isHidden = true
        button.addTarget(self, action: #selector(handlePeriodChange), for: .touchUpInside)
        return button
    }()

    private let arrowImageView: UIImageView = {
        let arrowImageView = UIImageView(image: UIImage(systemName: "chevron.down",
                                                        withConfiguration: UIImage.SymbolConfiguration(
                                                            font: WTypography.uiFont(.badgeBold, content: .technical)
                                                        ))!
            .withRenderingMode(.alwaysTemplate))
        arrowImageView.tintColor = UIColor.label.withAlphaComponent(0.3)
        arrowImageView.translatesAutoresizingMaskIntoConstraints = false
        arrowImageView.contentMode = .center
        return arrowImageView
    }()

    private lazy var rangeChart: CompactLineChartRangeView = {
        let v = graph.rangeView
        v.translatesAutoresizingMaskIntoConstraints = false
        v.alpha = 0
        return v
    }()

    private let timeAxisLabels: [UILabel] = (0..<4).map { index in
        let label = TokenExpandableChartView.makeTimeAxisLabel()
        label.textAlignment = index == 0 ? .left : index == 3 ? .right : .center
        return label
    }

    private static func makeTimeAxisLabel() -> UILabel {
        let label = UILabel()
        label.applyTextStyle(.footnote, content: .technical)
        label.textColor = .air.secondaryLabel
        return label
    }

    /// How far past the axis the flying dates stay visible, fading out toward the card's edge
    private static let timeAxisFlightMargin: CGFloat = 16

    private lazy var timeAxisFlightView: UIView = {
        let view = UIView()
        view.isUserInteractionEnabled = false
        let mask = CAGradientLayer()
        mask.startPoint = CGPoint(x: 0, y: 0.5)
        mask.endPoint = CGPoint(x: 1, y: 0.5)
        mask.colors = [UIColor.clear, .black, .black, .clear].map(\.cgColor)
        view.layer.mask = mask
        return view
    }()

    private lazy var timeAxisView: UIStackView = {
        let view = UIStackView(arrangedSubviews: timeAxisLabels)
        view.translatesAutoresizingMaskIntoConstraints = false
        view.distribution = .equalSpacing
        view.alpha = 0
        return view
    }()

    private let timePeriods: [ApiPriceHistoryPeriod] = ApiPriceHistoryPeriod.allCases.reversed()

    private lazy var timeFrameSwitcherView = {
        let switcherView = WChartSegmentedControl(items: timePeriods.map { $0.localized })
        switcherView.translatesAutoresizingMaskIntoConstraints = false
        switcherView.alpha = 0
        return switcherView
    }()

    private lazy var analyzeButton: AgentSuggestionButton = {
        let button = AgentSuggestionButton()
        button.translatesAutoresizingMaskIntoConstraints = false
        button.alpha = 0
        button.isUserInteractionEnabled = false
        button.accessibilityIdentifier = "Token.Analyze"
        button.addAction(UIAction { [weak self] _ in
            self?.onAnalyze?()
        }, for: .touchUpInside)
        return button
    }()

    private lazy var topBarView = {
        let v = UIView()
        v.translatesAutoresizingMaskIntoConstraints = false
        v.backgroundColor = .clear
        return v
    }()

    private let priceContainer = UIView()
    private lazy var priceShine = makeShine(content: priceContainer, identifier: "Token.Chart.QuoteShine")
    private lazy var collapsedChartShine = makeShine(content: collapsedChart, identifier: "Token.Chart.PreviewShine")
    private lazy var expandedChartShine = makeShine(content: expandedChart, identifier: "Token.Chart.PlotShine")
    /// Shows only while the chart toggles. It hides rather than fading out, since its shine sets its content's alpha.
    private lazy var chartAnimationShine = {
        let shine = makeShine(content: lineChartAnimationView, identifier: "Token.Chart.AnimationShine")
        shine.isHidden = true
        return shine
    }()

    private func makeShine(content: UIView, identifier: String) -> TradeShineView {
        let shine = TradeShineView(content: content, usesAutoLayout: true)
        shine.translatesAutoresizingMaskIntoConstraints = false
        shine.isUserInteractionEnabled = content.isUserInteractionEnabled
        shine.accessibilityIdentifier = identifier
        return shine
    }

    private func setupViews() {
        translatesAutoresizingMaskIntoConstraints = false
        layer.cornerRadius = S.homeInsetSectionCornerRadius
        layer.masksToBounds = true
        addSubview(collapsedChartShine)
        addSubview(expandedChartShine)
        addSubview(rangeChart)
        rangeChart.isHidden = true
        rangeChart.isUserInteractionEnabled = false
        rangeChart.horizontalInteractionBlockingGestureRecognizer.isEnabled = false
        addSubview(timeAxisView)
        timeAxisView.addSubview(timeAxisFlightView)
        addSubview(chartAnimationShine)
        addSubview(arrowImageView)
        addSubview(timeFrameSwitcherView)
        addSubview(analyzeButton)
        addSubview(topBarView)
        addSubview(loadingIndicator)
        addSubview(noPriceDataLabel)
        addSubview(retryButton)
        timeFrameSwitcherView.addTarget(self, action: #selector(handlePeriodChange), for: .valueChanged)
        timeFrameSwitcherView.selectedSegmentIndex = timePeriods.firstIndex(where: { it in
            it.rawValue == AppStorageHelper.selectedCurrentTokenPeriod()
        }) ?? 0
        heightConstraint = heightAnchor.constraint(equalToConstant: AppStorageHelper.isTokenChartExpanded ? expandedHeight : Self.collapsedHeight)
        timeFrameBottomConstraint = timeFrameSwitcherView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16 - analyzeButtonInset)
        arrowTrailingConstraint = arrowImageView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18)
        chartAnimationViewTrailingAnchor = chartAnimationShine.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -33)
        chartAnimationViewTopAnchor = chartAnimationShine.topAnchor.constraint(equalTo: topAnchor, constant: 11.33)
        chartAnimationViewWidthAnchor = chartAnimationShine.widthAnchor.constraint(equalToConstant: 82)
        chartAnimationViewHeightAnchor = chartAnimationShine.heightAnchor.constraint(equalToConstant: 40)
        loadingIndicatorCenterYConstraint = loadingIndicator.centerYAnchor.constraint(equalTo: centerYAnchor)

        let loadingIndicatorXConstraint = loadingIndicator.centerXAnchor.constraint(equalTo: lineChartAnimationView.centerXAnchor)
        loadingIndicatorXConstraint.priority = .init(999)

        let noPriceDataLabelXConstraint = noPriceDataLabel.centerXAnchor.constraint(equalTo: loadingIndicator.centerXAnchor)
        noPriceDataLabelXConstraint.priority = .defaultHigh

        graph.rangeDidChange = { [weak self] range in
            self?.rangeChanged(range)
        }
        graph.selectionDidChange = { [weak self] selection in
            guard let self else { return }
            lastSelection = selection
            // Releasing the chart rolls the quote back to the latest price
            fillLabels(animated: selection == nil)
            if selection == nil, isHistoryDeferred {
                let hasHistory = historyData?.isEmpty == false || backfill?.points.isEmpty == false
                drawChart(period: nil, historyData: historyData, range: selectedRange,
                          animated: hasHistory && !UIAccessibility.isReduceMotionEnabled)
            }
        }
        graph.markerSelectionDidChange = { [weak self] selection in
            self?.updateMarkPopup(selection)
        }
        graph.morphDidUpdate = { [weak self] window, progress in
            guard let self else { return }
            morphWindow = window
            if progress >= 1 {
                endTimeAxisFlight()
            } else {
                layoutTimeAxisFlight()
            }
        }
        
        do {
            priceContainer.addSubview(priceTitleLabel)
            priceContainer.addSubview(quoteView)
            priceContainer.addLayoutGuide(quoteTextGuide)
            priceContainer.addSubview(tokenIconView)
            tokenIconView.translatesAutoresizingMaskIntoConstraints = false
            tokenIconView.alpha = 0

            let longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress))
            priceContainer.addGestureRecognizer(longPress)

            let priceTap = UITapGestureRecognizer(target: self, action: #selector(handleToggleTap))
            priceContainer.addGestureRecognizer(priceTap)
            priceTap.require(toFail: longPress)
        }
        
        addSubview(priceShine)
        // Over the whole card, as the popup is taller than the chart
        addSubview(markPopup)
        priceLeadingConstraint = priceTitleLabel.leadingAnchor.constraint(equalTo: priceContainer.leadingAnchor, constant: 16)

        NSLayoutConstraint.activate([
            topBarView.leadingAnchor.constraint(equalTo: leadingAnchor),
            topBarView.trailingAnchor.constraint(equalTo: trailingAnchor),
            topBarView.topAnchor.constraint(equalTo: topAnchor),
            topBarView.heightAnchor.constraint(equalToConstant: Self.collapsedHeight),
            
            priceShine.leadingAnchor.constraint(equalTo: leadingAnchor),
            priceShine.centerYAnchor.constraint(equalTo: topBarView.centerYAnchor),

            tokenIconView.leadingAnchor.constraint(equalTo: priceContainer.leadingAnchor, constant: 16),
            tokenIconView.centerYAnchor.constraint(equalTo: priceContainer.centerYAnchor),
            tokenIconView.widthAnchor.constraint(equalToConstant: 40),
            tokenIconView.heightAnchor.constraint(equalToConstant: 40),
            priceLeadingConstraint,
            priceTitleLabel.topAnchor.constraint(equalTo: priceContainer.topAnchor, constant: 10),

            quoteView.leadingAnchor.constraint(equalTo: priceTitleLabel.leadingAnchor),
            quoteView.topAnchor.constraint(equalTo: priceTitleLabel.bottomAnchor, constant: 1),
            quoteView.bottomAnchor.constraint(equalTo: priceContainer.bottomAnchor, constant: -10),
            quoteView.heightAnchor.constraint(equalToConstant: ceil(TokenQuoteView.priceFont.lineHeight)),
            quoteView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            quoteTextGuide.leadingAnchor.constraint(equalTo: quoteView.leadingAnchor),
            quoteWidthConstraint,

            priceContainer.trailingAnchor.constraint(greaterThanOrEqualTo: priceTitleLabel.trailingAnchor, constant: 16),
            priceContainer.trailingAnchor.constraint(greaterThanOrEqualTo: quoteTextGuide.trailingAnchor, constant: 16),
            priceContainer.trailingAnchor.constraint(equalTo: priceTitleLabel.trailingAnchor, constant: 16).withPriority(.defaultHigh),
            priceContainer.trailingAnchor.constraint(equalTo: quoteTextGuide.trailingAnchor, constant: 16).withPriority(.defaultHigh),

            collapsedChartShine.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -33),
            collapsedChartShine.topAnchor.constraint(equalTo: topAnchor, constant: 11.33),
            collapsedChartShine.widthAnchor.constraint(equalToConstant: 82),
            collapsedChartShine.heightAnchor.constraint(equalToConstant: 40),

            expandedChartShine.leadingAnchor.constraint(equalTo: leadingAnchor),
            expandedChartShine.trailingAnchor.constraint(equalTo: trailingAnchor, constant: Self.expandedChartTrailingOffset),
            expandedChartShine.topAnchor.constraint(equalTo: topAnchor, constant: 60),
            expandedChartHeightConstraint,

            timeAxisView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            timeAxisView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            timeAxisView.bottomAnchor.constraint(equalTo: timeFrameSwitcherView.topAnchor, constant: -6),
            timeAxisView.heightAnchor.constraint(equalToConstant: 18),

            loadingIndicatorXConstraint,
            loadingIndicatorCenterYConstraint,

            noPriceDataLabelXConstraint,
            noPriceDataLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -46),
            noPriceDataLabel.centerYAnchor.constraint(equalTo: loadingIndicator.centerYAnchor),

            retryButton.centerXAnchor.constraint(equalTo: noPriceDataLabel.centerXAnchor),
            retryButton.centerYAnchor.constraint(equalTo: loadingIndicator.centerYAnchor),
            retryButton.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -46),
            retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),

            chartAnimationViewTrailingAnchor,
            chartAnimationViewTopAnchor,
            chartAnimationViewWidthAnchor,
            chartAnimationViewHeightAnchor,

            arrowTrailingConstraint,
            arrowImageView.topAnchor.constraint(equalTo: topAnchor, constant: 25),

            rangeChart.leadingAnchor.constraint(equalTo: leadingAnchor),
            rangeChart.trailingAnchor.constraint(equalTo: trailingAnchor),
            rangeChart.bottomAnchor.constraint(equalTo: timeFrameSwitcherView.topAnchor, constant: -12),
            rangeChart.heightAnchor.constraint(equalToConstant: 30),

            timeFrameBottomConstraint,
            timeFrameSwitcherView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            timeFrameSwitcherView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            timeFrameSwitcherView.heightAnchor.constraint(equalToConstant: 36),

            analyzeButton.centerXAnchor.constraint(equalTo: centerXAnchor),
            analyzeButton.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -32),
            analyzeButton.heightAnchor.constraint(equalToConstant: AgentSuggestionButton.height),
            analyzeButton.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16),

            heightConstraint
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(handleToggleTap))
        toggleChartRecognizer = tap
        topBarView.addGestureRecognizer(tap)
        
        updateTheme()

        loadingIndicator.startAnimating(animated: false)

        if AppStorageHelper.isTokenChartExpanded {
            DispatchQueue.main.async {
                if !self.isExpanded && !self.isTogglingChart {
                    self.toggleChart(instant: true)
                }
            }
        }
    }
    
    private func updateTheme() {
        backgroundColor = UIColor.air.groupedItem
        priceTitleLabel.textColor = UIColor.air.secondaryLabel
        loadingIndicator.tintColor = .tintColor
        refreshChartTint()
    }

    private func refreshChartTint() {
        graph.apply(style: CompactLineChartStyle(
            lineColor: tintColor,
            backgroundColor: UIColor.air.groupedItem,
            rangeTintColor: rangeViewTintColor,
            rangeCropImage: .airBundle("ChartRangeSelectionFrame"),
            fillOpacity: 0.33
        ))
    }

    // MARK: - Data mehods

    /// `animated` rolls the digits that change; the scrubbed point and the dragged range follow the finger without it
    private func fillLabels(animated: Bool = false) {
        let title = priceTitle ?? lang("Price")
        priceTitleLabel.text = title
        guard let tokenPrice = price else {
            // TODO: No price available message
            showQuote(price: "", priceValue: 0, change: nil, animated: false)
            return
        }
        if let lastSelection, !isHistoryRestored {
            let priceAmount = BaseCurrencyAmount.fromDouble(lastSelection.point.value, baseCurrency)
            let priceString = priceAmount.formatted(.baseCurrencyHighPrecision, roundHalfUp: true)
            if let backfill, lastSelection.point.timestamp < launchTimestamp(historyData: historyData) {
                priceTitleLabel.text = title + " · " + L10n.underlyingStock(symbol: backfill.symbol)
            }
            let selectionDate = chartAxisDateFormatter.string(from: Date(timeIntervalSince1970: lastSelection.point.timestamp))
            // The scrubbed point follows the finger at once, also when a history refresh lands mid-scrub
            showQuote(
                price: priceString,
                priceValue: lastSelection.point.value,
                change: (text: selectionDate, color: .air.secondaryLabel, value: nil),
                animated: false
            )
        } else {
            guard !isQuotePending else { return }
            let lastPrice = latestTokenChartPrice(
                historyData: isHistoryRestored ? nil : historyData,
                range: selectedRange,
                fallbackPrice: tokenPrice
            )
            let percentChange = tokenChartPercentChange(
                historyData: isHistoryRestored ? nil : historyData,
                range: selectedRange,
                tokenPercentChange24h: percentChange24h,
                shouldUseTokenPercentChange: timePeriods[timeFrameSwitcherView.selectedSegmentIndex] == .day,
                fallbackPrice: tokenPrice
            )
            let baseCurrencyAmount = BaseCurrencyAmount.fromDouble(lastPrice, baseCurrency)
            let priceString = baseCurrencyAmount.formatted(.baseCurrencyEquivalent, roundHalfUp: true)
            let change = percentChange.map { percentChange in
                let color: UIColor = percentChange > 0 ? .air.positiveAmount : (percentChange == 0 ? .air.secondaryLabel : .air.negativeAmount)
                return (text: formatPercent(percentChange), color: color, value: Optional(percentChange))
            }
            showQuote(price: priceString, priceValue: lastPrice, change: change, animated: animated)
        }
    }

    /// While a period's history loads (or is only restored from cache), a shown quote keeps its values
    /// and rolls to the new ones once the fresh history arrives
    private var isQuotePending: Bool {
        let hasHistory = historyData?.isEmpty == false || backfill?.points.isEmpty == false
        return !quoteModel.price.isEmpty && historyLoadingState == .loading && (isHistoryRestored || !hasHistory)
    }

    private func showQuote(price: String, priceValue: Double, change: (text: String, color: UIColor, value: Double?)?,
                           animated: Bool) {
        quoteWidthConstraint.constant = TokenQuoteView.width(price: price, change: change?.text)
        quoteModel.animates = animated && AppStorageHelper.animations && !UIAccessibility.isReduceMotionEnabled
        quoteModel.price = price
        quoteModel.priceValue = priceValue
        quoteModel.change = change.map { TokenQuoteChange(text: $0.text, color: $0.color, value: $0.value) }
        quoteModel.revision += 1
    }

    private func drawChart(period: ApiPriceHistoryPeriod?,
                           historyData data: [[Double]]?,
                           range: ClosedRange<CGFloat>,
                           animated: Bool = false,
                           completion: (@MainActor () -> Void)? = nil) {
        isHistoryDeferred = false
        let dimmedBefore = backfill == nil ? nil : launchTimestamp(historyData: data)
        let data = data.map { (backfill?.points ?? []) + $0 }
        let historyData = reduceNumberOfPoints(data, to: 200)
        let expandedHistoryData = data

        if let period, period != self.displayedPeriod {
            lastSelection = nil
            self.displayedPeriod = period
        }

        let hasData = data?.isEmpty == false
        let isLoading = historyLoadingState == .loading && !hasData
        noPriceDataLabel.isHidden = hasData || historyLoadingState != .loaded
        retryButton.isHidden = hasData || historyLoadingState != .failed
        if isLoading {
            loadingIndicator.startAnimating(animated: false)
        } else {
            loadingIndicator.stopAnimating(animated: false)
        }
        UIView.animate(withDuration: 0.2) { [self] in
            let chartAlpha: CGFloat = hasData ? (configuration?.isHistoryStale == true ? 0.55 : 1) : 0
            collapsedChart.alpha = chartAlpha
            expandedChart.alpha = chartAlpha
            rangeChart.alpha = isExpanded && hasData ? 1 : 0
        }
        let dateFormat: String
        switch timePeriods[timeFrameSwitcherView.selectedSegmentIndex] {
        case .year, .all:
            dateFormat = "MMM d, yyyy"
            break
        default:
            dateFormat = "MMM d, HH:mm"
            break
        }
        chartAxisDateFormatter.locale = LocalizationSupport.shared.locale
        chartAxisDateFormatter.calendar = LocalizationSupport.shared.calendar
        chartAxisDateFormatter.dateFormat = dateFormat

        graph.setData(
            (expandedHistoryData ?? []).map {
                CompactLineChartPoint(timestamp: $0[0], value: $0[1])
            },
            previewPoints: (historyData ?? []).map {
                CompactLineChartPoint(timestamp: $0[0], value: $0[1])
            },
            dimmedBefore: dimmedBefore,
            morphLevels: animated ? morphLevels() : [],
            animated: animated
        )
        updateTimeAxis(data, alongMorph: animated ? graph.morphTimeRemaining : nil)
        graph.setRange(range, animated: false)
        refreshChartTint()
        if expandedHistoryData?.isEmpty != false {
            lastSelection = nil
        }
        completion?()
    }

    /// The other periods' cached histories, shaped like the chart's own data
    private func morphLevels() -> [[CompactLineChartPoint]] {
        guard let periodHistory else { return [] }
        let period = timePeriods[timeFrameSwitcherView.selectedSegmentIndex]
        return timePeriods.filter { $0 != period }.compactMap { periodHistory($0) }.map { history in
            ((history.backfill?.points ?? []) + history.points).map { CompactLineChartPoint(timestamp: $0[0], value: $0[1]) }
        }
    }

    @objc private func handlePeriodChange() {
        let period = timePeriods[timeFrameSwitcherView.selectedSegmentIndex]
        let keepsLine = isExpanded && (historyData?.isEmpty == false || backfill?.points.isEmpty == false)
        configuration = nil
        historyData = nil
        backfill = nil
        historyLoadingState = .loading
        lastSelection = nil
        selectedRange = 0...1
        if keepsLine {
            displayedPeriod = period
            beginAwaitingPeriodMorph()
        } else {
            endAwaitingPeriodMorph()
            drawChart(period: period, historyData: nil, range: selectedRange)
            fillLabels()
        }
        onPeriodChange?(period)
    }

    private func beginAwaitingPeriodMorph() {
        isAwaitingPeriodMorph = true
        periodLoadingShineWorkItem?.cancel()
        // Cached history arrives on the next run loop; shine only when the network keeps the line waiting
        let workItem = DispatchWorkItem { [weak self] in
            guard let self, isAwaitingPeriodMorph else { return }
            showsPeriodLoadingShine = true
            updateChartShine(animated: true)
        }
        periodLoadingShineWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: workItem)
    }

    private func endAwaitingPeriodMorph() {
        isAwaitingPeriodMorph = false
        periodLoadingShineWorkItem?.cancel()
        periodLoadingShineWorkItem = nil
        if showsPeriodLoadingShine {
            showsPeriodLoadingShine = false
            updateChartShine(animated: true)
        }
    }

    private func updateChartShine(animated: Bool) {
        let isActive = (configuration?.isHistoryStale == true && historyData?.isEmpty == false) || showsPeriodLoadingShine
        [collapsedChartShine, expandedChartShine, chartAnimationShine].forEach {
            $0.setActive(isActive, animated: animated)
        }
    }

    /// A tap toggles with the animation, which also saves the owned token preference. A gesture recognizer's action
    /// receives the recognizer, so it must not target `toggleChart(instant:)` directly.
    @objc private func handleToggleTap() {
        toggleChart(instant: false)
    }

    private func toggleChart(instant: Bool) {
        if isTogglingChart {
            return
        }
        isTogglingChart = true
        isExpanded = !isExpanded
        expandedChart.isUserInteractionEnabled = isExpanded && !isHistoryRestored
        analyzeButton.isUserInteractionEnabled = isExpanded && onAnalyze != nil

        parentProcessorQueue.async {
            self.locker.wait()

            DispatchQueue.main.async {
                self._toggleChartImpl(instant: instant)
            }
        }
    }
    
    @objc private func handleLongPress(_ gr: UILongPressGestureRecognizer) {
        guard gr.state == .began, !quoteModel.price.isEmpty else { return }

        UIPasteboard.general.string = quoteModel.price
        AppActions.showToast(icon: .animatedCopy, message: lang("Price Copied"))
        Haptics.play(.lightTap)
    }

    private func _toggleChartImpl(instant: Bool) {
        let targetHeight = isExpanded ? expandedHeight : Self.collapsedHeight

        let collapsedSnapshotFrame = collapsedChart.snapshotFrame()
        let collapsedGeometry = ChartAnimationGeometry(
            width: max(1, collapsedSnapshotFrame.width),
            height: max(1, collapsedSnapshotFrame.height),
            top: 11.33 + collapsedSnapshotFrame.minY,
            trailing: -33 + collapsedSnapshotFrame.maxX - collapsedChart.bounds.width
        )

        let expandedSnapshotFrame = expandedChart.snapshotFrame(padding: 4)
        let expandedGeometry = ChartAnimationGeometry(
            width: max(1, expandedSnapshotFrame.width),
            height: max(1, expandedSnapshotFrame.height),
            top: 60 + expandedSnapshotFrame.minY,
            trailing: Self.expandedChartTrailingOffset + expandedSnapshotFrame.maxX - expandedChart.bounds.width
        )

        let startGeometry = isExpanded ? collapsedGeometry : expandedGeometry
        let endGeometry = isExpanded ? expandedGeometry : collapsedGeometry

        let updateBlock: (CGFloat, CGFloat) -> () = { [self] progress, value in
            let hasData = historyData != nil && (historyData?.isEmpty == false || backfill?.points.isEmpty == false)
            heightConstraint.constant = value
            chartExpansionProgress = isExpanded ? progress : 1 - progress
            loadingIndicatorCenterYConstraint.constant = expandedLoadingIndicatorOffset * (isExpanded ? progress : 1 - progress)

            // Animate line charts
            let currentWidth = startGeometry.width + (endGeometry.width - startGeometry.width) * CGFloat(progress)
            let currentHeight = startGeometry.height + (endGeometry.height - startGeometry.height) * CGFloat(progress)
            let currentTop = startGeometry.top + (endGeometry.top - startGeometry.top) * CGFloat(progress)
            let currentTrailing = startGeometry.trailing + (endGeometry.trailing - startGeometry.trailing) * CGFloat(progress)

            chartAnimationViewWidthAnchor.constant = max(1, currentWidth)
            chartAnimationViewHeightAnchor.constant = max(1, currentHeight)
            chartAnimationViewTopAnchor.constant = currentTop
            chartAnimationViewTrailingAnchor.constant = currentTrailing

            if isExpanded {
                largeChartImageView.alpha = progress
                smallChartImageView.alpha = 1 - progress
                rangeChart.alpha = hasData ? max(0, 2 * (progress - 0.5)) : 0
                timeFrameSwitcherView.alpha = max(0, 2 * (progress - 0.5))
            } else {
                smallChartImageView.alpha = progress
                largeChartImageView.alpha = 1 - progress
                rangeChart.alpha = hasData ? max(0, 1 - 2 * progress) : 0
                timeFrameSwitcherView.alpha = max(0, 1 - 2 * progress)
            }
            analyzeButton.alpha = timeFrameSwitcherView.alpha
            updateTimeAxisVisibility()

            layoutIfNeeded()
            onHeightChange()
        }

        if instant {
            updateBlock(1, targetHeight)
            arrowImageView.transform = arrowImageView.transform.rotated(by: .pi)
            isTogglingChart = false
            expandedChart.isHidden = isExpanded ? false : true
            collapsedChart.isHidden = isExpanded ? true : false
            loadingIndicator.transform = isExpanded ? .identity.scaledBy(x: 1.2, y: 1.2) : .identity
            locker.signal()
            updateChartHeight()
        } else {
            smallChartImageView.image = collapsedChart.snapshotImage()
            largeChartImageView.image = expandedChart.snapshotImage(padding: 4)
            collapsedChart.isHidden = true
            expandedChart.isHidden = true
            chartAnimationShine.isHidden = false

            UIView.performWithoutAnimation {
                chartAnimationViewWidthAnchor.constant = max(1, startGeometry.width)
                chartAnimationViewHeightAnchor.constant = max(1, startGeometry.height)
                chartAnimationViewTopAnchor.constant = startGeometry.top
                chartAnimationViewTrailingAnchor.constant = startGeometry.trailing
                layoutIfNeeded()
            }

            updateBlock(0, heightConstraint.constant)
            let heightAnimator = ValueAnimator(
                startValue: heightConstraint.constant,
                endValue: targetHeight,
                duration: 0.55,
                dampingRatio: 0.93
            )
            heightAnimator.addUpdateBlock { progress, value in
                updateBlock(progress, value)
            }
            heightAnimator.addCompletionBlock { [weak self] in
                guard let self else { return }
                onHeightChange()
                AppStorageHelper.isTokenChartExpanded = isExpanded
                drawChart(period: displayedPeriod, historyData: historyData, range: selectedRange) { [weak self] in
                    guard let self else { return }
                    expandedChart.isHidden = isExpanded ? false : true
                    collapsedChart.isHidden = isExpanded ? true : false
                    chartAnimationShine.isHidden = true
                    isTogglingChart = false
                    locker.signal()
                    updateChartHeight()
                    notifyPeriodsShownIfNeeded()
                }
            }
            heightAnimator.start()
            UIView.animate(
                withDuration: 0.55,
                delay: 0,
                usingSpringWithDamping: 0.93,
                initialSpringVelocity: 0,
                options: []
            ) { [self] in
                arrowImageView.transform = arrowImageView.transform.rotated(by: .pi)
                loadingIndicator.transform = isExpanded ? .identity.scaledBy(x: 1.2, y: 1.2) : .identity
            }
        }
    }

    /// With a morph running, the dates ride its zoom: each keeps to its time in the line's moving window, so the old ones
    /// close up toward the latest date or spread out of view while the new ones open into place
    private func updateTimeAxis(_ data: [[Double]]?, alongMorph remaining: TimeInterval?) {
        guard let marks = timeAxisMarks(data) else {
            endTimeAxisFlight()
            timeAxisView.alpha = 0
            return
        }
        defer { updateTimeAxisVisibility() }
        // A refresh that keeps the dates leaves a running flight as it is, but a flight whose morph has stopped ends
        if marks.map(\.text) == timeAxisLabels.map({ $0.text ?? "" }) {
            if remaining == nil {
                endTimeAxisFlight()
            }
            if timeAxisFlight == nil {
                timeAxisTimestamps = marks.map(\.timestamp)
            }
            return
        }
        guard let remaining, remaining > 0.1, morphWindow != nil, timeAxisView.bounds.width > 0 else {
            endTimeAxisFlight()
            setTimeAxis(marks)
            return
        }
        startTimeAxisFlight(to: marks, duration: remaining)
    }

    private func setTimeAxis(_ marks: [TimeAxisMark]) {
        for (label, mark) in zip(timeAxisLabels, marks) {
            label.text = mark.text
        }
        timeAxisTimestamps = marks.map(\.timestamp)
    }

    /// The dates on screen, flying or not, leave from where they are; the axis takes the new ones, hidden, so each new
    /// date lands exactly where the axis lays it out
    private func startTimeAxisFlight(to marks: [TimeAxisMark], duration: TimeInterval) {
        let now = CACurrentMediaTime()
        var leaving: [TimeAxisFlight.Mark] = []
        if let flight = timeAxisFlight {
            let progress = flight.progress(at: now)
            let span = morphWindow.map { $0.upperBound - $0.lowerBound } ?? 0
            leaving = flight.leaving.map {
                $0.restarting(at: TimeAxisFlight.alpha(of: $0, isArriving: false, progress: progress, span: span))
            } + flight.arriving.map {
                $0.restarting(at: TimeAxisFlight.alpha(of: $0, isArriving: true, progress: progress, span: span))
            }
            for mark in leaving where mark.startAlpha <= 0.01 {
                mark.label.removeFromSuperview()
            }
            leaving.removeAll { $0.startAlpha <= 0.01 }
        } else {
            timeAxisView.layoutIfNeeded()
            let restSpan = (timeAxisTimestamps.last ?? 0) - (timeAxisTimestamps.first ?? 0)
            leaving = zip(timeAxisLabels, timeAxisTimestamps).enumerated().map { index, pair in
                let label = Self.makeTimeAxisLabel()
                label.text = pair.0.text
                timeAxisFlightView.addSubview(label)
                return TimeAxisFlight.Mark(
                    label: label,
                    timestamp: pair.1,
                    anchor: timeAxisAnchor(of: pair.0, at: index),
                    restSpan: restSpan,
                    startAlpha: 1
                )
            }
        }
        setTimeAxis(marks)
        timeAxisView.layoutIfNeeded()
        let restSpan = (marks.last?.timestamp ?? 0) - (marks.first?.timestamp ?? 0)
        let arriving = zip(timeAxisLabels, marks).enumerated().map { index, pair in
            let label = Self.makeTimeAxisLabel()
            label.text = pair.1.text
            timeAxisFlightView.addSubview(label)
            return TimeAxisFlight.Mark(
                label: label,
                timestamp: pair.1.timestamp,
                anchor: timeAxisAnchor(of: pair.0, at: index),
                restSpan: restSpan,
                startAlpha: 0
            )
        }
        for label in timeAxisLabels {
            label.alpha = 0
        }
        timeAxisFlight = TimeAxisFlight(leaving: leaving, arriving: arriving, start: now, duration: duration)
        layoutTimeAxisFlight()
    }

    /// The point of an axis label that sits on its date, from 0 at its leading edge to 1 at its trailing one
    private func timeAxisAnchor(of label: UILabel, at index: Int) -> CGFloat {
        let width = timeAxisView.bounds.width
        let fraction = CGFloat(index) / CGFloat(timeAxisLabels.count - 1)
        let leading = timeAxisView.effectiveUserInterfaceLayoutDirection == .rightToLeft
            ? width - label.frame.maxX
            : label.frame.minX
        return label.frame.width > 0 ? (fraction * width - leading) / label.frame.width : fraction
    }

    private func layoutTimeAxisFlight() {
        guard let flight = timeAxisFlight, let window = morphWindow else { return }
        let bounds = timeAxisView.bounds
        let margin = Self.timeAxisFlightMargin
        let progress = flight.progress(at: CACurrentMediaTime())
        let span = max(window.upperBound - window.lowerBound, .ulpOfOne)
        let isRightToLeft = timeAxisView.effectiveUserInterfaceLayoutDirection == .rightToLeft
        UIView.performWithoutAnimation {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            timeAxisFlightView.frame = bounds.insetBy(dx: -margin, dy: 0)
            if let mask = timeAxisFlightView.layer.mask as? CAGradientLayer {
                let total = bounds.width + 2 * margin
                mask.frame = timeAxisFlightView.bounds
                mask.locations = [0, margin / total, (margin + bounds.width) / total, 1].map { NSNumber(value: Double($0)) }
            }
            let marks = flight.leaving.map { ($0, false) } + flight.arriving.map { ($0, true) }
            for (mark, isArriving) in marks {
                let width = mark.label.intrinsicContentSize.width
                let fraction = (CGFloat(mark.timestamp) - window.lowerBound) / span
                var x = fraction * bounds.width - mark.anchor * width
                if isRightToLeft {
                    x = bounds.width - x - width
                }
                mark.label.frame = CGRect(x: margin + x, y: 0, width: width, height: bounds.height)
                mark.label.alpha = TimeAxisFlight.alpha(of: mark, isArriving: isArriving, progress: progress, span: span)
            }
            CATransaction.commit()
        }
    }

    private func endTimeAxisFlight() {
        guard let flight = timeAxisFlight else { return }
        timeAxisFlight = nil
        for mark in flight.leaving + flight.arriving {
            mark.label.removeFromSuperview()
        }
        for label in timeAxisLabels {
            label.alpha = 1
        }
    }

    private func timeAxisMarks(_ data: [[Double]]?) -> [TimeAxisMark]? {
        let timestamps = data?.compactMap { $0.first }.filter(\.isFinite) ?? []
        guard let first = timestamps.min(), let last = timestamps.max() else { return nil }
        let formatter = DateFormatter()
        formatter.locale = LocalizationSupport.shared.locale
        let period = timePeriods[timeFrameSwitcherView.selectedSegmentIndex]
        formatter.setLocalizedDateFormatFromTemplate(period == .day ? "jmm" : period == .all ? "MMMyyyy" : "MMMd")
        return timeAxisLabels.indices.map { index in
            let timestamp = first + (last - first) * Double(index) / Double(timeAxisLabels.count - 1)
            return TimeAxisMark(timestamp: timestamp, text: formatter.string(from: Date(timeIntervalSince1970: timestamp)))
        }
    }

    private func updateTimeAxisVisibility() {
        let alpha = min(1, max(0, (chartExpansionProgress - 0.85) / 0.15))
        let hasData = historyData?.isEmpty == false || (historyData != nil && backfill?.points.isEmpty == false)
        timeAxisView.alpha = hasData ? alpha : 0
    }

    /// The first token price; the backfill covers everything earlier, or the whole series when the token has no history
    private func launchTimestamp(historyData: [[Double]]?) -> TimeInterval {
        historyData?.first?.first ?? .infinity
    }
}

/// What the quote row shows; each revision applies it with the numeric text transition or without it
@Perceptible @MainActor
private final class TokenQuoteModel {
    var price = ""
    var priceValue: Double = 0
    var change: TokenQuoteChange?
    var animates = false
    var revision = 0
}

private struct TokenQuoteChange: Equatable {
    var text: String
    var color: UIColor
    /// The percent; nil for the date of the scrubbed point
    var value: Double?
}

/// The price and its change, or the date of the scrubbed point. Changed characters roll and blur with the system
/// numeric text transition, as in the Token hero: up when the value rises and down when it falls.
private struct TokenQuoteView: View {
    static let priceFont = monospacedDigits(WTypography.uiFont(.calloutEmphasized, content: .technical))
    static let changeFont = monospacedDigits(WTypography.uiFont(.supporting, content: .technical))
    private static let spacing: CGFloat = 6

    let model: TokenQuoteModel

    var body: some View {
        WithPerceptionTracking {
            HStack(alignment: .firstTextBaseline, spacing: Self.spacing) {
                TokenQuoteNumber(text: model.price, value: model.priceValue, font: Self.priceFont)
                    .foregroundStyle(Color(uiColor: .label))
                    .accessibilityIdentifier("token_price_value")
                if let change = model.change {
                    // A change that appears again shows its value at once instead of rolling from a hidden one.
                    // The date and the percent are different kinds of text, so one replaces the other.
                    Group {
                        if let value = change.value {
                            TokenQuoteNumber(text: change.text, value: value, font: Self.changeFont)
                        } else {
                            Text(change.text)
                                .font(Font(Self.changeFont))
                                .contentTransition(.opacity)
                        }
                    }
                    .foregroundStyle(Color(uiColor: change.color))
                    .accessibilityIdentifier("token_price_change")
                    .id(change.value == nil)
                    .transition(Self.replaceTransition)
                }
            }
            .lineLimit(1)
            .fixedSize()
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .animation(model.animates ? .default : nil, value: model.revision)
            // An update without animation stays instant even inside an animation it did not start, such as the chart's
            .transaction { [animates = model.animates] transaction in
                if !animates {
                    transaction.animation = nil
                    transaction.disablesAnimations = true
                }
            }
        }
    }

    /// The system blur replace, which matches the numeric text transition; a crossfade before iOS 17
    private static var replaceTransition: AnyTransition {
        if #available(iOS 17, *) {
            AnyTransition(.blurReplace)
        } else {
            .opacity
        }
    }

    /// Tabular digits keep a number as wide whatever its digits, so a rolling digit never pushes its neighbours
    private static func monospacedDigits(_ font: UIFont) -> UIFont {
        let descriptor = font.fontDescriptor.addingAttributes([.featureSettings: [[
            UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
            UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector,
        ]]])
        return UIFont(descriptor: descriptor, size: font.pointSize)
    }

    /// The width of the row for UIKit layout, which a hosting view does not report
    static func width(price: String, change: String?) -> CGFloat {
        func width(_ text: String, _ font: UIFont) -> CGFloat {
            ceil((text as NSString).size(withAttributes: [.font: font]).width)
        }
        return width(price, priceFont) + (change.map { spacing + width($0, changeFont) } ?? 0)
    }
}

/// A number whose characters change one at a time. A changed digit rolls with the system numeric text transition, in a
/// wave from the first change, as the system rolls a whole text. A character that comes or goes grows or shrinks at its
/// own place while its neighbors move, so no glyph slides over another; in a whole text, the rest of it slides over a
/// leaving digit when the number gets shorter.
private struct TokenQuoteNumber: View {
    private struct Slot {
        /// The place from the decimal separator, so a digit keeps its slot when the number gets longer or shorter
        let id: String
        let character: String
        let x: CGFloat
        let width: CGFloat
    }

    /// The delay between neighbouring characters of the wave, as the system staggers them
    private static let stagger = 0.03

    let text: String
    let value: Double
    let font: UIFont
    /// The text before the latest change, where the wave starts from
    @State private var shownText = ""

    var body: some View {
        let (slots, width) = Self.layout(text, font: font)
        let shown = Dictionary(uniqueKeysWithValues: Self.layout(shownText, font: font).slots.map { ($0.id, $0.character) })
        let firstChange = slots.firstIndex { shown[$0.id] != $0.character } ?? 0
        ZStack(alignment: .leading) {
            ForEach(Array(slots.enumerated()), id: \.element.id) { index, slot in
                Text(slot.character)
                    .contentTransition(Self.numericTransition(value: value))
                    .modifier(RollDelay(delay: Double(max(0, index - firstChange)) * Self.stagger))
                    .offset(x: slot.x)
                    .transition(Self.presenceTransition(of: slot))
            }
        }
        .frame(width: width, alignment: .leading)
        // The offsets come from a left-to-right line, as a number reads in every language
        .environment(\.layoutDirection, .leftToRight)
        .font(Font(font))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
        .onChange(of: text) { text in
            shownText = text
        }
    }

    /// The system rolls digits in the direction the value moves since iOS 17; before it, always up
    private static func numericTransition(value: Double) -> ContentTransition {
        if #available(iOS 17, *) {
            .numericText(value: value)
        } else {
            .numericText()
        }
    }

    /// Scales about the character's leading edge: the offset moves only the drawing, so the frame stays at the start
    private static func presenceTransition(of slot: Slot) -> AnyTransition {
        let anchor = UnitPoint(x: slot.x / max(1, slot.width), y: 0.5)
        return .modifier(active: SlotPresence(isPresent: false, anchor: anchor), identity: SlotPresence(isPresent: true, anchor: anchor))
    }

    private static func layout(_ text: String, font: UIFont) -> (slots: [Slot], width: CGFloat) {
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        let characters = Array(text)
        let firstDigit = characters.firstIndex(where: \.isWholeNumber)
        let lastDigit = characters.lastIndex(where: \.isWholeNumber)
        let separator = Character(Locale.forNumberFormatters.decimalSeparator ?? ".")
        let decimal = characters.firstIndex(of: separator)
        var offset = 0
        let slots = characters.enumerated().map { index, character in
            let id = if let firstDigit, let lastDigit, index >= firstDigit && index <= lastDigit {
                if index == decimal {
                    "decimal"
                } else if let decimal, index > decimal {
                    "fraction\(index - decimal)"
                } else {
                    "integer\((decimal ?? lastDigit + 1) - index)"
                }
            } else if let lastDigit, index > lastDigit {
                "suffix\(index - lastDigit)"
            } else {
                "prefix\(index)"
            }
            let string = String(character)
            let x = CTLineGetOffsetForStringIndex(line, offset, nil)
            offset += string.utf16.count
            return Slot(id: id, character: string, x: x, width: CTLineGetOffsetForStringIndex(line, offset, nil) - x)
        }
        return (slots, CTLineGetTypographicBounds(line, nil, nil, nil))
    }
}

/// Delays a character's roll, but not its move. A leaf view animates its own frame with its own transaction, so the
/// geometry group takes the move to the slot, which the delay does not reach. Without it, before iOS 17, all roll at once.
private struct RollDelay: ViewModifier {
    let delay: Double

    func body(content: Content) -> some View {
        if #available(iOS 17, *) {
            content
                .transaction { transaction in
                    transaction.animation = transaction.animation?.delay(delay)
                }
                .geometryGroup()
        } else {
            content
        }
    }
}

/// A character of a number that comes or goes: it grows from its leading edge or shrinks to it, in step with the
/// characters after it, which move by its width
private struct SlotPresence: ViewModifier {
    let isPresent: Bool
    let anchor: UnitPoint

    func body(content: Content) -> some View {
        content
            .scaleEffect(isPresent ? 1 : 0.01, anchor: anchor)
            .opacity(isPresent ? 1 : 0)
            .blur(radius: isPresent ? 0 : 3)
    }
}

private struct TimeAxisMark {
    let timestamp: TimeInterval
    let text: String
}

/// The dates under the chart while the line morphs: the old ones leave and the new ones arrive, each placed by its time
/// in the chart's window of the moment, and they cross-fade over the morph's duration
private struct TimeAxisFlight {
    struct Mark {
        let label: UILabel
        let timestamp: TimeInterval
        /// The point of the label on its time, from 0 at its leading edge to 1 at its trailing one, as the axis lays it
        /// out at rest
        let anchor: CGFloat
        /// The time between the first and the last date of the mark's set, which the axis spans at rest
        let restSpan: TimeInterval
        /// The opacity the mark had when this flight began
        let startAlpha: CGFloat

        func restarting(at alpha: CGFloat) -> Mark {
            Mark(label: label, timestamp: timestamp, anchor: anchor, restSpan: restSpan, startAlpha: alpha)
        }
    }

    let leaving: [Mark]
    let arriving: [Mark]
    let start: CFTimeInterval
    let duration: TimeInterval

    func progress(at time: CFTimeInterval) -> CGFloat {
        CGFloat(min(1, max(0, (time - start) / duration)))
    }

    /// The old dates are gone by mid-morph and the new ones appear over its second half. Either set shows only while
    /// it has room: dates closer than about half their spacing at rest, as when a zoom across years squeezes a day's
    /// dates against the latest one, stay hidden rather than pile up.
    static func alpha(of mark: Mark, isArriving: Bool, progress: CGFloat, span: TimeInterval) -> CGFloat {
        let room = span > 0 ? smoothstep(0.45, 0.85, CGFloat(mark.restSpan / span)) : 1
        if isArriving {
            return (mark.startAlpha + (1 - mark.startAlpha) * smoothstep(0.4, 1, progress)) * room
        }
        return mark.startAlpha * (1 - smoothstep(0, 0.5, progress)) * room
    }

    private static func smoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ value: CGFloat) -> CGFloat {
        let x = max(0, min(1, (value - edge0) / (edge1 - edge0)))
        return x * x * (3 - 2 * x)
    }
}

// MARK: - Helper functions

/// Halves the number of points until it's less than **to**
func reduceNumberOfPoints(_ data: [[Double]]?, to: Int) -> [[Double]]? {
    guard var data else {
        return nil
    }
    while data.count > to {
        var filtered: [[Double]] = []
        for (idx, element) in data.enumerated() {
            if idx % 2 == 0 {
                filtered.append(element)
            }
        }
        data = filtered
    }
    return data
}

/// Removes points outside of **range** segment (0 = start of data, 1 = end)
func scope(data: [[Double]]?, range: ClosedRange<CGFloat>) -> [[Double]]? {
    guard let data else {
        return nil
    }
    let count = data.count
    if count <= 2 || range == 0...1 { return data }
    let segmentsCount: CGFloat = CGFloat(count - 1)
    let lo = floor(range.lowerBound * segmentsCount)
    let hi = ceil(range.upperBound * segmentsCount)
    let scoped = Array(data[Int(lo)...Int(hi)])
    return reduceNumberOfPoints(scoped, to: 1000)
}

func latestTokenChartPrice(
    historyData data: [[Double]]?,
    range: ClosedRange<CGFloat>,
    fallbackPrice: Double
) -> Double {
    let chartData = range == 0...1 ? data : scope(data: data, range: range)
    return chartData?.last(where: { $0[1] != 0 })?[1] ?? fallbackPrice
}

func tokenChartPercentChange(
    historyData data: [[Double]]?,
    range: ClosedRange<CGFloat>,
    tokenPercentChange24h: Double?,
    shouldUseTokenPercentChange: Bool,
    fallbackPrice: Double
) -> Double? {
    if shouldUseTokenPercentChange, range == 0...1, let tokenPercentChange24h {
        return tokenPercentChange24h / 100
    }

    let chartData = range == 0...1 ? data : scope(data: data, range: range)
    guard let firstPrice = chartData?.first(where: { $0[1] != 0 })?[1] else {
        return nil
    }

    let lastPrice = chartData?.last(where: { $0[1] != 0 })?[1] ?? fallbackPrice
    return (lastPrice - firstPrice) / firstPrice
}
