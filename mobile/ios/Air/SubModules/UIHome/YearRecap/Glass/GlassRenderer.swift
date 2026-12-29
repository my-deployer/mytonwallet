import CoreGraphics
import CoreText
import Metal
import MetalKit
import simd

/// How far the eye is from the artwork, in points, for a gentle perspective
let EYE_DISTANCE: Float = 1300
/// Slices that make up the sides of a raised figure
private let FIGURE_SLICES = 7
/// How steep the rounded edges of raised figures are
private let FIGURE_RELIEF: Float = 3.4
/// Pairs of a lamp's place and color that the shader takes
private let LAMP_COUNT = 4
/// The colors of the sky from the top of the screen to its bottom, and of the light behind the artwork
private let SKY = (top: SIMD3<Float>(0.098, 0.334, 0.76), upper: SIMD3<Float>(0.122, 0.334, 0.80), lower: SIMD3<Float>(0.154, 0.264, 0.788),
                   bottom: SIMD3<Float>(0.12, 0.186, 0.652), light: SIMD3<Float>(0.328, 0.56, 1))
/// Toward the sun; the shader has the same one
private let SUN = simd_normalize(SIMD3<Float>(-0.41, 0.76, 0.51))
/// How far from the artwork's middle things are that cast shadows, in points, and the side of the map of shadows, in pixels
private let CAST_REACH: Float = 460
private let CAST_SIDE = 1024
private let CAST_FORMAT = MTLPixelFormat.depth16Unorm
private let GRAIN_SIDE = 512
private let GRAIN_FORMAT = MTLPixelFormat.rgba8Unorm
/// Between two samples of a blur, in pixels of its picture
private let SHADE_BLUR: Float = 1.3

/// What a scene shows at one moment, from the farthest item to the nearest. Lengths are in points; the origin is the
/// middle of the artwork's area, y points up and z toward the viewer.
struct GlassFrame {
    enum Item {
        case body(GlassBody)
        case figures(GlassFigures)
        case lights([GlassLight])
        case line(GlassLine)
    }

    var items: [Item] = []
    /// Up to four of them light the bodies
    var lamps: [GlassLamp] = []

    mutating func add(_ body: GlassBody) { items.append(.body(body)) }
    mutating func add(_ bodies: [GlassBody]) { items.append(contentsOf: bodies.map(Item.body)) }
    mutating func add(_ figures: GlassFigures) { items.append(.figures(figures)) }
    mutating func add(_ lights: [GlassLight]) { items.append(.lights(lights)) }
    mutating func add(_ light: GlassLight) { items.append(.lights([light])) }
    mutating func add(_ line: GlassLine) { items.append(.line(line)) }

    /// Adds all that `frame` has, with its places given in the space of `pose`
    mutating func add(_ frame: GlassFrame, at pose: GlassPose) {
        items += frame.items.map { item in
            switch item {
            case .body(var body):
                body.pose = pose.placing(body.pose)
                return .body(body)
            case .figures(var figures):
                figures.pose = pose.placing(figures.pose)
                return .figures(figures)
            case .lights(let lights):
                return .lights(lights.map { $0.placed(in: pose) })
            case .line(var line):
                line.points = line.points.map(pose.point)
                return .line(line)
            }
        }
        lamps += frame.lamps.map { GlassLamp(position: pose.point($0.position), reach: $0.reach, color: $0.color, strength: $0.strength) }
    }
}

/// A light inside the scene, such as a flame, that colors the bodies around it
struct GlassLamp {
    var position: SIMD3<Float>
    /// How far its light goes
    var reach: Float
    var color: SIMD3<Float>
    var strength: Float = 1
}

/// Where a thing stands, how it is turned and how large it is
struct GlassPose {
    var position = SIMD3<Float>.zero
    var rotation = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    var scale: Float = 1

    /// Angles in degrees: `yaw` turns the right side away, `pitch` tips the top toward the viewer, `roll` turns
    /// counter-clockwise on the screen
    init(_ position: SIMD3<Float> = .zero, yaw: Float = 0, pitch: Float = 0, roll: Float = 0, scale: Float = 1) {
        self.position = position
        self.scale = scale
        let degrees = Float.pi / 180
        rotation = simd_quatf(angle: roll * degrees, axis: SIMD3(0, 0, 1))
            * simd_quatf(angle: pitch * degrees, axis: SIMD3(1, 0, 0))
            * simd_quatf(angle: yaw * degrees, axis: SIMD3(0, 1, 0))
    }

    /// A pose given in this one's own space, moved into the space this one is in
    func placing(_ pose: GlassPose) -> GlassPose {
        var placed = GlassPose(point(pose.position))
        placed.rotation = rotation * pose.rotation
        placed.scale = scale * pose.scale
        return placed
    }

