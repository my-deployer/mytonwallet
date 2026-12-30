// The number of the tile with the print of wrapping paper
const float PRINT = 9.0;
// How far up a wave of silk goes for each step toward the viewer, as the peak's flag is made
const float SILK_SLANT = 0.45;
// How far from its middle the picture on silk has only such bars, as a share of its half size
const float SILK_PRINT = 0.75;

uniform sampler2D u_picture;
// One map of what the sun reaches first: its depths, and comparisons with them
uniform sampler2D u_sunDepth;
uniform sampler2DShadow u_sunMap;

in vec3 v_point;
in vec3 v_normal;
in vec3 v_model;
in vec3 v_modelNormal;
out vec4 o_color;

// How much of the sun `point` sees. A shadow is sharp next to what casts it and soft far from it.
// Light that gets into a body goes `softness` around it, and past that the sun does not count.
float glassOpen(vec3 point, vec3 n, float softness, vec2 pixel) {
    if (dot(n, SUN) < -softness) { return 0.0; }
    // Turned from pixel to pixel, so that the samples do not show as outlines
    float turn = 2.0 * PI * fract(52.9829 * fract(dot(pixel, vec2(0.06711, 0.00584))));
    vec3 place = (stage.sunMap * vec4(point + n * 2.0, 1.0)).xyz;
    vec2 uv = place.xy * 0.5 + 0.5;
    vec2 perPoint = 0.5 * vec2(length(vec3(stage.sunMap[0].x, stage.sunMap[1].x, stage.sunMap[2].x)));
    float depthPerPoint = length(vec3(stage.sunMap[0].z, stage.sunMap[1].z, stage.sunMap[2].z));
    // How the depth of the surface itself changes across the map, so that it does not count as what covers it
    vec2 across = vec2(dot(n, vec3(stage.sunMap[0].x, stage.sunMap[1].x, stage.sunMap[2].x)),
                       dot(n, vec3(stage.sunMap[0].y, stage.sunMap[1].y, stage.sunMap[2].y))) / (2.0 * perPoint);
    vec2 slope = across / max(dot(n, SUN), 0.3) * depthPerPoint;
    float covers = 0.0, distance = 0.0;
    for (int index = 0; index < 8; index += 1) {
        float angle = turn + 2.4 * float(index);
        vec2 way = vec2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 8.0) * 12.0;
        float under = place.z + dot(way, slope) - textureLod(u_sunDepth, uv + way * perPoint, 0.0).r;
        if (under > 0.0) { covers += 1.0; distance += under; }
    }
    // None for what is too narrow for these samples, whose shadow is then as sharp as they get
    float height = distance / max(covers, 1.0) / depthPerPoint, radius = clamp(height * 0.22, 1.2, 12.0);
    float open = 0.0;
    for (int index = 0; index < 14; index += 1) {
        float angle = turn + 2.4 * float(index);
        vec2 way = vec2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 14.0) * radius;
        open += textureLod(u_sunMap, vec3(uv + way * perPoint, place.z + dot(way, slope)), 0.0);
    }
    // The light of the sky fills the shadow of what is far away
    return mix(open / 14.0, 1.0, smoothstep(50.0, 110.0, height));
}

struct GlassGrain {
    vec3 slope;  // In the model's space
    float height;
    float tone;
};

