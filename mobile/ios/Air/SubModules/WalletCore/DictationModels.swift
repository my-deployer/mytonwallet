@preconcurrency import BackgroundTasks
import Combine
import CryptoKit
import Foundation
import NativeDictation
import WalletContext
import WReachability

public enum DictationError: Error {
    case downloading, offline, interrupted
}

@MainActor
public enum DictationModels {
    private struct Catalog: Decodable, Sendable {
        let baseUrl: URL
        let languages: [String: String]
        let sha256: [String: String]
        let byteLengths: [String: Int]
        let vad: String
    }

    private nonisolated static let catalog = try? JSONDecoder().decode(
        Catalog.self, from: Data(String(cString: dictation_catalog()).utf8)
    )
    public struct DownloadProgress: Sendable {
        public let received: Int
        public let total: Int
        public let isWaiting: Bool
        public var percent: Int { min(99, received * 100 / total) }
    }

    private static let progress = CurrentValueSubject<DownloadProgress?, Never>(nil)
    public static var downloadProgress: DownloadProgress? { progress.value }
    public static var progressUpdates: AnyPublisher<DownloadProgress?, Never> { progress.eraseToAnyPublisher() }

    private static let transfers = DictationDownloads()
    private static let selectedPackKey = "TinyASR.selectedPack"
    private static let reachability: Reachability = {
        let monitor = Reachability()
        monitor.whenReachable = { _ in updateWaiting(false) }
        monitor.whenUnreachable = { _ in updateWaiting(true) }
        return monitor
    }()

    private static func updateWaiting(_ waiting: Bool) {
        guard let value = progress.value, value.received < value.total, value.isWaiting != waiting else { return }
        progress.send(DownloadProgress(received: value.received, total: value.total, isWaiting: waiting))
    }

    private static var savedPack: String? {
        guard let pack = UserDefaults.standard.string(forKey: selectedPackKey),
              catalog?.languages.values.contains(pack) == true else { return nil }
        return pack
    }

    public static func registerInstallationRetry() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: DictationDownloads.retryIdentifier, using: .main) { task in
            MainActor.assumeIsolated {
                guard let pack = selected ?? savedPack else {
                    task.setTaskCompleted(success: true)
                    return
                }
                select(pack)
                transfers.retryInstallation(task)
            }
        }
    }

    public static func handleBackgroundEvents(identifier: String, completion: @escaping () -> Void) {
        guard identifier == DictationDownloads.identifier else {
            completion()
            return
        }
        backgroundCompletion = completion
        // A background relaunch may have no scene and no SDK to select the language.
        if selected == nil {
            select(savedPack, receivingEvents: true)
        }
    }

    private static var backgroundCompletion: (() -> Void)?

    fileprivate static func finishBackgroundEvents() {
        let completion = backgroundCompletion
        backgroundCompletion = nil
        completion?()
    }

    private static var selected: String?
    private static var selectionID = UUID()
    private static var ready: DictationModel?
    private static var active: (id: String, cancel: () -> Void)?

    public static func register(_ id: String, cancel: @escaping () -> Void) {
        invalidate()
        active = (id, cancel)
    }

    public static func unregister(_ id: String) {
        if active?.id == id { active = nil }
    }

    static func invalidate(_ id: String? = nil) {
        guard let previous = active, id == nil || id == previous.id else { return }
        active = nil
        previous.cancel()
    }

    public static func model(for language: String) throws -> DictationModel {
        guard catalog?.languages[language] != nil else { throw DictationError.interrupted }
        prepare(language)
        guard let ready else {
            throw downloadProgress?.isWaiting == true ? DictationError.offline : DictationError.downloading
        }
        return ready
    }

    static func prepare(_ language: String?) {
        select(language.flatMap { catalog?.languages[$0] })
    }

    private static func select(_ pack: String?, receivingEvents: Bool = false) {
        guard pack == nil || selected != pack else { return }
        UserDefaults.standard.set(pack, forKey: selectedPackKey)
        reachability.stopNotifier()
        progress.send(nil)
        selected = pack
        selectionID = UUID()
        ready = nil
        guard let pack, let catalog,
              let model = file(pack + ".tzf.gz"), let vad = file(catalog.vad) else {
            transfers.select([], receivingEvents: receivingEvents)
            return
        }
        let total = model.size + vad.size
        let id = selectionID
        transfers.select([model, vad], receivingEvents: receivingEvents) { received in
            guard selectionID == id else { return }
            guard let received else {
                reachability.stopNotifier()
                ready = DictationModel(model: model.url, vad: vad.url)
                progress.send(nil)
                return
            }
            if received < total {
                reachability.startNotifier()
            } else {
                reachability.stopNotifier()
            }
            let waiting = received < total && reachability.connection == .unavailable
            progress.send(DownloadProgress(received: received, total: total, isWaiting: waiting))
        }
    }

    fileprivate nonisolated static func file(_ name: String) -> DictationFile? {
        guard let catalog, let hash = catalog.sha256[name], let size = catalog.byteLengths[name] else { return nil }
        return DictationFile(
            url: URL.cachesDirectory.appending(path: "TinyASR").appending(path: name),
            remote: catalog.baseUrl.appendingPathComponent(name),
            hash: hash,
            size: size
        )
    }

    fileprivate static func repair(_ model: DictationModel, language: String) {
        guard ready?.model == model.model else { return }
        selected = nil
        prepare(language)
    }

    fileprivate nonisolated static func valid(_ url: URL) -> Bool {
        guard let file = file(url.lastPathComponent), file.url == url else { return false }
        return file.isValid
    }
}

