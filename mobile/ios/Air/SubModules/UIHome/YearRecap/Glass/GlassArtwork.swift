import CoreGraphics
import Foundation
import simd

/// The artwork of a page. It is drawn on a board 402 pt wide and 540 pt tall, which the scene fits into the room above
/// the page's text on any screen, so an artwork places its parts by the board alone. Only its large number stands by the text.
/// Making one takes longer than a frame, so its `init` is for any thread.
@MainActor protocol GlassArtwork: AnyObject, Sendable {
    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame
    /// What the hand feels as the page goes on
    var taps: [GlassTap] { get }
    /// Fetches what comes later than the rest, such as pictures from the network
    func load() async
}

extension GlassArtwork {
    var taps: [GlassTap] { [] }

    func load() async {}
}

/// Something the hand feels at a moment of a page, together with what the page shows then
struct GlassTap {
    enum Feel: CaseIterable { case tick, thump, landing }

    let time: TimeInterval
    let feel: Feel
    /// From 0 to 1
    let strength: Float
}

let GLASS_BOARD = CGSize(width: 402, height: 540)
/// How far above the page's text its large number stands
let GLASS_NUMBER_GAP: CGFloat = 23
/// How far the middle of a number's small title is over the number's top
let GLASS_LABEL_GAP: Float = 42
/// How much of the screen's height from its top the stars take. A star by the page's text would look like a speck there, as it stands still.
private let STAR_REACH = 0.56
/// How many of the flakes in the sky are near enough to see their arms
private let FLAKE_COUNT = 15
/// The screen on which the stars and the snow have the sizes given here. They grow with the screen alone, so that they are the same on
/// pages whose artwork is of different sizes.
private let SKY_SCREEN = CGSize(width: 457, height: 865)

/// The board as large as it fits into the free area of a screen
struct GlassBoard {
    /// Points of the screen in a point of the board
    let scale: CGFloat
    /// The whole screen in the board's points, y up, for what runs to its edges
    let screen: CGRect
    /// The line the large number of a page stands on, at one height on all of them
    let numberLine: Float
    /// How large the number and the page's titles are on the board, and how far the small one is from the number at the full size
    let numberScale: Float
    let labelGap: Float
    /// The whole screen in points of the sky, y up from the middle of the screen, and points of the board in one of them
    let sky: CGRect
    let skyScale: Float
    private let haloHeight: CGFloat
    private let copyTop: CGFloat?

    /// `area` is the room for the artwork on a screen of `size`, y down. The page's text starts under it where `hasCopy`.
    /// Everything but the number and the titles takes the `share` of its full size and stands `lift` points higher.
    init(in area: CGRect, on size: CGSize, hasCopy: Bool, share: CGFloat = 1, lift: CGFloat = 0, numberGap: CGFloat = GLASS_NUMBER_GAP,
         labelGap: Float = GLASS_LABEL_GAP) {
        let full = max(0.01, min(area.width / GLASS_BOARD.width, area.height / GLASS_BOARD.height)), middle = area.midY - lift
        scale = full * share
        screen = CGRect(x: -area.midX / scale, y: (middle - size.height) / scale, width: size.width / scale, height: size.height / scale)
        numberLine = Float((middle - area.maxY + numberGap * full) / scale)
        numberScale = Float(1 / share)
        self.labelGap = labelGap
        let skyPoint = min(size.width / SKY_SCREEN.width, size.height / SKY_SCREEN.height)
        sky = CGRect(x: -0.5 * size.width / skyPoint, y: -0.5 * size.height / skyPoint, width: size.width / skyPoint, height: size.height / skyPoint)
        skyScale = Float(skyPoint / scale)
        // The sky does not go up with the artwork, so that it is the same on every page
        haloHeight = -lift / scale
        copyTop = hasCopy ? area.maxY / scale : nil
    }

