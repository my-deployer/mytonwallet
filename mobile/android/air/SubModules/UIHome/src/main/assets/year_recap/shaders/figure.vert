out vec2 v_uv;

void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec3 local = vec3(figure.rect.xy + corner * figure.rect.zw, -figure.layer.y * figure.dark.w);
    if (figure.layer.x < 0.5) { local += vec3(0.35, -0.75, 0.0) * figure.dark.w; }
    gl_Position = glassProject((figure.model * vec4(local, 1.0)).xyz);
    v_uv = vec2(corner.x, 1.0 - corner.y);
}
