uniform sampler2D u_picture;
// Between two samples, in the picture's shares
uniform vec2 u_step;
in vec2 v_uv;
out vec4 o_color;

// A Gaussian blur along one direction
void main() {
    vec4 sum = vec4(0.0);
    float total = 0.0;
    for (int index = -8; index <= 8; index += 1) {
        float weight = exp(-float(index * index) / 26.0);
        sum += texture(u_picture, v_uv + u_step * float(index)) * weight;
        total += weight;
    }
    o_color = sum / total;
}
