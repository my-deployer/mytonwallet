// The bodies' colors with the body's number in the alpha, and their depths, one of each for a pixel
uniform sampler2D u_colors;
uniform sampler2D u_depths;

in vec3 v_point;
out vec4 o_color;

// How far apart in depth two places of one surface can be in a pixel
const float NEAR = 0.0004;

// The color that the body already has there. At its edges, where another body has taken the pixel, it is the one next to it.
void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy), last = textureSize(u_colors, 0) - 1;
    vec4 color = texelFetch(u_colors, pixel, 0);
    if (abs(color.a - body.glow.y) > 0.001 || abs(texelFetch(u_depths, pixel, 0).r - gl_FragCoord.z) > NEAR) {
        vec3 found = mix(body.dark.rgb, body.light.rgb, 0.5);
        float least = 9.0;
        for (int index = 0; index < 9; index += 1) {
            ivec2 place = clamp(pixel + ivec2(index % 3, index / 3) - 1, ivec2(0), last);
            vec4 near = texelFetch(u_colors, place, 0);
            float apart = abs(texelFetch(u_depths, place, 0).r - gl_FragCoord.z);
            if (abs(near.a - body.glow.y) < 0.001 && apart < least) { least = apart; found = near.rgb; }
        }
        color.rgb = found;
    }
    o_color = vec4(color.rgb, 1.0);
    if (stage.camera.z < 1.0) {
        // What fades is the whole artwork over the sky, and the bodies do not show through one another
        vec2 point = stage.screen.zw + vec2(v_point.x, -v_point.y) * stage.camera.x / (stage.camera.x - v_point.z);
        o_color.rgb = mix(glassSky(point), color.rgb, stage.camera.z);
    }
}
