#include <metal_stdlib>
using namespace metal;

// Lengths are in points. The origin is the middle of the artwork's area, y points up and z toward the viewer.

// Matches `GlassRenderer.StageUniforms`: seventeen float4 and one float4x4, 336 bytes
struct GlassStage {
    float4 screen;    // xy: the drawable's size; zw: the origin on it, y down
    float4 camera;    // x: the eye's distance; z: the opacity of everything but the sky
    float4 sky;       // x: the height of the light behind the artwork over the origin
    float4 copy;      // x: the top of the page's text on the screen, y down, or 0 without one; y: how large the text is
    float4 heaven[4]; // rgb: the sky's colors from the top of the screen to the bottom
    float4 halo;      // rgb: the light behind the artwork
    float4 lamps[8];  // Pairs. xyz: where a lamp is, w: how far it reaches; rgb: its color, a: its strength
    float4x4 cast;    // From a point to the map of what the sun reaches first
};

// Toward the sun
constant float3 SUN = float3(-0.41, 0.76, 0.51);

static float4 glassProject(float3 p, constant GlassStage &stage) {
    float w = (stage.camera.x - p.z) / stage.camera.x;
    float2 pixel = float2(stage.screen.z, stage.screen.w) + float2(p.x, -p.y) / w;
    float2 clip = float2(pixel.x / stage.screen.x * 2.0 - 1.0, 1.0 - pixel.y / stage.screen.y * 2.0);
    return float4(clip * w, (0.5 - p.z / 4000.0) * w, w);
}

static float glassHash(float2 p) {
    return fract(sin(dot(p, float2(12.9898, 78.233))) * 43758.5453);
}

// MARK: - Sky

struct GlassSkyOut {
    float4 position [[position]];
    float2 point;
};

vertex GlassSkyOut glassSkyVertex(uint id [[vertex_id]], constant GlassStage &stage [[buffer(1)]]) {
    float2 corner = float2(id == 1 ? 3.0 : -1.0, id == 2 ? 3.0 : -1.0);
    GlassSkyOut out;
    out.position = float4(corner, 0.9999, 1.0);
    out.point = float2(corner.x + 1.0, 1.0 - corner.y) * 0.5 * stage.screen.xy;
    return out;
}

// A tall gradient with light behind the artwork, at a `point` of the screen, y down
static float3 glassSky(float2 point, constant GlassStage &stage) {
    float y = point.y / stage.screen.y;
    float3 color = mix(stage.heaven[0].rgb, stage.heaven[1].rgb, smoothstep(0.0, 0.2, y));
    color = mix(color, stage.heaven[2].rgb, smoothstep(0.16, 0.66, y));
    color = mix(color, stage.heaven[3].rgb, smoothstep(0.6, 1.0, y));
    float2 d = (point - float2(stage.screen.z, stage.screen.w - stage.sky.x)) / stage.screen.x;
    float r = length(d * float2(1.0, 0.86));
    return mix(color, stage.halo.rgb, saturate(0.85 * exp(-r * r * 6.0)));
}

// The sky with the shade that the bodies cast on the air behind the artwork, dyed with its color
fragment float4 glassSkyFragment(
    GlassSkyOut in [[stage_in]],
    constant GlassStage &stage [[buffer(0)]],
    texture2d<float> shade [[texture(0)]],
    sampler linear [[sampler(0)]]
) {
    float3 color = glassSky(in.point, stage);
    float4 cast = shade.sample(linear, (in.point - float2(12.0, 26.0)) / stage.screen.xy) * stage.camera.z;
    color = color * (1.0 - cast.a * float3(0.50, 0.40, 0.16)) + cast.rgb * float3(0.12, 0.12, 0.06);
    // Breaks up the bands of a smooth gradient
    color += (glassHash(in.point) - 0.5) / 255.0;
    return float4(color, 1.0);
}

// MARK: - Grains

// The number of the tile with the print of wrapping paper
constant uint PRINT = 9;

// Every grain is a tile that meets itself at its edges: how much its relief rises over a pixel to the right and up around
// 0.5, its height, and its tone

static float grainHash(float2 cell, float2 period, float seed) {
    // In whole numbers, as the smallest rounding of a fraction would part a tile from the next one
    uint2 place = uint2(int2(round(cell - period * floor((cell + 0.5) / period))));
    uint hash = place.x * 374761393u + place.y * 668265263u + uint(round(seed * 16.0)) * 2246822519u;
    hash = (hash ^ (hash >> 13)) * 1274126177u;
    return float((hash ^ (hash >> 16)) & 0xFFFFFFu) / 16777216.0;
}

static float grainNoise(float2 uv, float2 period, float seed) {
    float2 p = uv * period, i = floor(p), f = p - i;
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(grainHash(i, period, seed), grainHash(i + float2(1.0, 0.0), period, seed), f.x),
               mix(grainHash(i + float2(0.0, 1.0), period, seed), grainHash(i + 1.0, period, seed), f.x), f.y);
}

static float grainSum(float2 uv, float2 period, int octaves, float seed) {
    float sum = 0.0, share = 0.5;
    for (int octave = 0; octave < octaves; octave += 1) {
        sum += share * grainNoise(uv, period, seed + float(octave));
        period *= 2.0;
        share *= 0.5;
    }
    return sum / (1.0 - share * 2.0);
}

// Packed granules of different sizes
static float2 grainSnow(float2 uv) {
    const float period = 52.0;
    float2 p = uv * period, cell = floor(p);
    float height = 0.0, tone = 0.5;
    for (int y = -1; y <= 1; y += 1) {
        for (int x = -1; x <= 1; x += 1) {
            float2 near = cell + float2(x, y);
            float2 middle = near + float2(grainHash(near, period, 1.0), grainHash(near, period, 2.0));
            float size = 0.45 + 0.55 * grainHash(near, period, 3.0);
            float bump = size * sqrt(saturate(1.0 - length_squared(p - middle) / (size * size)));
            if (bump > height) { height = bump; tone = grainHash(near, period, 4.0); }
        }
    }
    return float2(0.7 * height + 0.3 * grainNoise(uv, 128.0, 5.0), tone);
}

// Pillows of drifted snow
static float2 grainDrift(float2 uv) {
    float height = 0.0, share = 0.5;
    for (float period = 5.0; period < 30.0; period *= 2.0) {
        float bump = 1.0 - abs(2.0 * grainNoise(uv, period, period) - 1.0);
        height += share * bump * bump * (3.0 - 2.0 * bump);
        share *= 0.5;
    }
    return float2(height / 0.875, grainSum(uv, 6.0, 3, 9.0));
}

// Fir needles lying over one another, their tips down
static float2 grainNeedles(float2 uv) {
    float2 found = float2(0.0, 0.3);
    for (int layer = 0; layer < 4; layer += 1) {
        const float2 grid = float2(30.0, 9.0);
        float2 p = uv * grid + float2(0.37, 0.29) * float(layer), cell = floor(p);
        for (int y = 0; y <= 2; y += 1) {
            for (int x = -2; x <= 2; x += 1) {
                float2 near = cell + float2(x, y);
                float seed = float(layer) * 5.0;
                float2 root = near + float2(grainHash(near, grid, seed + 1.0), grainHash(near, grid, seed + 2.0));
                float2 way = (p - root) / grid;
                float length = 0.11 + 0.07 * grainHash(near, grid, seed + 3.0), slant = 0.8 * (grainHash(near, grid, seed + 4.0) - 0.5);
                float along = -way.y / length;
                if (along <= 0.0 || along >= 1.0) { continue; }
                float width = 0.0085 * (1.0 - 0.75 * along) * smoothstep(0.0, 0.12, along);
                float across = abs(way.x - slant * way.y) / max(width, 0.0001);
                float height = sqrt(saturate(1.0 - across * across)) * (0.35 + 0.65 * grainHash(near, grid, seed + 5.0)) * (0.55 + 0.45 * along);
                if (height > found.x) { found = float2(height, grainHash(near, grid, seed + 5.0)); }
            }
        }
    }
    return found;
}

