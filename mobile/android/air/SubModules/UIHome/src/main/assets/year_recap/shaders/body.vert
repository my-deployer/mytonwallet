layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;

out vec3 v_point;
out vec3 v_normal;
out vec3 v_model;
out vec3 v_modelNormal;

void main() {
    vec3 stretched = a_position + sign(a_position) * body.stretch.xyz * 0.5;
    vec3 point = (body.model * vec4(stretched, 1.0)).xyz;
    v_modelNormal = a_normal;
    v_normal = (body.model * vec4(v_modelNormal, 0.0)).xyz;
    if (body.matter.w > 0.0) {
        float drift = glassDrift(stretched * body.stretch.w, normalize(v_modelNormal));
        point += normalize(v_normal) * body.matter.w * (drift - 0.35);
    }
    gl_Position = glassProject(point);
    v_point = point;
    v_model = stretched;
}
