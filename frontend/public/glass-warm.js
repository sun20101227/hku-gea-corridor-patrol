// Compiles the liquid-glass shader once in a worker, off the page, so the browser's GPU shader cache has it before the
// page compiles its own copy (components/glass-kit/engine.ts prepareGlassEngine). The page then never holds a compile
// still in progress: leaving the page in the middle of one made the browser wait for it (seconds on Windows) before the
// next page could appear. Posts 'done' (compiled, or nothing to do) once the driver has finished.
self.onmessage = e => {
  const { vs, fs } = e.data;
  let gl = null;
  try { gl = new OffscreenCanvas(1, 1).getContext('webgl2'); } catch { /* no WebGL2 in workers */ }
  if (!gl) { self.postMessage('none'); return; }
  const parallel = !!gl.getExtension('KHR_parallel_shader_compile');
  const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  const COMPLETION_STATUS_KHR = 0x91b1;
  const started = Date.now();
  const poll = () => {
    if (!parallel || gl.getProgramParameter(p, COMPLETION_STATUS_KHR) !== false) {
      gl.getProgramParameter(p, gl.LINK_STATUS);
      self.postMessage('done');
    } else if (Date.now() - started > 15000) {
      self.postMessage('timeout');
    } else {
      setTimeout(poll, 50);
    }
  };
  poll();
};