// `drift` is the height of the drifts there
GlassGrain glassGrain(vec3 model, vec3 n, float drift) {
    float kind = body.grain.x;
    vec3 p = model * body.stretch.w * body.grain.y;
    GlassGrain grain;
    if (body.matter.z > 0.5 && body.matter.z < 1.5) {
        // Down the slope, a whole number of tiles around the body
        float angle = atan(p.x, p.z);
        float around = max(1.0, round(2.0 * PI * 0.7 * body.dark.w * body.grain.y));
        vec3 aside = vec3(cos(angle), 0.0, -sin(angle));
        vec3 up = normalize(cross(n, aside) + vec3(0.0, 0.0001, 0.0));
        up *= up.y < 0.0 ? -1.0 : 1.0;
        vec2 uv = vec2(angle / (2.0 * PI) * around, 0.8 * p.y - 0.6 * length(p.xz));
        vec4 texel = texture(u_grains, vec3(uv, kind));
        grain.slope = aside * (texel.r - 0.5) + up * (texel.g - 0.5);
        grain.height = texel.b;
        grain.tone = texel.a;
    } else {
        vec3 share = pow(abs(n), vec3(4.0));
        share /= share.x + share.y + share.z;
        vec4 x = texture(u_grains, vec3(p.zy, kind)), y = texture(u_grains, vec3(p.xz + 0.31, kind)), z = texture(u_grains, vec3(p.xy + 0.63, kind));
        grain.slope = share.x * vec3(0.0, x.g - 0.5, x.r - 0.5) + share.y * vec3(y.r - 0.5, 0.0, y.g - 0.5)
            + share.z * vec3(z.r - 0.5, z.g - 0.5, 0.0);
        grain.height = dot(share, vec3(x.b, y.b, z.b));
        grain.tone = dot(share, vec3(x.a, y.a, z.a));
    }
    grain.slope *= body.grain.z;
    if (body.matter.w > 0.0) {
        vec3 place = model * body.stretch.w;
        vec3 rise = vec3(glassDrift(place + vec3(1.5, 0.0, 0.0), n), glassDrift(place + vec3(0.0, 1.5, 0.0), n),
                             glassDrift(place + vec3(0.0, 0.0, 1.5), n)) - drift;
        grain.slope += rise / 1.5 * body.matter.w;
    }
    return grain;
}

// Satin metal: a blurred picture of a bright sky with the sun in it over a dark ground
vec3 glassMetal(vec3 light, vec3 dark, vec3 n, vec3 v, float open, vec3 warmth) {
    vec3 r = reflect(-v, n);
    float sky = smoothstep(-0.75, 0.85, r.y + 0.30 * r.z) - 0.22 * exp(-sq((r.y + 0.12) / 0.20));
    // What lies under it throws some light back
    sky += 0.34 * exp(-sq((r.y + 0.82) / 0.24));
    vec3 color = mix(dark, light, saturate(sky) * (0.45 + 0.55 * open));
    color += (1.0 - color) * (0.10 + 0.70 * open) * pow(saturate(dot(r, SUN)), 9.0) * mix(light, vec3(1.0), 0.5);
    return color + 0.35 * warmth * light;
}

// Polished silver: a bright window at the left and a dark room at the right
vec3 glassSilver(vec3 light, vec3 dark, vec3 n, vec3 v, float open, vec3 warmth) {
    float side = n.x - v.x;
    float room = 0.94 + 0.10 * n.y - 0.80 * exp(-sq((side - 0.42) / 0.26)) - 0.75 * exp(-sq((side + 0.95) / 0.30));
    vec3 color = mix(dark, light, saturate(room) * (0.88 + 0.12 * open));
    color += (1.0 - color) * exp(-sq((side + 0.34) / 0.17));
    return color + 0.20 * warmth * light;
}

// Thin silk: the light of the sky slides over its folds, and the sun shines through where it does not reach the front.
// `print` is how much of the white picture there is.
vec3 glassSilk(vec3 light, vec3 dark, vec3 edge, float print, vec3 n, vec3 v, float open, vec3 warmth) {
    float lit = saturate(0.5 + 0.5 * dot(n, SUN)) * mix(0.80, 1.0, open);
    vec3 cloth = mix(edge, dark, smoothstep(0.46, 0.68, lit));
    cloth = mix(cloth, light, smoothstep(0.66, 0.90, lit));
    vec3 color = mix(cloth, mix(vec3(0.58, 0.76, 0.99), vec3(1.0), smoothstep(0.48, 0.76, lit)), print);
    // Threads lie across the folds, so a highlight is a wide band along a fold and has no hot spot
    float band = pow(saturate(dot(n, normalize(vec3(-0.55, 0.28, 0.79)))), 26.0), thin = pow(1.0 - saturate(abs(dot(n, v))), 3.0);
    color += (1.0 - color) * (0.46 * band * (0.35 + 0.65 * open) + 0.14 * thin);
    return color + 0.30 * warmth * mix(light, vec3(1.0), print);
}

// The colors of a rainbow as `t` goes from one whole number to the next
vec3 glassRainbow(float t) {
    return 0.5 + 0.5 * cos(2.0 * PI * (t + vec3(0.0, 0.33, 0.67)));
}

