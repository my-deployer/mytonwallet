import Metal

private let SAMPLE_COUNT = 4
/// How many points of the screen a pixel of the shade takes
private let SHADE_STEP = 4

/// The textures a frame goes through on its way to the screen, all made for one size of it
@MainActor final class GlassCanvas {
    static let sampleCount = SAMPLE_COUNT
    static let pixelFormat = MTLPixelFormat.bgra8Unorm
    static let depthFormat = MTLPixelFormat.depth32Float

    let width: Int
    let height: Int
    let color: MTLTexture
    let depth: MTLTexture
    /// The silhouettes of the bodies, and the same number of pixels to blur them with
    let shade: MTLTexture
    let shadeCopy: MTLTexture

    init?(width: Int, height: Int, pixelsPerPoint: Float, device: MTLDevice) {
        func layer(_ format: MTLPixelFormat) -> MTLTexture? {
            let descriptor = MTLTextureDescriptor()
            descriptor.textureType = .type2DMultisample
            descriptor.pixelFormat = format
            descriptor.width = width
            descriptor.height = height
            descriptor.sampleCount = SAMPLE_COUNT
            descriptor.usage = .renderTarget
            descriptor.storageMode = device.supportsFamily(.apple1) ? .memoryless : .private
            return device.makeTexture(descriptor: descriptor)
        }
        func picture(step: Float) -> MTLTexture? {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: Self.pixelFormat, width: max(1, Int(Float(width) / step)), height: max(1, Int(Float(height) / step)), mipmapped: false
            )
            descriptor.usage = [.renderTarget, .shaderRead]
            descriptor.storageMode = .private
            return device.makeTexture(descriptor: descriptor)
        }
        let shadeStep = Float(SHADE_STEP) * pixelsPerPoint
        guard let color = layer(Self.pixelFormat), let depth = layer(Self.depthFormat),
              let shade = picture(step: shadeStep), let shadeCopy = picture(step: shadeStep) else { return nil }
        self.width = width
        self.height = height
        self.color = color
        self.depth = depth
        self.shade = shade
        self.shadeCopy = shadeCopy
    }
}
