uniform sampler2DArray u_grains;

// The number of the grain of drifts, and its tiles in a point
const float DRIFT = 6.0;
const float DRIFT_TILES = 1.0 / 96.0;

// The height of the drifts on a body, from 0 to 1, at a place in points of its own space
float glassDrift(vec3 place, vec3 n) {
    vec3 share = pow(abs(n), vec3(4.0)), p = place * DRIFT_TILES;
    share /= share.x + share.y + share.z;
    return dot(share, vec3(textureLod(u_grains, vec3(p.zy, DRIFT), 1.0).b,
                           textureLod(u_grains, vec3(p.xz + 0.31, DRIFT), 1.0).b,
                           textureLod(u_grains, vec3(p.xy + 0.63, DRIFT), 1.0).b));
}
