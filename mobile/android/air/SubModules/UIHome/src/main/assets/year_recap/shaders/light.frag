in vec2 v_point;
in vec4 v_color;
flat in vec4 v_shape;
in float v_screenY;
flat in float v_shine;
out vec4 o_color;

void main() {
    vec2 p = v_point;
    float r = length(p);
    float amount = 0.0;
    float bloom = 0.0;
    vec3 color = v_color.rgb;
    if (v_shape.x < 0.5) {
        amount = smoothstep(1.0, 0.35, r);
    } else if (v_shape.x < 1.5) {
        float width = fwidth(r) * 1.4 + 0.012;
        amount = smoothstep(width, 0.0, abs(r - 0.92) - 0.012);
    } else if (v_shape.x < 2.5) {
        bloom = exp(-r * r * 4.5) * saturate((1.0 - r) * 3.0);
        // Warm air also dims the blue behind it, which added light alone would turn pink
        amount = 0.9 * bloom * saturate(color.r - color.b);
    } else if (v_shape.x < 3.5) {
        // A candle's flame: clear and blue around the wick, the brightest over it and drawn out to a waving tip
        float y = p.y * 0.5 + 0.5, time = v_shape.z;
        float x = p.x - y * y * (0.075 * sin(5.0 * y - 7.3 * time) + 0.05 * sin(9.0 * y - 12.1 * time + 1.0));
        float up = saturate((y - 0.27) / 0.70), down = saturate((0.27 - y) / 0.22);
        float reach = 0.225 * sqrt(max(1.0 - down * down, 0.0)) * pow(1.0 - up, 0.95) * (1.0 + 0.55 * up);
        float across = abs(x) / max(reach, 0.004);
        // Its tip ends before it gets as thin as a hair
        float inside = smoothstep(1.0, mix(0.62, 0.35, up), across) * smoothstep(0.05, 0.09, y) * smoothstep(0.010, 0.030, reach);
        float heat = smoothstep(0.16, 0.40, y) * (1.0 - 0.45 * smoothstep(0.80, 0.98, y));
        vec3 fire = mix(vec3(1.0, 0.44, 0.07), vec3(1.0, 0.76, 0.24), smoothstep(1.0, 0.45, across));
        fire = mix(fire, vec3(1.0, 0.56, 0.12), 0.75 * smoothstep(0.66, 0.96, y));
        fire = mix(fire, vec3(1.0, 0.97, 0.80), smoothstep(0.80, 0.10, across) * smoothstep(0.24, 0.44, y) * (1.0 - smoothstep(0.60, 0.92, y)));
        color = mix(vec3(0.22, 0.42, 1.0), fire, smoothstep(0.10, 0.30, y + 0.05 * (1.0 - across)));
        // The wick shows through the dark cone over it
        float cone = smoothstep(0.55, 0.05, across) * (1.0 - smoothstep(0.18, 0.34, y));
        amount = inside * mix(0.42, 0.97, heat) * (1.0 - 0.60 * cone);
        bloom = 0.34 * exp(-dot(vec2(p.x, 0.62 * (p.y + 0.12)), vec2(p.x, 0.62 * (p.y + 0.12))) * 7.0) * saturate((1.0 - r) * 3.0);
        color = mix(vec3(1.0, 0.62, 0.22), color, step(0.001, amount));
    } else if (v_shape.x < 4.5) {
        amount = pow(saturate(1.0 - abs(p.y)), 1.5) * smoothstep(1.0, 0.2, abs(p.x));
    } else {
        // Its arms get no thinner than a pixel as it turns its edge to the viewer
        float apart = glassFlake(p * 1.08), width = length(vec2(dFdx(apart), dFdy(apart)));
        amount = (1.0 - smoothstep(0.045, 0.045 + 1.4 * width, apart)) * min(1.0, 0.30 / max(width, 0.001)) * min(v_shine, 1.4);
    }
    // Lights melt above the page's text, where they would read as dots of it,
    // and flakes with arms already do above its large number
    float room = v_shape.x > 4.5 ? 120.0 : 6.0;
    float fade = stage.copy.x > 0.0 ? saturate(((stage.copy.x - v_screenY) / stage.copy.y - room) / 70.0) : 1.0;
    float opacity = v_color.a * stage.camera.z * fade;
    // The bloom adds its light, and the shape covers what is behind it
    o_color = vec4((color * amount + color * bloom * (1.0 - amount)) * opacity, amount * opacity);
}