// Threads going over and under one another
static float2 grainWeave(float2 uv) {
    const float count = 40.0;
    float2 p = uv * count, cell = floor(p), f = p - cell - 0.5;
    bool isAcross = fmod(cell.x + cell.y, 2.0) > 0.5;
    float2 strand = isAcross ? f.yx : f;
    float height = sqrt(saturate(1.0 - 3.6 * strand.x * strand.x)) * (0.72 + 0.28 * cos(M_PI_F * strand.y));
    float number = isAcross ? cell.y : cell.x + 91.0;
    return float2(height, grainHash(float2(number, 3.0), float2(200.0), 1.0));
}

// Smooth bark: fibres along the tile's height
static float2 grainWood(float2 uv) {
    float2 bent = uv + float2(0.02 * grainNoise(uv, 4.0, 1.0), 0.0);
    float fibre = 0.55 * grainNoise(bent, float2(30.0, 4.0), 3.0) + 0.45 * grainNoise(bent, float2(76.0, 9.0), 4.0);
    return float2(fibre, 0.5 * fibre + 0.5 * grainSum(uv, float2(6.0, 4.0), 3, 5.0));
}

// Faces of split ice, each with a slope of its own
static float2 grainRock(float2 uv) {
    float height = 0.0, share = 0.62, tone = 0.0;
    for (float period = 7.0; period < 30.0; period *= 2.0) {
        float2 p = uv * period, cell = floor(p), nearest = cell, middle = p;
        float distance = 9.0;
        for (int y = -1; y <= 1; y += 1) {
            for (int x = -1; x <= 1; x += 1) {
                float2 near = cell + float2(x, y);
                float2 place = near + float2(grainHash(near, period, 1.0), grainHash(near, period, 2.0));
                float apart = length_squared(p - place);
                if (apart < distance) { distance = apart; nearest = near; middle = place; }
            }
        }
        float2 slope = float2(grainHash(nearest, period, 3.0), grainHash(nearest, period, 4.0)) - 0.5;
        height += share * dot(p - middle, slope);
        tone += share * grainHash(nearest, period, 5.0);
        share *= 0.5;
    }
    return float2(0.5 + height, tone);
}

// Crumpled foil: soft folds that run into one another
static float2 grainFoil(float2 uv) {
    float2 bent = uv + 0.05 * float2(grainNoise(uv, 5.0, 1.0), grainNoise(uv, 5.0, 2.0));
    float height = 0.0, share = 0.55;
    for (float period = 4.0; period < 40.0; period *= 2.0) {
        float fold = 1.0 - abs(2.0 * grainNoise(bent, period, period + 3.0) - 1.0);
        height += share * fold * fold;
        share *= 0.5;
    }
    return float2(height, grainSum(uv, 6.0, 3, 9.0));
}

// How far `p` is from the middle lines of a snowflake of radius 1 with two pairs of twigs on each arm
static float glassFlake(float2 p) {
    float sector = M_PI_F / 3.0, angle = atan2(p.y, p.x);
    angle = abs(angle - sector * round(angle / sector));
    float2 q = length(p) * float2(cos(angle), sin(angle));
    const float2 way = float2(0.5, 0.8660254);
    float2 low = q - float2(0.40, 0.0), high = q - float2(0.68, 0.0);
    float stem = length(q - float2(clamp(q.x, 0.0, 1.0), 0.0));
    return min(stem, min(length(low - way * clamp(dot(low, way), 0.0, 0.36)), length(high - way * clamp(dot(high, way), 0.0, 0.24))));
}

// Where the shapes printed on wrapping paper are. x: pink flakes, y: cyan ones, z: silver ones and dots, w: stars
static float4 glassPrint(float2 uv) {
    const float3 flakes[8] = {
        float3(0.72, 0.33, 0.23), float3(0.76, 0.86, 0.13), float3(0.25, 0.82, 0.21), float3(0.24, 0.20, 0.105), float3(0.55, 0.62, 0.075),
        float3(0.97, 0.60, 0.095), float3(0.50, 0.93, 0.080), float3(0.47, 0.10, 0.070)
    };
    const float3 stars[3] = { float3(0.47, 0.38, 0.10), float3(0.99, 0.09, 0.09), float3(0.04, 0.42, 0.08) };
    float4 print = float4(0.0);
    for (int index = 0; index < 8; index += 1) {
        float2 p = uv - flakes[index].xy;
        p = (p - round(p)) / flakes[index].z;
        float turn = 0.7 * float(index), c = cos(turn), s = sin(turn);
        float on = 1.0 - smoothstep(0.10, 0.13, glassFlake(float2(p.x * c - p.y * s, p.x * s + p.y * c) * 1.1));
        int kind = index < 2 ? 0 : index == 2 ? 2 : 1;
        print[kind] = max(print[kind], on);
    }
    for (int index = 0; index < 3; index += 1) {
        float2 p = uv - stars[index].xy;
        p = abs(p - round(p)) / stars[index].z;
        print.w = max(print.w, 1.0 - smoothstep(0.92, 1.0, pow(p.x * 1.25, 0.55) + pow(p.y, 0.55)));
    }
    for (int index = 0; index < 14; index += 1) {
        float2 p = uv - float2(grainHash(float2(index, 3.0), 64.0, 1.0), grainHash(float2(index, 5.0), 64.0, 2.0));
        float size = 0.010 + 0.010 * grainHash(float2(index, 7.0), 64.0, 3.0);
        print.z = max(print.z, 1.0 - smoothstep(size - 0.003, size, length(p - round(p))));
    }
    return print;
}

static float2 grainAt(float2 uv, int kind) {
    switch (kind) {
        case 0: return float2(0.6 * grainNoise(uv, 110.0, 1.0) + 0.4 * grainNoise(uv, 220.0, 2.0), grainSum(uv, 7.0, 4, 3.0));
        case 1: return grainSnow(uv);
        case 2: return grainNeedles(uv);
        case 3: return grainWeave(uv);
        case 4: return grainWood(uv);
        case 5: return grainRock(uv);
        case 6: return grainDrift(uv);
        case 8: return grainFoil(uv);
        // Wax: soft dents of cooling
        default: return float2(grainSum(uv, 4.0, 2, 1.0), grainSum(uv, 4.0, 4, 5.0));
    }
}

fragment float4 glassGrainFragment(float4 position [[position]], constant int &kind [[buffer(1)]]) {
    const float size = 512.0;
    float2 uv = position.xy / size;
    if (uint(kind) == PRINT) { return glassPrint(uv); }
    float2 here = grainAt(uv, kind);
    float right = grainAt(uv + float2(1.0 / size, 0.0), kind).x, up = grainAt(uv + float2(0.0, 1.0 / size), kind).x;
    return float4(saturate(0.5 + 1.6 * (float2(right, up) - here.x)), saturate(here));
}

// MARK: - Bodies

// Matches `GlassRenderer.BodyUniforms`: one float4x4 and nine float4, 208 bytes
struct GlassBody {
    float4x4 model;
    float4 stretch;  // xyz: how much longer the mesh is along its axes, its rounded ends kept; w: the model's scale
    float4 light;    // rgb: the body toward the sun
    float4 dark;     // rgb: the body away from the sun; w: the gradient's reach from the middle
    float4 edge;     // rgb: the body in its folds; w: opacity
    float4 middle;   // xyz: the middle of the body; w: 1 when a picture lies on its faces
    float4 glow;     // x: a light of its own; z: how bright the soft highlight on it is; w: 1 for metal, 2 for printed foil, 3 for a pearly ribbon, 4 for wax, 5 for needles, 6 for a flat tile, 7 for polished silver, 8 for silk, 9 for clear glass, 10 for a pane
    float4 grain;    // x: the grain's number; y: its tiles in a point; z: how steep its relief is; w: how much its tone differs
    float4 matter;   // x: how far light gets into it; y: how much of its edge's color is in the folds of its mesh; z: 0 for a grain laid from three sides, 1 for one running down around y, 2 for enamel without one; w: how high drifts rise on it, in points
    float4 fade;     // xy and z: the slope and the start of a share that goes from 0 to 1 across the body; w: the opacity where it is 0
};

