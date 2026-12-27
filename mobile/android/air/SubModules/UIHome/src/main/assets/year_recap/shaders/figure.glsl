// Matches what `GlassRenderer` packs: one mat4 and four vec4, 128 bytes
layout(std140) uniform Figure {
    mat4 model;
    vec4 rect;    // The glyph's quad on the figure's plane: its left bottom corner and size
    vec4 light;   // rgb: the face; w: opacity
    vec4 dark;    // rgb: the sides away from the lamp; w: how deep the figure stands
    vec4 layer;   // x: 0 the shadow, 1 a slice of the side, 2 the face; y: the slice's depth from 0 to 1; z: the relief's steepness, or 0 for a flat face
} figure;