    func point(_ local: SIMD3<Float>) -> SIMD3<Float> { position + rotation.act(local * scale) }

    fileprivate var matrix: simd_float4x4 {
        var matrix = simd_float4x4(rotation)
        for column in 0..<3 { matrix[column] *= scale }
        matrix.columns.3 = SIMD4(position, 1)
        return matrix
    }
}

/// Where a logo's edge gives its color, in shares of the logo's radius
private let LOGO_EDGE: ClosedRange<Float> = 0.78...0.92

/// The colors of a matte body
struct GlassTint {
    var light: SIMD3<Float>
    var dark: SIMD3<Float>
    /// In the folds of the grain
    var edge: SIMD3<Float>

    static let blue = GlassTint(light: SIMD3(0.16, 0.56, 0.98), dark: SIMD3(0.02, 0.30, 0.86), edge: SIMD3(0.02, 0.20, 0.66))
    static let green = GlassTint(light: SIMD3(0.36, 0.74, 0.42), dark: SIMD3(0.12, 0.54, 0.28), edge: SIMD3(0.06, 0.36, 0.20))
    static let red = GlassTint(light: SIMD3(0.92, 0.36, 0.32), dark: SIMD3(0.78, 0.16, 0.17), edge: SIMD3(0.54, 0.08, 0.10))
    static let gold = GlassTint(light: SIMD3(1, 0.80, 0.24), dark: SIMD3(0.95, 0.64, 0.08), edge: SIMD3(0.72, 0.42, 0.04))
    static let fir = GlassTint(light: SIMD3(0.19, 0.57, 0.28), dark: SIMD3(0.045, 0.365, 0.19), edge: SIMD3(0.01, 0.21, 0.12))
    /// The deep of a fir between its twigs
    static let bough = GlassTint(light: SIMD3(0.07, 0.36, 0.22), dark: SIMD3(0.01, 0.22, 0.15), edge: SIMD3(0.01, 0.15, 0.10))
    static let wood = GlassTint(light: SIMD3(0.80, 0.53, 0.32), dark: SIMD3(0.50, 0.28, 0.14), edge: SIMD3(0.37, 0.19, 0.09))
    static let sugar = GlassTint(light: SIMD3(1, 0.99, 0.97), dark: SIMD3(0.84, 0.88, 0.96), edge: SIMD3(0.66, 0.72, 0.86))
    static let pearl = GlassTint(light: SIMD3(0.95, 0.98, 1), dark: SIMD3(0.36, 0.50, 0.68), edge: SIMD3(0.36, 0.50, 0.68))
    static let brass = GlassTint(light: SIMD3(1, 0.87, 0.55), dark: SIMD3(0.62, 0.42, 0.15), edge: SIMD3(0.50, 0.32, 0.10))
    static let silver = GlassTint(light: SIMD3(0.80, 0.84, 0.91), dark: SIMD3(0.34, 0.39, 0.52), edge: SIMD3(0.34, 0.39, 0.52))
    /// With a deep shade, which shows how it swells
    static let snow = GlassTint(light: SIMD3(0.97, 0.985, 1), dark: SIMD3(0.68, 0.80, 1), edge: SIMD3(0.58, 0.71, 1))
    static let clear = GlassTint(light: SIMD3(0.93, 0.97, 1), dark: SIMD3(0.66, 0.76, 1), edge: SIMD3(0.72, 0.82, 1))
}

extension GlassTint {
    /// The color a round logo has along its edge, for a rim around it, or nil where the logo is transparent there
    init?(edgeOf logo: CGImage) {
        let side = 32, middle = Float(side - 1) / 2
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let isDrawn = pixels.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.interpolationQuality = .high
            context.draw(logo, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        guard isDrawn else { return nil }
        let sum = (0..<side * side).reduce(SIMD4<Float>.zero) { sum, index in
            let distance = length(SIMD2(Float(index % side), Float(index / side)) - middle) * 2 / Float(side)
            guard LOGO_EDGE.contains(distance) else { return sum }
            return sum + SIMD4((0..<4).map { Float(pixels[index * 4 + $0]) / 255 })
        }
        guard sum.w > 1 else { return nil }
        let color = SIMD3(sum.x, sum.y, sum.z) / sum.w, white = SIMD3<Float>(1, 1, 1)
        self.init(light: mix(color, white, t: 0.62), dark: mix(color, white, t: 0.08), edge: color * 0.8)
    }
}

/// What a body is made of. Metal, wrapping foil and pearl mirror the sky a little: the look of the rest is in the grain and
/// in how light spreads on it.
struct GlassSurface {
    /// The tiles that the shader draws, in its order
    fileprivate enum Grain: Int, CaseIterable { case plaster, snow, needles, weave, wood, rock, drift, wax, foil, print }
    /// Laid from three sides, running down around the upright axis, or not there at all
    fileprivate enum Wrap: Float { case sides, slope, none }
    /// Foil has a print of snowflakes on it, pearl shimmers in all colors, light goes through wax, needles are darker at
    /// their roots, a tile is as flat as the icons in the app's settings, silver is polished, clear is a thin wall of clear glass,
    /// and a pane is a flat piece of glass in one color
    fileprivate enum Finish: Float { case matt, metal, foil, pearl, wax, needles, tile, silver, silk, clear, pane }