// A bright window, the sun and the horizon as smooth foil shows them
float glassGlare(vec3 r) {
    return 0.95 * pow(saturate(dot(r, SUN)), 6.0) + 0.75 * exp(-sq((r.x + 0.42) / 0.13)) * saturate(0.35 + r.y)
        + 0.55 * exp(-sq((r.y - 0.12) / 0.08)) + 0.45 * exp(-sq((r.x - 0.52) / 0.09));
}

// The splinter that `p` is in, of a sheet broken into uneven ones, about one in each cell of size 1
vec2 glassSplinter(vec2 p) {
    vec2 cell = floor(p), nearest = cell;
    float distance = 9.0;
    for (int y = -1; y <= 1; y += 1) {
        for (int x = -1; x <= 1; x += 1) {
            vec2 near = cell + vec2(x, y);
            float apart = lengthSquared(p - near - vec2(grainHash(near, 999.0, 2.0), grainHash(near, 999.0, 3.0)));
            if (apart < distance) { distance = apart; nearest = near; }
        }
    }
    return nearest;
}

// Wrapping foil with a print of snowflakes: glittering ones of the color `ink`, plain ones and silver ones in all colors.
// It goes around a box of size 1.
vec3 glassFoil(vec3 model, vec3 wall, vec3 light, vec3 dark, vec3 ink, vec3 n, vec3 v, float open) {
    vec3 r = reflect(-v, n), side = abs(wall);
    float glare = glassGlare(r) * (0.35 + 0.65 * open);
    vec3 color = dark * (0.55 + 0.75 * saturate(0.5 + 0.5 * r.y));
    color = mix(color, mix(light, vec3(1.0), 0.55 * saturate(glare)), saturate(glare));

    // The sheet goes around the upright edges of the box and from its front over its top
    bool isTop = side.y > side.x && side.y > side.z;
    vec2 uv = isTop ? vec2(model.x - 0.5, model.y - model.z + 0.5) : vec2(model.x - (model.x < 0.0 ? -model.z : model.z), model.y);
    float sharpness = log2(max(max(length(dFdx(model)), length(dFdy(model))) * 512.0, 1.0));
    vec4 print = textureLod(u_grains, vec3(uv, PRINT), sharpness);
    float lit = 0.78 + 0.30 * saturate(0.5 + 0.5 * r.y);
    if (print.x > 0.01) {
        float glitter = grainHash(glassSplinter(uv * 190.0), 999.0, 1.0);
        color = mix(color, ink * lit * (0.88 + 0.26 * glitter), print.x);
    }
    color = mix(color, vec3(0.10, 0.80, 0.88) * lit, print.y);
    if (print.z > 0.01) {
        // Splinters that each show a color of their own
        vec2 nearest = glassSplinter(uv * 46.0);
        float hue = grainHash(nearest, 999.0, 4.0) + 0.8 * r.x + 0.6 * r.y;
        vec3 silver = mix(vec3(0.80), glassRainbow(hue), 0.38) * (0.70 + 0.55 * grainHash(nearest, 999.0, 5.0));
        color = mix(color, silver * lit * 1.1, print.z);
    }
    color = mix(color, mix(glassRainbow(1.7 * uv.x + 2.3 * uv.y + 0.5 * r.x), vec3(1.0), 0.18), print.w);
    // The film over the print shines too
    color += (1.0 - color) * 0.55 * saturate(glare) * max(max(print.x, print.y), max(print.z, print.w));
    return color * mix(0.55, 1.0, open);
}

// A silver ribbon that shimmers in pale colors
vec3 glassPearl(vec3 model, vec3 light, vec3 dark, vec3 n, vec3 v, float open) {
    vec3 r = reflect(-v, n);
    vec3 color = mix(dark, light, smoothstep(-0.65, 0.75, r.y + 0.35 * r.z) * (0.45 + 0.55 * open));
    color *= mix(vec3(1.0), glassRainbow(1.1 * r.x + 0.9 * r.y + 0.6 * length(model)) * 0.7 + 0.55, 0.42);
    return color + (1.0 - color) * 0.85 * saturate(glassGlare(r)) * (0.30 + 0.70 * open);
}

