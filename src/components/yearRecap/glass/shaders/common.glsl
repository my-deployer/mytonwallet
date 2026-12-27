// Lengths are in points. The origin is the middle of the artwork's area, y points up and z toward the viewer.

precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp sampler2DShadow;

const float PI = 3.14159265;
// Toward the sun
const vec3 SUN = vec3(-0.41, 0.76, 0.51);

#define saturate(value) clamp(value, 0.0, 1.0)

// `pow` is undefined for numbers below 0
float sq(float value) { return value * value; }