private struct DictationFile: Sendable {
    let url: URL
    let remote: URL
    let hash: String
    let size: Int

    var isValid: Bool {
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe), data.count == size else { return false }
        return Data(SHA256.hash(data: data)).base64EncodedString() == hash
    }

    var parts: [Part] {
        let step = 8 * 1024 * 1024
        return stride(from: 0, to: size, by: step).map {
            Part(file: self, range: $0..<min(size, $0 + step))
        }
    }

    struct Part: Sendable {
        let file: DictationFile
        let range: Range<Int>
        var id: String { "\(file.url.lastPathComponent).\(range.lowerBound)" }
        var url: URL { file.url.deletingLastPathComponent().appending(path: id + ".part") }
        var bytes: String { "\(range.lowerBound)-\(range.upperBound - 1)" }
        var isComplete: Bool { (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) == range.count }

        func save(_ location: URL, response: URLResponse?) throws {
            // After a reconnect Content-Range describes only the suffix. URLSession
            // delivers the entire range on disk, which we check before assembly.
            guard let http = response as? HTTPURLResponse,
                  http.statusCode == 206,
                  let header = http.value(forHTTPHeaderField: "Content-Range"),
                  let start = Int(header.dropFirst("bytes ".count).prefix { $0 != "-" }),
                  range.contains(start),
                  header == "bytes \(start)-\(range.upperBound - 1)/\(file.size)",
                  try location.resourceValues(forKeys: [.fileSizeKey]).fileSize == range.count,
                  rename(location.path, url.path) == 0 else { throw DictationError.interrupted }
        }
    }

    // Only the serial session delegate touches the parts. Keep them intact across suspension
    // and relaunch, and publish the assembled file only after checking the catalog digest.
    func installIfComplete() throws -> Bool {
        let chunks = parts
        guard chunks.allSatisfy(\.isComplete) else { return false }
        let temp = url.appendingPathExtension("assembling")
        defer { try? FileManager.default.removeItem(at: temp) }
        try Data().write(to: temp)
        let output = try FileHandle(forWritingTo: temp)
        defer { try? output.close() }
        var digest = SHA256()
        for chunk in chunks {
            let data = try Data(contentsOf: chunk.url, options: .mappedIfSafe)
            digest.update(data: data)
            try output.write(contentsOf: data)
        }
        guard Data(digest.finalize()).base64EncodedString() == hash else {
            for chunk in chunks { try? FileManager.default.removeItem(at: chunk.url) }
            throw DictationError.interrupted
        }
        guard rename(temp.path, url.path) == 0 else { throw DictationError.interrupted }
        for chunk in chunks { try? FileManager.default.removeItem(at: chunk.url) }
        return true
    }
}

