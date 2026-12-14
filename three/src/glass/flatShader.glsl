// GEOMETRY PREVIEW (step 1): pieces in flat colours, lead from the distance field.
// Fullscreen pass; `p` is in panel units (y up, screen height = 1).

uniform sampler2D uIds;      // RGBA8 piece ids (nearest)
uniform sampler2D uField;    // (signed distance to lead, gradient, distance to piece edge)
uniform sampler2D uPieces;   // piece table: row 0 colour + type, row 1 word / letter / random
uniform sampler2D uPrevious; // last frame before a swap, for the cross-fade
uniform vec2 uFieldMin;
uniform vec2 uFieldSize;
uniform vec2 uResolution;
uniform int uPanelKind;      // 0 rect, 1 circle
uniform vec2 uPanelHalf;
uniform int uView;           // 0 flat, 1 types, 2 pieces, 3 distance
uniform float uHasField;
uniform float uFade;
uniform float uHighlightWord;
uniform float uHighlight;
uniform float uLeadWidth;
uniform float uTime;         // seconden, voor het levende licht
uniform float uMotion;       // 0 bij prefers-reduced-motion
uniform float uArriveWord;   // index van het woord dat binnenvliegt, -1 = geen
uniform float uArriveAge;    // seconden sinds de start van de aankomst
uniform vec3 uArrive;        // (letterStep, jitter, flight) — gelijk aan arrival.ts

varying vec2 vUv;

const int TABLE_WIDTH = 1024;
const int TABLE_ROWS = 2;

float panelDistance(vec2 p) {
  if (uPanelKind == 1) return length(p) - uPanelHalf.x;
  vec2 d = abs(p) - uPanelHalf;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

int pieceIdAt(vec2 uv) {
  ivec2 size = textureSize(uIds, 0);
  ivec2 texel = clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1);
  vec2 c = texelFetch(uIds, texel, 0).rg;
  return int(c.r * 255.0 + 0.5) + 256 * int(c.g * 255.0 + 0.5);
}

vec4 pieceRow(int id, int row) {
  return texelFetch(uPieces, ivec2(id % TABLE_WIDTH, (id / TABLE_WIDTH) * TABLE_ROWS + row), 0);
}

vec3 hue(float h) {
  return clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
}

void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
  float pixel = 1.0 / uResolution.y;

  vec3 wall = vec3(0.028, 0.026, 0.025) * (1.0 - 0.35 * length(p));
  vec3 color = wall;

  float pd = panelDistance(p);
  if (uHasField > 0.5 && pd < pixel * 2.0) {
    vec2 uv = (p - uFieldMin) / uFieldSize;
    vec4 field = texture2D(uField, uv);
    float s = field.r;
    int id = pieceIdAt(uv);
    vec4 piece = pieceRow(id, 0);
    vec4 info = pieceRow(id, 1);
    int type = id == 0 ? 0 : int(piece.a + 0.5);

    vec3 glass = piece.rgb;
    if (uView == 1) {
      glass = type == 1 ? vec3(0.92, 0.86, 0.68)
        : type == 2 ? vec3(0.08, 0.22, 0.6)
        : type == 3 ? vec3(0.8, 0.45, 0.05)
        : vec3(0.55, 0.02, 0.08); // uncovered = lead fill
    } else if (uView == 2) {
      glass = id == 0 ? vec3(0.55, 0.02, 0.08) : hue(fract(float(id) * 0.61803)) * (0.35 + 0.5 * info.z);
    } else if (uView == 3) {
      float bands = 0.5 + 0.5 * cos(s / uLeadWidth * 3.14159);
      glass = mix(vec3(0.05, 0.12, 0.35), vec3(0.75, 0.85, 1.0), bands * smoothstep(0.0, uLeadWidth * 6.0, s) + 0.1);
    }
    if (type == 1 && abs(info.x - uHighlightWord) < 0.5) {
      glass = mix(glass, vec3(1.0, 0.8, 0.45), uHighlight * 0.6);
    }

    // Levend raam: elk stuk glas ademt zacht en een brede lichtbaan schuift
    // langzaam over het raam (alleen in de gewone weergave).
    if (uView == 0 && id != 0 && uMotion > 0.5) {
      float breathe = 0.93 + 0.07 * sin(uTime * 0.45 + info.z * 6.2832);
      float sweepPos = mod(uTime * 0.05, 2.8) - 1.4;
      float sweep = exp(-pow((p.x * 0.55 + p.y * 0.35 - sweepPos) * 4.0, 2.0));
      glass *= breathe + 0.3 * sweep;
    }

    // Scherf-fly-in: de stukken van het nieuwe woord zijn een donkere lege plek
    // tot hun scherf landt (zie arrival.ts: zelfde landingsformule).
    if (type == 1 && abs(info.x - uArriveWord) < 0.5) {
      float land = info.y * uArrive.x + fract(float(id) * 0.61803398875) * uArrive.y + uArrive.z;
      float reveal = smoothstep(land - 0.05, land + 0.3, uArriveAge);
      glass = mix(vec3(0.025, 0.022, 0.02), glass, reveal);
      float flash = uArriveAge >= land ? exp(-(uArriveAge - land) * 6.0) : 0.0;
      glass += vec3(1.0, 0.85, 0.6) * flash * 0.55;
    }

    // Lead came: flat dark grey with a lighter centre line, so the network reads.
    float aa = max(fwidth(s), pixel) * 0.75;
    float lead = 1.0 - smoothstep(-aa, aa, s);
    float ridge = smoothstep(uLeadWidth * 0.5, 0.0, abs(-s - uLeadWidth * 0.5)) * step(s, 0.0);
    vec3 leadColor = mix(vec3(0.07, 0.072, 0.078), vec3(0.16, 0.165, 0.17), ridge * 0.6);
    if (uView == 1 && id == 0 && s < 0.0 && field.a > uLeadWidth) leadColor = mix(leadColor, glass, 0.6);
    if (uView == 3 && s < 0.0) leadColor = mix(vec3(0.3, 0.02, 0.02), vec3(1.0, 0.3, 0.2), clamp(-s / (uLeadWidth * 2.0), 0.0, 1.0));

    vec3 panelColor = mix(glass, leadColor, lead);
    float inside = 1.0 - smoothstep(-pixel, pixel, pd);
    color = mix(wall, panelColor, inside);
  }

  color = mix(texture2D(uPrevious, vUv).rgb, color, uFade);
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}