    fileprivate let grain: Grain
    /// The points a tile takes
    fileprivate let tile: Float
    fileprivate let relief: Float
    /// How much the color differs along the grain
    fileprivate let tone: Float
    /// How far light gets into it
    fileprivate var softness: Float = 0.1
    fileprivate var wrap = Wrap.sides
    /// How much of the edge's color is in the folds of its mesh, whose normals are as long as a place is open
    fileprivate var folds: Float = 0
    /// How high drifts rise on it, in points
    fileprivate var drift: Float = 0
    /// How bright the wide soft highlight on it is
    fileprivate var sheen: Float = 0
    fileprivate var finish = Finish.matt

    static let paint = GlassSurface(grain: .plaster, tile: 90, relief: 0.5, tone: 0.10)
    /// What the logo's coin on the wallet's first screen is made of
    static let enamel = GlassSurface(grain: .plaster, tile: 90, relief: 0, tone: 0, wrap: .none)
    /// Smooth fresh snow, with a blue shade in the folds between its swells
    static let snow = GlassSurface(grain: .snow, tile: 60, relief: 0.8, tone: 0.03, softness: 0.45, folds: 1, drift: 1.2)
    static let bough = GlassSurface(grain: .needles, tile: 92, relief: 1.7, tone: 0.40, softness: 0.25, wrap: .slope)
    static let needles = GlassSurface(grain: .plaster, tile: 46, relief: 0, tone: 0, softness: 0.35, finish: .needles)
    /// Thin cloth, on whose front a picture is printed
    static let silk = GlassSurface(grain: .weave, tile: 11, relief: 0.10, tone: 0, softness: 0.5, finish: .silk)
    static let wood = GlassSurface(grain: .wood, tile: 70, relief: 0.6, tone: 0.24, wrap: .slope, folds: 1)
    static let ice = GlassSurface(grain: .rock, tile: 300, relief: 0.7, tone: 0.10, softness: 0.12)
    /// From the tint's light color at the top to the dark one at the bottom, just as they are
    static let tile = GlassSurface(grain: .plaster, tile: 90, relief: 0, tone: 0, finish: .tile)
    /// Of what is behind it, only the sky shows through it
    static let pane = GlassSurface(grain: .plaster, tile: 90, relief: 0, tone: 0, finish: .pane)
    /// Wrapping paper of a box
    static let foil = GlassSurface(grain: .foil, tile: 38, relief: 4.2, tone: 0, finish: .foil)
    /// The same foil around a large box, on which its folds are wider
    static let wrapping = GlassSurface(grain: .foil, tile: 70, relief: 1.1, tone: 0, finish: .foil)
    static let pearl = GlassSurface(grain: .foil, tile: 60, relief: 0.25, tone: 0, finish: .pearl)
    static let lacquer = GlassSurface(grain: .plaster, tile: 90, relief: 0.12, tone: 0.04, softness: 0.15, sheen: 0.34)
    static let brass = GlassSurface(grain: .plaster, tile: 90, relief: 0.12, tone: 0, finish: .metal)
    static let silver = GlassSurface(grain: .plaster, tile: 90, relief: 0, tone: 0, finish: .silver)
    static let wax = GlassSurface(grain: .wax, tile: 130, relief: 0.8, tone: 0.10, softness: 0.75, finish: .wax)
    /// The wall of a glass ball. It goes after all that is seen through it and hides nothing.
    static let clear = GlassSurface(grain: .plaster, tile: 90, relief: 0, tone: 0, wrap: .none, finish: .clear)

    fileprivate var isClear: Bool { finish == .clear }
}

/// Makes a body more and more transparent from the place `end` in its own space to `start`, down to `opacity`
struct GlassFade {
    let start: SIMD2<Float>
    let end: SIMD2<Float>
    let opacity: Float
}

struct GlassBody {
    let mesh: GlassMesh
    var pose = GlassPose()
    var tint: GlassTint
    var surface = GlassSurface.paint
    /// How much longer the mesh is along its own axes; its rounded ends keep their shape
    var stretch = SIMD3<Float>.zero
    var opacity: Float = 1
    /// From 0 to 1, how much the body shines by itself
    var light: Float = 0
    /// The scale at rest of a body that grows, so that its grain grows with it
    var restScale: Float?
    /// A picture from -1 to 1 of the mesh's own space: a round one on both faces of an enamel coin, or a white one on silk
    var picture: MTLTexture?
    var castsShadow = true
    var fade: GlassFade?
}

/// A shape of light facing the viewer; matches `GlassLight` in `Glass.metal`
struct GlassLight {
    enum Kind: Float { case dot, ring, glow, flame, ray, flake }

