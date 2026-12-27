out vec4 o_color;

// A body's silhouette in its own deep color
void main() {
    o_color = vec4(body.dark.rgb, 1.0) * body.edge.w;
}
