/**
 * WebGL2 Precision Interactive Argos Persona Renderer
 * Single low-overhead WebGL2 pipeline supporting 8 non-spherical persona forms
 * across 4 design paradigms with state-specific geometric choreography:
 *   0 = argos-emblem     (Fallback geometric faceted crest — live UI renders ArgosEmblemOrb)
 *   1 = optical-aperture (8-blade anodized mechanical iris lens)
 *   2 = dot-matrix       (Matte obsidian squircle chassis with 9x9 micro-LED choreography)
 *   3 = radial-scope     (Precision polar vector oscilloscope with calibration dial)
 *   4 = particle-swarm   (Open-space 3D magnetic particle constellation — zero sphere shell)
 *   5 = acoustic-ribbons (Open-space 3D sculptural harmonic ribbons — zero glass globe)
 *   6 = ink-flux         (Matte editorial morphing organic ink silhouette — zero specular plastic)
 *   7 = visor-monolith   (Matte obsidian companion capsule with recessed visor & micro-gestures)
 */

const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform float u_time;
uniform float u_level;
uniform float u_reactivity;
uniform float u_thinking;
uniform float u_idle;
uniform float u_speaking;
uniform float u_listening;
uniform float u_error;
uniform float u_hover;
uniform float u_ripple;
uniform float u_mode;
uniform vec2  u_tilt;
uniform vec2  u_ripple_origin;
uniform vec3  u_primary;
uniform vec3  u_secondary;
uniform vec3  u_accent;
uniform float u_dpr;
uniform vec2  u_resolution;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float safeAtan(float y, float x) {
  return (abs(x) < 1e-5 && abs(y) < 1e-5) ? 0.0 : atan(y, x);
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

mat3 rotY(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
}

mat3 rotX(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 1e-5);
  return min(a, b) - h * h * k * 0.25;
}

float computeRipple(vec2 p, vec2 origin, float phase) {
  if (phase <= 0.001 || phase >= 0.999) return 0.0;
  float d = length(p - origin * 0.45);
  float targetR = phase * 1.12;
  float fade = (1.0 - phase) * (1.0 - phase);
  float rd = (d - targetR) * 16.0;
  return exp(-rd * rd) * fade;
}

// ── Mode 0: Geometric Argos Crest (WebGL safety fallback for argos-emblem) ──
vec4 renderArgosCrest(vec2 p, float t, float lvl, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.035 + hover * 0.015);
  float r = length(c);

  float plateR = 0.80;
  float dPlate = r - plateR;
  float plateMask = 1.0 - smoothstep(-px * 1.5, px * 1.5, dPlate);

  // Subtle machined obsidian medallion
  vec3 plateCol = mix(vec3(0.055, 0.068, 0.095), vec3(0.11, 0.13, 0.18), smoothstep(-0.8, 0.8, -c.y + c.x * 0.35));
  float rim = exp(-abs(dPlate) * 52.0);

  // Faceted diamond kite crest
  vec2 q = c;
  q.y -= 0.02;
  float dCrest = (abs(q.x) * 1.18 + abs(q.y) * 0.88) - 0.46;
  float crestMask = 1.0 - smoothstep(-px * 1.4, px * 1.4, dCrest);
  vec3 facetCol = q.x < 0.0
    ? mix(vec3(0.16, 0.19, 0.26), vec3(0.27, 0.31, 0.40), smoothstep(-0.4, 0.4, q.y))
    : mix(vec3(0.08, 0.10, 0.15), vec3(0.15, 0.18, 0.25), smoothstep(-0.4, 0.4, q.y));
  float crestBevel = exp(-abs(dCrest) * 48.0);

  // Inner optical slit
  float slitHalfW = mix(0.18, 0.24, max(listen, speak * (0.4 + lvl * 0.6)));
  float slitHalfH = 0.024 + lvl * 0.03 * speak;
  float dSlit = sdRoundBox(q - vec2(u_tilt.x * 0.04, 0.02 - u_tilt.y * 0.03), vec2(slitHalfW, slitHalfH), slitHalfH);
  float slitMask = 1.0 - smoothstep(-px * 1.2, px * 1.2, dSlit);
  float slitGlow = exp(-max(dSlit, 0.0) * 18.0) * (0.55 + lvl * 0.45 + hover * 0.2);

  vec3 col = plateCol * plateMask;
  col = mix(col, facetCol, crestMask);
  col += vec3(0.76, 0.68, 0.50) * crestBevel * 0.42 * plateMask;
  col += mix(u_primary, u_accent, 0.5) * slitGlow * plateMask;
  col = mix(col, mix(u_accent, vec3(1.0), 0.55), slitMask);

  // Thinking orbital arc on rim
  float a = safeAtan(c.y, c.x);
  float arc = smoothstep(0.35, 0.95, cos(a + t * 3.0)) * think;
  col += mix(u_primary, u_accent, 0.5) * rim * (0.28 + hover * 0.2 + arc * 0.85 + err * 0.5);
  col += u_accent * rippleRing * 0.65 * plateMask;

  float halo = exp(-max(dPlate, 0.0) * 16.0) * (0.18 + lvl * 0.2 + listen * 0.16);
  vec3 outCol = col + mix(u_primary, u_accent, 0.45) * halo * (1.0 - plateMask);
  float alpha = clamp(plateMask + (rim * 0.6 + halo * 0.7 + rippleRing * 0.35) * (1.0 - plateMask), 0.0, 1.0);
  return vec4(outCol, alpha);
}

