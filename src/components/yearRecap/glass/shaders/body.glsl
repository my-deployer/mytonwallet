// Matches what `renderer.ts` packs: one mat4 and nine vec4, 208 bytes
layout(std140) uniform Body {
    mat4 model;
    vec4 stretch;  // xyz: how much longer the mesh is along its axes, its rounded ends kept; w: the model's scale
    vec4 light;    // rgb: the body toward the sun
    vec4 dark;     // rgb: the body away from the sun; w: the gradient's reach from the middle
    vec4 edge;     // rgb: the body in its folds; w: opacity
    vec4 middle;   // xyz: the middle of the body; w: 1 when a picture lies on its faces
    vec4 glow;     // x: a light of its own; y: its number among those drawn once for a pixel, from 0 to 1; z: how bright the soft highlight on it is; w: 1 for metal, 2 for printed foil, 3 for a pearly ribbon, 4 for wax, 5 for needles, 6 for a flat tile, 7 for polished silver, 8 for silk, 9 for clear glass, 10 for a pane
    vec4 grain;    // x: the grain's number; y: its tiles in a point; z: how steep its relief is; w: how much its tone differs
    vec4 matter;   // x: how far light gets into it; y: how much of its edge's color is in the folds of its mesh; z: 0 for a grain laid from three sides, 1 for one running down around y, 2 for enamel without one; w: how high drifts rise on it, in points
    vec4 fade;     // xy and z: the slope and the start of a share that goes from 0 to 1 across the body; w: the opacity where it is 0
} body;