// The number of the grain of drifts, and its tiles in a point
constant uint DRIFT = 6;
constant float DRIFT_TILES = 1.0 / 96.0;
// How far up a wave of silk goes for each step toward the viewer, as the peak's flag is made
constant float SILK_SLANT = 0.45;
// How far from its middle the picture on silk has only such bars, as a share of its half size
constant float SILK_PRINT = 0.75;

struct GlassBodyOut {
    float4 position [[position]];
    float3 point;
    float3 normal;
    float3 model;
    float3 modelNormal;
};

// The height of the drifts on a body, from 0 to 1, at a place in points of its own space
static float glassDrift(float3 place, float3 n, texture2d_array<float> grains, sampler tiling) {
    float3 share = pow(abs(n), 4.0), p = place * DRIFT_TILES;
    share /= share.x + share.y + share.z;
    return dot(share, float3(grains.sample(tiling, p.zy, DRIFT, level(1.0)).b, grains.sample(tiling, p.xz + 0.31, DRIFT, level(1.0)).b,
                             grains.sample(tiling, p.xy + 0.63, DRIFT, level(1.0)).b));
}

vertex GlassBodyOut glassBodyVertex(
    uint id [[vertex_id]],
    const device packed_float3 *vertices [[buffer(0)]],
    constant GlassStage &stage [[buffer(1)]],
    constant GlassBody &body [[buffer(2)]],
    texture2d_array<float> grains [[texture(0)]],
    sampler tiling [[sampler(0)]]
) {
    float3 position = float3(vertices[id * 2]);
    float3 stretched = position + sign(position) * body.stretch.xyz * 0.5;
    float3 point = (body.model * float4(stretched, 1.0)).xyz;
    GlassBodyOut out;
    out.modelNormal = float3(vertices[id * 2 + 1]);
    out.normal = (body.model * float4(out.modelNormal, 0.0)).xyz;
    if (body.matter.w > 0.0) {
        float drift = glassDrift(stretched * body.stretch.w, normalize(out.modelNormal), grains, tiling);
        point += normalize(out.normal) * body.matter.w * (drift - 0.35);
    }
    out.position = glassProject(point, stage);
    out.point = point;
    out.model = stretched;
    return out;
}

// The body as the sun sees it
vertex float4 glassCastVertex(
    uint id [[vertex_id]],
    const device packed_float3 *vertices [[buffer(0)]],
    constant GlassStage &stage [[buffer(1)]],
    constant GlassBody &body [[buffer(2)]]
) {
    float3 position = float3(vertices[id * 2]);
    return stage.cast * (body.model * float4(position + sign(position) * body.stretch.xyz * 0.5, 1.0));
}

// How much of the sun `point` sees. A shadow is sharp next to what casts it and soft far from it.
// Light that gets into a body goes `softness` around it, and past that the sun does not count.
static float glassOpen(float3 point, float3 n, float softness, float2 pixel, constant GlassStage &stage, depth2d<float> cast) {
    if (dot(n, SUN) < -softness) { return 0.0; }
    // Turned from pixel to pixel, so that the samples do not show as outlines
    float turn = 2.0 * M_PI_F * fract(52.9829 * fract(dot(pixel, float2(0.06711, 0.00584))));
    constexpr sampler near(filter::nearest, address::clamp_to_edge);
    constexpr sampler compare(filter::linear, address::clamp_to_edge, compare_func::less_equal);
    float3 place = (stage.cast * float4(point + n * 2.0, 1.0)).xyz;
    float2 uv = float2(place.x, -place.y) * 0.5 + 0.5;
    float2 perPoint = 0.5 * float2(length(float3(stage.cast[0].x, stage.cast[1].x, stage.cast[2].x)));
    float depthPerPoint = length(float3(stage.cast[0].z, stage.cast[1].z, stage.cast[2].z));
    // How the depth of the surface itself changes across the map, so that it does not count as what covers it
    float2 across = float2(dot(n, float3(stage.cast[0].x, stage.cast[1].x, stage.cast[2].x)),
                           -dot(n, float3(stage.cast[0].y, stage.cast[1].y, stage.cast[2].y))) / (2.0 * perPoint);
    float2 slope = across / max(dot(n, SUN), 0.3) * depthPerPoint;
    float covers = 0.0, distance = 0.0;
    for (int index = 0; index < 8; index += 1) {
        float angle = turn + 2.4 * float(index);
        float2 way = float2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 8.0) * 12.0;
        float under = place.z + dot(way, slope) - cast.sample(near, uv + way * perPoint);
        if (under > 0.0) { covers += 1.0; distance += under; }
    }
    // None for what is too narrow for these samples, whose shadow is then as sharp as they get
    float height = distance / max(covers, 1.0) / depthPerPoint, radius = clamp(height * 0.22, 1.2, 12.0);
    float open = 0.0;
    for (int index = 0; index < 14; index += 1) {
        float angle = turn + 2.4 * float(index);
        float2 way = float2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 14.0) * radius;
        open += cast.sample_compare(compare, uv + way * perPoint, place.z + dot(way, slope));
    }
    // The light of the sky fills the shadow of what is far away
    return mix(open / 14.0, 1.0, smoothstep(50.0, 110.0, height));
}

// The light of the scene's own lamps, such as flames, that reaches `point` and spreads in the body
static float3 glassWarmth(float3 point, float3 n, constant GlassStage &stage) {
    float3 sum = float3(0.0);
    for (int index = 0; index < 8; index += 2) {
        float4 place = stage.lamps[index], color = stage.lamps[index + 1];
        if (color.a <= 0.0) { continue; }
        float3 way = place.xyz - point;
        float distance = length(way) / place.w;
        sum += color.rgb * color.a * exp(-distance * distance) * (0.62 + 0.38 * dot(n, way / max(length(way), 0.001)));
    }
    return max(sum, 0.0);
}

struct GlassGrain {
    float3 slope;  // In the model's space
    float height;
    float tone;
};

// `drift` is the height of the drifts there
static GlassGrain glassGrain(float3 model, float3 n, float drift, constant GlassBody &body, texture2d_array<float> grains, sampler tiling) {
    uint kind = uint(body.grain.x);
    float3 p = model * body.stretch.w * body.grain.y;
    GlassGrain grain;
    if (body.matter.z > 0.5 && body.matter.z < 1.5) {
        // Down the slope, a whole number of tiles around the body
        float angle = atan2(p.x, p.z);
        float around = max(1.0, round(2.0 * M_PI_F * 0.7 * body.dark.w * body.grain.y));
        float3 aside = float3(cos(angle), 0.0, -sin(angle));
        float3 up = normalize(cross(n, aside) + float3(0.0, 0.0001, 0.0));
        up *= up.y < 0.0 ? -1.0 : 1.0;
        float2 uv = float2(angle / (2.0 * M_PI_F) * around, 0.8 * p.y - 0.6 * length(p.xz));
        float4 texel = grains.sample(tiling, uv, kind);
        grain.slope = aside * (texel.r - 0.5) + up * (texel.g - 0.5);
        grain.height = texel.b;
        grain.tone = texel.a;
    } else {
        float3 share = pow(abs(n), 4.0);
        share /= share.x + share.y + share.z;
        float4 x = grains.sample(tiling, p.zy, kind), y = grains.sample(tiling, p.xz + 0.31, kind), z = grains.sample(tiling, p.xy + 0.63, kind);
        grain.slope = share.x * float3(0.0, x.g - 0.5, x.r - 0.5) + share.y * float3(y.r - 0.5, 0.0, y.g - 0.5)
            + share.z * float3(z.r - 0.5, z.g - 0.5, 0.0);
        grain.height = dot(share, float3(x.b, y.b, z.b));
        grain.tone = dot(share, float3(x.a, y.a, z.a));
    }
    grain.slope *= body.grain.z;
    if (body.matter.w > 0.0) {
        float3 place = model * body.stretch.w;
        float3 rise = float3(glassDrift(place + float3(1.5, 0.0, 0.0), n, grains, tiling), glassDrift(place + float3(0.0, 1.5, 0.0), n, grains, tiling),
                             glassDrift(place + float3(0.0, 0.0, 1.5), n, grains, tiling)) - drift;
        grain.slope += rise / 1.5 * body.matter.w;
    }
    return grain;
}