// ── Mode 1: Diafragma Óptico (8-Blade Anodized Mechanical Iris Lens) ───────
vec4 renderOpticalAperture(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.035 + hover * 0.015);
  float r = length(c);
  float angle = safeAtan(c.y, c.x);

  float outerR = 0.82;
  float barrelInnerR = 0.66;
  float dOuter = r - outerR;
  float outerMask = 1.0 - smoothstep(-px * 1.5, px * 1.5, dOuter);

  // Mechanical aperture opening radius responds cleanly to state & voice envelope
  float baseOpen = 0.27 + 0.015 * sin(t * 1.2);
  float listenOpen = 0.41 + lvl * 0.05;
  float thinkOpen = 0.24 + 0.06 * (0.5 + 0.5 * sin(t * 2.6));
  float speakOpen = 0.23 + lvl * 0.25 * react + 0.04 * sin(t * 6.0);
  float errOpen = 0.16;

  float openR = baseOpen;
  openR = mix(openR, listenOpen, listen);
  openR = mix(openR, thinkOpen, think);
  openR = mix(openR, speakOpen, speak);
  openR = mix(openR, errOpen, err);
  openR = clamp(openR + hover * 0.045 + rippleRing * 0.055, 0.13, 0.52);

  // Mechanical blade rotation: smooth ratchet while thinking, subtle twist on hover/voice
  float bladeSpin = t * (0.14 + think * 1.05) + u_tilt.x * 0.22 + speak * lvl * 0.22;

  // Evaluate 8 overlapping curved iris shutter blades analytically
  float polyMax = -10.0;
  float minSeam = 10.0;
  float topBladeShade = 0.5;
  float bestEdgeDist = 10.0;

  for (int i = 0; i < 8; i++) {
    float fi = float(i);
    float a = fi * (TAU / 8.0) + bladeSpin;
    vec2 n = vec2(cos(a), sin(a));
    vec2 tang = vec2(-n.y, n.x);

    float v = dot(c, tang);
    // Subtle physical curved vane profile
    float u = dot(c, n) - openR - 0.055 * v * v;
    polyMax = max(polyMax, u);

    // Visible outer seam ray of blade i extending from polygon vertex to outer barrel
    float rayStart = -openR * 0.42;
    if (v >= rayStart) {
      float seamDist = abs(u);
      if (seamDist < minSeam) {
        minSeam = seamDist;
      }
      // Identify which vane is on top near this pixel for metallic tonal separation
      if (u >= 0.0 && u < bestEdgeDist) {
        bestEdgeDist = u;
        float lightAlign = dot(n, normalize(vec2(-0.55 + u_tilt.x * 0.5, 0.65 - u_tilt.y * 0.5)));
        topBladeShade = 0.5 + 0.5 * lightAlign;
      }
    }
  }

  float inAperture = 1.0 - smoothstep(-px * 1.6, px * 1.6, polyMax);
  float inBarrelRing = smoothstep(barrelInnerR - px * 1.5, barrelInnerR + px * 1.5, r) * outerMask;
  float inBlades = (1.0 - inAperture) * (1.0 - inBarrelRing) * outerMask;

  // 1. Anodized matte-graphite barrel housing with brushed radial sheen & 12 precision ticks
  float brushed = 0.5 + 0.5 * cos((angle - 0.9 - u_tilt.x * 0.5) * 2.0);
  float barrelShade = mix(0.085, 0.165, brushed) + smoothstep(0.82, 0.66, r) * 0.035;
  vec3 barrelCol = vec3(barrelShade * 0.92, barrelShade * 0.98, barrelShade * 1.12);

  // Machined 12 engraved calibration ticks on barrel face
  float tickAngle = mod(angle + PI + PI / 12.0, TAU / 12.0) - PI / 12.0;
  float isCardinal = step(abs(mod(angle + PI + PI / 4.0, PI / 2.0) - PI / 4.0), 0.14);
  float tickHalfW = mix(0.011, 0.016, isCardinal);
  float tickInR = mix(0.725, 0.705, isCardinal);
  float tickMask =
    (1.0 - smoothstep(tickHalfW - px, tickHalfW + px, abs(tickAngle) * r)) *
    smoothstep(tickInR - px, tickInR + px, r) *
    (1.0 - smoothstep(0.775 - px, 0.775 + px, r));
  barrelCol = mix(barrelCol, mix(vec3(0.56, 0.62, 0.72), u_accent, 0.35), tickMask * 0.62);

  // Precision chamfered outer & inner barrel rims
  float outerBevel = exp(-abs(r - outerR + 0.012) * 68.0);
  float innerBevel = exp(-abs(r - barrelInnerR) * 64.0);
  float topLight = smoothstep(-0.6, 0.9, -c.y * 0.6 + c.x * -0.45 + 0.35);
  barrelCol += vec3(0.75, 0.80, 0.88) * outerBevel * (0.22 + topLight * 0.32);
  barrelCol += vec3(0.02, 0.025, 0.035) * innerBevel * 0.6;

  // Active state accent arc around the precision barrel rim
  float focusArc = smoothstep(0.2, 0.95, cos(angle + t * (2.8 * think + 0.6) - 1.1));
  float rimActivity = mix(0.18 + hover * 0.25, 0.85, max(think * focusArc, max(listen * 0.65, speak * (0.45 + lvl * 0.55))));
  barrelCol += mix(u_primary, u_accent, 0.45) * outerBevel * (rimActivity + err * 0.75);

  // 2. Sculpted 8-blade matte graphite iris vanes with crisp shadow seams & metallic edge glint
  float radialGrad = clamp((r - openR) / max(barrelInnerR - openR, 0.05), 0.0, 1.0);
  vec3 bladeBase = mix(vec3(0.10, 0.118, 0.152), vec3(0.195, 0.222, 0.272), topBladeShade);
  bladeBase *= mix(0.86, 1.06, radialGrad);
  // Crisp recessed seam groove between overlapping vanes
  float seamDark = 1.0 - exp(-minSeam * 52.0);
  float seamHighlight = exp(-abs(minSeam - 0.015) * 95.0) * (0.42 + hover * 0.22 + rippleRing * 0.6);
  vec3 bladeCol = bladeBase * mix(0.32, 1.0, seamDark);
  bladeCol += mix(vec3(0.55, 0.62, 0.74), u_accent, 0.45) * seamHighlight * 0.52;
  // Crisp luminous lip along the octagonal aperture rim
  float apertureLip = exp(-abs(polyMax) * 62.0);
  bladeCol += mix(u_primary, u_accent, 0.58) * apertureLip * (0.45 + lvl * 0.45 + listen * 0.32 + speak * 0.38);

  // 3. Recessed multi-coated sapphire optical lens core inside the aperture opening
  vec2 lensP = (c - u_tilt * 0.065) / max(openR, 0.08);
  float lensR = length(lensP);
  float lensZ = sqrt(max(0.0, 1.0 - min(lensR * lensR, 0.99)));
  // Deep optical glass cavity with razor-crisp anti-reflective coating rings (zero muddy washout)
  vec3 lensCol = mix(vec3(0.014, 0.018, 0.032), u_secondary * 0.42, 0.42 + 0.28 * lensZ);
  float coatingRing1 = exp(-abs(lensR - 0.64) * 24.0);
  float coatingRing2 = exp(-abs(lensR - 0.34) * 28.0);
  lensCol += u_primary * coatingRing1 * (0.55 + lvl * 0.35 + listen * 0.28 + speak * 0.35);
  lensCol += u_accent * coatingRing2 * (0.72 + lvl * 0.42 + hover * 0.22);
  // Crisp restrained central optical iris glow
  float pupil = exp(-lensR * lensR * (9.5 - lvl * 2.4));
  lensCol += mix(u_primary, u_accent, 0.62) * pupil * (0.48 + lvl * 0.55 + listen * 0.22 + speak * 0.42);
  // Precision angled optical glint (tiny twin reflection inside sapphire glass)
  float glint1 = exp(-dot(lensP - vec2(-0.36, 0.38), lensP - vec2(-0.36, 0.38)) * 58.0);
  float glint2 = exp(-dot(lensP - vec2(0.28, -0.30), lensP - vec2(0.28, -0.30)) * 88.0);
  lensCol += vec3(0.96, 0.98, 1.0) * glint1 * 0.92;
  lensCol += u_accent * glint2 * 0.48;
  // Crisp recessed inner barrel shadow on aperture edge
  lensCol *= smoothstep(-0.02, 0.085, -polyMax);

  vec3 col = barrelCol * inBarrelRing + bladeCol * inBlades + lensCol * inAperture;
  col += u_accent * rippleRing * 0.55 * outerMask;

  // Restrained tight outer halo strictly on active voice / hover
  float halo = exp(-max(dOuter, 0.0) * 18.0) * (0.12 + lvl * 0.22 + listen * 0.14 + speak * 0.18 + hover * 0.1);
  vec3 outCol = col + mix(u_primary, u_accent, 0.45) * halo * (1.0 - outerMask);
  float alpha = clamp(outerMask + (halo * 0.72 + rippleRing * 0.35) * (1.0 - outerMask), 0.0, 1.0);
  return vec4(outCol, alpha);
}