// Wax of `color`: smooth and a little oily, and light goes through it, so its shadows are soft, its thin edges are pale and
// it glows from inside next to a flame
vec3 glassWax(vec3 color, vec3 shade, vec3 n, vec3 v, float open, vec3 warmth) {
    const float softness = 0.75;
    float direct = saturate((dot(n, SUN) + softness) / (1.0 + softness)) * mix(open, 1.0, 0.45);
    vec3 albedo = pow(saturate(mix(shade, color, 0.35 + 0.65 * direct)), vec3(2.2));
    vec3 above = pow(mix(stage.heaven[1].rgb, vec3(1.0), 0.80), vec3(2.2)), below = pow(mix(stage.heaven[3].rgb, vec3(1.0), 0.66), vec3(2.2));
    float edge = pow(1.0 - saturate(dot(n, v)), 2.5);
    vec3 lit = albedo * (vec3(1.0, 0.95, 0.88) * 1.35 * direct + mix(below, above, 0.5 + 0.5 * n.y) * 0.62);
    lit += edge * 0.30 * sqrt(albedo) * (0.35 + 0.65 * direct);
    // Light that has gone through the wax keeps its color and gets paler where there is more of it
    float through = max(warmth.r, max(warmth.g, warmth.b));
    lit += sqrt(albedo) * vec3(1.0, 0.66, 0.36) * (0.55 * through + 1.15 * through * through);
    lit = lit * (1.0 + lit / 4.0) / (1.0 + lit);
    vec3 result = pow(saturate(lit * 1.32), vec3(1.0 / 2.2));
    float toLight = saturate(dot(n, normalize(SUN + v)));
    float sheen = (0.13 * pow(toLight, 8.0) + 0.42 * pow(toLight, 70.0)) * open + 0.10 * edge;
    return result + (1.0 - result) * sheen;
}

// A tile as those under the icons in the app's settings: a plain gradient with a thin light line in its edge, brighter at the
// top. `place` is from -1 to 1, and `edge` goes from 0 at its border to 1 past the line.
vec3 glassTile(vec3 light, vec3 dark, vec2 place, float edge) {
    float line = smoothstep(1.0, 0.7, edge) * mix(0.15, 0.30, smoothstep(0.6, 1.0, place.y));
    return mix(mix(dark, light, saturate(0.5 + 0.5 * place.y)), vec3(1.0), line);
}

