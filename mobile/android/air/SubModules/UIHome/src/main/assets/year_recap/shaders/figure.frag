// The coverage in red, the rounded relief in green and a soft shadow in blue
uniform sampler2D u_glyph;
in vec2 v_uv;
out vec4 o_color;

vec4 glassFigure() {
    vec4 sampled = texture(u_glyph, v_uv);
    float opacity = figure.light.w * stage.camera.z;
    if (figure.layer.x < 0.5) {
        float amount = sampled.b * 0.34 * opacity;
        return vec4(vec3(0.0, 0.05, 0.28) * amount, amount);
    }
    if (figure.layer.x < 1.5) {
        float amount = sampled.r * opacity;
        return vec4(mix(figure.dark.rgb, figure.dark.rgb * vec3(0.52, 0.68, 0.92), figure.layer.y) * amount, amount);
    }
    if (figure.layer.z <= 0.0) { return vec4(figure.light.rgb, 1.0) * sampled.r * opacity; }
    vec2 texel = 1.5 / vec2(textureSize(u_glyph, 0));
    float dx = texture(u_glyph, v_uv + vec2(texel.x, 0.0)).g - texture(u_glyph, v_uv - vec2(texel.x, 0.0)).g;
    float dy = texture(u_glyph, v_uv - vec2(0.0, texel.y)).g - texture(u_glyph, v_uv + vec2(0.0, texel.y)).g;
    vec3 n = normalize((figure.model * vec4(normalize(vec3(vec2(-dx, -dy) * figure.layer.z, 1.0)), 0.0)).xyz);
    vec3 lamp = normalize(vec3(-0.42, 0.78, 0.62));
    float lit = saturate(dot(n, lamp));
    vec3 color = mix(figure.dark.rgb, figure.light.rgb, smoothstep(0.05, 0.50, lit));
    // Porcelain: a cool shade gathers toward the figure's foot, and its lower edge catches light from below
    color = mix(color, mix(figure.dark.rgb, figure.light.rgb, 0.45), 0.42 * smoothstep(0.62, 1.0, v_uv.y));
    color = mix(color, figure.light.rgb, 0.5 * pow(saturate(dot(n, normalize(vec3(0.30, -0.86, 0.30)))), 3.0));
    color += pow(saturate(dot(n, normalize(lamp + vec3(0.0, 0.0, 1.0)))), 40.0) * 0.12;
    float amount = sampled.r * opacity;
    return vec4(saturate(color) * amount, amount);
}

void main() {
    o_color = glassFigure();
}
