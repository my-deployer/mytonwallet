// Matches what `GlassRenderer` packs: seventeen vec4 and one mat4, 336 bytes
layout(std140) uniform Stage {
    vec4 screen;    // xy: the drawable's size; zw: the origin on it, y down
    vec4 camera;    // x: the eye's distance; z: the opacity of everything but the sky
    vec4 sky;       // x: the height of the light behind the artwork over the origin
    vec4 copy;      // x: the top of the page's text on the screen, y down, or 0 without one; y: how large the text is
    vec4 heaven[4]; // rgb: the sky's colors from the top of the screen to the bottom
    vec4 halo;      // rgb: the light behind the artwork
    vec4 lamps[8];  // Pairs. xyz: where a lamp is, w: how far it reaches; rgb: its color, a: its strength
    mat4 sunMap;    // From a point to the map of what the sun reaches first
} stage;

vec4 glassProject(vec3 p) {
    float w = (stage.camera.x - p.z) / stage.camera.x;
    vec2 pixel = vec2(stage.screen.z, stage.screen.w) + vec2(p.x, -p.y) / w;
    vec2 clip = vec2(pixel.x / stage.screen.x * 2.0 - 1.0, 1.0 - pixel.y / stage.screen.y * 2.0);
    return vec4(clip * w, (-p.z / 2000.0) * w, w);
}
