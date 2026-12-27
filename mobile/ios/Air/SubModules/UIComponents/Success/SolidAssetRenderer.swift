import CoreGraphics
import Metal
import simd

/// Draws an asset's picture as a solid of the wallet logo's make, a coin or a rounded tile as the picture is, whose
/// sides narrow a little toward a nearly flat edge
final class SolidAssetRenderer {
    /// A rounded square, its corners' radius a share of its half-width, 1 for a disc, and how thick it is in the middle,
    /// in half-widths each side
    struct Shape {
        var corner: Float
        var halfThickness: Float

        /// How far a point, in half-widths from the middle, lies outside the outline, or inside it if negative
        func distanceOutside(_ point: SIMD2<Float>) -> Float {
            let over = simd_abs(point) - (1 - corner)
            return simd_length(simd_max(over, .zero)) + min(max(over.x, over.y), 0) - corner
        }

        /// How far the outline, inset by `inset`, reaches from the middle toward `direction`, in half-widths
        func reach(toward direction: SIMD2<Float>, inset: Float = 0) -> (distance: Float, normal: SIMD2<Float>) {
            let half = 1 - inset
            let radius = max(corner - inset, 0)
            let straight = half - radius
            let along = simd_abs(direction)
            let sign = SIMD2<Float>(direction.x < 0 ? -1 : 1, direction.y < 0 ? -1 : 1)
            // On a straight side
            let toSide = half / max(along.x, along.y, 1e-6)
            if min(along.x, along.y) * toSide <= straight {
                let normal = along.x >= along.y ? SIMD2<Float>(sign.x, 0) : SIMD2<Float>(0, sign.y)
                return (toSide, normal)
            }
            // On a corner's arc, the far crossing of the ray with its circle
            let center = SIMD2<Float>(repeating: straight)
            let towardCenter = simd_dot(along, center)
            let distance = towardCenter + sqrt(max(towardCenter * towardCenter - simd_length_squared(center)
                + radius * radius, 0))
            let normal = simd_normalize(along * distance - center)
            return (distance, normal * sign)
        }
    }

    /// The picture that lies on both faces of the solid, and the solid's shape. A flat one is the picture as it is, of
    /// no thickness, its clear parts showing what lies behind.
    struct Picture {
        let shape: Shape
        let isFlat: Bool
        fileprivate let texture: MTLTexture
        fileprivate let vertexBuffer: MTLBuffer
        fileprivate let indexBuffer: MTLBuffer
        fileprivate let indexCount: Int
    }

    /// A solid as one frame draws it: its picture, turned `angle` radians about its upright axis, its middle at
    /// `center` and its half-width as it faces the viewer `halfSize` across and up, both in halves of the canvas from
    /// its middle. Of several, each is drawn whole over the ones before it, as `layer` of `layers` from the bottom.
    struct Placement {
        let picture: Picture
        let angle: Double
        let center: SIMD2<Float>
        let halfSize: SIMD2<Float>
        let layer: Int
        let layers: Int
    }

    /// Matches `SolidAssetUniforms` in `SolidAsset.metal`: one `float4x4` and three `float4`, 112 bytes
    private struct Uniforms {
        var rotation: simd_float4x4
        /// `y`: the camera's distance in the solid's half-widths; `z`: how far the solid has turned from facing the
        /// viewer, from 0 to 1; `w`: its corners' radius
        var placement: SIMD4<Float>
        /// `xy`: the solid's middle, `zw`: its half-width across and up, in halves of the canvas
        var frame: SIMD4<Float>
        /// `x`: where the solid's share of depth starts, `y`: how much of it the solid has
        var layer: SIMD4<Float>
    }

    /// In the solid's half-widths, which sets how much nearer and larger one side of the turned solid looks
    private static let cameraDistance: Float = 5

    let device: MTLDevice
    let sampleCount: Int
    private let pipeline: MTLRenderPipelineState
    private let flatPipeline: MTLRenderPipelineState
    private let flatDepthState: MTLDepthStencilState
    private let queue: MTLCommandQueue
    private let depthState: MTLDepthStencilState
    private let sampler: MTLSamplerState