    /// Where on the board something `depth` near is seen at a `place` of the sky, which is one point of the screen on every page
    func point(inSky place: SIMD2<Float>, depth: Float) -> SIMD3<Float> {
        SIMD3((SIMD2(Float(screen.midX), Float(screen.midY)) + skyScale * place) * (1 - depth / EYE_DISTANCE), depth)
    }

    func stage(contentAlpha: CGFloat = 1) -> GlassRenderer.Stage {
        GlassRenderer.Stage(size: screen.size, origin: CGPoint(x: -screen.minX, y: screen.maxY), haloHeight: haloHeight,
                            copyTop: copyTop, copyScale: numberScale, contentAlpha: contentAlpha)
    }
}

/// From 1 to rest at 0 in the seconds `elapsed`, passing it every half of `period`
func settling(_ elapsed: TimeInterval, period: TimeInterval, damping: Double) -> Float {
    let time = max(0, elapsed)
    return Float(exp(-damping * time) * cos(2 * .pi * time / period))
}

/// How many seconds of a slow turn it sways by
private let DRIFT_REACH = 2.0

/// How far the artwork of a page turns to each side, in degrees, and in how many seconds it comes back.
/// It passes its middle place at the end of the page.
private let TURN: Float = 8
private let TURN_PERIOD: TimeInterval = 6
/// How long it takes to turn that far, as the artwork's entrance comes first
private let TURN_GROWTH: Float = 2

/// A moment of a page, in seconds from its start, and how far its movements have come by then
struct GlassMoment {
    let time: TimeInterval
    /// The time in the sky, which goes on from page to page
    let skyTime: TimeInterval
    /// How far the artwork has turned to the right, in degrees
    private(set) var turn: Float = 0

    init(time: TimeInterval, skyTime: TimeInterval? = nil) {
        self.time = time
        self.skyTime = skyTime ?? time
    }

    /// A moment of a page on the screen, where the artwork turns gently from side to side
    init(turningAt time: TimeInterval, skyTime: TimeInterval) {
        self.init(time: time, skyTime: skyTime)
        turn = smoothstep(0, TURN_GROWTH, Float(time)) * sway(TURN_PERIOD) * TURN
    }

    /// From 0 at `start` to 1 after `duration`, slowing down toward the end
    func progress(from start: TimeInterval, duration: TimeInterval) -> Float {
        let linear = min(1, max(0, (time - start) / duration))
        return Float(1 - pow(1 - linear, 3))
    }

    /// From 0 at `start` past 1 and back to rest at it, in about 0.7 s
    func spring(from start: TimeInterval) -> Float {
        let elapsed = time - start
        guard elapsed > 0 else { return 0 }
        guard elapsed < 1.5 else { return 1 }
        return Float(1 - exp(-6.5 * elapsed) * (cos(9 * elapsed) + 0.72 * sin(9 * elapsed)))
    }

    /// The time of a slow steady turn, in seconds from where it brings the artwork to look best. The page may stay open after that, and
    /// the turn then sways about that place.
    var drift: Float {
        let left = time - YEAR_RECAP_PAGE_DURATION
        return Float(left < 0 ? left : DRIFT_REACH * sin(left / DRIFT_REACH))
    }

    /// From -1 to 1 and back over `period` seconds
    func sway(_ period: TimeInterval, phase: Double = 0) -> Float { Float(sin(2 * .pi * (time / period + phase))) }

    /// A number from 0 to 1 that is always the same for the same seed
    fileprivate static func random(_ seed: Double, _ salt: Double) -> Double {
        let value = sin(seed * 12.9898 + salt * 78.233) * 43758.5453
        return value - value.rounded(.down)
    }
}

extension GlassMoment {
    /// How far the artwork has turned, like a turntable that lies on `ground`
    func turnPose(on ground: GlassPose) -> GlassPose {
        var pose = GlassPose()
        pose.rotation = ground.rotation * GlassPose(yaw: turn).rotation * ground.rotation.inverse
        pose.position = ground.position - pose.point(ground.position)
        return pose
    }
}

