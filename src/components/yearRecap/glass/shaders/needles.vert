layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;

// How far around a needle's corner its shadow is looked up, in points
const float NEEDLE_BLUR = 3.0;

uniform sampler2DShadow u_sunMap;

out vec3 v_normal;
out vec3 v_view;
out vec3 v_warmth;
// x: how open the place is; y: 1 in the groove; z: the needle's tone
out vec3 v_paint;
// x: from 0 to 1, how young the needle is; y: how much of the sun gets there
out vec2 v_light;

// A fir has thousands of needles a few pixels wide, so what changes little along one is worked out for its corners alone
void main() {
    // The length of the normal holds the needle's paint, as `needles.ts` packs it
    float number = length(a_normal);
    int paint = int(number) - 1;
    vec3 point = (body.model * vec4(a_position, 1.0)).xyz;
    vec3 n = normalize((body.model * vec4(a_normal, 0.0)).xyz);

    vec3 place = (stage.sunMap * vec4(point + n * 2.0, 1.0)).xyz;
    vec2 uv = place.xy * 0.5 + 0.5;
    vec2 perPoint = 0.5 * vec2(length(vec3(stage.sunMap[0].x, stage.sunMap[1].x, stage.sunMap[2].x)));
    float open = 0.0;
    for (int index = 0; index < 6; index += 1) {
        float angle = 2.4 * float(index);
        vec2 way = vec2(cos(angle), sin(angle)) * sqrt((float(index) + 0.5) / 6.0) * NEEDLE_BLUR;
        open += textureLod(u_sunMap, vec3(uv + way * perPoint, place.z), 0.0);
    }

    gl_Position = glassProject(point);
    v_normal = n;
    v_view = normalize(vec3(0.0, 0.0, stage.camera.x) - point);
    v_warmth = glassWarmth(point, n);
    v_paint = vec3(saturate((fract(number) - 0.05) / 0.9), float(paint & 1), float((paint >> 1) & 3) / 3.0);
    v_light = vec2(float((paint >> 3) & 3) / 3.0, open / 6.0);
}
