import LinkPresentation
import UIComponents
import UIKit
import WalletContext

private let CARD_RATIO: CGFloat = 9 / 16
private let CARD_CORNER_RADIUS: CGFloat = 24
private let CARD_COLOR = UIColor(hex: "#2647D6")
private let CARD_GAP: CGFloat = 14
/// How much of the neighbours shows at each side of the chosen picture, and how much smaller they are
private let NEIGHBOUR_WIDTH: CGFloat = 28
private let NEIGHBOUR_SCALE: CGFloat = 0.92
private let INSET: CGFloat = 16
private let BUTTON_GAP: CGFloat = 10
/// How long the button says that the pictures are saved
private let SAVED_DURATION: Duration = .seconds(2)

/// The pages of the recap as pictures: one to choose and share, or all of them to save
final class YearRecapShareVC: WViewController {
    private let shareTitle: String
    private let pictures: [YearRecapPicture]
    private let renderer: GlassRenderer
    private var images: [Int: UIImage] = [:]

    private lazy var collectionView = UICollectionView(frame: .zero, collectionViewLayout: makeLayout())
    private lazy var dataSource = makeDataSource()
    private let pageControl = UIPageControl()
    private let saveButton = WButton(style: .primary)
    private let shareButton = WButton(style: .primary)
    /// The room the pictures were last put in the middle of
    private var pictureRoom = CGSize.zero
    /// While the list is put on its picture, which is not the one nearest to the middle yet
    private var isCentering = false

