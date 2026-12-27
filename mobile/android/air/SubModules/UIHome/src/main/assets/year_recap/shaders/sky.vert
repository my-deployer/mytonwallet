out vec2 v_point;

void main() {
    vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    gl_Position = vec4(corner, 0.9998, 1.0);
    v_point = vec2(corner.x + 1.0, 1.0 - corner.y) * 0.5 * stage.screen.xy;
}
