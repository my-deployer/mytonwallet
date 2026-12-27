// A number from 0 to 1 that is always the same for a cell of a tile of `period` cells
float grainHash(vec2 cell, vec2 period, float seed) {
    // In whole numbers, as the smallest rounding of a fraction would part a tile from the next one
    uvec2 place = uvec2(ivec2(round(cell - period * floor((cell + 0.5) / period))));
    uint hash = place.x * 374761393u + place.y * 668265263u + uint(round(seed * 16.0)) * 2246822519u;
    hash = (hash ^ (hash >> 13)) * 1274126177u;
    return float((hash ^ (hash >> 16)) & 0xFFFFFFu) / 16777216.0;
}

float grainHash(vec2 cell, float period, float seed) { return grainHash(cell, vec2(period), seed); }

float lengthSquared(vec2 way) { return dot(way, way); }
