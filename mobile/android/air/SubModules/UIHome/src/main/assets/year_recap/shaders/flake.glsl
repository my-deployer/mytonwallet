// How far `p` is from the middle lines of a snowflake of radius 1 with two pairs of twigs on each arm
float glassFlake(vec2 p) {
    float sector = PI / 3.0, angle = atan(p.y, p.x);
    angle = abs(angle - sector * round(angle / sector));
    vec2 q = length(p) * vec2(cos(angle), sin(angle));
    const vec2 way = vec2(0.5, 0.8660254);
    vec2 low = q - vec2(0.40, 0.0), high = q - vec2(0.68, 0.0);
    float stem = length(q - vec2(clamp(q.x, 0.0, 1.0), 0.0));
    return min(stem, min(length(low - way * clamp(dot(low, way), 0.0, 0.36)), length(high - way * clamp(dot(high, way), 0.0, 0.24))));
}
