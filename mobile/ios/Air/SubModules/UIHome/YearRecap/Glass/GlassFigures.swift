import Accelerate
import CoreText
@preconcurrency import Metal
import simd
import WalletContext

/// Pixels a glyph's em takes in its texture
private let EM_PIXELS: CGFloat = 256
/// How large an amount's fraction and its currency are next to its whole part, and how opaque, as in the balance on the
/// wallet's card
private let FRACTION_SCALE: CGFloat = 40 / 56
private let CURRENCY_SCALE: CGFloat = 48 / 56
private let SECONDARY_OPACITY: Float = 0.75
/// Of the small titles over the numbers, the same as of the page's text under them
let GLASS_LABEL_OPACITY: Float = 0.88
/// The attribute of a text's parts that holds their opacity
private let OPACITY_KEY = NSAttributedString.Key("glassOpacity")
private let COUNT_DURATION: TimeInterval = 1.7
/// The ticks of a number that counts up: how weak they are and the least time between two, at the start of the count and
/// at its end
private let TICK_STRENGTH: Float = 0.55
private let TICK_GAPS: (first: TimeInterval, last: TimeInterval) = (0.06, 0.13)
/// How far the mark of its unit is from a number, in heights of the number's capitals
private let UNIT_GAP: Float = 0.28

/// The letters of a page's large number, as large as those of the balance on the wallet's card, and the width it can take on
/// the board
let GLASS_NUMBER_SIZE: CGFloat = 56
private let NUMBER_WIDTH: Float = 350
/// From one line of a large text to the next, in heights of its capitals
private let LINE_STEP: Float = 1.6

/// The letters of a small title over a page's number
private let LABEL_SIZE: CGFloat = 24

/// White figures, flat as a page's texts or standing out of a body, as the amounts of the Futures stories' coins
struct GlassFigures {
    let text: GlassText
    var pose = GlassPose()
    var light = SIMD3<Float>(1, 1, 1)
    /// The sides away from the lamp
    var dark = SIMD3<Float>(0.62, 0.75, 0.98)
    /// How deep the figures stand, in the text's points, with rounded edges and a shadow; at 0 they are flat and of one color
    var depth: Float = 0
    var opacity: Float = 1
}

/// A line of text as glyphs around its middle: x from its left edge to its right one, y from its baseline to the top of
/// its capitals. Core Text lays it out, so any currency's sign and any script works.
final class GlassText: Sendable {
    struct Glyph: Sendable {
        let texture: MTLTexture
        /// The left bottom corner of the glyph's quad and its size
        let rect: SIMD4<Float>
        var opacity: Float = 1
    }

    let glyphs: [Glyph]
    let width: Float
    let height: Float

    fileprivate init(glyphs: [Glyph], width: Float, height: Float) {
        self.glyphs = glyphs
        self.width = width
        self.height = height
    }
}

extension GlassPose {
    /// The middle of a page's large text of `height`, which stands on `line`. It is there as the page opens and grows a little.
    init(ofLargeText height: Float, on line: Float, at moment: GlassMoment, scale: Float = 1) {
        self.init(SIMD3(0, line + scale * height / 2, 0), scale: scale * mix(0.8, 1, t: moment.spring(from: 0)))
    }
}

extension GlassFrame {
    /// Adds a page's large text, the last of its lines standing on `line`
    mutating func addLargeText(_ text: [GlassText], on line: Float, at moment: GlassMoment, scale: Float = 1) {
        guard let height = text.last?.height else { return }
        let pose = GlassPose(ofLargeText: height, on: line, at: moment, scale: scale)
        for (index, text) in text.reversed().enumerated() {
            add(GlassFigures(text: text, pose: pose.placing(GlassPose(SIMD3(0, Float(index) * LINE_STEP * height, 0)))))
        }
    }

    /// From the line that a page's large text stands on to the tops of its first line's capitals
    static func height(ofLargeText text: [GlassText]) -> Float {
        text.last.map { $0.height * (1 + LINE_STEP * Float(text.count - 1)) } ?? 0
    }
}