// The matte enamel of the logo's coin on the wallet's first screen (`logoCoinFragment`), of any color. White parts of the
// picture stand out of it a little.
vec3 glassEnamel(vec3 wall, vec3 v, float open) {
    // The back has the picture too, the right way around for who looks at it
    float side = v_model.z < 0.0 ? -1.0 : 1.0;
    vec2 face = v_model.xy, uv = 0.5 + 0.5 * vec2(side * face.x, -face.y);
    float radius = length(face), brim = max(fwidth(radius), 0.004);
    vec3 color = mix(body.dark.rgb, body.light.rgb, 0.4), bump = vec3(0.0);
    float white = 0.0, shadow = 0.0;
    if (body.middle.w > 0.5) {
        const vec3 grey = vec3(0.33);
        const vec2 step = vec2(0.006, 0.0);
        float on = 1.0 - smoothstep(0.984 - brim, 0.984, radius);
        vec4 sampled = texture(u_picture, uv);
        color = mix(color, sampled.rgb / max(sampled.a, 0.001), sampled.a * on);
        white = smoothstep(0.55, 0.95, min(color.r, min(color.g, color.b)));
        bump = on * vec3(side * dot(texture(u_picture, uv + step.xy).rgb - texture(u_picture, uv - step.xy).rgb, grey),
                           dot(texture(u_picture, uv - step.yx).rgb - texture(u_picture, uv + step.yx).rgb, grey), 0.0);
        shadow = on * saturate(dot(texture(u_picture, uv - vec2(0.007, 0.010), 1.5).rgb - sampled.rgb, grey));
    }
    vec3 n = normalize((body.model * vec4(wall - 0.30 * bump, 0.0)).xyz);
    // What turns away from the sun gets darker by itself, and the edge of the body's own shadow would show as a line there
    open = mix(1.0, open, smoothstep(0.0, 0.35, dot(n, SUN)));

    // Lighter toward the top and deeper toward the bottom and around the edge, in the color's own shades
    vec3 facing = normalize((body.model * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
    float height = dot(v_point - body.middle.xyz, normalize(vec3(0.0, 1.0, 0.0001) - facing * facing.y)) / body.dark.w;
    float upright = abs(wall.z);
    vec3 enamel = pow(color, vec3(mix(exp2(-0.72 * height), 1.0, white)));
    enamel = mix(mix(enamel * enamel, enamel, white), enamel, smoothstep(0.1, 0.9, upright));
    vec3 deep = mix(0.80 * pow(enamel, vec3(2.2)), mix(body.light.rgb, vec3(1.0), 0.30) * vec3(0.72, 0.80, 0.94), white);
    vec3 glow = mix(pow(enamel, vec3(0.6)), vec3(1.0), 0.30);

    vec3 light = normalize(vec3(-0.42, 0.50, 0.757));
    float lit = dot(n, light) - light.z;
    color = mix(enamel, glow, saturate(lit) * 0.9);
    color = mix(color, deep, max(max(saturate(-lit * 0.85), 0.32 * shadow), 0.62 * (1.0 - open)));
    float toLight = saturate(dot(n, normalize(light + v)));
    float sheen = 0.16 * pow(toLight, 9.0) + 0.14 * pow(1.0 - saturate(dot(n, v)), 3.0);
    float brink = smoothstep(0.15, 0.55, upright) * (1.0 - smoothstep(0.88, 0.99, upright));
    sheen += brink * (0.06 + 0.64 * pow(toLight, 20.0)) * open;
    return color + (1.0 - color) * sheen * mix(enamel, vec3(1.0), 0.75);
}

// The wall of a ball of clear glass, next to nothing in the middle. At its outline it bends what is behind it into a deep band
// and gathers the light of the sky in two bright lines, its outer and its inner side, most of it toward the sun. A window is
// mirrored at the upper left and once more, faint and thin, in the far wall.
vec4 glassClear(vec3 light, vec3 deep, vec3 n, vec3 v) {
    vec2 aside = (n - v * dot(n, v)).xy;
    float away = length(aside), angle = atan(aside.y, aside.x + 0.00001);
    float toSun = 0.5 + 0.5 * cos(angle - 2.25), fromSun = 0.5 + 0.5 * cos(angle + 0.85), lit = toSun * toSun + 0.45 * pow(fromSun, 4.0);
    float band = 0.34 * smoothstep(0.86, 0.97, away) * (1.0 - 0.5 * toSun);
    float line = exp(-sq((away - 0.988) / 0.010)) * (0.32 + 0.60 * lit) + 0.34 * exp(-sq((away - 0.936) / 0.009)) * lit;
    float glow = 0.03 + 0.24 * pow(away, 16.0) * (0.35 + 0.65 * toSun);

    // The panes of the window: across them and from the inner one to the outer one, each from -1 to 1
    vec2 pane = vec2((angle - 2.50) / 0.36, (away - 0.795) / 0.095);
    vec2 frame = smoothstep(1.0, 0.88, abs(pane)), bar = smoothstep(0.03, 0.08, abs(pane - vec2(0.0, 0.05)) * vec2(1.0, 0.45));
    float window = frame.x * frame.y * mix(0.35, 1.0, bar.x * bar.y) * (0.42 + 0.16 * pane.y - 0.14 * pane.x);
    float echo = 0.40 * exp(-sq(sq((angle + 0.28) / 0.34))) * exp(-sq((away - 0.880) / 0.016));

    float shine = 1.0 - (1.0 - glow) * (1.0 - saturate(line)) * (1.0 - window) * (1.0 - echo);
    return vec4(mix(deep * band, light, shine), band + shine * (1.0 - band));
}

vec4 glassBody() {
    vec3 wall = normalize(v_modelNormal);
    vec3 v = normalize(vec3(0.0, 0.0, stage.camera.x) - v_point);
    if (body.glow.w > 9.5) {
        // A pane has one color all over
        vec2 point = stage.screen.zw + vec2(v_point.x, -v_point.y) * stage.camera.x / (stage.camera.x - v_point.z);
        return vec4(mix(glassSky(point), body.light.rgb, body.edge.w), 1.0)
#ifndef SOLID
            * stage.camera.z
#endif
            ;
    }
    if (body.glow.w > 8.5) {
        return glassClear(body.light.rgb, body.dark.rgb, normalize(v_normal), v) * body.edge.w * stage.camera.z;
    }
    float open = glassOpen(v_point, normalize(v_normal), body.matter.x, gl_FragCoord.xy);
    vec3 color;
    if (body.matter.z > 1.5) {
        color = glassEnamel(wall, v, open);
    } else if (body.glow.w > 5.5 && body.glow.w < 6.5) {
        color = glassTile(body.light.rgb, body.dark.rgb, v_model.xy, 1.0 - length(wall.xy));
    } else {
        float drift = body.matter.w > 0.0 ? glassDrift(v_model * body.stretch.w, wall) : 0.0;
        GlassGrain grain = glassGrain(v_model, wall, drift);
        float along = dot((v_point.xy - body.middle.xy) / body.dark.w, vec2(-0.32, 0.86));
        color = mix(body.dark.rgb, body.light.rgb, 0.22 + 0.34 * smoothstep(-0.8, 0.9, along));
        color = mix(color, body.edge.rgb * 0.8, body.grain.w * saturate(1.15 - 1.5 * grain.height));
        color *= 1.0 + body.grain.w * (grain.tone - 0.5);
        color = mix(color, body.edge.rgb, body.matter.y * smoothstep(1.0, 0.45, length(v_modelNormal)));
        vec3 shade = body.dark.rgb * color / max(mix(body.dark.rgb, body.light.rgb, 0.4), 0.05);
        vec3 n = normalize((body.model * vec4(wall - grain.slope + wall * dot(grain.slope, wall), 0.0)).xyz);
        vec3 warmth = glassWarmth(v_point, n);
        if (body.glow.w > 7.5) {
            // The picture goes along as the waves push the cloth up
            vec2 place = v_model.xy - vec2(0.0, SILK_SLANT * v_model.z);
            // The bars of the logo that end at its top and bottom go on to the edges of the cloth
            place.y = clamp(place.y, -SILK_PRINT, SILK_PRINT);
            vec4 printed = texture(u_picture, 0.5 + 0.5 * vec2(place.x, -place.y));
            float amount = body.middle.w * printed.a * smoothstep(0.12, 0.95, printed.r) * smoothstep(1.0, 0.96, length(place));
            color = glassSilk(body.light.rgb, body.dark.rgb, body.edge.rgb, amount, n, v, open, warmth);
        } else if (body.glow.w > 6.5) {
            color = glassSilver(body.light.rgb, body.dark.rgb, n, v, open, warmth);
        } else if (body.glow.w > 3.5 && body.glow.w < 4.5) {
            color = glassWax(color, shade, n, v, open, warmth);
        } else if (body.glow.w > 2.5 && body.glow.w < 3.5) {
            color = glassPearl(v_model, body.light.rgb, body.dark.rgb, n, v, open);
        } else if (body.glow.w > 1.5 && body.glow.w < 2.5) {
            color = glassFoil(v_model, wall, body.light.rgb, body.dark.rgb, body.edge.rgb, n, v, open);
        } else if (body.glow.w > 0.5 && body.glow.w < 1.5) {
            color = glassMetal(body.light.rgb, body.dark.rgb, n, v, open, warmth);
        } else {
            color = glassMatt(color, shade, n, v, open, warmth, body.matter.x);
            color += (1.0 - color) * body.glow.z * open * pow(saturate(dot(n, normalize(SUN + v))), 11.0);
        }
    }
    color = mix(color, body.light.rgb, body.glow.x);
#ifdef SOLID
    return vec4(saturate(color), 1.0);
#endif
    float opacity = body.edge.w * stage.camera.z * mix(body.fade.w, 1.0, smoothstep(0.0, 1.0, dot(v_model.xy, body.fade.xy) + body.fade.z));
    return vec4(saturate(color) * opacity, opacity);
}

void main() {
    o_color = glassBody();
#ifdef SOLID
    // Nothing shows through the body, so in place of the opacity goes its number
    o_color.a = body.glow.y;
#endif
}