// What a matt body of `color`, and of `shade` where the sun does not reach, looks like under the sun and the light of the sky. Nothing is mirrored in it.
static float3 glassMatt(float3 color, float3 shade, float3 n, float3 v, float open, float3 warmth, float softness, constant GlassStage &stage) {
    float direct = saturate((dot(n, SUN) + softness) / (1.0 + softness)) * mix(open, 1.0, 0.25 * softness);
    float3 albedo = pow(saturate(mix(shade, color, 0.25 + 0.75 * direct)), 2.2);
    float3 above = pow(mix(stage.heaven[1].rgb, float3(1.0), 0.74), 2.2), below = pow(mix(stage.heaven[3].rgb, float3(1.0), 0.56), 2.2);
    float3 light = float3(1.0, 0.95, 0.86) * 1.55 * direct + mix(below, above, 0.5 + 0.5 * n.y) * 0.62 + 0.16 * saturate(dot(n, v));
    float3 lit = albedo * (light + (1.2 + 3.2 * softness) * pow(warmth, 2.0));
    // The brightest parts keep their color
    lit = lit * (1.0 + lit / 4.0) / (1.0 + lit);
    return pow(saturate(lit * 1.32), 1.0 / 2.2);
}

// Satin metal: a blurred picture of a bright sky with the sun in it over a dark ground
static float3 glassMetal(float3 light, float3 dark, float3 n, float3 v, float open, float3 warmth) {
    float3 r = reflect(-v, n);
    float sky = smoothstep(-0.75, 0.85, r.y + 0.30 * r.z) - 0.22 * exp(-pow((r.y + 0.12) / 0.20, 2.0));
    // What lies under it throws some light back
    sky += 0.34 * exp(-pow((r.y + 0.82) / 0.24, 2.0));
    float3 color = mix(dark, light, saturate(sky) * (0.45 + 0.55 * open));
    color += (1.0 - color) * (0.10 + 0.70 * open) * pow(saturate(dot(r, SUN)), 9.0) * mix(light, float3(1.0), 0.5);
    return color + 0.35 * warmth * light;
}

// Polished silver: a bright window at the left and a dark room at the right
static float3 glassSilver(float3 light, float3 dark, float3 n, float3 v, float open, float3 warmth) {
    float side = n.x - v.x;
    float room = 0.94 + 0.10 * n.y - 0.80 * exp(-pow((side - 0.42) / 0.26, 2.0)) - 0.75 * exp(-pow((side + 0.95) / 0.30, 2.0));
    float3 color = mix(dark, light, saturate(room) * (0.88 + 0.12 * open));
    color += (1.0 - color) * exp(-pow((side + 0.34) / 0.17, 2.0));
    return color + 0.20 * warmth * light;
}

// Thin silk: the light of the sky slides over its folds, and the sun shines through where it does not reach the front.
// `print` is how much of the white picture there is.
static float3 glassSilk(float3 light, float3 dark, float3 edge, float print, float3 n, float3 v, float open, float3 warmth) {
    float lit = saturate(0.5 + 0.5 * dot(n, SUN)) * mix(0.80, 1.0, open);
    float3 cloth = mix(edge, dark, smoothstep(0.46, 0.68, lit));
    cloth = mix(cloth, light, smoothstep(0.66, 0.90, lit));
    float3 color = mix(cloth, mix(float3(0.58, 0.76, 0.99), float3(1.0), smoothstep(0.48, 0.76, lit)), print);
    // Threads lie across the folds, so a highlight is a wide band along a fold and has no hot spot
    float band = pow(saturate(dot(n, normalize(float3(-0.55, 0.28, 0.79)))), 26.0), thin = pow(1.0 - saturate(abs(dot(n, v))), 3.0);
    color += (1.0 - color) * (0.46 * band * (0.35 + 0.65 * open) + 0.14 * thin);
    return color + 0.30 * warmth * mix(light, float3(1.0), print);
}

// The colors of a rainbow as `t` goes from one whole number to the next
static float3 glassRainbow(float t) {
    return 0.5 + 0.5 * cos(2.0 * M_PI_F * (t + float3(0.0, 0.33, 0.67)));
}

// A bright window, the sun and the horizon as smooth foil shows them
static float glassGlare(float3 r) {
    return 0.95 * pow(saturate(dot(r, SUN)), 6.0) + 0.75 * exp(-pow((r.x + 0.42) / 0.13, 2.0)) * saturate(0.35 + r.y)
        + 0.55 * exp(-pow((r.y - 0.12) / 0.08, 2.0)) + 0.45 * exp(-pow((r.x - 0.52) / 0.09, 2.0));
}

// The splinter that `p` is in, of a sheet broken into uneven ones, about one in each cell of size 1
static float2 glassSplinter(float2 p) {
    float2 cell = floor(p), nearest = cell;
    float distance = 9.0;
    for (int y = -1; y <= 1; y += 1) {
        for (int x = -1; x <= 1; x += 1) {
            float2 near = cell + float2(x, y);
            float apart = length_squared(p - near - float2(grainHash(near, 999.0, 2.0), grainHash(near, 999.0, 3.0)));
            if (apart < distance) { distance = apart; nearest = near; }
        }
    }
    return nearest;
}

// Wrapping foil with a print of snowflakes: glittering ones of the color `ink`, plain ones and silver ones in all colors.
// It goes around a box of size 1.
static float3 glassFoil(float3 model, float3 wall, float3 light, float3 dark, float3 ink, float3 n, float3 v, float open,
                        texture2d_array<float> grains, sampler tiling) {
    float3 r = reflect(-v, n), side = abs(wall);
    float glare = glassGlare(r) * (0.35 + 0.65 * open);
    float3 color = dark * (0.55 + 0.75 * saturate(0.5 + 0.5 * r.y));
    color = mix(color, mix(light, float3(1.0), 0.55 * saturate(glare)), saturate(glare));

    // The sheet goes around the upright edges of the box and from its front over its top
    bool isTop = side.y > side.x && side.y > side.z;
    float2 uv = isTop ? float2(model.x - 0.5, model.y - model.z + 0.5) : float2(model.x - (model.x < 0.0 ? -model.z : model.z), model.y);
    float sharpness = log2(max(max(length(dfdx(model)), length(dfdy(model))) * 512.0, 1.0));
    float4 print = grains.sample(tiling, uv, PRINT, level(sharpness));
    float lit = 0.78 + 0.30 * saturate(0.5 + 0.5 * r.y);
    if (print.x > 0.01) {
        float glitter = grainHash(glassSplinter(uv * 190.0), 999.0, 1.0);
        color = mix(color, ink * lit * (0.88 + 0.26 * glitter), print.x);
    }
    color = mix(color, float3(0.10, 0.80, 0.88) * lit, print.y);
    if (print.z > 0.01) {
        // Splinters that each show a color of their own
        float2 nearest = glassSplinter(uv * 46.0);
        float hue = grainHash(nearest, 999.0, 4.0) + 0.8 * r.x + 0.6 * r.y;
        float3 silver = mix(float3(0.80), glassRainbow(hue), 0.38) * (0.70 + 0.55 * grainHash(nearest, 999.0, 5.0));
        color = mix(color, silver * lit * 1.1, print.z);
    }
    color = mix(color, mix(glassRainbow(1.7 * uv.x + 2.3 * uv.y + 0.5 * r.x), float3(1.0), 0.18), print.w);
    // The film over the print shines too
    color += (1.0 - color) * 0.55 * saturate(glare) * max(max(print.x, print.y), max(print.z, print.w));
    return color * mix(0.55, 1.0, open);
}