    /// `shareTitle` names a shared picture in the share sheet
    init(pictures: [YearRecapPicture], shareTitle: String, renderer: GlassRenderer) {
        self.pictures = pictures
        self.shareTitle = shareTitle
        self.renderer = renderer
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("$year_recap_choose_picture")
        addCloseNavigationItemIfNeeded()
        configureSheetWithOpaqueBackground(color: .air.sheetBackground)

        collectionView.backgroundColor = .clear
        collectionView.alwaysBounceVertical = false
        collectionView.isScrollEnabled = false
        collectionView.delegate = self
        pageControl.numberOfPages = pictures.count
        pageControl.currentPageIndicatorTintColor = .label
        pageControl.pageIndicatorTintColor = .label.withAlphaComponent(0.2)
        pageControl.addAction(UIAction { [weak self] _ in self.map { $0.scroll(to: $0.pageControl.currentPage) } }, for: .valueChanged)

        saveButton.isNeutral = true
        saveButton.setTitle(lang("$year_recap_save_all"), for: .normal)
        saveButton.addAction(UIAction { [weak self] _ in self?.saveAll() }, for: .touchUpInside)
        shareButton.setTitle(lang("$year_recap_share_picture"), for: .normal)
        shareButton.addAction(UIAction { [weak self] _ in self?.share() }, for: .touchUpInside)
        let buttons = UIStackView(arrangedSubviews: [shareButton, saveButton])
        buttons.axis = .vertical
        buttons.spacing = BUTTON_GAP

        for child in [collectionView, pageControl, buttons] {
            child.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(child)
        }
        let safeArea = view.safeAreaLayoutGuide
        // Without a safe area at the bottom, as in an iPad's sheet, the gap there is as wide as at the sides
        let bottom = buttons.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        bottom.priority = .defaultHigh
        NSLayoutConstraint.activate([
            collectionView.topAnchor.constraint(equalTo: safeArea.topAnchor, constant: 4),
            collectionView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            collectionView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),
            pageControl.topAnchor.constraint(equalTo: collectionView.bottomAnchor, constant: 8),
            pageControl.centerXAnchor.constraint(equalTo: safeArea.centerXAnchor),
            buttons.topAnchor.constraint(equalTo: pageControl.bottomAnchor, constant: 8),
            buttons.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor, constant: INSET),
            buttons.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor, constant: -INSET),
            buttons.bottomAnchor.constraint(lessThanOrEqualTo: safeArea.bottomAnchor, constant: -8),
            buttons.bottomAnchor.constraint(lessThanOrEqualTo: view.bottomAnchor, constant: -INSET),
            bottom,
        ])

        var snapshot = NSDiffableDataSourceSnapshot<Int, Int>()
        snapshot.appendSections([0])
        snapshot.appendItems(Array(pictures.indices))
        dataSource.apply(snapshot, animatingDifferences: false)
        Task { [weak self] in _ = await self?.image(at: 0) }
        // An app in the background draws nothing
        NotificationCenter.default.addObserver(self, selector: #selector(drawPictures), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    /// The list starts with its first picture at the edge and settles on the one nearest to its middle. Where a picture is narrower than
    /// half of the list, as in an iPad's sheet, that is the second one. So the list is put on its picture once its room is known, and
    /// again when the room changes, as the pictures change their size with it.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard collectionView.bounds.size != pictureRoom else { return }
        pictureRoom = collectionView.bounds.size
        let index = pageControl.currentPage
        isCentering = true
        collectionView.layoutIfNeeded()
        collectionView.scrollToItem(at: IndexPath(item: index, section: 0), at: .centeredHorizontally, animated: false)
        isCentering = false
    }

    /// The other pictures take a while, so they are drawn once the sheet has come up
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        drawPictures()
    }

    @objc private func drawPictures() {
        Task { [weak self, count = pictures.count] in
            for index in 0..<count {
                _ = await self?.image(at: index)
                await Task.yield()
            }
        }
    }

    private func image(at index: Int) async -> UIImage? {
        if let image = images[index] { return image }
        guard let image = await pictures[index].render(with: renderer) else { return nil }
        images[index] = image
        (collectionView.cellForItem(at: IndexPath(item: index, section: 0)) as? YearRecapPictureCell)?.show(image)
        return image
    }

    // MARK: - Actions

    private func share() {
        shareButton.showLoading = true
        shareButton.isUserInteractionEnabled = false
        Task {
            let image = await image(at: pageControl.currentPage)
            shareButton.showLoading = false
            shareButton.isUserInteractionEnabled = true
            guard let image, presentedViewController == nil else { return }
            let sheet = UIActivityViewController(activityItems: [YearRecapSharedPicture(image, title: shareTitle)], applicationActivities: nil)
            presentActivityViewController(sheet, sourceView: shareButton)
        }
    }

    private func saveAll() {
        saveButton.showLoading = true
        saveButton.isUserInteractionEnabled = false
        Task {
            let isSaved = await saveToPhotos(deniedText: lang("$year_recap_photos_denied")) {
                var images: [UIImage] = []
                for index in pictures.indices { try await images.append(image(at: index).orThrow()) }
                return images
            }
            saveButton.showLoading = false
            if isSaved {
                Haptics.play(.success)
                saveButton.setTitle(lang("$year_recap_saved"), for: .normal)
                try? await Task.sleep(for: SAVED_DURATION)
                saveButton.setTitle(lang("$year_recap_save_all"), for: .normal)
            }
            saveButton.isUserInteractionEnabled = true
        }
    }

    // MARK: - Pictures

    private func scroll(to index: Int) {
        collectionView.scrollToItem(at: IndexPath(item: index, section: 0), at: .centeredHorizontally, animated: true)
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Int, Int> {
        let registration = UICollectionView.CellRegistration<YearRecapPictureCell, Int> { [weak self] cell, _, index in
            cell.accessibilityLabel = self?.pictures[index].name
            cell.show(self?.images[index])
        }
        return UICollectionViewDiffableDataSource(collectionView: collectionView) { view, indexPath, index in
            view.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: index)
        }
    }

    /// One picture in the middle, as large as its room, and the edges of its neighbours
    private func makeLayout() -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { [weak self] _, environment in
            let room = environment.container.contentSize
            let width = max(1, min(room.width - 2 * (NEIGHBOUR_WIDTH + CARD_GAP), room.height * CARD_RATIO)), height = width / CARD_RATIO
            let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .fractionalHeight(1)))
            let group = NSCollectionLayoutGroup.horizontal(layoutSize: .init(widthDimension: .absolute(width), heightDimension: .absolute(height)),
                                                           subitems: [item])
            let section = NSCollectionLayoutSection(group: group)
            section.orthogonalScrollingBehavior = .groupPagingCentered
            section.interGroupSpacing = CARD_GAP
            section.contentInsets.top = max(0, (room.height - height) / 2)
            section.visibleItemsInvalidationHandler = { items, offset, environment in
                let middle = offset.x + environment.container.contentSize.width / 2
                for item in items {
                    let distance = min(1, abs(item.center.x - middle) / (width + CARD_GAP)), scale = 1 - (1 - NEIGHBOUR_SCALE) * distance
                    item.transform = CGAffineTransform(scaleX: scale, y: scale)
                }
                let nearest = items.min { abs($0.center.x - middle) < abs($1.center.x - middle) }
                guard let self, !self.isCentering, let nearest else { return }
                if self.pageControl.currentPage != nearest.indexPath.item { self.pageControl.currentPage = nearest.indexPath.item }
            }
            return section
        }
    }
}

extension YearRecapShareVC: UICollectionViewDelegate {
    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) { scroll(to: indexPath.item) }
}

private final class YearRecapPictureCell: UICollectionViewCell {
    private let imageView = UIImageView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = true
        accessibilityTraits = .image
        imageView.backgroundColor = CARD_COLOR
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.layer.cornerRadius = CARD_CORNER_RADIUS
        imageView.layer.cornerCurve = .continuous
        imageView.frame = contentView.bounds
        imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        contentView.addSubview(imageView)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func show(_ image: UIImage?) { imageView.image = image }
}

/// A picture the share sheet previews in its header, which stays empty for a picture alone
private final class YearRecapSharedPicture: NSObject, UIActivityItemSource {
    private let picture: UIImage
    private let title: String

    init(_ picture: UIImage, title: String) {
        self.picture = picture
        self.title = title
    }

    func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { picture }

    func activityViewController(_ controller: UIActivityViewController, itemForActivityType type: UIActivity.ActivityType?) -> Any? { picture }

    func activityViewControllerLinkMetadata(_ controller: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.title = title
        metadata.iconProvider = NSItemProvider(object: picture)
        return metadata
    }
}