    init?(device: MTLDevice) {
        guard let library = try? device.makeDefaultLibrary(bundle: .module) else { return nil }
        self.device = device
        sampleCount = device.supportsTextureSampleCount(4) ? 4 : 1

        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "solidAssetVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "solidAssetFragment")
        descriptor.rasterSampleCount = sampleCount
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        descriptor.depthAttachmentPixelFormat = .depth32Float
        let flatDescriptor = MTLRenderPipelineDescriptor()
        flatDescriptor.vertexFunction = descriptor.vertexFunction
        flatDescriptor.fragmentFunction = library.makeFunction(name: "solidAssetFlatFragment")
        flatDescriptor.rasterSampleCount = sampleCount
        flatDescriptor.depthAttachmentPixelFormat = .depth32Float
        // Over what the solids have drawn, its colors premultiplied by its alpha
        let flatColor: MTLRenderPipelineColorAttachmentDescriptor = flatDescriptor.colorAttachments[0]
        flatColor.pixelFormat = .bgra8Unorm
        flatColor.isBlendingEnabled = true
        flatColor.sourceRGBBlendFactor = .one
        flatColor.sourceAlphaBlendFactor = .one
        flatColor.destinationRGBBlendFactor = .oneMinusSourceAlpha
        flatColor.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        // Behind a nearer solid it hides, and leaves the depth to the solids, as the clear parts of it show through
        let flatDepthDescriptor = MTLDepthStencilDescriptor()
        flatDepthDescriptor.depthCompareFunction = .less
        flatDepthDescriptor.isDepthWriteEnabled = false
        let depthDescriptor = MTLDepthStencilDescriptor()
        depthDescriptor.depthCompareFunction = .less
        depthDescriptor.isDepthWriteEnabled = true
        let samplerDescriptor = MTLSamplerDescriptor()
        samplerDescriptor.minFilter = .linear
        samplerDescriptor.magFilter = .linear
        samplerDescriptor.mipFilter = .linear
        samplerDescriptor.sAddressMode = .clampToEdge
        samplerDescriptor.tAddressMode = .clampToEdge
        // The picture stays sharp as the solid turns edge on
        samplerDescriptor.maxAnisotropy = 8

        guard let queue = device.makeCommandQueue(),
              let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor),
              let flatPipeline = try? device.makeRenderPipelineState(descriptor: flatDescriptor),
              let depthState = device.makeDepthStencilState(descriptor: depthDescriptor),
              let flatDepthState = device.makeDepthStencilState(descriptor: flatDepthDescriptor),
              let sampler = device.makeSamplerState(descriptor: samplerDescriptor)
        else { return nil }
        self.queue = queue
        self.pipeline = pipeline
        self.flatPipeline = flatPipeline
        self.depthState = depthState
        self.flatDepthState = flatDepthState
        self.sampler = sampler
    }

    /// The picture fills the solid, its shape as wide as the image, or lies flat without one
    func makePicture(from image: CGImage, shape: Shape?) -> Picture? {
        let (width, height) = (image.width, image.height)
        let bytesPerRow = width * 4
        guard width > 0, height > 0 else { return nil }
        // Redrawn as 8 bits to a channel, blue first, as the screen's own wide colors may have more
        var pixels = [UInt8](repeating: 0, count: bytesPerRow * height)
        let isDrawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: bytesPerRow,
                space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: true
        )
        let (vertices, indices) = shape.map { Self.makeGeometry(for: $0) } ?? Self.makeFlatGeometry()
        guard isDrawn, let texture = device.makeTexture(descriptor: descriptor), let command = queue.makeCommandBuffer(),
              let encoder = command.makeBlitCommandEncoder(),
              let vertexBuffer = device.makeBuffer(bytes: vertices,
                                                   length: MemoryLayout<Float>.stride * vertices.count),
              let indexBuffer = device.makeBuffer(bytes: indices,
                                                  length: MemoryLayout<UInt32>.stride * indices.count)
        else { return nil }
        texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: pixels,
                        bytesPerRow: bytesPerRow)
        encoder.generateMipmaps(for: texture)
        encoder.endEncoding()
        command.commit()
        return Picture(shape: shape ?? Shape(corner: 0, halfThickness: 0), isFlat: shape == nil, texture: texture,
                       vertexBuffer: vertexBuffer, indexBuffer: indexBuffer, indexCount: indices.count)
    }

    /// Draws the solids in `pass`, each in its own perspective, as one alone would show, and each whole over the ones
    /// before it, in a share of depth of its own. Flat ones come after the solids, the lower first, each over what lies
    /// under it.
    func draw(_ placements: [Placement], in pass: MTLRenderPassDescriptor, presenting drawable: MTLDrawable) {
        guard let command = queue.makeCommandBuffer(),
              let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.setRenderPipelineState(pipeline)
        encoder.setDepthStencilState(depthState)
        encode(placements.filter { !$0.picture.isFlat }, into: encoder)
        encoder.setRenderPipelineState(flatPipeline)
        encoder.setDepthStencilState(flatDepthState)
        encode(placements.filter(\.picture.isFlat).sorted { $0.layer < $1.layer }, into: encoder)
        encoder.endEncoding()
        command.present(drawable)
        command.commit()
    }

    private func encode(_ placements: [Placement], into encoder: MTLRenderCommandEncoder) {
        for placement in placements {
            let picture = placement.picture
            // Lit and shaded only as it turns, so that facing the viewer it is the flat picture
            let turned = 1 - pow(abs(cos(placement.angle)), 6)
            var uniforms = Uniforms(
                rotation: simd_float4x4(simd_quatf(angle: Float(placement.angle), axis: SIMD3(0, 1, 0))),
                placement: SIMD4(0, Self.cameraDistance, Float(turned), picture.shape.corner),
                frame: SIMD4(lowHalf: placement.center, highHalf: placement.halfSize),
                // The later the nearer
                layer: SIMD4(Float(placement.layers - 1 - placement.layer) / Float(placement.layers),
                             1 / Float(placement.layers), 0, 0)
            )
            encoder.setVertexBuffer(picture.vertexBuffer, offset: 0, index: 0)
            encoder.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 1)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            encoder.setFragmentTexture(picture.texture, index: 0)
            encoder.drawIndexedPrimitives(type: .triangle, indexCount: picture.indexCount, indexType: .uint32,
                                          indexBuffer: picture.indexBuffer, indexBufferOffset: 0)
        }
    }

    /// A square of no thickness across the picture, facing the viewer
    private static func makeFlatGeometry() -> ([Float], [UInt32]) {
        // Each corner, then its normal toward the viewer
        let vertices: [Float] = [
            -1, -1, 0, 0, 0, 1,
            1, -1, 0, 0, 0, 1,
            1, 1, 0, 0, 0, 1,
            -1, 1, 0, 0, 0, 1,
        ]
        let indices: [UInt32] = [0, 1, 2, 0, 2, 3]
        return (vertices, indices)
    }

    /// Rings around the z axis, each the outline inset by how far the profile has come in from the edge: from the
    /// middle of the face toward the viewer, over the edge, to the middle of the far face. A vertex is its position and
    /// its normal, 6 floats.
    private static func makeGeometry(for shape: Shape, ringCount: Int = 64,
                                     segmentCount: Int = 128) -> ([Float], [UInt32]) {
        var vertices: [Float] = []
        for ring in 0...ringCount {
            let profile = getProfile(at: Float(ring) / Float(ringCount), halfThickness: shape.halfThickness)
            for segment in 0..<segmentCount {
                let angle = Float(segment) / Float(segmentCount) * 2 * .pi
                let direction = SIMD2(cos(angle), sin(angle))
                let outline = shape.reach(toward: direction, inset: 1 - profile.point.x)
                let point = direction * outline.distance
                let normal = simd_normalize(SIMD3(profile.normal.x * outline.normal, profile.normal.y))
                vertices += [point.x, point.y, profile.point.y]
                vertices += [normal.x, normal.y, normal.z]
            }
        }
        var indices: [UInt32] = []
        for ring in 0..<ringCount {
            for segment in 0..<segmentCount {
                let next = (segment + 1) % segmentCount
                let (a, b) = (UInt32(ring * segmentCount + segment), UInt32(ring * segmentCount + next))
                let (c, d) = (a + UInt32(segmentCount), b + UInt32(segmentCount))
                indices += [a, c, b, b, c, d]
            }
        }
        return (vertices, indices)
    }

    /// The outline of the solid's half in (reach, height), from 0 at the middle of one face to 1 at the middle of the
    /// other, the reach in shares of the outline's: the superellipse r^p + |z / halfThickness|^q = 1, whose faces are
    /// flatter and edge fuller than those of an ellipse
    private static func getProfile(at position: Float,
                                   halfThickness: Float) -> (point: SIMD2<Float>, normal: SIMD2<Float>) {
        let (p, q): (Float, Float) = (7, 4)
        // The sine of Float's pi is above 0, which would leave a hole in the middle of the far face
        let (s, c) = (sin(min(position, 1 - position) * .pi), cos(position * .pi))
        let point = SIMD2(pow(s, 2 / p), copysign(pow(abs(c), 2 / q), c) * halfThickness)
        let slope = SIMD2(p * pow(point.x, p - 1),
                          copysign(q * pow(abs(point.y / halfThickness), q - 1) / halfThickness, c))
        return (point, simd_normalize(slope))
    }
}
