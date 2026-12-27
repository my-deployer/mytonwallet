// The number of the tile with the print of wrapping paper
const int PRINT = 9;

uniform int u_kind;
out vec4 o_color;

// Every grain is a tile that meets itself at its edges: how much its relief rises over a pixel to the right and up around
// 0.5, its height, and its tone

float grainNoise(vec2 uv, vec2 period, float seed) {
    vec2 p = uv * period, i = floor(p), f = p - i;
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(grainHash(i, period, seed), grainHash(i + vec2(1.0, 0.0), period, seed), f.x),
               mix(grainHash(i + vec2(0.0, 1.0), period, seed), grainHash(i + 1.0, period, seed), f.x), f.y);
}

float grainNoise(vec2 uv, float period, float seed) { return grainNoise(uv, vec2(period), seed); }

float grainSum(vec2 uv, vec2 period, int octaves, float seed) {
    float sum = 0.0, share = 0.5;
    for (int octave = 0; octave < octaves; octave += 1) {
        sum += share * grainNoise(uv, period, seed + float(octave));
        period *= 2.0;
        share *= 0.5;
    }
    return sum / (1.0 - share * 2.0);
}

float grainSum(vec2 uv, float period, int octaves, float seed) { return grainSum(uv, vec2(period), octaves, seed); }

// Packed granules of different sizes
vec2 grainSnow(vec2 uv) {
    const float period = 52.0;
    vec2 p = uv * period, cell = floor(p);
    float height = 0.0, tone = 0.5;
    for (int y = -1; y <= 1; y += 1) {
        for (int x = -1; x <= 1; x += 1) {
            vec2 near = cell + vec2(x, y);
            vec2 middle = near + vec2(grainHash(near, period, 1.0), grainHash(near, period, 2.0));
            float size = 0.45 + 0.55 * grainHash(near, period, 3.0);
            float bump = size * sqrt(saturate(1.0 - lengthSquared(p - middle) / (size * size)));
            if (bump > height) { height = bump; tone = grainHash(near, period, 4.0); }
        }
    }
    return vec2(0.7 * height + 0.3 * grainNoise(uv, 128.0, 5.0), tone);
}

// Pillows of drifted snow
vec2 grainDrift(vec2 uv) {
    float height = 0.0, share = 0.5;
    for (float period = 5.0; period < 30.0; period *= 2.0) {
        float bump = 1.0 - abs(2.0 * grainNoise(uv, period, period) - 1.0);
        height += share * bump * bump * (3.0 - 2.0 * bump);
        share *= 0.5;
    }
    return vec2(height / 0.875, grainSum(uv, 6.0, 3, 9.0));
}

// Fir needles lying over one another, their tips down
vec2 grainNeedles(vec2 uv) {
    vec2 found = vec2(0.0, 0.3);
    for (int layer = 0; layer < 4; layer += 1) {
        const vec2 grid = vec2(30.0, 9.0);
        vec2 p = uv * grid + vec2(0.37, 0.29) * float(layer), cell = floor(p);
        for (int y = 0; y <= 2; y += 1) {
            for (int x = -2; x <= 2; x += 1) {
                vec2 near = cell + vec2(x, y);
                float seed = float(layer) * 5.0;
                vec2 root = near + vec2(grainHash(near, grid, seed + 1.0), grainHash(near, grid, seed + 2.0));
                vec2 way = (p - root) / grid;
                float length = 0.11 + 0.07 * grainHash(near, grid, seed + 3.0), slant = 0.8 * (grainHash(near, grid, seed + 4.0) - 0.5);
                float along = -way.y / length;
                if (along <= 0.0 || along >= 1.0) { continue; }
                float width = 0.0085 * (1.0 - 0.75 * along) * smoothstep(0.0, 0.12, along);
                float across = abs(way.x - slant * way.y) / max(width, 0.0001);
                float height = sqrt(saturate(1.0 - across * across)) * (0.35 + 0.65 * grainHash(near, grid, seed + 5.0)) * (0.55 + 0.45 * along);
                if (height > found.x) { found = vec2(height, grainHash(near, grid, seed + 5.0)); }
            }
        }
    }
    return found;
}

// Threads going over and under one another
vec2 grainWeave(vec2 uv) {
    const float count = 40.0;
    vec2 p = uv * count, cell = floor(p), f = p - cell - 0.5;
    bool isAcross = mod(cell.x + cell.y, 2.0) > 0.5;
    vec2 strand = isAcross ? f.yx : f;
    float height = sqrt(saturate(1.0 - 3.6 * strand.x * strand.x)) * (0.72 + 0.28 * cos(PI * strand.y));
    float number = isAcross ? cell.y : cell.x + 91.0;
    return vec2(height, grainHash(vec2(number, 3.0), vec2(200.0), 1.0));
}

// Smooth bark: fibres along the tile's height
vec2 grainWood(vec2 uv) {
    vec2 bent = uv + vec2(0.02 * grainNoise(uv, 4.0, 1.0), 0.0);
    float fibre = 0.55 * grainNoise(bent, vec2(30.0, 4.0), 3.0) + 0.45 * grainNoise(bent, vec2(76.0, 9.0), 4.0);
    return vec2(fibre, 0.5 * fibre + 0.5 * grainSum(uv, vec2(6.0, 4.0), 3, 5.0));
}