    private var place: SIMD4<Float>
    private var color: SIMD4<Float>
    private var shape: SIMD4<Float>

    /// A snowflake, turned in its plane by `turn` and tumbling over an axis across it at the angle `axis`, all in radians
    init(flakeAt position: SIMD3<Float>, size: Float, opacity: Float, turn: Float, tumble: Float, axis: Float) {
        place = SIMD4(position, size / 2)
        color = SIMD4(1, 1, 1, opacity)
        shape = SIMD4(Kind.flake.rawValue, turn, tumble, axis)
    }

    /// `size` is the shape's height and width, and the length of a ray; `turn` is in degrees; a flame waves with `time`
    init(_ kind: Kind, at position: SIMD3<Float>, size: Float, color: SIMD3<Float> = SIMD3(1, 1, 1), opacity: Float = 1,
         turn: Float = 0, time: Float = 0, slenderness: Float = 1) {
        place = SIMD4(position, size / 2)
        self.color = SIMD4(color, opacity)
        shape = SIMD4(kind.rawValue, turn * .pi / 180, time, slenderness)
    }

    /// With its place given in the space of `pose`. It keeps facing the viewer.
    func placed(in pose: GlassPose) -> GlassLight {
        var light = self
        light.place = SIMD4(pose.point(SIMD3(place.x, place.y, place.z)), place.w)
        return light
    }
}

/// A glowing line through `points`
struct GlassLine {
    var points: [SIMD3<Float>]
    var width: Float = 3
    var color = SIMD3<Float>(1, 1, 1)
    var glow: Float = 0.5
    var opacity: Float = 1
    /// How much of the opacity the line has at its first point, from where it gathers toward the last one
    var startOpacity: Float = 1
}

/// Draws the recap's matte bodies and their shadows
@MainActor final class GlassRenderer {
    struct Stage {
        /// The screen's size and the middle of the artwork's area on it, y down
        var size: CGSize
        var origin: CGPoint
        /// How far above the origin the light behind the artwork stands
        var haloHeight: CGFloat
        /// Where the page's text starts on the screen, or nil without one
        var copyTop: CGFloat?
        /// Points of the board in a point of the text, which is as large on every page
        var copyScale: Float
        /// How much of everything but the sky shows
        var contentAlpha: CGFloat = 1
    }

    private struct StageUniforms {
        var screen: SIMD4<Float>
        var camera: SIMD4<Float>
        var sky: SIMD4<Float>
        var copy: SIMD4<Float>
        var heaven: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
        var halo: SIMD4<Float>
        var lamps: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
        var cast: simd_float4x4
    }

    private struct BodyUniforms {
        var model: simd_float4x4
        var stretch: SIMD4<Float>
        var light: SIMD4<Float>
        var dark: SIMD4<Float>
        var edge: SIMD4<Float>
        var middle: SIMD4<Float>
        var glow: SIMD4<Float>
        var grain: SIMD4<Float>
        var matter: SIMD4<Float>
        var fade: SIMD4<Float>
    }

    private struct FigureUniforms {
        var model: simd_float4x4
        var rect: SIMD4<Float>
        var light: SIMD4<Float>
        var dark: SIMD4<Float>
        var layer: SIMD4<Float>
    }

    private enum Program: CaseIterable {
        /// `solid` draws bodies that nothing shows through, which lets the GPU skip what they hide
        case sky, solid, body, figure, light, line
        /// The same two for a fir's needles
        case solidNeedles, needles
        case grain
        case shade, blur

        var functions: (vertex: String, fragment: String) {
            switch self {
            case .sky: ("glassSkyVertex", "glassSkyFragment")
            case .solid, .body: ("glassBodyVertex", "glassBodyFragment")
            case .solidNeedles, .needles: ("glassNeedleVertex", "glassNeedleFragment")
            case .figure: ("glassFigureVertex", "glassFigureFragment")
            case .light: ("glassLightVertex", "glassLightFragment")
            case .line: ("glassLineVertex", "glassLineFragment")
            case .grain: ("glassSheetVertex", "glassGrainFragment")
            case .shade: ("glassBodyVertex", "glassShadeFragment")
            case .blur: ("glassSheetVertex", "glassBlurFragment")
            }
        }

        /// Whether it draws an item of the frame on the multisampled canvas, and not a whole picture
        var isInScene: Bool {
            switch self {
            case .sky, .solid, .body, .figure, .light, .line, .solidNeedles, .needles: true
            case .grain, .shade, .blur: false
            }
        }
    }

    static let pixelFormat = GlassCanvas.pixelFormat