// A silver ribbon that shimmers in pale colors
static float3 glassPearl(float3 model, float3 light, float3 dark, float3 n, float3 v, float open) {
    float3 r = reflect(-v, n);
    float3 color = mix(dark, light, smoothstep(-0.65, 0.75, r.y + 0.35 * r.z) * (0.45 + 0.55 * open));
    color *= mix(float3(1.0), glassRainbow(1.1 * r.x + 0.9 * r.y + 0.6 * length(model)) * 0.7 + 0.55, 0.42);
    return color + (1.0 - color) * 0.85 * saturate(glassGlare(r)) * (0.30 + 0.70 * open);
}

// Wax of `color`: smooth and a little oily, and light goes through it, so its shadows are soft, its thin edges are pale and
// it glows from inside next to a flame
static float3 glassWax(float3 color, float3 shade, float3 n, float3 v, float open, float3 warmth, constant GlassStage &stage) {
    const float softness = 0.75;
    float direct = saturate((dot(n, SUN) + softness) / (1.0 + softness)) * mix(open, 1.0, 0.45);
    float3 albedo = pow(saturate(mix(shade, color, 0.35 + 0.65 * direct)), 2.2);
    float3 above = pow(mix(stage.heaven[1].rgb, float3(1.0), 0.80), 2.2), below = pow(mix(stage.heaven[3].rgb, float3(1.0), 0.66), 2.2);
    float edge = pow(1.0 - saturate(dot(n, v)), 2.5);
    float3 lit = albedo * (float3(1.0, 0.95, 0.88) * 1.35 * direct + mix(below, above, 0.5 + 0.5 * n.y) * 0.62);
    lit += edge * 0.30 * sqrt(albedo) * (0.35 + 0.65 * direct);
    // Light that has gone through the wax keeps its color and gets paler where there is more of it
    float through = max(warmth.r, max(warmth.g, warmth.b));
    lit += sqrt(albedo) * float3(1.0, 0.66, 0.36) * (0.55 * through + 1.15 * through * through);
    lit = lit * (1.0 + lit / 4.0) / (1.0 + lit);
    float3 result = pow(saturate(lit * 1.32), 1.0 / 2.2);
    float toLight = saturate(dot(n, normalize(SUN + v)));
    float sheen = (0.13 * pow(toLight, 8.0) + 0.42 * pow(toLight, 70.0)) * open + 0.10 * edge;
    return result + (1.0 - result) * sheen;
}

// A tile as those under the icons in the app's settings: a plain gradient with a thin light line in its edge, brighter at the
// top. `place` is from -1 to 1, and `edge` goes from 0 at its border to 1 past the line.
static float3 glassTile(float3 light, float3 dark, float2 place, float edge) {
    float line = smoothstep(1.0, 0.7, edge) * mix(0.15, 0.30, smoothstep(0.6, 1.0, place.y));
    return mix(mix(dark, light, saturate(0.5 + 0.5 * place.y)), float3(1.0), line);
}

// The matte enamel of the logo's coin on the wallet's first screen (`logoCoinFragment`), of any color. White parts of the
// picture stand out of it a little.
static float3 glassEnamel(GlassBodyOut in, float3 wall, float3 v, float open, constant GlassBody &body, texture2d<float> picture, sampler pictureSampler) {
    // The back has the picture too, the right way around for who looks at it
    float side = in.model.z < 0.0 ? -1.0 : 1.0;
    float2 face = in.model.xy, uv = 0.5 + 0.5 * float2(side * face.x, -face.y);
    float radius = length(face), brim = max(fwidth(radius), 0.004);
    float3 color = mix(body.dark.rgb, body.light.rgb, 0.4), bump = float3(0.0);
    float white = 0.0, shadow = 0.0;
    if (body.middle.w > 0.5) {
        const float3 grey = float3(0.33);
        const float2 step = float2(0.006, 0.0);
        float on = 1.0 - smoothstep(0.984 - brim, 0.984, radius);
        float4 sampled = picture.sample(pictureSampler, uv);
        color = mix(color, sampled.rgb / max(sampled.a, 0.001), sampled.a * on);
        white = smoothstep(0.55, 0.95, min(color.r, min(color.g, color.b)));
        bump = on * float3(side * dot(picture.sample(pictureSampler, uv + step.xy).rgb - picture.sample(pictureSampler, uv - step.xy).rgb, grey),
                           dot(picture.sample(pictureSampler, uv - step.yx).rgb - picture.sample(pictureSampler, uv + step.yx).rgb, grey), 0.0);
        shadow = on * saturate(dot(picture.sample(pictureSampler, uv - float2(0.007, 0.010), bias(1.5)).rgb - sampled.rgb, grey));
    }
    float3 n = normalize((body.model * float4(wall - 0.30 * bump, 0.0)).xyz);
    // What turns away from the sun gets darker by itself, and the edge of the body's own shadow would show as a line there
    open = mix(1.0, open, smoothstep(0.0, 0.35, dot(n, SUN)));

    // Lighter toward the top and deeper toward the bottom and around the edge, in the color's own shades
    float3 facing = normalize((body.model * float4(0.0, 0.0, 1.0, 0.0)).xyz);
    float height = dot(in.point - body.middle.xyz, normalize(float3(0.0, 1.0, 0.0001) - facing * facing.y)) / body.dark.w;
    float upright = abs(wall.z);
    float3 enamel = pow(color, mix(exp2(-0.72 * height), 1.0, white));
    enamel = mix(mix(enamel * enamel, enamel, white), enamel, smoothstep(0.1, 0.9, upright));
    float3 deep = mix(0.80 * pow(enamel, 2.2), mix(body.light.rgb, float3(1.0), 0.30) * float3(0.72, 0.80, 0.94), white);
    float3 glow = mix(pow(enamel, 0.6), float3(1.0), 0.30);

    float3 light = normalize(float3(-0.42, 0.50, 0.757));
    float lit = dot(n, light) - light.z;
    color = mix(enamel, glow, saturate(lit) * 0.9);
    color = mix(color, deep, max(max(saturate(-lit * 0.85), 0.32 * shadow), 0.62 * (1.0 - open)));
    float toLight = saturate(dot(n, normalize(light + v)));
    float sheen = 0.16 * pow(toLight, 9.0) + 0.14 * pow(1.0 - saturate(dot(n, v)), 3.0);
    float brink = smoothstep(0.15, 0.55, upright) * (1.0 - smoothstep(0.88, 0.99, upright));
    sheen += brink * (0.06 + 0.64 * pow(toLight, 20.0)) * open;
    return color + (1.0 - color) * sheen * mix(enamel, float3(1.0), 0.75);
}

