uniform sampler2D u_shade;
in vec2 v_point;
out vec4 o_color;

float glassHash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

// The sky with the shade that the bodies cast on the air behind the artwork, dyed with its color
void main() {
    vec3 color = glassSky(v_point);
    vec2 place = (v_point - vec2(12.0, 26.0)) / stage.screen.xy;
    vec4 shade = texture(u_shade, vec2(place.x, 1.0 - place.y)) * stage.camera.z;
    color = color * (1.0 - shade.a * vec3(0.50, 0.40, 0.16)) + shade.rgb * vec3(0.12, 0.12, 0.06);
    // Breaks up the bands of a smooth gradient
    color += (glassHash(v_point) - 0.5) / 255.0;
    o_color = vec4(color, 1.0);
}