// ── Mode 2: Matriz LED (Obsidian Squircle Hardware + 9x9 Precision Matrix) ─
vec4 renderDotMatrix(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.032 + hover * 0.015);

  // Precision rounded-square obsidian hardware chassis
  float dChassis = sdRoundBox(c, vec2(0.77, 0.77), 0.25);
  float chassisMask = 1.0 - smoothstep(-px * 1.5, px * 1.5, dChassis);

  // Recessed LED display well
  float dWell = sdRoundBox(c, vec2(0.67, 0.67), 0.18);
  float wellMask = 1.0 - smoothstep(-px * 1.4, px * 1.4, dWell);

  // Matte obsidian ceramic body with brushed metallic bevel
  float topSheen = smoothstep(-0.75, 0.85, c.y * 0.75 - c.x * 0.35);
  vec3 chassisCol = mix(vec3(0.068, 0.078, 0.102), vec3(0.135, 0.152, 0.192), topSheen);
  float outerRim = exp(-abs(dChassis + 0.01) * 65.0);
  chassisCol += vec3(0.65, 0.72, 0.84) * outerRim * (0.24 + topSheen * 0.28);
  chassisCol += mix(u_primary, u_accent, 0.5) * outerRim * (0.14 + hover * 0.22 + listen * 0.25 + speak * 0.25 + err * 0.5);

  // Deep matte dark well surface
  vec3 wellCol = mix(vec3(0.025, 0.030, 0.044), vec3(0.042, 0.050, 0.070), topSheen * 0.5);
  float wellBevel = exp(-abs(dWell) * 58.0);
  wellCol += vec3(0.28, 0.34, 0.44) * wellBevel * 0.35;

  // 9x9 micro-LED coordinate grid inside [-0.585, 0.585]
  float cellPitch = 0.132;
  vec2 gridPos = c / cellPitch;
  vec2 cellIdx = floor(gridPos + 0.5);
  vec2 cellUv = gridPos - cellIdx; // [-0.5, 0.5]
  float gx = cellIdx.x;
  float gy = cellIdx.y;

  // Keep 9x9 matrix trimmed softly at the 4 extreme corners so it hugs the squircle cleanly
  float validCell =
    step(abs(gx), 4.01) *
    step(abs(gy), 4.01) *
    step(abs(gx) + abs(gy), 6.55);

  float dotDist = length(cellUv);
  float dotDisk = 1.0 - smoothstep(0.26 - px * 3.5, 0.31 + px * 2.5, dotDist);
  float dotGlow = exp(-dotDist * dotDist * 4.2);

  // Compute state-specific geometric choreography intensity per discrete LED [0..1]
  float gazeX = u_tilt.x * 1.15;
  float gazeY = -u_tilt.y * 1.15;
  vec2 gRel = vec2(gx - gazeX * 0.55, gy - gazeY * 0.55);
  float dist = length(gRel);
  float manhattan = abs(gRel.x) + abs(gRel.y);
  float cellAngle = safeAtan(gy, gx);

  // 1) Connected / Idle: refined breathing geometric diamond & center node
  float breathe = 0.5 + 0.5 * sin(t * 1.85);
  float diamondRing = exp(-abs(manhattan - (2.15 + breathe * 0.55)) * 2.4);
  float centerCross = step(abs(gx) + abs(gy), 1.05) * (0.55 + 0.45 * breathe);
  float patIdle = clamp(max(diamondRing * 0.85, centerCross), 0.0, 1.0);

  // 2) Listening: crisp expanding concentric sonar rings + attentive center core
  float waveR = mod(t * 2.8, 4.6);
  float sonar1 = exp(-abs(dist - waveR) * 1.65) * mix(0.45, 1.0, 1.0 - waveR / 4.8);
  float sonar2 = exp(-abs(dist - mod(waveR + 2.3, 4.6)) * 1.65) * mix(0.45, 1.0, 1.0 - mod(waveR + 2.3, 4.6) / 4.8);
  float micCore = exp(-dist * dist * 0.95) * (0.95 + lvl * 0.35);
  float patListen = clamp(max(max(sonar1, sonar2) * (0.95 + lvl * 0.35), micCore), 0.0, 1.0);

  // 3) Thinking: unmistakable bright orbital comet ring around perimeter + pulsing center node
  float sweepDiff = mod(cellAngle + t * 3.8 + PI, TAU);
  float cometTail = exp(-sweepDiff * 0.85) * 1.35 + exp(-(TAU - sweepDiff) * 3.5) * 0.85;
  float orbitBand = exp(-abs(dist - 2.85) * 1.25);
  float innerPulse = exp(-dist * dist * 0.85) * (0.55 + 0.45 * (0.5 + 0.5 * sin(t * 5.0)));
  float patThink = clamp(max(cometTail * orbitBand, innerPulse), 0.0, 1.0);

  // 4) Speaking: true 9-column vertical spectrum equalizer mirrored symmetrically
  float colWave =
    0.5 + 0.5 * sin(t * (7.2 + abs(gx) * 1.35) + gx * 1.15) * 0.62 +
    0.38 * (0.5 + 0.5 * cos(t * 11.4 - gx * 1.9));
  float colEnvelope = 1.0 - abs(gx) * 0.095;
  float barHeight = (0.45 + (0.48 + lvl * 3.15 * react) * colWave) * colEnvelope;
  float inBar = 1.0 - smoothstep(barHeight - 0.35, barHeight + 0.28, abs(gy));
  float peakCell = exp(-abs(abs(gy) - barHeight) * 2.8);
  float patSpeak = clamp(inBar * 0.88 + peakCell * 0.35, 0.0, 1.0);

  // 5) Error: crisp geometric X diagnostic glyph
  float diag = min(abs(gx - gy), abs(gx + gy));
  float patError = step(diag, 0.45) * step(max(abs(gx), abs(gy)), 2.5) * (0.78 + 0.22 * sin(t * 4.5));

  float activeVal = patIdle;
  activeVal = mix(activeVal, patListen, listen);
  activeVal = mix(activeVal, patThink, think);
  activeVal = mix(activeVal, patSpeak, speak);
  activeVal = mix(activeVal, patError, err);

  // Tactile click shockwave across quantized LEDs
  float rippleDist = length(c - u_ripple_origin * 0.45);
  float ledRipple = (u_ripple > 0.001 && u_ripple < 0.999)
    ? exp(-abs(rippleDist - u_ripple * 0.95) * 12.0) * (1.0 - u_ripple)
    : 0.0;
  activeVal = clamp(activeVal + ledRipple * 0.95 + hover * exp(-length(gRel) * 0.9) * 0.24, 0.0, 1.0);

  // Render subtle unlit matte diodes + hot illuminated active diodes
  vec3 unlitCol = vec3(0.10, 0.12, 0.16);
  vec3 litCol = mix(u_primary, u_accent, smoothstep(0.45, 0.98, activeVal));
  litCol = mix(litCol, vec3(1.0), smoothstep(0.82, 1.0, activeVal) * 0.52);

  vec3 ledLayer = mix(unlitCol * 0.65, litCol * (0.95 + activeVal * 0.45), activeVal) * dotDisk;
  // Crisp micro bloom strictly around active diodes inside the dark recessed well
  ledLayer += u_primary * dotGlow * activeVal * activeVal * 0.42;

  vec3 innerCol = wellCol + ledLayer * validCell;
  vec3 col = mix(chassisCol, innerCol, wellMask) * chassisMask;

  float halo = exp(-max(dChassis, 0.0) * 17.0) * (0.10 + lvl * 0.18 + listen * 0.14 + speak * 0.16 + hover * 0.08);
  vec3 outCol = col + mix(u_primary, u_accent, 0.45) * halo * (1.0 - chassisMask);
  float alpha = clamp(chassisMask + (halo * 0.68 + rippleRing * 0.3) * (1.0 - chassisMask), 0.0, 1.0);
  return vec4(outCol, alpha);
}

// ── Mode 3: Osciloscopio Radial (Precision Vector Polar Acoustic Scope) ────
float scopeRadius(float a, float t, float lvl, float react, float think, float speak, float listen, float err, float hover) {
  float base = 0.44;
  float idleWave = 0.018 * sin(a * 3.0 + t * 1.1) + 0.010 * cos(a * 2.0 - t * 0.8);
  float listenWave = (0.032 + lvl * 0.10 * react) * sin(a * 4.0 - t * 3.2) + 0.018 * cos(a * 6.0 + t * 2.1);
  float thinkWave = 0.055 * cos(a * 3.0 - t * 3.4) + 0.028 * sin(a * 6.0 + t * 2.2);
  float speakWave =
    (0.045 + lvl * 0.145 * react) * sin(a * 3.0 + t * 5.2) +
    (0.028 + lvl * 0.095 * react) * cos(a * 5.0 - t * 7.6) +
    (0.016 + lvl * 0.055 * react) * sin(a * 8.0 + t * 9.8);
  float errWave = 0.04 * sign(sin(a * 6.0)) * smoothstep(0.0, 0.4, abs(sin(a * 6.0)));

  float modR = idleWave;
  modR = mix(modR, listenWave, listen);
  modR = mix(modR, thinkWave, think);
  modR = mix(modR, speakWave, speak);
  modR = mix(modR, errWave, err);
  return base + modR * (1.0 + hover * 0.18);
}