extension GlassFrame {
    /// Adds what turns on `ground`, as one
    mutating func addTurning(on ground: GlassPose, at moment: GlassMoment, _ add: (inout GlassFrame) -> Void) {
        var artwork = GlassFrame()
        add(&artwork)
        self.add(artwork, at: moment.turnPose(on: ground))
    }

    /// What every page shows around its artwork, as it is until the artwork has been made
    static func sky(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board)
        frame.addSnowfall(at: moment, on: board)
        return frame
    }

    /// Stars and snow that falls slowly at three depths, behind the artwork
    mutating func addBackdrop(at moment: GlassMoment, on board: GlassBoard, starOpacity: Float = 1) {
        let time = moment.skyTime, sky = board.sky, scale = board.skyScale
        var lights = (0..<20).compactMap { index -> GlassLight? in
            let seed = Double(index), height = 0.72 * GlassMoment.random(seed, 2)
            guard height < STAR_REACH else { return nil }
            let place = SIMD2(Float(sky.minX + GlassMoment.random(seed, 1) * sky.width), Float(sky.maxY - height * sky.height))
            let shine = Float(0.5 + 0.5 * sin(time * (0.8 + GlassMoment.random(seed, 3)) + seed * 2.4))
            return GlassLight(.dot, at: board.point(inSky: place, depth: -200), size: scale * Float(2.4 + 1.6 * GlassMoment.random(seed, 4)),
                              opacity: starOpacity * (0.33 + 0.56 * shine))
        }
        for index in 0..<34 {
            let seed = Double(index) + 100, depth = Double(index % 3) / 2
            lights.append(GlassLight(.dot, at: spot(ofFlake: seed, speed: 16 + 30 * depth, depth: -150, at: time, on: board),
                                     size: scale * Float(4 + 5 * depth), opacity: Float(0.22 + 0.33 * depth)))
        }
        lights += (0..<FLAKE_COUNT).map { index in
            let seed = Double(index) + 300, side: Double = index.isMultiple(of: 2) ? 1 : -1
            let place = spot(ofFlake: seed, speed: 15 + 14 * GlassMoment.random(seed, 5), depth: -150, at: time, on: board)
            let tumble = 2 * .pi * GlassMoment.random(seed, 8) + side * (0.9 + 1.1 * GlassMoment.random(seed, 9)) * time
            return GlassLight(flakeAt: place, size: scale * Float(11 + 8 * GlassMoment.random(seed, 4)),
                              opacity: Float(0.62 + 0.30 * GlassMoment.random(seed, 6)), turn: Float(2 * .pi * GlassMoment.random(seed, 7) + side * 0.4 * time),
                              tumble: Float(tumble), axis: Float(.pi * GlassMoment.random(seed, 10) + 0.15 * time))
        }
        add(lights)
    }

    /// A few large flakes out of focus, falling close to the viewer in front of the artwork
    mutating func addSnowfall(at moment: GlassMoment, on board: GlassBoard) {
        add((0..<7).map { index in
            let seed = Double(index) + 200
            let place = spot(ofFlake: seed, speed: 62 + 26 * GlassMoment.random(seed, 5), depth: 160, at: moment.skyTime, on: board)
            return GlassLight(.dot, at: place, size: board.skyScale * Float(8 + 6 * GlassMoment.random(seed, 4)), opacity: 0.55)
        })
    }

    private func spot(ofFlake seed: Double, speed: Double, depth: Float, at time: TimeInterval, on board: GlassBoard) -> SIMD3<Float> {
        let sky = board.sky, travel = sky.height + 60
        let fall = (GlassMoment.random(seed, 1) * travel + time * speed).truncatingRemainder(dividingBy: travel)
        let drift = 14 * sin(time * (0.4 + 0.5 * GlassMoment.random(seed, 3)) + seed)
        let x = sky.minX + GlassMoment.random(seed, 2) * sky.width + drift
        return board.point(inSky: SIMD2(Float(x), Float(sky.maxY + 30 - fall)), depth: depth)
    }
}
