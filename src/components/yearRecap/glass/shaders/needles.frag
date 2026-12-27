in vec3 v_normal;
in vec3 v_view;
in vec3 v_warmth;
in vec3 v_paint;
in vec2 v_light;
out vec4 o_color;

// A flat needle with a paler groove along its middle, fresh green where it is young and dark where others cover it
void main() {
    vec3 color = mix(body.dark.rgb, body.light.rgb, 0.18 + 0.42 * v_paint.z);
    color = mix(color, vec3(0.40, 0.73, 0.34), 0.55 * v_light.x);
    color = mix(color, body.light.rgb, 0.40 * smoothstep(0.62, 0.95, v_paint.y));
    color = mix(body.edge.rgb, color, smoothstep(0.0, 0.85, v_paint.x));
    vec3 shade = body.dark.rgb * color / max(mix(body.dark.rgb, body.light.rgb, 0.4), 0.05);
    // Light comes through between them. At the edge of a thin needle the share runs past those of its corners.
    float open = mix(0.12, 1.0, saturate(v_light.y));
    color = glassMatt(color, shade, normalize(v_normal), v_view, open, v_warmth, body.matter.x);
    float opacity = body.edge.w * stage.camera.z;
    o_color = vec4(saturate(color) * opacity, opacity);
}