vec4 renderRadialScope(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.03 + hover * 0.015);
  float r = length(c);
  float a = safeAtan(c.y, c.x);

  float dialR = 0.80;
  float dDial = r - dialR;
  float dialMask = 1.0 - smoothstep(-px * 1.5, px * 1.5, dDial);

  // Smoked obsidian acoustic dial backing (ensures razor-sharp contrast on light & dark themes)
  vec3 dialBg = mix(vec3(0.035, 0.044, 0.064), vec3(0.068, 0.082, 0.112), smoothstep(0.8, 0.0, r));
  float outerRim = exp(-abs(dDial + 0.008) * 65.0);
  dialBg += vec3(0.55, 0.63, 0.76) * outerRim * 0.34;
  dialBg += mix(u_primary, u_accent, 0.5) * outerRim * (0.16 + hover * 0.24 + listen * 0.24 + speak * 0.26);

  // 24 precision engraved calibration ticks along the outer ring
  float stepA = TAU / 24.0;
  float localA = mod(a + PI + stepA * 0.5, stepA) - stepA * 0.5;
  float isMajor = step(abs(mod(a + PI + PI / 4.0, PI / 2.0) - PI / 4.0), 0.08);
  float tickInner = mix(0.685, 0.645, isMajor);
  float tickOuter = 0.745;
  float tickLine =
    (1.0 - smoothstep(0.006 - px * 0.5, 0.009 + px * 0.6, abs(localA) * r)) *
    smoothstep(tickInner - px, tickInner + px, r) *
    (1.0 - smoothstep(tickOuter - px, tickOuter + px, r));
  vec3 col = dialBg + mix(vec3(0.36, 0.42, 0.54), u_primary, 0.25 + isMajor * 0.3) * tickLine * (0.48 + isMajor * 0.3);

  // Faint concentric reference ring + center crosshair reticle (parallaxed subtly with tilt)
  float refRing = exp(-abs(r - 0.44) * 90.0) * 0.18;
  vec2 ret = c - u_tilt * 0.05;
  float crossH = (1.0 - smoothstep(0.005, 0.011 + px, abs(ret.y))) * (1.0 - smoothstep(0.07, 0.09, abs(ret.x)));
  float crossV = (1.0 - smoothstep(0.005, 0.011 + px, abs(ret.x))) * (1.0 - smoothstep(0.07, 0.09, abs(ret.y)));
  float centerDot = 1.0 - smoothstep(0.022, 0.032 + px, length(ret));
  col += vec3(0.42, 0.50, 0.64) * (refRing + (crossH + crossV) * 0.28);
  col += mix(u_primary, u_accent, 0.6) * centerDot * (0.72 + lvl * 0.35);

  // Thinking radar phosphor sweep wedge & crisp cursor arm
  if (think > 0.01) {
    float sweepDelta = mod(a + t * 2.8 + PI, TAU);
    float trail = exp(-sweepDelta * 1.8) * smoothstep(0.68, 0.08, r) * think;
    float armAngle = mod(a + t * 2.8 + PI, TAU) - PI;
    float needle = (1.0 - smoothstep(0.008, 0.018 + px, abs(armAngle) * max(r, 0.08)))
      * smoothstep(0.04, 0.08, r) * (1.0 - smoothstep(0.66, 0.70, r)) * think;
    col += u_primary * trail * 0.42 + mix(u_accent, vec3(1.0), 0.45) * needle * 0.95;
  }

  // Primary analytical gradient-corrected polar vector trace (uniform crisp stroke width)
  float eps = 0.02;
  float rVal = scopeRadius(a, t, lvl, react, think, speak, listen, err, hover);
  float drda = (scopeRadius(a + eps, t, lvl, react, think, speak, listen, err, hover) -
                scopeRadius(a - eps, t, lvl, react, think, speak, listen, err, hover)) / (2.0 * eps);
  float gradNorm = sqrt(1.0 + (drda * drda) / max(rVal * rVal, 0.04));
  float curveDist = abs(r - rVal) / gradNorm;

  float strokeCore = 1.0 - smoothstep(0.012, 0.022 + px * 1.4, curveDist);
  float strokeGlow = exp(-curveDist * 26.0) * (0.52 + lvl * 0.45 + speak * 0.32 + listen * 0.22);

  // Secondary harmonic ghost trace for rich acoustic depth
  float rVal2 = scopeRadius(a + 0.55, t * 1.18 + 1.2, lvl * 0.78, react, think, speak, listen, err, hover) * 0.84;
  float curveDist2 = abs(r - rVal2) * 0.88;
  float stroke2 = (1.0 - smoothstep(0.007, 0.015 + px * 1.2, curveDist2)) * (0.42 + speak * 0.35 + listen * 0.25);

  col += u_primary * strokeGlow;
  col += mix(u_primary, u_accent, 0.4) * stroke2;
  col = mix(col, mix(u_accent, vec3(1.0), 0.45), strokeCore);

  // Listening subtle outer acoustic pulse ring
  if (listen > 0.01) {
    float pRing = mod(t * 0.75, 1.0);
    float lRing = exp(-abs(r - (0.36 + pRing * 0.36)) * 55.0) * (1.0 - pRing) * listen;
    col += u_accent * lRing * 0.62;
  }

  col += u_accent * rippleRing * 0.72;
  col *= dialMask;

  float halo = exp(-max(dDial, 0.0) * 18.0) * (0.10 + lvl * 0.20 + listen * 0.14 + speak * 0.16);
  vec3 outCol = col + mix(u_primary, u_accent, 0.45) * halo * (1.0 - dialMask);
  float alpha = clamp(dialMask * 0.94 + (outerRim * 0.7 + halo * 0.65 + rippleRing * 0.32) * (1.0 - dialMask), 0.0, 1.0);
  return vec4(outCol, alpha);
}

