// xyz: a point of the strip's side; w: 1 on one side of the line and -1 on the other
layout(location = 0) in vec4 a_point;
layout(location = 1) in float a_along;

out float v_across;
out float v_along;

void main() {
    gl_Position = glassProject(a_point.xyz);
    v_across = a_point.w;
    v_along = a_along;
}
