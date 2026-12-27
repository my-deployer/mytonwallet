#include <metal_stdlib>
using namespace metal;

// Matches `SolidAssetRenderer.Uniforms`: one float4x4 and three float4, 112 bytes
struct SolidAssetUniforms {
    float4x4 rotation;  // Model to view
    float4 placement;   // y: the camera's distance in its half-widths; z: how far it has turned from facing the viewer,
                        // from 0 to 1; w: its corners' radius, 1 for a disc
    float4 frame;       // xy: the solid's middle, zw: its half-width across and up, in halves of the canvas
    float4 layer;       // x: where the solid's share of depth starts, y: how much of it the solid has
};

struct SolidAssetVertexOut {
    float4 position [[position]];
    float3 modelPosition;
    float3 modelNormal;
    float3 viewPosition;
};

vertex SolidAssetVertexOut solidAssetVertex(
    uint vertexID [[vertex_id]],
    const device packed_float3 *vertices [[buffer(0)]],
    constant SolidAssetUniforms &u [[buffer(1)]]
) {
    SolidAssetVertexOut out;
    out.modelPosition = vertices[vertexID * 2];
    out.modelNormal = vertices[vertexID * 2 + 1];
    out.viewPosition = (u.rotation * float4(out.modelPosition, 1.0)).xyz;
    // What lies in the plane of the solid's middle keeps its size, what is nearer grows, in the solid's own
    // perspective about its middle
    float w = 1.0 - out.viewPosition.z / u.placement.y;
    // Of several solids, each lies whole over the ones before it, in a share of depth of its own, and within it what
    // is nearer covers what is farther, up to 5 half-widths either side of the middle
    float depth = u.layer.x + (0.5 - out.viewPosition.z * 0.1) * u.layer.y;
    out.position = float4(out.viewPosition.xy * u.frame.zw + u.frame.xy * w, depth * w, w);
    return out;
}

// How far the outline reaches from the middle toward `direction`, in half-widths: a rounded square whose corners'
// radius is `corner`, 1 for a disc
static float getReach(float2 direction, float corner) {
    float2 along = abs(direction);
    float straight = 1.0 - corner;
    float toSide = 1.0 / max(max(along.x, along.y), 1e-6);
    if (min(along.x, along.y) * toSide <= straight) {
        return toSide;
    }
    float2 center = float2(straight);
    float towardCenter = dot(along, center);
    return towardCenter + sqrt(max(towardCenter * towardCenter - dot(center, center) + corner * corner, 0.0));
}

// The asset's picture on both faces and its own color, deeper, around the edge, lit as the logo's coin is. Facing the
// viewer, the solid is the picture itself, so it can stand in for the picture before and after its turns.
fragment float4 solidAssetFragment(
    SolidAssetVertexOut in [[stage_in]],
    constant SolidAssetUniforms &u [[buffer(0)]],
    texture2d<float> picture [[texture(0)]],
    sampler pictureSampler [[sampler(0)]]
) {
    // Both faces carry the picture the right way round
    float facing = in.modelPosition.z < 0.0 ? -1.0 : 1.0;
    float2 point = float2(in.modelPosition.x * facing, in.modelPosition.y);
    float radius = length(point);
    float2 direction = radius > 0.0001 ? point / radius : float2(0.0);
    // A face lies nearer than the solid's middle and shows a little larger, so each of its points takes the picture's
    // pixel that shows there as the solid faces the viewer, up to the outline, so a border at the picture's very edge
    // stays. Its pixels along the outline, partly clear where it blends into what was around it, take back their full
    // color, and past the picture's own edge the color a little inside it.
    float nearness = 1.0 / (1.0 - abs(in.modelPosition.z) / u.placement.y);
    float reach = getReach(direction, u.placement.w);
    float2 onPicture = direction * min(radius * nearness, reach);
    float4 exact = picture.sample(pictureSampler, 0.5 + float2(onPicture.x, -onPicture.y) * 0.5);
    float2 inside = direction * min(radius * nearness, 0.96 * reach);
    float3 within = picture.sample(pictureSampler, 0.5 + float2(inside.x, -inside.y) * 0.5).rgb;
    float3 face = mix(within, exact.rgb / max(exact.a, 0.001), smoothstep(0.25, 0.75, exact.a));
    float2 onRim = direction * 0.88 * reach;
    float3 rim = picture.sample(pictureSampler, 0.5 + float2(onRim.x, -onRim.y) * 0.5).rgb * 0.72;

    float3 modelNormal = normalize(in.modelNormal);
    // 1 on the sides, 0 in the middle of the edge
    float upright = abs(modelNormal.z);
    float turned = u.placement.z;
    float3 base = mix(face, mix(rim, face, smoothstep(0.15, 0.85, upright)), turned);

    float3 n = normalize((u.rotation * float4(modelNormal, 0.0)).xyz);
    float3 v = normalize(float3(0.0, 0.0, u.placement.y) - in.viewPosition);
    // Lit from above on the left so that a side facing the viewer keeps its colors, and the shade deepens them rather
    // than graying them
    float3 light = normalize(float3(-0.42, 0.50, 0.757));
    float lit = dot(n, light) - light.z;
    float shade = saturate(-lit * 0.85) * turned;
    float glow = saturate(lit) * 0.9 * turned;
    float3 color = mix(mix(base, mix(base, float3(1.0), 0.45), glow), base * 0.45, shade);

    // A wide, faint sheen, a little paler where the surface turns away
    float toLight = saturate(dot(n, normalize(light + v)));
    float sheen = 0.16 * pow(toLight, 9.0);
    float haze = 0.14 * pow(1.0 - saturate(dot(n, v)), 3.0);
    color += (1.0 - color) * (sheen + haze) * turned;

    // Where a side turns into the edge, the surface catches a soft glint
    float brink = smoothstep(0.15, 0.55, upright) * (1.0 - smoothstep(0.88, 0.99, upright));
    color += (1.0 - color) * brink * (0.06 + 0.64 * pow(toLight, 20.0)) * turned;
    return float4(saturate(color), 1.0);
}

// A flat asset of a row: its picture as it is, read the right way round from either side, unlit, its colors
// premultiplied by its alpha
fragment float4 solidAssetFlatFragment(
    SolidAssetVertexOut in [[stage_in]],
    constant SolidAssetUniforms &u [[buffer(0)]],
    texture2d<float> picture [[texture(0)]],
    sampler pictureSampler [[sampler(0)]]
) {
    float3 normal = (u.rotation * float4(0.0, 0.0, 1.0, 0.0)).xyz;
    float facing = dot(normal, float3(0.0, 0.0, u.placement.y) - in.viewPosition) < 0.0 ? -1.0 : 1.0;
    float2 point = float2(in.modelPosition.x * facing, in.modelPosition.y);
    return picture.sample(pictureSampler, 0.5 + float2(point.x, -point.y) * 0.5);
}