// The wall of a ball of clear glass, next to nothing in the middle. At its outline it bends what is behind it into a deep band
// and gathers the light of the sky in two bright lines, its outer and its inner side, most of it toward the sun. A window is
// mirrored at the upper left and once more, faint and thin, in the far wall.
static float4 glassClear(float3 light, float3 deep, float3 n, float3 v) {
    float2 aside = (n - v * dot(n, v)).xy;
    float away = length(aside), angle = atan2(aside.y, aside.x + 0.00001);
    float toSun = 0.5 + 0.5 * cos(angle - 2.25), fromSun = 0.5 + 0.5 * cos(angle + 0.85), lit = toSun * toSun + 0.45 * pow(fromSun, 4.0);
    float band = 0.34 * smoothstep(0.86, 0.97, away) * (1.0 - 0.5 * toSun);
    float line = exp(-pow((away - 0.988) / 0.010, 2.0)) * (0.32 + 0.60 * lit) + 0.34 * exp(-pow((away - 0.936) / 0.009, 2.0)) * lit;
    float glow = 0.03 + 0.24 * pow(away, 16.0) * (0.35 + 0.65 * toSun);

    // The panes of the window: across them and from the inner one to the outer one, each from -1 to 1
    float2 pane = float2((angle - 2.50) / 0.36, (away - 0.795) / 0.095);
    float2 frame = smoothstep(1.0, 0.88, abs(pane)), bar = smoothstep(0.03, 0.08, abs(pane - float2(0.0, 0.05)) * float2(1.0, 0.45));
    float window = frame.x * frame.y * mix(0.35, 1.0, bar.x * bar.y) * (0.42 + 0.16 * pane.y - 0.14 * pane.x);
    float echo = 0.40 * exp(-pow((angle + 0.28) / 0.34, 4.0)) * exp(-pow((away - 0.880) / 0.016, 2.0));

    float shine = 1.0 - (1.0 - glow) * (1.0 - saturate(line)) * (1.0 - window) * (1.0 - echo);
    return float4(mix(deep * band, light, shine), band + shine * (1.0 - band));
}

fragment float4 glassBodyFragment(
    GlassBodyOut in [[stage_in]],
    constant GlassStage &stage [[buffer(0)]],
    constant GlassBody &body [[buffer(1)]],
    texture2d<float> picture [[texture(0)]],
    texture2d_array<float> grains [[texture(1)]],
    depth2d<float> cast [[texture(2)]],
    sampler pictureSampler [[sampler(0)]],
    sampler tiling [[sampler(1)]]
) {
    float3 wall = normalize(in.modelNormal);
    float3 v = normalize(float3(0.0, 0.0, stage.camera.x) - in.point);
    if (body.glow.w > 9.5) {
        // A pane has one color all over
        float2 point = stage.screen.zw + float2(in.point.x, -in.point.y) * stage.camera.x / (stage.camera.x - in.point.z);
        return float4(mix(glassSky(point, stage), body.light.rgb, body.edge.w), 1.0) * stage.camera.z;
    }
    if (body.glow.w > 8.5) {
        return glassClear(body.light.rgb, body.dark.rgb, normalize(in.normal), v) * body.edge.w * stage.camera.z;
    }
    float open = glassOpen(in.point, normalize(in.normal), body.matter.x, in.position.xy, stage, cast);
    float3 color;
    if (body.matter.z > 1.5) {
        color = glassEnamel(in, wall, v, open, body, picture, pictureSampler);
    } else if (body.glow.w > 5.5 && body.glow.w < 6.5) {
        color = glassTile(body.light.rgb, body.dark.rgb, in.model.xy, 1.0 - length(wall.xy));
    } else {
        float drift = body.matter.w > 0.0 ? glassDrift(in.model * body.stretch.w, wall, grains, tiling) : 0.0;
        GlassGrain grain = glassGrain(in.model, wall, drift, body, grains, tiling);
        float along = dot((in.point.xy - body.middle.xy) / body.dark.w, float2(-0.32, 0.86));
        color = mix(body.dark.rgb, body.light.rgb, 0.22 + 0.34 * smoothstep(-0.8, 0.9, along));
        color = mix(color, body.edge.rgb * 0.8, body.grain.w * saturate(1.15 - 1.5 * grain.height));
        color *= 1.0 + body.grain.w * (grain.tone - 0.5);
        color = mix(color, body.edge.rgb, body.matter.y * smoothstep(1.0, 0.45, length(in.modelNormal)));
        float3 shade = body.dark.rgb * color / max(mix(body.dark.rgb, body.light.rgb, 0.4), 0.05);
        float3 n = normalize((body.model * float4(wall - grain.slope + wall * dot(grain.slope, wall), 0.0)).xyz);
        float3 warmth = glassWarmth(in.point, n, stage);
        if (body.glow.w > 7.5) {
            // The picture goes along as the waves push the cloth up
            float2 place = in.model.xy - float2(0.0, SILK_SLANT * in.model.z);
            // The bars of the logo that end at its top and bottom go on to the edges of the cloth
            place.y = clamp(place.y, -SILK_PRINT, SILK_PRINT);
            float4 printed = picture.sample(pictureSampler, 0.5 + 0.5 * float2(place.x, -place.y));
            float amount = body.middle.w * printed.a * smoothstep(0.12, 0.95, printed.r) * smoothstep(1.0, 0.96, length(place));
            color = glassSilk(body.light.rgb, body.dark.rgb, body.edge.rgb, amount, n, v, open, warmth);
        } else if (body.glow.w > 6.5) {
            color = glassSilver(body.light.rgb, body.dark.rgb, n, v, open, warmth);
        } else if (body.glow.w > 3.5 && body.glow.w < 4.5) {
            color = glassWax(color, shade, n, v, open, warmth, stage);
        } else if (body.glow.w > 2.5 && body.glow.w < 3.5) {
            color = glassPearl(in.model, body.light.rgb, body.dark.rgb, n, v, open);
        } else if (body.glow.w > 1.5 && body.glow.w < 2.5) {
            color = glassFoil(in.model, wall, body.light.rgb, body.dark.rgb, body.edge.rgb, n, v, open, grains, tiling);
        } else if (body.glow.w > 0.5 && body.glow.w < 1.5) {
            color = glassMetal(body.light.rgb, body.dark.rgb, n, v, open, warmth);
        } else {
            color = glassMatt(color, shade, n, v, open, warmth, body.matter.x, stage);
            color += (1.0 - color) * body.glow.z * open * pow(saturate(dot(n, normalize(SUN + v))), 11.0);
        }
    }
    color = mix(color, body.light.rgb, body.glow.x);
    float opacity = body.edge.w * stage.camera.z * mix(body.fade.w, 1.0, smoothstep(0.0, 1.0, dot(in.model.xy, body.fade.xy) + body.fade.z));
    return float4(saturate(color) * opacity, opacity);
}

// MARK: - Needles

// How far around a needle's corner its shadow is looked up, in points
constant float NEEDLE_BLUR = 3.0;

struct GlassNeedleOut {
    float4 position [[position]];
    float3 normal;
    float3 view;
    float3 warmth;
    float3 paint;    // x: how open the place is; y: 1 in the groove; z: the needle's tone
    float2 light;    // x: from 0 to 1, how young the needle is; y: how much of the sun gets there
};

