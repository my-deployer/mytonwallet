// x: half the core's width over half the strip's; y: the glow; z: opacity; w: the share of it at the start
uniform vec4 u_style;
uniform vec3 u_color;
in float v_across;
in float v_along;
out vec4 o_color;

void main() {
    float d = abs(v_across);
    float width = fwidth(v_across);
    float core = smoothstep(u_style.x + width, u_style.x - width, d);
    float glow = u_style.y * exp(-sq(d / 0.34)) * saturate((1.0 - d) * 4.0);
    float opacity = u_style.z * mix(u_style.w, 1.0, saturate(v_along)) * stage.camera.z;
    o_color = vec4(u_color * core * opacity + vec3(0.80, 0.86, 0.90) * glow * (1.0 - core) * opacity, core * opacity);
}