// Selection, task ownership, file I/O and delegate callbacks all run on the same serial queue.
private final class DictationDownloads: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let identifier = "io.mywallet.tinyasr"
    static let retryIdentifier = "io.mywallet.tinyasr.install"
    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .utility
        return queue
    }()
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.isDiscretionary = false
        return URLSession(configuration: config, delegate: self, delegateQueue: queue)
    }()

    private var files: [DictationFile] = []
    private var update: (@MainActor @Sendable (Int?) -> Void)?
    private var verified: Set<URL> = []

    private struct Transfer {
        let part: DictationFile.Part
        let task: URLSessionDownloadTask

        var remaining: Int { max(0, part.range.count - Int(task.countOfBytesReceived)) }
    }

    private var tasks: [String: Transfer] = [:]
    private enum Restoration { case idle, receivingEvents, loading, ready }
    private var restoration = Restoration.idle
    private var delay: TimeInterval = 2
    private var lastPercent: Int?
    private var pendingFinish = false
    private var installRetry: (id: UUID, task: Task<Void, Never>)?
    private var refresh: BGTask?

    func select(
        _ files: [DictationFile],
        receivingEvents: Bool,
        update: (@MainActor @Sendable (Int?) -> Void)? = nil
    ) {
        queue.addOperation {
            self.cancelInstallRetry()
            self.files = files
            self.update = update
            self.lastPercent = nil
            self.delay = 2
            self.verified = Set(files.filter(\.isValid).map(\.url))
            if receivingEvents, self.restoration == .idle {
                // On relaunch, completed tasks may be absent from getAllTasks while their
                // temporary files are still waiting for delivery. Drain those events first.
                self.restoration = .receivingEvents
                _ = self.session
            } else {
                self.restore()
            }
        }
    }

    private func restore() {
        switch restoration {
        case .ready: return schedule()
        case .receivingEvents, .loading: return
        case .idle: restoration = .loading
        }
        session.getAllTasks { existing in
            self.queue.addOperation {
                for case let task as URLSessionDownloadTask in existing where task.state == .running {
                    guard let part = self.part(for: task), self.tasks[part.id] == nil else {
                        task.cancel()
                        continue
                    }
                    self.tasks[part.id] = Transfer(part: part, task: task)
                }
                self.restoration = .ready
                self.schedule()
                if self.pendingFinish { self.finishEvents() }
            }
        }
    }

    private func part(for task: URLSessionTask) -> DictationFile.Part? {
        guard let url = task.originalRequest?.url, let file = DictationModels.file(url.lastPathComponent),
              file.remote == url else { return nil }
        return file.parts.first { $0.id == task.taskDescription }
    }

    // Enqueue all missing ranges together. Starting the next one only on completion
    // would subject every part to iOS's background relaunch rate limiter.
    private func schedule(retrying: Bool = false) {
        guard restoration == .ready else { return }
        var missing: [String: DictationFile.Part] = [:]
        var needsRetry = retrying
        for file in files where !verified.contains(file.url) {
            do {
                try FileManager.default.createDirectory(at: file.url.deletingLastPathComponent(), withIntermediateDirectories: true)
                if try file.installIfComplete() {
                    verified.insert(file.url)
                    continue
                }
            } catch {
                needsRetry = true
            }
            for part in file.parts where !part.isComplete { missing[part.id] = part }
        }
        for (id, transfer) in tasks where missing[id] == nil {
            tasks.removeValue(forKey: id)
            transfer.task.cancel()
        }
        for (id, part) in missing where tasks[id] == nil {
            var request = URLRequest(url: part.file.remote)
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
            request.setValue("bytes=\(part.bytes)", forHTTPHeaderField: "Range")
            let task = session.downloadTask(with: request)
            task.taskDescription = id
            if needsRetry { task.earliestBeginDate = Date().addingTimeInterval(delay) }
            tasks[id] = Transfer(part: part, task: task)
            task.resume()
        }
        // An I/O error during assembly can leave all ranges on disk and no network task
        // to wake us. Retry the local installation without re-downloading the model.
        if tasks.isEmpty, verified.count < files.count {
            scheduleInstallRetry()
        } else if installRetry != nil {
            cancelInstallRetry()
        }
        finishRefresh(success: verified.count == files.count)
        delay = needsRetry ? min(300, delay * 2) : 2
        report()
    }

    private func cancelInstallRetry() {
        installRetry?.task.cancel()
        installRetry = nil
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.retryIdentifier)
    }

    private func scheduleInstallRetry() {
        guard installRetry == nil else { return }
        let id = UUID()
        let retry = Task { [delay] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self.queue.addOperation {
                guard self.installRetry?.id == id else { return }
                self.cancelInstallRetry()
                self.schedule()
            }
        }
        installRetry = (id, retry)
        // The system can suspend the local retry after the last URLSession event.
        let request = BGAppRefreshTaskRequest(identifier: Self.retryIdentifier)
        request.earliestBeginDate = Date().addingTimeInterval(delay)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Background App Refresh may be disabled. Keep the in-process retry.
            Log("Dictation").error("Could not schedule model installation: \(error, .public)")
        }
    }

    func retryInstallation(_ task: BGTask) {
        queue.addOperation {
            self.refresh = task
            task.expirationHandler = {
                self.queue.addOperation {
                    if self.refresh === task { self.finishRefresh(success: false) }
                }
            }
            // A cold launch is already reconciling the persisted selection.
            guard self.restoration == .ready else { return }
            self.cancelInstallRetry()
            self.schedule()
        }
    }

    private func finishRefresh(success: Bool) {
        refresh?.setTaskCompleted(success: success)
        refresh = nil
    }

    private func report() {
        guard let update else { return }
        if verified.count == files.count {
            DispatchQueue.main.async { update(nil) }
            return
        }
        let total = files.reduce(0) { $0 + $1.size }
        let received = total - tasks.values.reduce(0) { $0 + $1.remaining }
        let percent = received * 100 / total
        guard percent != lastPercent else { return }
        lastPercent = percent
        DispatchQueue.main.async { update(received) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let id = downloadTask.taskDescription, tasks[id]?.task == downloadTask else { return }
        report()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let part = part(for: downloadTask),
              files.contains(where: { $0.url == part.file.url }),
              !verified.contains(part.file.url), !part.isComplete else { return }
        // A foreground relaunch can deliver a completed range after getAllTasks has
        // omitted it. Reconcile the replacement only after validating the late file.
        do {
            try part.save(location, response: downloadTask.response)
            if tasks[part.id]?.task != downloadTask { schedule() }
        } catch {
            // The current task or its replacement will retry the missing range.
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = task.taskDescription, let transfer = tasks[id], transfer.task == task else { return }
        tasks.removeValue(forKey: id)
        let saved = verified.contains(transfer.part.file.url) || transfer.part.isComplete
        schedule(retrying: error != nil || !saved)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        pendingFinish = true
        if restoration == .receivingEvents {
            restoration = .idle
            restore()
        } else if restoration == .ready {
            finishEvents()
        }
    }

    private func finishEvents() {
        pendingFinish = false
        DispatchQueue.main.async { DictationModels.finishBackgroundEvents() }
    }
}

public struct DictationModel: Sendable {
    fileprivate let model: URL
    fileprivate let vad: URL

    /// Recognizes `blocks` of speech, and calls `preview` with what it has heard so far, of which the first
    /// `stableLength` UTF-16 units are committed: recognition may still revise the rest
    @concurrent public func recognize(
        _ blocks: AsyncThrowingStream<Data, Error>,
        language: String,
        preview: @escaping @MainActor @Sendable (_ text: String, _ stableLength: Int) -> Void
    ) async throws -> String {
        try Task.checkCancellation()
        guard DictationModels.valid(model), DictationModels.valid(vad),
              let handle = dictation_open(model.path, vad.path, language) else {
            await DictationModels.repair(self, language: language)
            throw DictationError.interrupted
        }
        defer { dictation_close(handle) }
        for try await block in blocks {
            try Task.checkCancellation()
            let result = block.withUnsafeBytes {
                dictation_push(handle, $0.bindMemory(to: UInt8.self).baseAddress, block.count)
            }
            guard let result else { throw DictationError.interrupted }
            let bytes = UnsafeBufferPointer(start: UnsafeRawPointer(result).assumingMemoryBound(to: UInt8.self), count: strlen(result))
            let stableLength = String(decoding: bytes.prefix(min(dictation_stable(handle), bytes.count)), as: UTF8.self).utf16.count
            let text = String(decoding: bytes, as: UTF8.self)
            try Task.checkCancellation()
            await preview(text, stableLength)
        }
        try Task.checkCancellation()
        guard let result = dictation_finish(handle) else { throw DictationError.interrupted }
        return String(cString: result)
    }
}