// A fir has thousands of needles a few pixels wide, so what changes little along one is worked out for its corners alone
vertex GlassNeedleOut glassNeedleVertex(
    uint id [[vertex_id]],
    const device packed_float3 *vertices [[buffer(0)]],
    constant GlassStage &stage [[buffer(1)]],
    constant GlassBody &body [[buffer(2)]],
    depth2d<float> cast [[texture(1)]]
) {
    constexpr sampler compare(filter::linear, address::clamp_to_edge, compare_func::less_equal);
    // The length of the normal holds the needle's paint, as `NeedleBed` packs it
    float3 modelNormal = float3(vertices[id * 2 + 1]);
    float packed = length(modelNormal);
    uint paint = uint(packed) - 1;
    float3 point = (body.model * float4(float3(vertices[id * 2]), 1.0)).xyz;
    float3 n = normalize((body.model * float4(modelNormal, 0.0)).xyz);

    float3 place = (stage.cast * float4(point + n * 2.0, 1.0)).xyz;
    float2 uv = float2(place.x, -place.y) * 0.5 + 0.5;
    float2 perPoint = 0.5 * float2(length(float3(stage.cast[0].x, stage.cast[1].x, stage.cast[2].x)));
    float open = 0.0;
    for (int index = 0; index < 6; index += 1) {
        float angle = 2.4 * float(index);
        float2 way = float2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 6.0) * NEEDLE_BLUR;
        open += cast.sample_compare(compare, uv + way * perPoint, place.z, level(0.0));
    }

    GlassNeedleOut out;
    out.position = glassProject(point, stage);
    out.normal = n;
    out.view = normalize(float3(0.0, 0.0, stage.camera.x) - point);
    out.warmth = glassWarmth(point, n, stage);
    out.paint = float3(saturate((fract(packed) - 0.05) / 0.9), float(paint & 1), float((paint >> 1) & 3) / 3.0);
    out.light = float2(float((paint >> 3) & 3) / 3.0, open / 6.0);
    return out;
}

// A flat needle with a paler groove along its middle, fresh green where it is young and dark where others cover it
fragment float4 glassNeedleFragment(
    GlassNeedleOut in [[stage_in]],
    constant GlassStage &stage [[buffer(0)]],
    constant GlassBody &body [[buffer(1)]]
) {
    float3 color = mix(body.dark.rgb, body.light.rgb, 0.18 + 0.42 * in.paint.z);
    color = mix(color, float3(0.40, 0.73, 0.34), 0.55 * in.light.x);
    color = mix(color, body.light.rgb, 0.40 * smoothstep(0.62, 0.95, in.paint.y));
    color = mix(body.edge.rgb, color, smoothstep(0.0, 0.85, in.paint.x));
    float3 shade = body.dark.rgb * color / max(mix(body.dark.rgb, body.light.rgb, 0.4), 0.05);
    // Light comes through between them. At the edge of a thin needle the share runs past those of its corners.
    float open = mix(0.12, 1.0, saturate(in.light.y));
    color = glassMatt(color, shade, normalize(in.normal), in.view, open, in.warmth, body.matter.x, stage);
    float opacity = body.edge.w * stage.camera.z;
    return float4(saturate(color) * opacity, opacity);
}

// MARK: - Shade

// A body's silhouette in its own deep color
fragment float4 glassShadeFragment(GlassBodyOut in [[stage_in]], constant GlassBody &body [[buffer(1)]]) {
    return float4(body.dark.rgb, 1.0) * body.edge.w;
}

// MARK: - Raised figures

// Matches `GlassRenderer.FigureUniforms`: one float4x4 and four float4, 128 bytes
struct GlassFigure {
    float4x4 model;
    float4 rect;    // The glyph's quad on the figure's plane: its left bottom corner and size
    float4 light;   // rgb: the face; w: opacity
    float4 dark;    // rgb: the sides away from the lamp; w: how deep the figure stands
    float4 layer;   // x: 0 the shadow, 1 a slice of the side, 2 the face; y: the slice's depth from 0 to 1; z: the relief's steepness, or 0 for a flat face
};

struct GlassFigureOut {
    float4 position [[position]];
    float2 uv;
};

vertex GlassFigureOut glassFigureVertex(
    uint id [[vertex_id]],
    constant GlassStage &stage [[buffer(1)]],
    constant GlassFigure &figure [[buffer(2)]]
) {
    float2 corner = float2(id & 1, id >> 1);
    float3 local = float3(figure.rect.xy + corner * figure.rect.zw, -figure.layer.y * figure.dark.w);
    if (figure.layer.x < 0.5) { local += float3(0.35, -0.75, 0.0) * figure.dark.w; }
    GlassFigureOut out;
    out.position = glassProject((figure.model * float4(local, 1.0)).xyz, stage);
    out.uv = float2(corner.x, 1.0 - corner.y);
    return out;
}

// A glyph's texture holds its coverage in red, its rounded relief in green and a soft shadow in blue
fragment float4 glassFigureFragment(
    GlassFigureOut in [[stage_in]],
    constant GlassStage &stage [[buffer(0)]],
    constant GlassFigure &figure [[buffer(1)]],
    texture2d<float> glyph [[texture(0)]],
    sampler glyphSampler [[sampler(0)]]
) {
    float4 sampled = glyph.sample(glyphSampler, in.uv);
    float opacity = figure.light.w * stage.camera.z;
    if (figure.layer.x < 0.5) {
        float amount = sampled.b * 0.34 * opacity;
        return float4(float3(0.0, 0.05, 0.28) * amount, amount);
    }
    if (figure.layer.x < 1.5) {
        float amount = sampled.r * opacity;
        return float4(mix(figure.dark.rgb, figure.dark.rgb * float3(0.52, 0.68, 0.92), figure.layer.y) * amount, amount);
    }
    if (figure.layer.z <= 0.0) { return float4(figure.light.rgb, 1.0) * sampled.r * opacity; }
    float2 texel = 1.5 / float2(glyph.get_width(), glyph.get_height());
    float dx = glyph.sample(glyphSampler, in.uv + float2(texel.x, 0.0)).g - glyph.sample(glyphSampler, in.uv - float2(texel.x, 0.0)).g;
    float dy = glyph.sample(glyphSampler, in.uv - float2(0.0, texel.y)).g - glyph.sample(glyphSampler, in.uv + float2(0.0, texel.y)).g;
    float3 n = normalize((figure.model * float4(normalize(float3(float2(-dx, -dy) * figure.layer.z, 1.0)), 0.0)).xyz);
    float3 lamp = normalize(float3(-0.42, 0.78, 0.62));
    float lit = saturate(dot(n, lamp));
    float3 color = mix(figure.dark.rgb, figure.light.rgb, smoothstep(0.05, 0.50, lit));
    // Porcelain: a cool shade gathers toward the figure's foot, and its lower edge catches light from below
    color = mix(color, mix(figure.dark.rgb, figure.light.rgb, 0.45), 0.42 * smoothstep(0.62, 1.0, in.uv.y));
    color = mix(color, figure.light.rgb, 0.5 * pow(saturate(dot(n, normalize(float3(0.30, -0.86, 0.30)))), 3.0));
    color += pow(saturate(dot(n, normalize(lamp + float3(0.0, 0.0, 1.0)))), 40.0) * 0.12;
    float amount = sampled.r * opacity;
    return float4(saturate(color) * amount, amount);
}

// MARK: - Lights

// Matches `GlassLight`: three float4, 48 bytes
struct GlassLight {
    float4 place;  // xyz: the middle; w: half the size
    float4 color;  // rgb and opacity
    float4 shape;  // x: 0 a soft dot, 1 a ring, 2 a glow, 3 a flame, 4 a ray, 5 a snowflake; y: the turn; z: the seconds of a flame, or how far a snowflake has tumbled; w: length over width of a ray, or the angle of a snowflake's axis
};

struct GlassLightOut {
    float4 position [[position]];
    float2 point;
    float4 color;
    float4 shape [[flat]];
    float screenY;
    float shine [[flat]];
};