// ── Mode 4: Enjambre 3D (Open-Space 3D Magnetic Particle Constellation) ────
vec4 renderParticleSwarm(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  float spinY = t * (0.28 + think * 0.72 + speak * 0.22) + u_tilt.x * 0.85;
  float spinX = 0.26 * sin(t * 0.32) - u_tilt.y * 0.75;
  mat3 cam = rotX(spinX) * rotY(spinY);

  // Subtle central gravity whisper (no sphere outline)
  float rCenter = length(p - u_tilt * 0.04);
  float coreField = exp(-rCenter * rCenter * 6.5);
  vec3 col = mix(u_secondary * 0.75, u_primary * 0.65, 0.5) * coreField * (0.36 + lvl * 0.28);
  float alpha = coreField * 0.26;

  const int N = 56;
  for (int i = 0; i < N; i++) {
    float fi = float(i);
    float u = (fi + 0.5) / float(N);

    // 1) Base Fibonacci 3D magnetic constellation
    float y0 = 1.0 - 2.0 * u;
    float rad0 = sqrt(max(0.0, 1.0 - y0 * y0));
    float phi0 = fi * 2.39996323;
    float drift = 0.58 + 0.14 * sin(t * 1.1 + fi * 1.73);
    vec3 posCloud = vec3(cos(phi0) * rad0, y0, sin(phi0) * rad0) * drift;

    // 2) Listening: camera-facing balanced 3D orbital acoustic crown (two concentric glowing particle rings + core)
    float lRingGroup = mod(fi, 3.0);
    float lAngle = u * TAU * 3.0 + t * (0.65 - lRingGroup * 0.25) + lRingGroup * 1.05;
    float lBand = lRingGroup < 0.5 ? 0.68 : (lRingGroup < 1.5 ? 0.48 : 0.24);
    lBand += 0.04 * sin(lAngle * 3.0 + t * 2.2);
    vec3 posListenLocal = vec3(cos(lAngle) * lBand, sin(lAngle) * lBand, sin(lAngle * 2.0 + t) * 0.16 + y0 * 0.14);

    // 3) Thinking: crisp dual intersecting 3D orbital gyroscope rings
    float ringId = mod(fi, 2.0);
    float rAngle = (floor(fi * 0.5) / (float(N) * 0.5)) * TAU + t * (1.85 - ringId * 3.2);
    float rRad = mix(0.62, 0.44, ringId);
    vec3 posThink = ringId < 0.5
      ? vec3(cos(rAngle) * rRad, sin(rAngle) * rRad * 0.62, sin(rAngle) * rRad * 0.78)
      : vec3(cos(rAngle) * rRad * 0.72, cos(rAngle) * rRad * 0.68, sin(rAngle) * rRad);

    // 4) Speaking: layered acoustic radial shells pulsing directly with voice level
    float shellPhase = sin(fi * 0.75 - t * 6.8) * 0.5 + 0.5;
    float speakR = 0.46 + lvl * 0.30 * react * (0.45 + shellPhase * 0.65) + 0.08 * sin(t * 4.5 + fi);
    vec3 posSpeak = vec3(cos(phi0) * rad0, y0, sin(phi0) * rad0) * speakR;

    vec3 q3 = posCloud;
    q3 = mix(q3, posThink, think);
    q3 = mix(q3, posSpeak, speak);

    // Hover pulls swarm slightly wider; click ripple pushes particles radially outward
    q3 *= 1.0 + hover * 0.07 + rippleRing * 0.22;

    if (err > 0.01) {
      q3 += vec3(sin(t * 18.0 + fi), cos(t * 16.0 - fi), 0.0) * 0.03 * err;
    }

    vec3 rotP = cam * q3;
    // Blend camera-facing listening crown gently with subtle pointer parallax only
    vec3 listenRot = rotX(-u_tilt.y * 0.45) * rotY(u_tilt.x * 0.45) * (posListenLocal * (1.0 + hover * 0.07 + rippleRing * 0.22));
    rotP = mix(rotP, listenRot, listen);

    float persp = 2.15 / (2.55 - rotP.z);
    vec2 proj = rotP.xy * persp * 0.90;
    float depth01 = clamp((rotP.z + 0.85) / 1.70, 0.0, 1.0);

    float d = length(p - proj);
    float dotR = mix(0.024, 0.050, depth01) * (1.0 + lvl * 0.16 * speak);

    // Crisp solid saturated pigment core + subtle hot center (clean on BOTH dark and light themes, zero grey outline!)
    float bodyDisk = 1.0 - smoothstep(dotR * 0.55, dotR * 1.10 + px, d);
    float pinpoint = 1.0 - smoothstep(dotR * 0.15, dotR * 0.55 + px, d);
    float softGlow = exp(-d * d / max(dotR * dotR * 3.8, 0.0005)) * mix(0.14, 0.36, depth01);

    vec3 pBody = mix(u_secondary * 1.25 + u_primary * 0.35, u_primary * 1.08, depth01);
    vec3 pHot = mix(u_accent, vec3(1.0), 0.62);
    vec3 pCol = mix(pBody, pHot, pinpoint * mix(0.35, 0.88, depth01));

    float layerA = clamp(bodyDisk * mix(0.68, 0.98, depth01), 0.0, 1.0);
    col = mix(col, pCol, layerA) + u_primary * softGlow * 0.35;
    alpha = clamp(max(alpha, layerA) + softGlow * 0.28, 0.0, 1.0);
  }

  col += u_accent * rippleRing * 0.50;
  alpha = clamp(alpha + rippleRing * 0.32, 0.0, 1.0);
  return vec4(col, alpha);
}

// ── Mode 5: Hilos Acústicos (Open-Space 3D Sculptural Harmonic Ribbons) ────
vec4 renderAcousticRibbons(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  // Subtle 3D tilt rotation in open space (ZERO glassy globe container)
  vec2 c = rot2(u_tilt.x * 0.22) * (p - u_tilt * 0.032);
  c.y += u_tilt.y * 0.05;

  float span = 0.86;
  float xNorm = c.x / span;
  float inSpan = clamp(1.0 - xNorm * xNorm, 0.0, 1.0);
  // Taper cleanly to razor points at left and right extremities
  float taper = pow(inSpan, 1.18);

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float lane = fi - 1.5;

    float freq = 2.35 + fi * 0.92 + think * 1.45;
    float speed = t * (1.25 + fi * 0.32 + think * 1.65 + speak * 1.1);
    float ampBase = 0.21 + 0.06 * sin(t * 0.85 + fi);
    float amp = mix(ampBase, 0.29 + lvl * 0.16 * react, listen);
    amp = mix(amp, 0.27, think);
    amp = mix(amp, 0.24 + lvl * 0.30 * react, speak);
    amp += hover * 0.05 + rippleRing * 0.08;

    // Harmonic waveform y(x) + analytical derivative dy/dx for uniform crisp thickness
    float phase = c.x * freq + speed + fi * 1.57;
    float harmonic2 = sin(c.x * (freq * 1.85) - speed * 1.35 + fi * 2.1);
    float yWave =
      (sin(phase) * 0.74 + harmonic2 * (0.26 + speak * 0.24)) * amp * taper +
      lane * mix(0.075, 0.022, think) * taper;

    // Thinking twists ribbons into a crisp braided figure-8 helix
    if (think > 0.01) {
      float braid = sin(c.x * 4.2 - t * 3.6 + fi * (PI * 0.5)) * 0.28 * taper;
      yWave = mix(yWave, braid, think * 0.78);
    }

    float dyDx =
      (cos(phase) * freq * 0.74 + cos(c.x * (freq * 1.85) - speed * 1.35 + fi * 2.1) * freq * 1.85 * 0.26) *
      amp * taper;
    float dist = abs(c.y - yWave) / sqrt(1.0 + dyDx * dyDx * 0.45);

    // Depth factor per ribbon for crisp front/back overlap illusion
    float zDepth = 0.5 + 0.5 * cos(phase + 0.6);
    float ribbonW = mix(0.024, 0.044, zDepth) * (0.35 + 0.65 * taper);

    // Richly saturated silk body + luminous filament core (sleek on both dark and light themes)
    float bodyMask = (1.0 - smoothstep(ribbonW * 0.65, ribbonW * 1.45 + px * 1.5, dist)) * smoothstep(0.0, 0.12, taper);
    float coreFilament = (1.0 - smoothstep(ribbonW * 0.10, ribbonW * 0.46 + px, dist)) * smoothstep(0.0, 0.16, taper);
    float auraGlow = exp(-dist * 17.0) * taper * (0.20 + lvl * 0.22 + speak * 0.18);

    vec3 deepSilk = mix(u_secondary * 1.15, u_primary * 0.82, 0.42 + zDepth * 0.48);
    vec3 hotCrest = mix(u_accent, vec3(1.0), 0.58);
    vec3 rCol = mix(deepSilk, hotCrest, coreFilament * (0.68 + zDepth * 0.30));

    float layerA = clamp(bodyMask * mix(0.76, 0.96, zDepth), 0.0, 1.0);
    col = mix(col, rCol, layerA) + u_primary * auraGlow * 0.38;
    alpha = clamp(max(alpha, layerA) + auraGlow * 0.30, 0.0, 1.0);
  }

  // Subtle horizontal baseline micro-accent when error
  if (err > 0.01) {
    float errBar = (1.0 - smoothstep(0.012, 0.024 + px, abs(c.y))) * smoothstep(0.0, 0.2, taper) * err;
    col = mix(col, u_accent, errBar * 0.8);
    alpha = clamp(alpha + errBar * 0.8, 0.0, 1.0);
  }

  col += u_accent * rippleRing * 0.52 * smoothstep(0.0, 0.2, taper);
  alpha = clamp(alpha + rippleRing * 0.32, 0.0, 1.0);
  return vec4(col, alpha);
}