/// A page's large number under a small title of its own. Both are there as the page opens, and the number counts up from 0. Its
/// digits are of equal widths, so they keep their places when the count stops.
final class GlassCounter: Sendable {
    private let title: GlassText
    private let value: Double
    private let layout: @Sendable (Double) -> GlassText
    private let last: GlassText
    /// The mark of the unit and what it takes of the line with the gap between them
    private let unit: GlassText?
    private let unitRoom: Float
    let taps: [GlassTap]

    /// `format` makes the texts of `value` and of the numbers before it. One that `isAmount` has a smaller and
    /// paler fraction and currency. `unit` is a mark before the number, as pale as a currency and `unitHeight` heights of the
    /// number's capitals tall.
    init(_ typesetter: GlassTypesetter, title: String, value: Double, isAmount: Bool, unit: CGImage? = nil, unitHeight: Float = 1,
         format: @escaping @Sendable (Double) -> String) {
        @Sendable func text(_ value: Double, size: CGFloat) -> GlassText {
            isAmount ? typesetter.amount(format(value), size: size) : typesetter.text(format(value), size: size, isMonospaced: true)
        }
        let unitRoom = unit.map { unitHeight * Float($0.width) / Float($0.height) + UNIT_GAP } ?? 0
        let full = text(value, size: GLASS_NUMBER_SIZE)
        let size = GLASS_NUMBER_SIZE * CGFloat(min(1, NUMBER_WIDTH / (full.width + unitRoom * full.height)))
        self.title = typesetter.label(title)
        self.value = value
        layout = { text($0, size: size) }
        last = layout(value)
        self.unit = unit.flatMap { [last] in typesetter.mark($0, size: CGFloat(unitHeight * last.height)) }
        self.unitRoom = unitRoom * last.height
        taps = Self.ticks { format(value * $0) }
    }

    /// Stands on the board's line for the number, in the middle together with the unit
    func add(to frame: inout GlassFrame, at moment: GlassMoment, on board: GlassBoard) {
        let text = layout(value * Self.progress(at: moment.time))
        let pose = GlassPose(ofLargeText: last.height, on: board.numberLine, at: moment, scale: board.numberScale)
        // Grows away from the unit, and to both sides without one
        let width = last.width + unitRoom, place = unit == nil ? 0 : unitRoom - (width - text.width) / 2
        frame.add(GlassFigures(text: text, pose: pose.placing(GlassPose(SIMD3(place, 0, 0)))))
        if let unit {
            frame.add(GlassFigures(text: unit, pose: pose.placing(GlassPose(SIMD3((unit.width - width) / 2, 0, 0))), opacity: SECONDARY_OPACITY))
        }
        let titlePose = pose.placing(GlassPose(SIMD3(0, last.height / 2 + board.labelGap, 0)))
        frame.add(GlassFigures(text: title, pose: titlePose, opacity: GLASS_LABEL_OPACITY))
    }

    /// How much of its value a number shows by `time`
    static func progress(at time: TimeInterval) -> Double { 1 - pow(1 - min(1, max(0, time / COUNT_DURATION)), 3) }

    /// Ticks for a count that shows `text` of its progress. Each comes with a new text, the last one with the last text, and
    /// they slow down with the count.
    static func ticks(with text: (Double) -> String) -> [GlassTap] {
        var times: [TimeInterval] = [], shown = text(0), change: TimeInterval = 0
        func gap(at time: TimeInterval) -> TimeInterval { simd_mix(TICK_GAPS.first, TICK_GAPS.last, time / COUNT_DURATION) }
        for frame in 1...Int(COUNT_DURATION * 60) {
            let time = Double(frame) / 60, next = text(progress(at: time))
            guard next != shown else { continue }
            shown = next
            change = time
            if time - (times.last ?? -1) >= gap(at: time) { times.append(time) }
        }
        if let last = times.last, last < change {
            if change - last < gap(at: change) { times.removeLast() }
            times.append(change)
        }
        return times.map { GlassTap(time: $0, feel: .tick, strength: TICK_STRENGTH) }
    }
}