vertex GlassLightOut glassLightVertex(
    uint id [[vertex_id]],
    uint instance [[instance_id]],
    constant GlassLight *lights [[buffer(0)]],
    constant GlassStage &stage [[buffer(1)]]
) {
    GlassLight light = lights[instance];
    float2 corner = float2(id & 1, id >> 1) * 2.0 - 1.0;
    float2 scaled = corner * light.place.w * float2(1.0, abs(light.shape.x - 4.0) < 0.5 ? 1.0 / max(light.shape.w, 1.0) : 1.0);
    float c = cos(light.shape.y), s = sin(light.shape.y);
    float2 turned = float2(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c);
    float3 spot = float3(turned, 0.0);
    GlassLightOut out;
    out.shine = 1.0;
    if (light.shape.x > 4.5) {
        // It tumbles over an axis across it, and flashes as it turns its face to the sun
        float3 axis = float3(cos(light.shape.w), sin(light.shape.w), 0.0), normal = float3(-axis.y, axis.x, 0.0);
        float ct = cos(light.shape.z), st = sin(light.shape.z);
        spot = axis * dot(spot, axis) + (normal * ct + float3(0.0, 0.0, st)) * dot(spot, normal);
        float3 face = float3(0.0, 0.0, ct) - normal * st;
        face *= face.z < 0.0 ? -1.0 : 1.0;
        out.shine = 0.72 + 0.28 * face.z + 0.9 * pow(saturate(dot(face, normalize(SUN + float3(0.0, 0.0, 1.0)))), 24.0);
    }
    out.position = glassProject(light.place.xyz + spot, stage);
    out.point = corner;
    out.color = light.color;
    out.shape = light.shape;
    out.screenY = (1.0 - out.position.y / out.position.w) * 0.5 * stage.screen.y;
    return out;
}

fragment float4 glassLightFragment(GlassLightOut in [[stage_in]], constant GlassStage &stage [[buffer(0)]]) {
    float2 p = in.point;
    float r = length(p);
    float amount = 0.0;
    float bloom = 0.0;
    float3 color = in.color.rgb;
    if (in.shape.x < 0.5) {
        amount = smoothstep(1.0, 0.35, r);
    } else if (in.shape.x < 1.5) {
        float width = fwidth(r) * 1.4 + 0.012;
        amount = smoothstep(width, 0.0, abs(r - 0.92) - 0.012);
    } else if (in.shape.x < 2.5) {
        bloom = exp(-r * r * 4.5) * saturate((1.0 - r) * 3.0);
        // Warm air also dims the blue behind it, which added light alone would turn pink
        amount = 0.9 * bloom * saturate(color.r - color.b);
    } else if (in.shape.x < 3.5) {
        // A candle's flame: clear and blue around the wick, the brightest over it and drawn out to a waving tip
        float y = p.y * 0.5 + 0.5, time = in.shape.z;
        float x = p.x - y * y * (0.075 * sin(5.0 * y - 7.3 * time) + 0.05 * sin(9.0 * y - 12.1 * time + 1.0));
        float up = saturate((y - 0.27) / 0.70), down = saturate((0.27 - y) / 0.22);
        float reach = 0.225 * sqrt(max(1.0 - down * down, 0.0)) * pow(1.0 - up, 0.95) * (1.0 + 0.55 * up);
        float across = abs(x) / max(reach, 0.004);
        // Its tip ends before it gets as thin as a hair
        float inside = smoothstep(1.0, mix(0.62, 0.35, up), across) * smoothstep(0.05, 0.09, y) * smoothstep(0.010, 0.030, reach);
        float heat = smoothstep(0.16, 0.40, y) * (1.0 - 0.45 * smoothstep(0.80, 0.98, y));
        float3 fire = mix(float3(1.0, 0.44, 0.07), float3(1.0, 0.76, 0.24), smoothstep(1.0, 0.45, across));
        fire = mix(fire, float3(1.0, 0.56, 0.12), 0.75 * smoothstep(0.66, 0.96, y));
        fire = mix(fire, float3(1.0, 0.97, 0.80), smoothstep(0.80, 0.10, across) * smoothstep(0.24, 0.44, y) * (1.0 - smoothstep(0.60, 0.92, y)));
        color = mix(float3(0.22, 0.42, 1.0), fire, smoothstep(0.10, 0.30, y + 0.05 * (1.0 - across)));
        // The wick shows through the dark cone over it
        float cone = smoothstep(0.55, 0.05, across) * (1.0 - smoothstep(0.18, 0.34, y));
        amount = inside * mix(0.42, 0.97, heat) * (1.0 - 0.60 * cone);
        bloom = 0.34 * exp(-dot(float2(p.x, 0.62 * (p.y + 0.12)), float2(p.x, 0.62 * (p.y + 0.12))) * 7.0) * saturate((1.0 - r) * 3.0);
        color = mix(float3(1.0, 0.62, 0.22), color, step(0.001, amount));
    } else if (in.shape.x < 4.5) {
        amount = pow(saturate(1.0 - abs(p.y)), 1.5) * smoothstep(1.0, 0.2, abs(p.x));
    } else {
        // Its arms get no thinner than a pixel as it turns its edge to the viewer
        float apart = glassFlake(p * 1.08), width = length(float2(dfdx(apart), dfdy(apart)));
        amount = (1.0 - smoothstep(0.045, 0.045 + 1.4 * width, apart)) * min(1.0, 0.30 / max(width, 0.001)) * min(in.shine, 1.4);
    }
    // Lights melt above the page's text, where they would read as dots of it,
    // and flakes with arms already do above its large number
    float room = in.shape.x > 4.5 ? 120.0 : 6.0;
    float fade = stage.copy.x > 0.0 ? saturate(((stage.copy.x - in.screenY) / stage.copy.y - room) / 70.0) : 1.0;
    float opacity = in.color.a * stage.camera.z * fade;
    // The bloom adds its light, and the shape covers what is behind it
    return float4((color * amount + color * bloom * (1.0 - amount)) * opacity, amount * opacity);
}

// MARK: - Glowing line

struct GlassLineOut {
    float4 position [[position]];
    float across;
    float along;
};

vertex GlassLineOut glassLineVertex(
    uint id [[vertex_id]],
    constant float4 *points [[buffer(0)]],
    constant GlassStage &stage [[buffer(1)]]
) {
    GlassLineOut out;
    out.position = glassProject(points[id * 2].xyz, stage);
    out.across = points[id * 2].w;
    out.along = points[id * 2 + 1].x;
    return out;
}

fragment float4 glassLineFragment(
    GlassLineOut in [[stage_in]],
    constant GlassStage &stage [[buffer(0)]],
    constant float4 &style [[buffer(1)]],  // x: half the core's width over half the strip's; y: the glow; z: opacity; w: the share of it at the start
    constant float4 &color [[buffer(2)]]
) {
    float d = abs(in.across);
    float width = fwidth(in.across);
    float core = smoothstep(style.x + width, style.x - width, d);
    float glow = style.y * exp(-pow(d / 0.34, 2.0)) * saturate((1.0 - d) * 4.0);
    float opacity = style.z * mix(style.w, 1.0, saturate(in.along)) * stage.camera.z;
    return float4(color.rgb * core * opacity + float3(0.80, 0.86, 0.90) * glow * (1.0 - core) * opacity, core * opacity);
}

// MARK: - Whole pictures

struct GlassSheetOut {
    float4 position [[position]];
    float2 uv;
};

vertex GlassSheetOut glassSheetVertex(uint id [[vertex_id]]) {
    float2 corner = float2(id == 1 ? 3.0 : -1.0, id == 2 ? 3.0 : -1.0);
    GlassSheetOut out;
    out.position = float4(corner, 0.0, 1.0);
    out.uv = float2(corner.x + 1.0, 1.0 - corner.y) * 0.5;
    return out;
}

// A Gaussian blur along one direction
fragment float4 glassBlurFragment(
    GlassSheetOut in [[stage_in]],
    constant float2 &step [[buffer(1)]],  // Between two samples, in the picture's shares
    texture2d<float> picture [[texture(0)]],
    sampler linear [[sampler(0)]]
) {
    float4 sum = float4(0.0);
    float total = 0.0;
    for (int index = -8; index <= 8; index += 1) {
        float weight = exp(-float(index * index) / 26.0);
        sum += picture.sample(linear, in.uv + step * float(index)) * weight;
        total += weight;
    }
    return sum / total;
}