// ── Mode 6: Tinta Fluida (Matte Editorial Morphing Organic Ink Silhouette) ─
float sdInkSilhouette(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float hover, vec2 tilt) {
  float speed = t * (0.72 + think * 1.15 + speak * 0.85);
  float spread = 0.29 + think * 0.09 + speak * (0.06 + lvl * 0.14 * react) + hover * 0.04;

  // Slightly offset organic nucleus so silhouette is always asymmetric and sculptural
  float d = length(p - tilt * 0.05 - vec2(0.04, -0.03)) - (0.36 + lvl * 0.045 * react);

  // 4 morphing fluid lobes blended smoothly via polynomial smin (distinct non-circular silhouette!)
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float a = fi * 1.62 + speed * (0.65 + fi * 0.19) + sin(speed * 0.6 + fi * 1.4) * 0.45;
    float orbitR = spread * (0.78 + 0.38 * sin(speed * 1.05 + fi * 2.2));
    vec2 center = vec2(cos(a), sin(a)) * orbitR;
    if (i == 0) {
      center += tilt * (0.16 + listen * 0.14);
    }
    float blobR = 0.24 + 0.065 * cos(speed * 1.25 + fi * 1.85) + speak * lvl * 0.065;
    d = smin(d, length(p - center) - blobR, 0.24);
  }
  return d;
}

vec4 renderInkFlux(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.03 + hover * 0.015);
  float d = sdInkSilhouette(c, t, lvl, react, think, speak, listen, hover, u_tilt);
  float mask = 1.0 - smoothstep(-px * 1.5, px * 1.5, d);

  // Organic internal editorial flow bands (matte sumi-e ink layering — ZERO glossy marble specular!)
  float flow1 = sin(c.x * 3.4 - c.y * 2.6 + t * (0.85 + think * 1.1)) * 0.5 + 0.5;
  float flow2 = cos(c.x * 2.3 + c.y * 3.8 - t * (0.65 + speak * 1.3) + flow1 * 1.6) * 0.5 + 0.5;
  float innerDepth = clamp(-d * 2.5, 0.0, 1.0);

  // Velvety dark matte ink base + layered chromatic ribbons
  vec3 inkDark = mix(vec3(0.045, 0.055, 0.088), u_secondary * 0.78, 0.66);
  vec3 inkMid = mix(u_secondary, u_primary, 0.58);
  vec3 inkAccent = mix(u_primary, u_accent, 0.48);

  // Clean topographic contour steps inside the matte ink silhouette
  float band1 = smoothstep(0.30, 0.64, flow1 * 0.62 + flow2 * 0.38);
  float band2 = smoothstep(0.60, 0.88, flow2 * innerDepth * (1.02 + lvl * 0.45 + speak * 0.25));

  vec3 interior = mix(inkDark, inkMid, band1 * 0.76);
  interior = mix(interior, inkAccent, band2 * (0.58 + lvl * 0.28 + listen * 0.16));

  // Crisp editorial 1.2px matte-luminous hairline contour inside the outer boundary
  float contourEdge = smoothstep(-0.055, -0.010, d) * (1.0 - smoothstep(-0.010, 0.008, d));
  interior += mix(u_primary, u_accent, 0.45) * contourEdge * (0.42 + hover * 0.22 + err * 0.35);

  // Subtle internal topographic ink contour line
  float isoLine = exp(-abs(d + 0.14 + 0.03 * sin(t * 1.5 + c.x * 3.0)) * 58.0) * innerDepth;
  interior += u_accent * isoLine * (0.28 + speak * 0.32 + think * 0.28);
  interior += u_accent * rippleRing * 0.62;

  // Soft minimal outer drop-tint aura
  float outerHalo = exp(-max(d, 0.0) * 18.0) * (0.10 + lvl * 0.18 + listen * 0.12 + speak * 0.14);
  vec3 col = interior * mask + mix(u_primary, u_accent, 0.42) * outerHalo * (1.0 - mask);
  float alpha = clamp(mask + (outerHalo * 0.55 + rippleRing * 0.30) * (1.0 - mask), 0.0, 1.0);
  return vec4(col, alpha);
}