    let device: MTLDevice
    let typesetter: GlassTypesetter
    private let queue: MTLCommandQueue
    private let pipelines: [Program: MTLRenderPipelineState]
    private let writingDepth: MTLDepthStencilState
    private let readingDepth: MTLDepthStencilState
    private let sampler: MTLSamplerState
    private let casting: MTLRenderPipelineState
    private let tiling: MTLSamplerState
    private let grains: MTLTexture
    private let cast: MTLTexture
    private let emptyPicture: MTLTexture
    private var canvas: GlassCanvas?

    init?(library: MTLLibrary, fonts: GlassFonts) {
        device = library.device
        guard let queue = device.makeCommandQueue() else { return nil }
        self.queue = queue
        typesetter = GlassTypesetter(queue: queue, fonts: fonts)
        var pipelines: [Program: MTLRenderPipelineState] = [:]
        for program in Program.allCases {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: program.functions.vertex)
            descriptor.fragmentFunction = library.makeFunction(name: program.functions.fragment)
            if program.isInScene {
                descriptor.rasterSampleCount = GlassCanvas.sampleCount
                descriptor.depthAttachmentPixelFormat = GlassCanvas.depthFormat
            }
            let color = descriptor.colorAttachments[0]!
            color.pixelFormat = program == .grain ? GRAIN_FORMAT : Self.pixelFormat
            color.isBlendingEnabled = program != .solid && program != .solidNeedles
            color.sourceRGBBlendFactor = .one
            color.sourceAlphaBlendFactor = .one
            color.destinationRGBBlendFactor = .oneMinusSourceAlpha
            color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            guard let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor) else { return nil }
            pipelines[program] = pipeline
        }
        self.pipelines = pipelines