/// What the texts are set in, each at any size
struct GlassFonts: @unchecked Sendable {
    let number: CTFont
    /// Of texts as large as the numbers
    let title: CTFont
    /// Of the small titles over the numbers
    let label: CTFont
    /// Of a list's rows, and of their values and the title over them
    let row: CTFont
    let boldRow: CTFont
}

/// Lays out text and keeps the relief of every glyph it has drawn. Artworks are made with it on other threads while the main one draws.
final class GlassTypesetter: Sendable {
    private struct Key: Hashable {
        let font: String
        let glyph: CGGlyph
    }

    private struct Relief: Sendable {
        let texture: MTLTexture
        /// In ems
        let rect: CGRect
    }

    private struct Cache: Sendable {
        var reliefs: [Key: Relief] = [:]
        var lines: [String: GlassText] = [:]
    }

    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let fonts: GlassFonts
    /// Locked only to look up and to add, so that drawing never waits for a text being made
    private let cache = UnfairLock(initialState: Cache())

    init(queue: MTLCommandQueue, fonts: GlassFonts) {
        device = queue.device
        self.queue = queue
        self.fonts = fonts
    }

    /// An amount as the app writes it, with a smaller and paler fraction and currency than its whole part, a sign that joins it
    /// and digits of equal widths
    func amount(_ string: String, size: CGFloat) -> GlassText {
        let digits = string.indices.filter { string[$0].isNumber }
        guard let first = digits.first, let last = digits.last else { return text(string, size: size) }
        let end = string.index(after: last), point = string[first...last].lastIndex(of: ".") ?? end
        let start = String(string[..<first]), sign = start.trimmingCharacters(in: .whitespaces), isSigned = ["+", "-", "−"].contains(sign)
        return text([
            (isSigned ? "" : start, CURRENCY_SCALE, SECONDARY_OPACITY),
            ((isSigned ? sign : "") + string[first..<point], 1, 1),
            (String(string[point..<end]), FRACTION_SCALE, SECONDARY_OPACITY),
            (String(string[end...]), CURRENCY_SCALE, SECONDARY_OPACITY),
        ], in: fonts.number, size: size, isMonospaced: true)
    }

    /// `string` in letters of `size` points. Digits take equal widths where `isMonospaced`, so a number that counts up
    /// keeps its place.
    func text(_ string: String, size: CGFloat, isMonospaced: Bool = false) -> GlassText {
        text([(string, 1, 1)], in: fonts.number, size: size, isMonospaced: isMonospaced)
    }

    /// A small title over a page's number, lighter than the number
    func label(_ string: String) -> GlassText {
        text([(string, 1, 1)], in: fonts.label, size: LABEL_SIZE, isMonospaced: false)
    }

    /// A text of a list's row
    func row(_ string: String, size: CGFloat, isBold: Bool = false) -> GlassText {
        text([(string, 1, 1)], in: isBold ? fonts.boldRow : fonts.row, size: size, isMonospaced: false)
    }

    /// The lines of `string` as large as a page's number, or all smaller where one is wider than `width`
    func largeText(_ string: String, width: Float) -> [GlassText] {
        func lines(_ size: CGFloat) -> [GlassText] {
            string.split(separator: "\n").map { text([(String($0), 1, 1)], in: fonts.title, size: size, isMonospaced: false) }
        }
        let full = lines(GLASS_NUMBER_SIZE), widest = full.map(\.width).max() ?? 0
        return widest > width ? lines(GLASS_NUMBER_SIZE * CGFloat(width / widest)) : full
    }

