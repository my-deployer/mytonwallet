// A tall gradient with light behind the artwork, at a `point` of the screen, y down
vec3 glassSky(vec2 point) {
    float y = point.y / stage.screen.y;
    vec3 color = mix(stage.heaven[0].rgb, stage.heaven[1].rgb, smoothstep(0.0, 0.2, y));
    color = mix(color, stage.heaven[2].rgb, smoothstep(0.16, 0.66, y));
    color = mix(color, stage.heaven[3].rgb, smoothstep(0.6, 1.0, y));
    vec2 d = (point - vec2(stage.screen.z, stage.screen.w - stage.sky.x)) / stage.screen.x;
    float r = length(d * vec2(1.0, 0.86));
    return mix(color, stage.halo.rgb, saturate(0.85 * exp(-r * r * 6.0)));
}
