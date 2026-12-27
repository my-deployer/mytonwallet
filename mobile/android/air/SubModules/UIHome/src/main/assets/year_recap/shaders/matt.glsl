// The light of the scene's own lamps, such as flames, that reaches `point` and spreads in the body
vec3 glassWarmth(vec3 point, vec3 n) {
    vec3 sum = vec3(0.0);
    for (int index = 0; index < 8; index += 2) {
        vec4 place = stage.lamps[index], color = stage.lamps[index + 1];
        if (color.a <= 0.0) { continue; }
        vec3 way = place.xyz - point;
        float distance = length(way) / place.w;
        sum += color.rgb * color.a * exp(-distance * distance) * (0.62 + 0.38 * dot(n, way / max(length(way), 0.001)));
    }
    return max(sum, 0.0);
}

// What a matt body of `color`, and of `shade` where the sun does not reach, looks like under the sun and the light of the sky. Nothing is mirrored in it.
vec3 glassMatt(vec3 color, vec3 shade, vec3 n, vec3 v, float open, vec3 warmth, float softness) {
    float direct = saturate((dot(n, SUN) + softness) / (1.0 + softness)) * mix(open, 1.0, 0.25 * softness);
    vec3 albedo = pow(saturate(mix(shade, color, 0.25 + 0.75 * direct)), vec3(2.2));
    vec3 above = pow(mix(stage.heaven[1].rgb, vec3(1.0), 0.74), vec3(2.2)), below = pow(mix(stage.heaven[3].rgb, vec3(1.0), 0.56), vec3(2.2));
    vec3 light = vec3(1.0, 0.95, 0.86) * 1.55 * direct + mix(below, above, 0.5 + 0.5 * n.y) * 0.62 + 0.16 * saturate(dot(n, v));
    vec3 lit = albedo * (light + (1.2 + 3.2 * softness) * warmth * warmth);
    // The brightest parts keep their color
    lit = lit * (1.0 + lit / 4.0) / (1.0 + lit);
    return pow(saturate(lit * 1.32), vec3(1.0 / 2.2));
}