    /// `parts` one after another, each in letters of its own share of `size` and with its own opacity
    private func text(_ parts: [(string: String, scale: CGFloat, opacity: Float)], in font: CTFont, size: CGFloat, isMonospaced: Bool) -> GlassText {
        let name = "\(CTFontCopyPostScriptName(font)) \(size) \(isMonospaced) \(parts)"
        if let line = cache.withLock({ $0.lines[name] }) { return line }
        var styled = CTFontCreateCopyWithAttributes(font, size, nil, nil)
        if isMonospaced {
            let feature = [kCTFontFeatureTypeIdentifierKey: kNumberSpacingType, kCTFontFeatureSelectorIdentifierKey: kMonospacedNumbersSelector]
            let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontFeatureSettingsAttribute: [feature]] as CFDictionary)
            styled = CTFontCreateCopyWithAttributes(styled, size, nil, descriptor)
        }
        let string = NSMutableAttributedString()
        for part in parts {
            string.append(NSAttributedString(string: part.string, attributes: [
                .init(kCTFontAttributeName as String): CTFontCreateCopyWithAttributes(styled, size * part.scale, nil, nil),
                OPACITY_KEY: part.opacity,
            ]))
        }
        let line = CTLineCreateWithAttributedString(string)
        let width = CTLineGetTypographicBounds(line, nil, nil, nil), height = CTFontGetCapHeight(styled)
        var glyphs: [GlassText.Glyph] = []
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            let attributes = CTRunGetAttributes(run) as! [CFString: Any]
            let runFont = attributes[kCTFontAttributeName] as! CTFont, opacity = attributes[OPACITY_KEY.rawValue as CFString] as! Float
            let size = CTFontGetSize(runFont), count = CTRunGetGlyphCount(run)
            var ids = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(), &ids)
            CTRunGetPositions(run, CFRange(), &positions)
            for (glyph, position) in zip(ids, positions) {
                guard let relief = relief(of: glyph, in: runFont) else { continue }
                glyphs.append(.init(texture: relief.texture, rect: SIMD4(
                    Float(position.x + relief.rect.minX * size - width / 2), Float(position.y + relief.rect.minY * size - height / 2),
                    Float(relief.rect.width * size), Float(relief.rect.height * size)
                ), opacity: opacity))
            }
        }
        let text = GlassText(glyphs: glyphs, width: Float(width), height: Float(height))
        cache.withLock { $0.lines[name] = text }
        return text
    }

    private func relief(of glyph: CGGlyph, in font: CTFont) -> Relief? {
        let key = Key(font: CTFontCopyPostScriptName(font) as String, glyph: glyph)
        if let relief = cache.withLock({ $0.reliefs[key] }) { return relief }
        let large = CTFontCreateCopyWithAttributes(font, EM_PIXELS, nil, nil)
        guard let path = CTFontCreatePathForGlyph(large, glyph, nil), !path.isEmpty else { return nil }
        let box = path.boundingBoxOfPath.insetBy(dx: -EM_PIXELS * 0.12, dy: -EM_PIXELS * 0.12).integral
        let width = Int(box.width), height = Int(box.height)
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 32, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGBitmapInfo.floatComponents.rawValue | CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.none.rawValue),
              let data = context.data else { return nil }
        context.setFillColor(gray: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.translateBy(x: -box.minX, y: -box.minY)
        context.setFillColor(gray: 1, alpha: 1)
        context.addPath(path)
        context.fillPath()
        // The context owns the pixels
        guard let texture = withExtendedLifetime(context, { makeRelief(data, width: width, height: height) }) else { return nil }
        let rect = CGRect(x: box.minX / EM_PIXELS, y: box.minY / EM_PIXELS, width: box.width / EM_PIXELS, height: box.height / EM_PIXELS)
        let relief = Relief(texture: texture, rect: rect)
        cache.withLock { $0.reliefs[key] = relief }
        return relief
    }

    /// `image`'s shape, taken from its alpha, `size` points tall
    func mark(_ image: CGImage, size: CGFloat) -> GlassText? {
        let height = EM_PIXELS, width = height * CGFloat(image.width) / CGFloat(image.height), margin = EM_PIXELS * 0.12
        let columns = Int(width + 2 * margin), rows = Int(height + 2 * margin)
        guard let context = CGContext(data: nil, width: columns, height: rows, bitsPerComponent: 8, bytesPerRow: columns,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: margin, y: margin, width: width, height: height))
        guard let data = context.data else { return nil }
        var mask = UnsafeBufferPointer(start: data.assumingMemoryBound(to: UInt8.self), count: context.bytesPerRow * rows).map { Float($0) / 255 }
        guard context.bytesPerRow == columns, let texture = makeRelief(&mask, width: columns, height: rows) else { return nil }
        let scale = size / EM_PIXELS
        let rect = SIMD4(-Float(CGFloat(columns) * scale) / 2, -Float(CGFloat(rows) * scale) / 2, Float(CGFloat(columns) * scale), Float(CGFloat(rows) * scale))
        return GlassText(glyphs: [.init(texture: texture, rect: rect)], width: Float(width * scale), height: Float(size))
    }

    /// The texture of a shape covering `data`, its rows from the top
    private func makeRelief(_ data: UnsafeMutableRawPointer, width: Int, height: Int) -> MTLTexture? {
        var coverage = vImage_Buffer(data: data, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
        // A tight and a wide rounding together: a soft edge round a face that swells just a little toward its middle
        let near = blurred(&coverage, by: EM_PIXELS * 0.016), far = blurred(&coverage, by: EM_PIXELS * 0.034), shadow = blurred(&coverage, by: EM_PIXELS * 0.03)
        let mask = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: width * height)
        var pixels = [Float](repeating: 1, count: width * height * 4)
        for index in 0..<(width * height) {
            pixels[index * 4] = mask[index]
            pixels[index * 4 + 1] = 0.75 * near[index] + 0.25 * far[index]
            pixels[index * 4 + 2] = shadow[index]
        }
        return makeTexture(&pixels, width: width, height: height)
    }

    /// Half floats, as 8 bits would show the relief's steps in its highlights
    private func makeTexture(_ pixels: inout [Float], width: Int, height: Int) -> MTLTexture? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: width, height: height, mipmapped: true)
        descriptor.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        var halves = [UInt16](repeating: 0, count: pixels.count)
        pixels.withUnsafeMutableBytes { source in
            halves.withUnsafeMutableBytes { target in
                var from = vImage_Buffer(data: source.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width * 4), rowBytes: width * 16)
                var to = vImage_Buffer(data: target.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width * 4), rowBytes: width * 8)
                vImageConvert_PlanarFtoPlanar16F(&from, &to, 0)
                texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: target.baseAddress!, bytesPerRow: width * 8)
            }
        }
        // Smaller copies keep small text smooth
        guard let commands = queue.makeCommandBuffer(), let encoder = commands.makeBlitCommandEncoder() else { return texture }
        encoder.generateMipmaps(for: texture)
        encoder.endEncoding()
        commands.commit()
        return texture
    }

    private func blurred(_ source: inout vImage_Buffer, by sigma: CGFloat) -> [Float] {
        let reach = Int((sigma * 2.6).rounded(.up))
        var kernel = (-reach...reach).map { exp(-Float($0 * $0) / Float(2 * sigma * sigma)) }
        let sum = kernel.reduce(0, +)
        kernel = kernel.map { $0 / sum }
        var result = [Float](repeating: 0, count: Int(source.width * source.height))
        result.withUnsafeMutableBytes { bytes in
            var target = vImage_Buffer(data: bytes.baseAddress, height: source.height, width: source.width, rowBytes: Int(source.width) * 4)
            vImageSepConvolve_PlanarF(&source, &target, nil, 0, 0, kernel, UInt32(kernel.count), kernel, UInt32(kernel.count), 0, 0, vImage_Flags(kvImageEdgeExtend))
        }
        return result
    }
}
