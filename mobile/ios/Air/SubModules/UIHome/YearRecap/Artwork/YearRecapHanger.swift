import Metal
import simd

/// The outline of an ornament's cap with a flared rim, for a radius of 1
private let CAP_PROFILE: [SIMD2<Float>] = [SIMD2(0, 0), SIMD2(0.7, 0), SIMD2(1, 0.6), SIMD2(1, 0.72), SIMD2(0.86, 0.8), SIMD2(0.84, 1.2),
                                           SIMD2(0.76, 1.36), SIMD2(0.5, 1.42), SIMD2(0, 1.44)]
private let CAP_FLUTES: Float = 12

/// The brass cap and the eyelet that ornaments hang by
@MainActor struct YearRecapHanger {
    private let cap: GlassMesh
    private let eyelet: GlassMesh

    init?(device: MTLDevice) {
        let cap = GlassMesh.sculpture(GlassMesh.smooth(CAP_PROFILE, steps: 4), device: device) { point, angle in
            SIMD2(point.x * (1 + 0.06 * smoothstep(0.6, 0.9, point.x) * cos(CAP_FLUTES * angle)), point.y)
        }
        guard let cap, let eyelet = GlassMesh.ring(width: 0.36, depth: 0.36, device: device) else { return nil }
        self.cap = cap
        self.eyelet = eyelet
    }

    /// The cap of an ornament at `pose`, standing at `height` over its middle
    func cap(on pose: GlassPose, at height: Float, radius: Float) -> GlassBody {
        GlassBody(mesh: cap, pose: pose.placing(GlassPose(SIMD3(0, height, 0), scale: radius)), tint: .brass, surface: .brass)
    }

    /// The eyelet of an ornament at `pose`, its middle at `height` over the ornament's
    func eyelet(on pose: GlassPose, at height: Float, radius: Float) -> GlassBody {
        GlassBody(mesh: eyelet, pose: pose.placing(GlassPose(SIMD3(0, height, 0), scale: radius)), tint: .brass, surface: .brass)
    }
}