// Faces of split ice, each with a slope of its own
vec2 grainRock(vec2 uv) {
    float height = 0.0, share = 0.62, tone = 0.0;
    for (float period = 7.0; period < 30.0; period *= 2.0) {
        vec2 p = uv * period, cell = floor(p), nearest = cell, middle = p;
        float distance = 9.0;
        for (int y = -1; y <= 1; y += 1) {
            for (int x = -1; x <= 1; x += 1) {
                vec2 near = cell + vec2(x, y);
                vec2 place = near + vec2(grainHash(near, period, 1.0), grainHash(near, period, 2.0));
                float apart = lengthSquared(p - place);
                if (apart < distance) { distance = apart; nearest = near; middle = place; }
            }
        }
        vec2 slope = vec2(grainHash(nearest, period, 3.0), grainHash(nearest, period, 4.0)) - 0.5;
        height += share * dot(p - middle, slope);
        tone += share * grainHash(nearest, period, 5.0);
        share *= 0.5;
    }
    return vec2(0.5 + height, tone);
}

// Crumpled foil: soft folds that run into one another
vec2 grainFoil(vec2 uv) {
    vec2 bent = uv + 0.05 * vec2(grainNoise(uv, 5.0, 1.0), grainNoise(uv, 5.0, 2.0));
    float height = 0.0, share = 0.55;
    for (float period = 4.0; period < 40.0; period *= 2.0) {
        float fold = 1.0 - abs(2.0 * grainNoise(bent, period, period + 3.0) - 1.0);
        height += share * fold * fold;
        share *= 0.5;
    }
    return vec2(height, grainSum(uv, 6.0, 3, 9.0));
}

// Where the shapes printed on wrapping paper are. x: pink flakes, y: cyan ones, z: silver ones and dots, w: stars
vec4 glassPrint(vec2 uv) {
    const vec3 flakes[8] = vec3[8](
        vec3(0.72, 0.33, 0.23), vec3(0.76, 0.86, 0.13), vec3(0.25, 0.82, 0.21), vec3(0.24, 0.20, 0.105), vec3(0.55, 0.62, 0.075),
        vec3(0.97, 0.60, 0.095), vec3(0.50, 0.93, 0.080), vec3(0.47, 0.10, 0.070)
    );
    const vec3 stars[3] = vec3[3](vec3(0.47, 0.38, 0.10), vec3(0.99, 0.09, 0.09), vec3(0.04, 0.42, 0.08));
    vec4 print = vec4(0.0);
    for (int index = 0; index < 8; index += 1) {
        vec2 p = uv - flakes[index].xy;
        p = (p - round(p)) / flakes[index].z;
        float turn = 0.7 * float(index), c = cos(turn), s = sin(turn);
        float on = 1.0 - smoothstep(0.10, 0.13, glassFlake(vec2(p.x * c - p.y * s, p.x * s + p.y * c) * 1.1));
        int kind = index < 2 ? 0 : index == 2 ? 2 : 1;
        print[kind] = max(print[kind], on);
    }
    for (int index = 0; index < 3; index += 1) {
        vec2 p = uv - stars[index].xy;
        p = abs(p - round(p)) / stars[index].z;
        print.w = max(print.w, 1.0 - smoothstep(0.92, 1.0, pow(p.x * 1.25, 0.55) + pow(p.y, 0.55)));
    }
    for (int index = 0; index < 14; index += 1) {
        vec2 p = uv - vec2(grainHash(vec2(index, 3.0), 64.0, 1.0), grainHash(vec2(index, 5.0), 64.0, 2.0));
        float size = 0.010 + 0.010 * grainHash(vec2(index, 7.0), 64.0, 3.0);
        print.z = max(print.z, 1.0 - smoothstep(size - 0.003, size, length(p - round(p))));
    }
    return print;
}

vec2 grainAt(vec2 uv, int kind) {
    switch (kind) {
        case 0: return vec2(0.6 * grainNoise(uv, 110.0, 1.0) + 0.4 * grainNoise(uv, 220.0, 2.0), grainSum(uv, 7.0, 4, 3.0));
        case 1: return grainSnow(uv);
        case 2: return grainNeedles(uv);
        case 3: return grainWeave(uv);
        case 4: return grainWood(uv);
        case 5: return grainRock(uv);
        case 6: return grainDrift(uv);
        case 8: return grainFoil(uv);
        // Wax: soft dents of cooling
        default: return vec2(grainSum(uv, 4.0, 2, 1.0), grainSum(uv, 4.0, 4, 5.0));
    }
}

void main() {
    const float size = 512.0;
    vec2 uv = gl_FragCoord.xy / size;
    if (u_kind == PRINT) {
        o_color = glassPrint(uv);
        return;
    }
    vec2 here = grainAt(uv, u_kind);
    float right = grainAt(uv + vec2(1.0 / size, 0.0), u_kind).x, up = grainAt(uv + vec2(0.0, 1.0 / size), u_kind).x;
    o_color = vec4(saturate(0.5 + 1.6 * (vec2(right, up) - here.x)), saturate(here));
}
