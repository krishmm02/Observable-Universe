import * as THREE from 'three';

/**
 * Diffuse light of the unresolved Milky Way, from ESO's 360° panorama (S. Brunier, eso0932a).
 * The panorama is an equirectangular map in GALACTIC coordinates (centre = Sgr A*), which is
 * exactly our world frame, so direction -> (l, b) -> texture lookup.
 *
 * Calibration: the brightest star clouds (Sagittarius/Scutum) have a surface brightness of
 * roughly 20 mag/arcsec^2 -> ~400 radiance units. The texture's bright clouds are ~0.45 linear.
 * The view is only valid near the Sun, so it fades out beyond a few hundred parsecs
 * (Phase 4 replaces it with the full 3-D galaxy model).
 */
const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;                                  // unit sphere around the camera
  vec4 p = projectionMatrix * (viewMatrix * vec4(position, 1.0));
  gl_Position = p.xyww;                              // at the far plane
}`;

const FRAG = /* glsl */ `
uniform sampler2D tMap;
uniform float uScale;
uniform float uExposure;
uniform float uBlack;
varying vec3 vDir;
const float PI = 3.141592653589793;
void main() {
  vec3 d = normalize(vDir);
  float l = atan(d.y, d.x);
  float b = asin(clamp(d.z, -1.0, 1.0));
  vec2 uv = vec2(0.5 - l / (2.0 * PI), 0.5 + b / PI);
  vec3 c = texture2D(tMap, uv).rgb;
  c = max(c - uBlack, 0.0);                          // remove the photo's residual sky glow
  gl_FragColor = vec4(c * uScale * uExposure, 1.0);
}`;

export class MilkyWayBackground {
  constructor(ctx) {
    this.uniforms = {
      tMap: { value: null },
      uScale: { value: 400 / 0.45 },
      uExposure: ctx.starExposure,
      uBlack: { value: 0.006 },
    };
    this.baseScale = 400 / 0.45;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  async load(url) {
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this.uniforms.tMap.value = tex;
    return this;
  }

  update(ctx) {
    const r = Math.hypot(ctx.camPc[0], ctx.camPc[1], ctx.camPc[2]);
    const fade = 1 - THREE.MathUtils.smoothstep(r, 150, 1500);
    this.uniforms.uScale.value = this.baseScale * fade;
    this.mesh.visible = fade > 0;
  }
}
