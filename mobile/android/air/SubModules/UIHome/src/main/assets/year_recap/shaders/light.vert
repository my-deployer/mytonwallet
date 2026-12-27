// xyz: the middle; w: half the size
layout(location = 0) in vec4 a_place;
// rgb and opacity
layout(location = 1) in vec4 a_color;
// x: 0 a soft dot, 1 a ring, 2 a glow, 3 a flame, 4 a ray, 5 a snowflake; y: the turn; z: the seconds of a flame, or how far
// a snowflake has tumbled; w: length over width of a ray, or the angle of a snowflake's axis
layout(location = 2) in vec4 a_shape;

out vec2 v_point;
out vec4 v_color;
flat out vec4 v_shape;
out float v_screenY;
flat out float v_shine;

void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
    vec2 scaled = corner * a_place.w * vec2(1.0, abs(a_shape.x - 4.0) < 0.5 ? 1.0 / max(a_shape.w, 1.0) : 1.0);
    float c = cos(a_shape.y), s = sin(a_shape.y);
    vec3 spot = vec3(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c, 0.0);
    v_shine = 1.0;
    if (a_shape.x > 4.5) {
        // It tumbles over an axis across it, and flashes as it turns its face to the sun
        vec3 axis = vec3(cos(a_shape.w), sin(a_shape.w), 0.0), normal = vec3(-axis.y, axis.x, 0.0);
        float ct = cos(a_shape.z), st = sin(a_shape.z);
        spot = axis * dot(spot, axis) + (normal * ct + vec3(0.0, 0.0, st)) * dot(spot, normal);
        vec3 face = vec3(0.0, 0.0, ct) - normal * st;
        face *= face.z < 0.0 ? -1.0 : 1.0;
        v_shine = 0.72 + 0.28 * face.z + 0.9 * pow(saturate(dot(face, normalize(SUN + vec3(0.0, 0.0, 1.0)))), 24.0);
    }
    gl_Position = glassProject(a_place.xyz + spot);
    v_point = corner;
    v_color = a_color;
    v_shape = a_shape;
    v_screenY = (1.0 - gl_Position.y / gl_Position.w) * 0.5 * stage.screen.y;
}