// ── Mode 7: Monolito Visor (Sober Matte Hardware Companion + Micro-Gestures) ─
vec4 renderVisorMonolith(vec2 p, float t, float lvl, float react, float think, float speak, float listen, float err, float hover, float rippleRing, float px) {
  vec2 c = p - u_tilt * (0.03 + hover * 0.014);

  // Sculpted matte-obsidian industrial capsule (wider than tall — unmistakable hardware monolith)
  vec2 bodyHalf = vec2(0.79, 0.63);
  float dBody = sdRoundBox(c, bodyHalf, 0.27);
  float bodyMask = 1.0 - smoothstep(-px * 1.5, px * 1.5, dBody);

  // Matte dark ceramic surface with restrained studio key-light gradient
  float lightGrad = smoothstep(-0.62, 0.68, c.y * 0.85 - c.x * 0.28);
  vec3 bodyCol = mix(vec3(0.068, 0.078, 0.102), vec3(0.155, 0.174, 0.220), lightGrad);

  // Subtle machined titanium outer chamfer rim
  float bodyRim = exp(-abs(dBody + 0.011) * 68.0);
  bodyCol += vec3(0.72, 0.78, 0.88) * bodyRim * (0.24 + lightGrad * 0.32);
  bodyCol += mix(u_primary, u_accent, 0.5) * bodyRim * (0.12 + hover * 0.24 + listen * 0.28 + speak * 0.28 + err * 0.55);

  // Recessed smoked-glass horizontal visor window
  vec2 visorCenter = vec2(0.0, 0.06) + u_tilt * vec2(0.025, -0.018);
  vec2 vp = c - visorCenter;
  float dVisor = sdRoundBox(vp, vec2(0.55, 0.235), 0.145);
  float visorMask = 1.0 - smoothstep(-px * 1.4, px * 1.4, dVisor);

  // Deep flush dark-glass visor cavity with crisp recessed shadow lip
  vec3 visorBg = mix(vec3(0.016, 0.020, 0.030), vec3(0.034, 0.042, 0.062), smoothstep(-0.22, 0.24, -vp.y));
  float visorRimTop = exp(-abs(dVisor) * 58.0) * smoothstep(-0.1, 0.2, vp.y);
  float visorRimBot = exp(-abs(dVisor) * 62.0) * smoothstep(0.1, -0.2, vp.y);
  visorBg += vec3(0.0, 0.0, 0.0) * visorRimTop + vec3(0.45, 0.52, 0.66) * visorRimBot * 0.42;

  // Cursor-tracking gaze coordinates inside visor
  vec2 gaze = u_tilt * vec2(0.105, -0.045);

  // Natural periodic blink (~every 4.4s, never mid-blink during static thumbnail capture at t=2.35)
  float blinkOpen = 1.0;
  if (t > 3.0 && speak < 0.5 && think < 0.5 && err < 0.5) {
    float cyc = mod(t - 3.0, 4.4);
    float b = smoothstep(0.0, 0.065, cyc) * (1.0 - smoothstep(0.065, 0.14, cyc));
    blinkOpen = mix(1.0, 0.12, b);
  }

  vec3 opticCol = vec3(0.0);

  // 1) Calm / Listening: Twin minimal sober geometric optical pills (gaze-tracked + blinking)
  float calmWeight = clamp(1.0 - max(think, max(speak, err)), 0.0, 1.0);
  if (calmWeight > 0.01) {
    float eyeSpan = mix(0.175, 0.19, listen);
    float eyeW = mix(0.058, 0.068, listen + hover * 0.35);
    float eyeH = mix(0.098, 0.115, listen) * blinkOpen * (1.0 + 0.04 * sin(t * 1.8));
    float eyeR = min(eyeW, eyeH);

    vec2 ep = vp - gaze;
    float dEyeL = sdRoundBox(ep - vec2(-eyeSpan, 0.0), vec2(eyeW, eyeH), eyeR);
    float dEyeR = sdRoundBox(ep - vec2(eyeSpan, 0.0), vec2(eyeW, eyeH), eyeR);
    float dEyes = min(dEyeL, dEyeR);

    float eyeFill = 1.0 - smoothstep(-px * 1.2, px * 1.2, dEyes);
    float eyeGlow = exp(-max(dEyes, 0.0) * 18.0) * (0.48 + listen * 0.35 + hover * 0.22);
    vec3 eyeTint = mix(u_primary, u_accent, 0.55);
    vec3 eyeLit = mix(eyeTint, vec3(1.0), 0.45);
    opticCol += (eyeTint * eyeGlow + eyeLit * eyeFill) * calmWeight;
  }

  // 2) Thinking: Sleek horizontal optical scanner beam sweeping smoothly inside the visor
  if (think > 0.01) {
    float scanX = sin(t * 3.1) * 0.27;
    float dBeam = sdRoundBox(vp - vec2(scanX, 0.0), vec2(0.135, 0.032), 0.032);
    float beamFill = 1.0 - smoothstep(-px * 1.2, px * 1.2, dBeam);
    float beamGlow = exp(-max(dBeam, 0.0) * 16.0) * 0.72;
    // Faint full-width guide rail
    float rail = (1.0 - smoothstep(0.008, 0.014 + px, abs(vp.y))) * (1.0 - smoothstep(0.38, 0.42, abs(vp.x))) * 0.22;
    opticCol += (u_primary * (beamGlow + rail) + mix(u_accent, vec3(1.0), 0.55) * beamFill) * think;
  }

  // 3) Speaking: 5 razor-sharp vertical micro-EQ voice bars dancing inside the visor
  if (speak > 0.01) {
    float dBars = 10.0;
    for (int i = 0; i < 5; i++) {
      float fi = float(i) - 2.0;
      float bx = fi * 0.132 + gaze.x * 0.35;
      float envelope = 1.0 - abs(fi) * 0.18;
      float wave = 0.5 + 0.5 * sin(t * (8.5 + abs(fi) * 1.6) + fi * 1.35);
      float bh = (0.036 + (0.045 + lvl * 0.115 * react) * wave) * envelope;
      float dBar = sdRoundBox(vp - vec2(bx, 0.0), vec2(0.028, bh), 0.028);
      dBars = min(dBars, dBar);
    }
    float barFill = 1.0 - smoothstep(-px * 1.2, px * 1.2, dBars);
    float barGlow = exp(-max(dBars, 0.0) * 20.0) * (0.55 + lvl * 0.35);
    opticCol += (u_primary * barGlow + mix(u_accent, vec3(1.0), 0.48) * barFill) * speak;
  }

  // 4) Error: crisp centered precision diagnostic bar
  if (err > 0.01) {
    float dErr = sdRoundBox(vp, vec2(0.24, 0.028), 0.028);
    float errFill = 1.0 - smoothstep(-px * 1.2, px * 1.2, dErr);
    float errGlow = exp(-max(dErr, 0.0) * 18.0) * 0.68;
    opticCol += (u_primary * errGlow + mix(u_accent, vec3(1.0), 0.4) * errFill) * err;
  }

  // Subtle curved top glass reflection sweep across visor
  float glassSheen = smoothstep(0.02, 0.22, vp.y - vp.x * 0.14) * 0.065;
  vec3 visorCol = visorBg + opticCol + vec3(0.85, 0.92, 1.0) * glassSheen;

  // Tactile horizontal scan flash inside visor on click ripple
  if (rippleRing > 0.001) {
    visorCol += u_accent * rippleRing * 0.55;
  }

  // Precision hardware micro-LED indicator pip centered below the visor
  float dPip = length(c - vec2(0.0, -0.35)) - 0.030;
  float pipMask = 1.0 - smoothstep(-px * 1.2, px * 1.2, dPip);
  float pipGlow = exp(-max(dPip, 0.0) * 26.0) * (0.45 + lvl * 0.35);

  vec3 col = mix(bodyCol, visorCol, visorMask);
  col += u_primary * pipGlow * (1.0 - visorMask);
  col = mix(col, mix(u_accent, vec3(1.0), 0.5), pipMask);
  col += u_accent * rippleRing * 0.35 * bodyRim;
  col *= bodyMask;

  float halo = exp(-max(dBody, 0.0) * 17.0) * (0.10 + lvl * 0.18 + listen * 0.14 + speak * 0.16 + hover * 0.08);
  vec3 outCol = col + mix(u_primary, u_accent, 0.45) * halo * (1.0 - bodyMask);
  float alpha = clamp(bodyMask + (halo * 0.65 + rippleRing * 0.30) * (1.0 - bodyMask), 0.0, 1.0);
  return vec4(outCol, alpha);
}