        let depth = MTLDepthStencilDescriptor()
        depth.depthCompareFunction = .lessEqual
        depth.isDepthWriteEnabled = true
        let writingDepth = device.makeDepthStencilState(descriptor: depth)
        depth.isDepthWriteEnabled = false
        let readingDepth = device.makeDepthStencilState(descriptor: depth)
        let sampling = MTLSamplerDescriptor()
        sampling.minFilter = .linear
        sampling.magFilter = .linear
        sampling.mipFilter = .linear
        let casting = MTLRenderPipelineDescriptor()
        casting.vertexFunction = library.makeFunction(name: "glassCastVertex")
        casting.depthAttachmentPixelFormat = CAST_FORMAT
        guard let casting = try? device.makeRenderPipelineState(descriptor: casting),
              let grains = Self.grains(drawnBy: pipelines[.grain]!, on: queue) else { return nil }
        self.casting = casting
        self.grains = grains
        let map = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: CAST_FORMAT, width: CAST_SIDE, height: CAST_SIDE, mipmapped: false)
        map.usage = [.renderTarget, .shaderRead]
        map.storageMode = .private
        let empty = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 1, height: 1, mipmapped: false)
        let sampler = device.makeSamplerState(descriptor: sampling)
        sampling.sAddressMode = .repeat
        sampling.tAddressMode = .repeat
        sampling.maxAnisotropy = 4
        guard let writingDepth, let readingDepth, let sampler, let tiling = device.makeSamplerState(descriptor: sampling),
              let cast = device.makeTexture(descriptor: map),
              let emptyPicture = device.makeTexture(descriptor: empty) else { return nil }
        self.writingDepth = writingDepth
        self.readingDepth = readingDepth
        self.sampler = sampler
        self.tiling = tiling
        self.cast = cast
        self.emptyPicture = emptyPicture
    }

    /// A tile of every grain
    private static func grains(drawnBy program: MTLRenderPipelineState, on queue: MTLCommandQueue) -> MTLTexture? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: GRAIN_FORMAT, width: GRAIN_SIDE, height: GRAIN_SIDE, mipmapped: true)
        descriptor.textureType = .type2DArray
        descriptor.arrayLength = GlassSurface.Grain.allCases.count
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .private
        guard let grains = queue.device.makeTexture(descriptor: descriptor), let commands = queue.makeCommandBuffer() else { return nil }
        for grain in GlassSurface.Grain.allCases {
            let pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = grains
            pass.colorAttachments[0].slice = grain.rawValue
            pass.colorAttachments[0].loadAction = .clear
            pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
            pass.colorAttachments[0].storeAction = .store
            guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }
            var kind = Int32(grain.rawValue)
            encoder.setRenderPipelineState(program)
            encoder.setFragmentBytes(&kind, length: MemoryLayout<Int32>.stride, index: 1)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding()
        }
        let blit = commands.makeBlitCommandEncoder()
        blit?.generateMipmaps(for: grains)
        blit?.endEncoding()
        commands.commit()
        return grains
    }

    /// `image` as a picture to lay on a coin. Nothing writes it once it is made, so any thread can hold it.
    nonisolated func picture(_ image: CGImage) -> MTLTexture? {
        try? MTKTextureLoader(device: device).newTexture(cgImage: image, options: [.SRGB: false, .generateMipmaps: true])
    }

    // MARK: - Drawing

    /// Draws `frame` into `target`, a texture of the stage's size in pixels, and then calls `finish` with the commands
    func draw(_ frame: GlassFrame, on stage: Stage, into target: MTLTexture, finish: (MTLCommandBuffer) -> Void) {
        let pixelsPerPoint = Float(target.width) / Float(stage.size.width)
        guard let canvas = canvas(width: target.width, height: target.height, pixelsPerPoint: pixelsPerPoint),
              let commands = queue.makeCommandBuffer() else { return }
        var uniforms = uniforms(for: frame, on: stage)

        encode(into: canvas.shade, with: commands) { encoder in
            set(&uniforms, with: encoder)
            encoder.setRenderPipelineState(pipelines[.shade]!)
            encoder.setCullMode(.back)
            for case let .body(body) in frame.items where !body.surface.isClear { encodeMesh(of: body, with: encoder) }
        }
        blur(canvas.shade, through: canvas.shadeCopy, step: SHADE_BLUR, with: commands)
        encodeCast(of: frame, with: &uniforms, into: commands)

        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = canvas.color
        pass.colorAttachments[0].resolveTexture = target
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .multisampleResolve
        pass.depthAttachment.texture = canvas.depth
        pass.depthAttachment.loadAction = .clear
        pass.depthAttachment.storeAction = .dontCare
        pass.depthAttachment.clearDepth = 1
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        set(&uniforms, with: encoder)
        encode(frame, over: canvas.shade, isFading: stage.contentAlpha < 1, with: encoder)
        encoder.endEncoding()

        finish(commands)
        commands.commit()
    }

    /// `frame` as a picture of `scale` pixels per point
    func image(of frame: GlassFrame, on stage: Stage, scale: CGFloat) -> CGImage? {
        let width = Int((stage.size.width * scale).rounded()), height = Int((stage.size.height * scale).rounded())
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.pixelFormat, width: width, height: height, mipmapped: false)
        descriptor.usage = .renderTarget
        descriptor.storageMode = .shared
        guard let target = device.makeTexture(descriptor: descriptor) else { return nil }
        var pending: MTLCommandBuffer?
        draw(frame, on: stage, into: target) { pending = $0 }
        guard let pending else { return nil }
        pending.waitUntilCompleted()
        // iOS stops what an app in the background draws, which leaves the picture black
        guard pending.status == .completed else { return nil }
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: info), let data = context.data else { return nil }
        target.getBytes(data, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
        return context.makeImage()
    }

    private func uniforms(for frame: GlassFrame, on stage: Stage) -> StageUniforms {
        let lamps = frame.lamps.prefix(LAMP_COUNT).flatMap { [SIMD4($0.position, max($0.reach, 1)), SIMD4($0.color, $0.strength)] }
        func lamp(_ index: Int) -> SIMD4<Float> { index < lamps.count ? lamps[index] : .zero }
        return StageUniforms(
            screen: SIMD4(Float(stage.size.width), Float(stage.size.height), Float(stage.origin.x), Float(stage.origin.y)),
            camera: SIMD4(EYE_DISTANCE, 0, Float(stage.contentAlpha), 0),
            sky: SIMD4(Float(stage.haloHeight), 0, 0, 0),
            copy: SIMD4(Float(stage.copyTop ?? 0), stage.copyScale, 0, 0),
            heaven: (SIMD4(SKY.top, 1), SIMD4(SKY.upper, 1), SIMD4(SKY.lower, 1), SIMD4(SKY.bottom, 1)), halo: SIMD4(SKY.light, 1),
            lamps: (lamp(0), lamp(1), lamp(2), lamp(3), lamp(4), lamp(5), lamp(6), lamp(7)), cast: Self.castMatrix
        )
    }

    /// From a point to its place on the map of shadows, whose depth grows away from the sun
    private static let castMatrix: simd_float4x4 = {
        let right = simd_normalize(simd_cross(SIMD3(0, 1, 0), SUN)), top = simd_cross(SUN, right), depth = -SUN / 2
        return simd_float4x4(rows: [SIMD4(right, 0), SIMD4(top, 0), SIMD4(depth, 0.5 * CAST_REACH), SIMD4(0, 0, 0, CAST_REACH)] .map { $0 / CAST_REACH })
    }()

    private func encodeCast(of frame: GlassFrame, with uniforms: inout StageUniforms, into commands: MTLCommandBuffer) {
        let pass = MTLRenderPassDescriptor()
        pass.depthAttachment.texture = cast
        pass.depthAttachment.loadAction = .clear
        pass.depthAttachment.clearDepth = 1
        pass.depthAttachment.storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        encoder.setFrontFacing(.counterClockwise)
        encoder.setCullMode(.back)
        encoder.setDepthStencilState(writingDepth)
        encoder.setRenderPipelineState(casting)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<StageUniforms>.stride, index: 1)
        for case let .body(body) in frame.items where body.light == 0 && body.castsShadow { encodeMesh(of: body, isWhole: true, with: encoder) }
        encoder.endEncoding()
    }

    private func set(_ uniforms: inout StageUniforms, with encoder: MTLRenderCommandEncoder) {
        encoder.setFrontFacing(.counterClockwise)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<StageUniforms>.stride, index: 1)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<StageUniforms>.stride, index: 0)
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.setFragmentSamplerState(tiling, index: 1)
        encoder.setFragmentTexture(grains, index: 1)
        encoder.setFragmentTexture(cast, index: 2)
        encoder.setVertexTexture(grains, index: 0)
        encoder.setVertexTexture(cast, index: 1)
        encoder.setVertexSamplerState(tiling, index: 0)
    }

    // MARK: - Whole pictures

    private func encode(into target: MTLTexture, with commands: MTLCommandBuffer, drawing: (MTLRenderCommandEncoder) -> Void) {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        drawing(encoder)
        encoder.endEncoding()
    }

    /// Covers `target` with what `program` makes of `sources`
    private func encode(_ program: Program, of sources: [MTLTexture], into target: MTLTexture, step: SIMD2<Float> = .zero,
                        with commands: MTLCommandBuffer) {
        encode(into: target, with: commands) { encoder in
            var step = step
            encoder.setRenderPipelineState(pipelines[program]!)
            encoder.setFragmentSamplerState(sampler, index: 0)
            encoder.setFragmentBytes(&step, length: MemoryLayout<SIMD2<Float>>.stride, index: 1)
            for (index, source) in sources.enumerated() { encoder.setFragmentTexture(source, index: index) }
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }
    }

    private func blur(_ picture: MTLTexture, through copy: MTLTexture, step: Float, with commands: MTLCommandBuffer) {
        encode(.blur, of: [picture], into: copy, step: SIMD2(step / Float(picture.width), 0), with: commands)
        encode(.blur, of: [copy], into: picture, step: SIMD2(0, step / Float(picture.height)), with: commands)
    }

    // MARK: - Items

    private func encode(_ frame: GlassFrame, over shade: MTLTexture, isFading: Bool, with encoder: MTLRenderCommandEncoder) {
        encoder.setDepthStencilState(readingDepth)
        encoder.setRenderPipelineState(pipelines[.sky]!)
        encoder.setFragmentTexture(shade, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        for item in frame.items {
            switch item {
            case let .body(body): encode(body, isFading: isFading, with: encoder)
            case let .figures(figures): encode(figures, with: encoder)
            case let .lights(lights): encode(lights, with: encoder)
            case let .line(line): encode(line, with: encoder)
            }
        }
    }

    private func encode(_ body: GlassBody, isFading: Bool, with encoder: MTLRenderCommandEncoder) {
        let isClear = body.surface.isClear, isSolid = !isFading && !isClear && body.opacity == 1 && body.fade == nil
        let program: Program = body.surface.finish == .needles ? isSolid ? .solidNeedles : .needles : isSolid ? .solid : .body
        encoder.setDepthStencilState(isClear ? readingDepth : writingDepth)
        encoder.setFragmentTexture(body.picture ?? emptyPicture, index: 0)
        encoder.setRenderPipelineState(pipelines[program]!)
        encoder.setCullMode(.back)
        encodeMesh(of: body, with: encoder)
        encoder.setCullMode(.none)
    }

    /// Leaves out what is on the body's far side from the viewer, unless it `isWhole`
    private func encodeMesh(of body: GlassBody, isWhole: Bool = false, with encoder: MTLRenderCommandEncoder) {
        guard body.opacity > 0, body.pose.scale > 0 else { return }
        let reach = (body.mesh.reach + max(body.stretch.x, body.stretch.y) / 2) * body.pose.scale
        var uniforms = BodyUniforms(
            model: body.pose.matrix, stretch: SIMD4(body.stretch, body.pose.scale), light: SIMD4(body.tint.light, 0),
            dark: SIMD4(body.tint.dark, reach), edge: SIMD4(body.tint.edge, body.opacity),
            middle: SIMD4(body.pose.position, body.picture == nil ? 0 : 1), glow: SIMD4(body.light, 0, body.surface.sheen, body.surface.finish.rawValue),
            grain: SIMD4(Float(body.surface.grain.rawValue), (body.restScale ?? body.pose.scale) / body.pose.scale / body.surface.tile, body.surface.relief, body.surface.tone),
            matter: SIMD4(body.surface.softness, body.surface.folds, body.surface.wrap.rawValue, body.surface.drift),
            fade: body.fade.map { fade in
                let way = fade.end - fade.start, slope = way / simd_length_squared(way)
                return SIMD4(lowHalf: slope, highHalf: SIMD2(-simd_dot(fade.start, slope), fade.opacity))
            } ?? SIMD4(0, 0, 1, 1)
        )
        encoder.setVertexBuffer(body.mesh.vertices, offset: 0, index: 0)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<BodyUniforms>.stride, index: 2)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<BodyUniforms>.stride, index: 1)
        let mesh = body.mesh, parts = isWhole ? [0..<mesh.indexCount] : mesh.parts(seenFrom: body.pose.rotation.inverse.act(SIMD3(0, 0, 1)))
        for part in parts {
            encoder.drawIndexedPrimitives(type: .triangle, indexCount: part.count, indexType: .uint32,
                                          indexBuffer: body.mesh.indices, indexBufferOffset: part.lowerBound * MemoryLayout<UInt32>.stride)
        }
    }

    private func encode(_ figures: GlassFigures, with encoder: MTLRenderCommandEncoder) {
        guard figures.opacity > 0, figures.pose.scale > 0 else { return }
        encoder.setRenderPipelineState(pipelines[.figure]!)
        encoder.setDepthStencilState(readingDepth)
        // Every glyph's shadow lies under all the glyphs, and their sides under all the faces
        var layers = [SIMD4<Float>(2, 0, figures.depth > 0 ? FIGURE_RELIEF : 0, 0)]
        if figures.depth > 0 {
            for slice in 1...FIGURE_SLICES { layers.insert(SIMD4(1, Float(slice) / Float(FIGURE_SLICES), 0, 0), at: 0) }
            layers.insert(SIMD4(0, 1, 0, 0), at: 0)
        }
        for layer in layers {
            for glyph in figures.text.glyphs {
                var uniforms = FigureUniforms(
                    model: figures.pose.matrix, rect: glyph.rect, light: SIMD4(figures.light, figures.opacity * glyph.opacity),
                    dark: SIMD4(figures.dark, figures.depth), layer: layer
                )
                encoder.setVertexBytes(&uniforms, length: MemoryLayout<FigureUniforms>.stride, index: 2)
                encoder.setFragmentBytes(&uniforms, length: MemoryLayout<FigureUniforms>.stride, index: 1)
                encoder.setFragmentTexture(glyph.texture, index: 0)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            }
        }
    }

    private func encode(_ lights: [GlassLight], with encoder: MTLRenderCommandEncoder) {
        guard !lights.isEmpty, let buffer = device.makeBuffer(bytes: lights, length: lights.count * MemoryLayout<GlassLight>.stride) else { return }
        encoder.setRenderPipelineState(pipelines[.light]!)
        encoder.setDepthStencilState(readingDepth)
        encoder.setVertexBuffer(buffer, offset: 0, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: lights.count)
    }

    private func encode(_ line: GlassLine, with encoder: MTLRenderCommandEncoder) {
        guard line.points.count > 1 else { return }
        let reach = line.width * 3.5
        var strip: [SIMD4<Float>] = []
        strip.reserveCapacity(line.points.count * 4)
        for (index, point) in line.points.enumerated() {
            let ahead = line.points[min(index + 1, line.points.count - 1)] - line.points[max(index - 1, 0)]
            let side = simd_normalize(SIMD2(-ahead.y, ahead.x)) * reach
            for direction in [Float(1), -1] {
                strip.append(SIMD4(point + SIMD3(side * direction, 0), direction))
                strip.append(SIMD4(Float(index) / Float(line.points.count - 1), 0, 0, 0))
            }
        }
        guard let buffer = device.makeBuffer(bytes: strip, length: strip.count * MemoryLayout<SIMD4<Float>>.stride) else { return }
        var style = SIMD4<Float>(line.width / 2 / reach, line.glow, line.opacity, line.startOpacity), color = SIMD4(line.color, 1)
        encoder.setRenderPipelineState(pipelines[.line]!)
        encoder.setDepthStencilState(readingDepth)
        encoder.setVertexBuffer(buffer, offset: 0, index: 0)
        encoder.setFragmentBytes(&style, length: MemoryLayout<SIMD4<Float>>.stride, index: 1)
        encoder.setFragmentBytes(&color, length: MemoryLayout<SIMD4<Float>>.stride, index: 2)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: line.points.count * 2)
    }

    /// The canvas, kept for the next frame of the same size
    private func canvas(width: Int, height: Int, pixelsPerPoint: Float) -> GlassCanvas? {
        if let canvas, canvas.width == width, canvas.height == height { return canvas }
        canvas = GlassCanvas(width: width, height: height, pixelsPerPoint: pixelsPerPoint, device: device)
        return canvas
    }
}
