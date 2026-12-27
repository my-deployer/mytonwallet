layout(location = 0) in vec3 a_position;

// The body as the sun sees it
void main() {
    vec4 place = stage.sunMap * (body.model * vec4(a_position + sign(a_position) * body.stretch.xyz * 0.5, 1.0));
    // The map keeps depths from 0 to 1, and clip space goes from -1
    gl_Position = vec4(place.xy, place.z * 2.0 - 1.0, 1.0);
}