void main() {
  vec2 p = (v_uv - 0.5) * 2.0;

  float t = u_time;
  float lvl = clamp(u_level, 0.0, 1.0);
  float react = clamp(u_reactivity, 0.0, 1.0);
  float think = clamp(u_thinking, 0.0, 1.0);
  float speak = clamp(u_speaking, 0.0, 1.0);
  float listen = clamp(u_listening, 0.0, 1.0);
  float err = clamp(u_error, 0.0, 1.0);
  float hover = clamp(u_hover, 0.0, 1.0);
  float px = 2.0 / max(u_resolution.x, 1.0);
  float rippleRing = computeRipple(p, u_ripple_origin, u_ripple);

  vec4 res;
  if (u_mode < 0.5) {
    res = renderArgosCrest(p, t, lvl, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 1.5) {
    res = renderOpticalAperture(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 2.5) {
    res = renderDotMatrix(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 3.5) {
    res = renderRadialScope(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 4.5) {
    res = renderParticleSwarm(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 5.5) {
    res = renderAcousticRibbons(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else if (u_mode < 6.5) {
    res = renderInkFlux(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  } else {
    res = renderVisorMonolith(p, t, lvl, react, think, speak, listen, err, hover, rippleRing, px);
  }

  float idleDim = mix(1.0, 0.92, u_idle * (1.0 - hover * 0.65));
  vec3 col = res.rgb * idleDim;
  float alpha = clamp(res.a, 0.0, 1.0);

  // Restrained filmic tone-mapping & crisp gamma polish
  col = col / (1.0 + col * 0.22);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 1.05));

  fragColor = vec4(col * alpha, alpha);
}
`;

export interface OrbPalette {
  primary: [number, number, number];
  secondary: [number, number, number];
  accent: [number, number, number];
}

export const ORB_PALETTES: Record<string, OrbPalette> = {
  connected: {
    primary: [0.42, 0.68, 1.0], // Refined Kite architectural electric-ice blue
    secondary: [0.10, 0.19, 0.38],
    accent: [0.84, 0.93, 1.0],
  },
  listening: {
    primary: [0.18, 0.82, 0.98], // Crisp optical cyan
    secondary: [0.06, 0.28, 0.48],
    accent: [0.76, 0.97, 1.0],
  },
  thinking: {
    primary: [0.64, 0.48, 1.0], // Deep studio indigo-violet
    secondary: [0.18, 0.12, 0.44],
    accent: [0.88, 0.82, 1.0],
  },
  speaking: {
    primary: [0.22, 0.88, 0.74], // Precision studio emerald-teal
    secondary: [0.06, 0.30, 0.26],
    accent: [0.76, 0.98, 0.92],
  },
  connecting: {
    primary: [0.95, 0.72, 0.32], // Brushed champagne gold
    secondary: [0.34, 0.20, 0.06],
    accent: [1.0, 0.90, 0.68],
  },
  error: {
    primary: [0.95, 0.32, 0.34], // Precision instrument crimson
    secondary: [0.36, 0.08, 0.10],
    accent: [1.0, 0.72, 0.70],
  },
  idle: {
    primary: [0.62, 0.68, 0.78], // Calm brushed titanium slate
    secondary: [0.16, 0.19, 0.25],
    accent: [0.88, 0.91, 0.96],
  },
};

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2 createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function lerp3(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export interface OrbRenderParams {
  time: number;
  level: number;
  reactivity: number;
  thinking: number;
  idle: number;
  speaking?: number;
  listening?: number;
  error?: number;
  hover?: number;
  ripple?: number;
  rippleOriginX?: number;
  rippleOriginY?: number;
  mode?: number;
  tiltX: number;
  tiltY: number;
  paletteKey: string;
  snapPalette?: boolean;
}

export class OrbRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private currentPrimary: [number, number, number] = [...ORB_PALETTES.connected.primary];
  private currentSecondary: [number, number, number] = [...ORB_PALETTES.connected.secondary];
  private currentAccent: [number, number, number] = [...ORB_PALETTES.connected.accent];
  private width = 0;
  private height = 0;
  private dpr = 1;
  private lost = false;

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };

  private readonly onContextRestored = () => {
    this.lost = false;
    this.initPipeline();
  };

  constructor(canvas: HTMLCanvasElement, options?: { preserveDrawingBuffer?: boolean }) {
    this.canvas = canvas;
    this.preserveDrawingBuffer = Boolean(options?.preserveDrawingBuffer);
    canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);
    this.initPipeline();
  }

  private readonly canvas: HTMLCanvasElement;
  private readonly preserveDrawingBuffer: boolean;

  public isReady(): boolean {
    return this.gl !== null && this.program !== null && !this.lost;
  }

  private initPipeline(): void {
    try {
      const gl = this.canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        powerPreference: 'low-power',
        preserveDrawingBuffer: this.preserveDrawingBuffer,
      });
      if (!gl) return;

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
      const program = gl.createProgram();
      if (!program) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        return;
      }

      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) || 'Program link failed';
        gl.deleteProgram(program);
        throw new Error(log);
      }

      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      if (!vao || !vbo) {
        gl.deleteProgram(program);
        return;
      }

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );

      const posLoc = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      this.gl = gl;
      this.program = program;
      this.vao = vao;
      this.vbo = vbo;

      const uniformNames = [
        'u_time',
        'u_level',
        'u_reactivity',
        'u_thinking',
        'u_idle',
        'u_speaking',
        'u_listening',
        'u_error',
        'u_hover',
        'u_ripple',
        'u_mode',
        'u_tilt',
        'u_ripple_origin',
        'u_primary',
        'u_secondary',
        'u_accent',
        'u_dpr',
        'u_resolution',
      ];
      for (const name of uniformNames) {
        this.uniforms[name] = gl.getUniformLocation(program, name);
      }

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } catch (err) {
      console.warn('[ArgosOrb] WebGL2 pipeline fallback:', err);
      this.program = null;
    }
  }

  public resize(cssWidth: number, cssHeight: number, dpr = window.devicePixelRatio || 1): void {
    const gl = this.gl;
    if (!gl) return;
    // Cap DPR to 1.5 max: prevents high-resolution canvas overdraw on 4K/Retina displays
    const clampedDpr = Math.min(Math.max(dpr, 1), 1.5);
    const w = Math.max(1, Math.round(cssWidth * clampedDpr));
    const h = Math.max(1, Math.round(cssHeight * clampedDpr));
    if (w === this.width && h === this.height && clampedDpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = clampedDpr;
    this.canvas.width = w;
    this.canvas.height = h;
    gl.viewport(0, 0, w, h);
  }

  public render(params: OrbRenderParams): void {
    const gl = this.gl;
    const program = this.program;
    if (!gl || !program || this.lost) return;

    const palette = ORB_PALETTES[params.paletteKey] ?? ORB_PALETTES.connected;
    if (params.snapPalette) {
      this.currentPrimary = [...palette.primary];
      this.currentSecondary = [...palette.secondary];
      this.currentAccent = [...palette.accent];
    } else {
      this.currentPrimary = lerp3(this.currentPrimary, palette.primary, 0.12);
      this.currentSecondary = lerp3(this.currentSecondary, palette.secondary, 0.12);
      this.currentAccent = lerp3(this.currentAccent, palette.accent, 0.12);
    }

    const speakingVal = params.speaking ?? (params.paletteKey === 'speaking' ? 1.0 : 0.0);
    const listeningVal = params.listening ?? (params.paletteKey === 'listening' ? 1.0 : 0.0);
    const errorVal = params.error ?? (params.paletteKey === 'error' ? 1.0 : 0.0);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);

    const u = this.uniforms;
    gl.uniform1f(u.u_time, params.time);
    gl.uniform1f(u.u_level, params.level);
    gl.uniform1f(u.u_reactivity, params.reactivity);
    gl.uniform1f(u.u_thinking, params.thinking);
    gl.uniform1f(u.u_idle, params.idle);
    gl.uniform1f(u.u_speaking, speakingVal);
    gl.uniform1f(u.u_listening, listeningVal);
    gl.uniform1f(u.u_error, errorVal);
    gl.uniform1f(u.u_hover, params.hover ?? 0);
    gl.uniform1f(u.u_ripple, params.ripple ?? 0);
    gl.uniform1f(u.u_mode, params.mode ?? 0);
    gl.uniform2f(u.u_tilt, params.tiltX, params.tiltY);
    gl.uniform2f(u.u_ripple_origin, params.rippleOriginX ?? 0, params.rippleOriginY ?? 0);
    gl.uniform3fv(u.u_primary, this.currentPrimary);
    gl.uniform3fv(u.u_secondary, this.currentSecondary);
    gl.uniform3fv(u.u_accent, this.currentAccent);
    gl.uniform1f(u.u_dpr, this.dpr);
    gl.uniform2f(u.u_resolution, this.width, this.height);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    const gl = this.gl;
    if (!gl) return;
    if (this.program) gl.deleteProgram(this.program);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.vao) gl.deleteVertexArray(this.vao);
    this.program = null;
    this.vbo = null;
    this.vao = null;
    this.gl = null;
  }
}

/**
 * Generates crisp static PNG thumbnails of every shader mode using ONE temporary offscreen
 * WebGL2 context that is disposed immediately — zero live WebGL contexts in Settings grids!
 */
let cachedThumbnails: Record<number, string> | null = null;

export function getOrbModeThumbnails(
  modes: readonly number[],
  paletteKey: string = 'listening'
): Record<number, string> {
  if (cachedThumbnails && modes.every((m) => Boolean(cachedThumbnails?.[m]))) {
    return cachedThumbnails;
  }
  if (typeof document === 'undefined') return {};

  const out: Record<number, string> = {};
  const canvas = document.createElement('canvas');
  const renderer = new OrbRenderer(canvas, { preserveDrawingBuffer: true });
  if (!renderer.isReady()) {
    renderer.dispose();
    return out;
  }

  try {
    renderer.resize(96, 96, 1.5);
    const isListening = paletteKey === 'listening' ? 1.0 : 0.0;
    const isSpeaking = paletteKey === 'speaking' ? 1.0 : 0.0;
    const isThinking = paletteKey === 'thinking' ? 1.0 : 0.0;
    for (const mode of modes) {
      renderer.render({
        time: 2.35,
        level: 0.34,
        reactivity: 0.9,
        thinking: isThinking,
        idle: 0.0,
        speaking: isSpeaking,
        listening: isListening,
        error: 0.0,
        hover: 0.25,
        ripple: 0.0,
        mode,
        tiltX: 0.22,
        tiltY: -0.18,
        paletteKey,
        snapPalette: true,
      });
      const url = canvas.toDataURL('image/png');
      if (url && url.startsWith('data:image/png')) {
        out[mode] = url;
      }
    }
    if (Object.keys(out).length > 0) {
      cachedThumbnails = { ...(cachedThumbnails ?? {}), ...out };
    }
  } catch {
    // Graceful fallback to CSS previews in non-WebGL environments
  } finally {
    renderer.dispose();
  }
  return cachedThumbnails ?? out;
}

export function clearOrbThumbnailCacheForTest(): void {
  cachedThumbnails = null;
}
