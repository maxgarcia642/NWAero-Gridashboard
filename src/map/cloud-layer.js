/**
 * Draws satellite frames on the map with the graphics card.
 *
 * Zoomed out, the whole satellite picture is shown. Zooming in, its ground and
 * city lights fade away and only the clouds stay, floating over sharp aerial
 * photos. That works because clouds are the bright, colourless part of the
 * picture. Bright snow looks the same from space, so it stays visible too.
 */

import { nightAmount, REGION_UNIT } from './clouds.js';

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform vec4 u_box;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = u_matrix * vec4(mix(u_box.xy, u_box.zw, a_pos), 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_mix;
uniform float u_solid;
uniform float u_night;
uniform float u_strength;
in vec2 v_uv;
out vec4 color;

// Smooth enlargement: one satellite pixel can cover hundreds of screen pixels.
vec3 smooth_pixel(sampler2D image) {
  vec2 size = vec2(textureSize(image, 0));
  vec2 at = v_uv * size - 0.5;
  vec2 f = fract(at);
  vec2 base = at - f;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 p0 = (base - 0.5 + w1 / g0) / size;
  vec2 p1 = (base + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * texture(image, p0).rgb + g1.x * texture(image, vec2(p1.x, p0.y)).rgb)
       + g1.y * (g0.x * texture(image, vec2(p0.x, p1.y)).rgb + g1.x * texture(image, p1).rgb);
}

void main() {
  vec3 c = smooth_pixel(u_to);
  if (u_mix < 1.0) c = mix(smooth_pixel(u_from), c, u_mix);
  float light = dot(c, vec3(0.299, 0.587, 0.114));
  float warmth = (c.r - c.b) / max(c.r, 0.02);
  float cloud = smoothstep(mix(0.42, 0.18, u_night), mix(0.74, 0.60, u_night), light)
              * (1.0 - smoothstep(0.30, 0.46, warmth));
  vec2 rim = min(v_uv, 1.0 - v_uv);
  float alpha = mix(cloud, 1.0, u_solid) * u_strength * smoothstep(0.0, 0.03, min(rim.x, rim.y));
  color = vec4(c * alpha, alpha);
}`;

function compile(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Cloud layer could not start: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

/** 1 while the whole picture shows, 0 once only the clouds are left. */
export function solidAtZoom(zoom) {
  return Math.min(1, Math.max(0, (8.6 - zoom) / 1.4));
}

/**
 * One satellite pixel is over half a mile wide. Close to the ground it would
 * only be a white smear over the photos, so the clouds bow out on the way down.
 */
export function strengthAtZoom(zoom) {
  return Math.min(1, Math.max(0, (12 - zoom) / 3));
}

export function createCloudLayer(id = 'clouds') {
  let map = null;
  let gl = null;
  let program = null;
  let shape = null;
  let at = {};
  const textures = new Map();
  const arriving = new Map();
  let from = null;
  let to = null;
  let fade = null;

  const upload = () => {
    for (const [time, bitmap] of arriving) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      for (const [name, value] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ]) {
        gl.texParameteri(gl.TEXTURE_2D, name, value);
      }
      bitmap.close();
      if (textures.has(time)) gl.deleteTexture(textures.get(time));
      textures.set(time, texture);
    }
    arriving.clear();
  };

  return {
    id,
    type: 'custom',
    renderingMode: '2d',

    onAdd(owner, context) {
      map = owner;
      gl = context;
      program = compile(gl);
      for (const name of [
        'u_matrix',
        'u_box',
        'u_from',
        'u_to',
        'u_mix',
        'u_solid',
        'u_night',
        'u_strength',
      ]) {
        at[name] = gl.getUniformLocation(program, name);
      }
      shape = gl.createVertexArray();
      gl.bindVertexArray(shape);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
    },

    onRemove() {
      for (const texture of textures.values()) gl.deleteTexture(texture);
      for (const bitmap of arriving.values()) bitmap.close();
      textures.clear();
      arriving.clear();
      gl.deleteProgram(program);
      gl.deleteVertexArray(shape);
      at = {};
      map = null;
    },

    render(_context, { defaultProjectionData }) {
      upload();
      const target = textures.get(to);
      const strength = strengthAtZoom(map.getZoom());
      if (!target || !strength) return;
      let mix = 1;
      if (fade) {
        mix = Math.min(1, (performance.now() - fade.start) / fade.length);
        if (mix < 1) map.triggerRepaint();
        else fade = null;
      }
      gl.useProgram(program);
      gl.uniformMatrix4fv(at.u_matrix, false, defaultProjectionData.mainMatrix);
      gl.uniform4fv(at.u_box, REGION_UNIT);
      gl.uniform1f(at.u_mix, mix);
      gl.uniform1f(at.u_solid, solidAtZoom(map.getZoom()));
      gl.uniform1f(at.u_night, nightAmount(to));
      gl.uniform1f(at.u_strength, strength);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, textures.get(from) ?? target);
      gl.uniform1i(at.u_from, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.uniform1i(at.u_to, 1);
      gl.bindVertexArray(shape);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
    },

    /** The time of the frame on screen, or null before the first one. */
    get shown() {
      return to;
    },

    /** Hands over a frame; it is uploaded the next time the map draws. */
    add(time, bitmap) {
      arriving.set(time, bitmap);
      map?.triggerRepaint();
    },

    has(time) {
      return textures.has(time) || arriving.has(time);
    },

    /** Frees frames that are no longer part of the loop. */
    keep(times) {
      const wanted = new Set(times);
      for (const [time, texture] of textures) {
        if (wanted.has(time) || time === to) continue;
        gl.deleteTexture(texture);
        textures.delete(time);
      }
      // While the clouds are switched off the map never draws this layer, so
      // pictures that came in the meantime are still waiting here.
      for (const [time, bitmap] of arriving) {
        if (wanted.has(time) || time === to) continue;
        bitmap.close();
        arriving.delete(time);
      }
    },

    /** Shows a frame, blending from the previous one over `length` milliseconds. */
    show(time, length = 0) {
      if (time === to) return;
      from = to;
      to = time;
      fade = length && from !== null ? { start: performance.now(), length } : null;
      map?.triggerRepaint();
    },
  };
}
