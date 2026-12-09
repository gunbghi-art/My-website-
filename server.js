// PostCast local server. No dependencies. Run: node server.js  then open http://localhost:3000
// Serves index.html and forwards Zernio calls so the browser never hits CORS limits.
// Your API key is only passed through in the Authorization header. Nothing is stored or logged.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 3000;
const allowedUploads = new Set(); // presigned URLs that Zernio itself handed out

function forward(req, res, target, extra) {
  const u = new URL(target);
  const headers = { ...req.headers, host: u.host };
  delete headers.origin; delete headers.referer;
  const out = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: req.method, headers }, up => {
    if (extra) { // sniff presign responses to remember the upload URL
      const chunks = [];
      up.on('data', c => chunks.push(c));
      up.on('end', () => {
        const buf = Buffer.concat(chunks);
        try { const j = JSON.parse(buf); if (j.uploadUrl) allowedUploads.add(j.uploadUrl); } catch (_) {}
        res.writeHead(up.statusCode, up.headers); res.end(buf);
      });
    } else { res.writeHead(up.statusCode, up.headers); up.pipe(res); }
  });
  out.on('error', e => { res.writeHead(502); res.end(String(e.message)); });
  req.pipe(out);
}

// ---- Video checker: reads public info about a video link. Needs Node 18+. Install yt-dlp for full details. ----
const { execFile } = require('child_process');
const HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'facebook.com', 'fb.watch', 'x.com', 'twitter.com'];
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const tools = { ytdlp: false, ffmpeg: false, ytdlpVersion: '', ytdlpError: '' };
execFile('yt-dlp', ['--version'], { timeout: 30000 }, (e, o) => { tools.ytdlp = !e; tools.ytdlpVersion = (o || '').trim(); tools.ytdlpError = e ? String(e.message).slice(0, 300) : ''; if (e) console.log('yt-dlp check failed:', tools.ytdlpError); });
execFile('ffmpeg', ['-version'], e => { tools.ffmpeg = !e; });

// Short TikTok links (vm.tiktok.com/xxxx, tiktok.com/t/xxxx) are opened to find the real video address.
async function resolveShort(u) {
  const short = /^(vm|vt)\.tiktok\.com$/.test(u.hostname) || (u.hostname.endsWith('tiktok.com') && u.pathname.startsWith('/t/'));
  if (!short) return u;
  try { const r = await fetch(u.href, { redirect: 'follow', headers: { 'user-agent': UA } }); const f = new URL(r.url); f.search = ''; return f; } catch (_) { return u; }
}

// Reads the real width, height and frame rate of a video address with ffprobe.
function probeStream(url, hdrs) {
  return new Promise(resolve => {
    if (!/^https?:\/\//.test(url)) return resolve(null);
    const args = ['-v', 'error', '-protocol_whitelist', 'http,https,tcp,tls,crypto', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate', '-of', 'json'];
    if (hdrs) args.push('-headers', Object.entries(hdrs).map(([k, v]) => k + ': ' + v + '\r\n').join(''));
    args.push('-i', url);
    execFile('ffprobe', args, { timeout: 25000 }, (e, out) => {
      if (e) return resolve(null);
      try {
        const st = JSON.parse(out).streams[0];
        const f = x => { if (!x) return null; const [a, b] = x.split('/').map(Number); return b ? a / b : null; };
        const fps = f(st.avg_frame_rate) || f(st.r_frame_rate);
        resolve({ width: st.width, height: st.height, fps: fps && fps > 1 && fps < 300 ? fps : null });
      } catch (_) { resolve(null); }
    });
  });
}

// Backup reader for TikTok: opens the public video page and reads the details TikTok puts inside it.
function parseTikTokHtml(html) {
  const m = /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(html || '');
  if (!m) return null;
  let j; try { j = JSON.parse(m[1]); } catch (_) { return null; }
  const scope = j.__DEFAULT_SCOPE__ || {};
  const it = scope['webapp.video-detail'] && scope['webapp.video-detail'].itemInfo && scope['webapp.video-detail'].itemInfo.itemStruct;
  if (!it || !it.video) return null;
  const v = it.video;
  const infos = (v.bitrateInfo || []).filter(b => b.PlayAddr).sort((a, b) => (b.PlayAddr.Height || 0) - (a.PlayAddr.Height || 0));
  const best = infos[0] && infos[0].PlayAddr;
  return {
    caption: it.desc || '', acct: it.author && it.author.uniqueId ? '@' + it.author.uniqueId : '',
    acctUrl: it.author && it.author.uniqueId ? 'https://www.tiktok.com/@' + it.author.uniqueId : '',
    date: it.createTime ? Number(it.createTime) * 1000 : null,
    width: (best && best.Width) || v.width, height: (best && best.Height) || v.height, duration: v.duration,
    views: it.stats && it.stats.playCount, url: (best && best.UrlList && best.UrlList[0]) || v.playAddr || v.downloadAddr
  };
}
async function readTikTokPage(u) {
  const r = await fetch(u.href, { redirect: 'follow', headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' } });
  const d = parseTikTokHtml(await r.text());
  if (!d) return null;
  const cookies = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
  const p = d.url && await probeStream(d.url, { 'User-Agent': UA, Referer: 'https://www.tiktok.com/', ...(cookies ? { Cookie: cookies } : {}) });
  if (p) { d.width = p.width || d.width; d.height = p.height || d.height; d.fps = p.fps; }
  delete d.url;
  return d;
}

async function inspect(raw, res) {
  let u;
  try { u = new URL(raw); } catch (_) { return json(res, 400, { error: 'Invalid link' }); }
  if (u.protocol !== 'https:' || !HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) return json(res, 400, { error: 'Unsupported site' });
  u = await resolveShort(u);
  const resolvedUrl = u.href;
  execFile('yt-dlp', ['-J', '--no-playlist', '--skip-download', '--no-warnings', '--user-agent', UA, '--', u.href],
    { timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, async (err, stdout, stderr) => {
      if (!err) {
        try {
          const d = JSON.parse(stdout);
          const vf = (d.formats || []).filter(f => f.vcodec && f.vcodec !== 'none' && f.height);
          vf.sort((a, b) => (b.height - a.height) || ((b.tbr || 0) - (a.tbr || 0)));
          const best = vf[0] || {};
          let width = d.width || best.width, height = d.height || best.height, fps = d.fps || best.fps, note = '';
          if (!fps || !height) { // the platform did not say, so measure the real video
            const url = best.url || d.url;
            const p = url && await probeStream(url, best.http_headers || d.http_headers);
            if (p) { width = width || p.width; height = height || p.height; fps = fps || p.fps; if (p.fps) note = 'Frame rate measured from the video itself.'; }
          }
          const date = d.timestamp ? d.timestamp * 1000 : d.upload_date ? Date.UTC(+d.upload_date.slice(0, 4), +d.upload_date.slice(4, 6) - 1, +d.upload_date.slice(6, 8)) : null;
          return json(res, 200, {
            source: 'yt-dlp', note, resolvedUrl, caption: d.description || d.title || '',
            acct: d.uploader_id ? '@' + String(d.uploader_id).replace(/^@/, '') : (d.uploader || d.channel || ''),
            acctUrl: d.uploader_url || d.channel_url || '', date, width, height, fps, duration: d.duration, views: d.view_count
          });
        } catch (_) { /* fall through to oEmbed */ }
      }
      const reason = (stderr || '').split('\n').filter(l => /ERROR/.test(l)).pop() || (err ? String(err.message).slice(0, 200) : '');
      if (u.hostname.includes('tiktok')) {
        try {
          const d = await readTikTokPage(u);
          if (d) return json(res, 200, { ...d, source: 'tiktok page', resolvedUrl, note: 'Read from the TikTok page (yt-dlp was not available).' });
        } catch (_) { /* fall through */ }
      }
      // Fallback without yt-dlp: public oEmbed (YouTube and TikTok only; gives caption and account, not quality)
      const ep = u.hostname.includes('tiktok') ? 'https://www.tiktok.com/oembed?url=' : /youtu/.test(u.hostname) ? 'https://www.youtube.com/oembed?format=json&url=' : null;
      if (!ep) return json(res, 502, { error: tools.ytdlp ? 'Could not read this video. ' + reason : 'yt-dlp is not installed on the server (see README)' });
      try {
        const r = await fetch(ep + encodeURIComponent(u.href), { headers: { 'user-agent': UA } });
        const o = await r.json();
        return json(res, 200, { source: 'oEmbed', resolvedUrl, note: 'Only the caption and account could be read. Quality and fps need yt-dlp.', caption: o.title || '', acct: o.author_name || '', acctUrl: o.author_url || '' });
      } catch (e) { return json(res, 502, { error: 'Could not read this video. Is it public? ' + reason }); }
    });
}

// ---- Optimizer: re-encodes a video to a preset using ffmpeg (must be installed) ----
const os = require('os'), crypto = require('crypto'), { spawn } = require('child_process');
const jobs = new Map();
const PRESETS = { '1080p60': [1080, 60], '1080p120': [1080, 120], '720p60': [720, 60], '720p120': [720, 120] };

// Reads codec, size, frame rate and colour info of a local video file.
function probeFile(file) {
  return new Promise(resolve => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=codec_name,width,height,avg_frame_rate,r_frame_rate,pix_fmt,color_transfer', '-of', 'json', file], { timeout: 30000 }, (e, o) => {
      if (e) return resolve(null);
      try {
        const st = JSON.parse(o).streams[0], f = x => { if (!x) return null; const [a, b] = x.split('/').map(Number); return b ? a / b : null; };
        resolve({ codec: st.codec_name, w: st.width, h: st.height, fps: f(st.avg_frame_rate) || f(st.r_frame_rate), pix: st.pix_fmt, trc: st.color_transfer });
      } catch (_) { resolve(null); }
    });
  });
}

function optimize(req, res, url) {
  const p = PRESETS[url.searchParams.get('preset')];
  if (!p) return json(res, 400, { error: 'Bad preset' });
  const [h, fps] = p, smooth = url.searchParams.get('smooth') === '1';
  const id = crypto.randomBytes(8).toString('hex');
  const inp = path.join(os.tmpdir(), 'pc-' + id + '-in'), out = path.join(os.tmpdir(), 'pc-' + id + '.mp4');
  const job = { status: 'uploading', pct: 0, out, inp, dur: Number(url.searchParams.get('dur')) || 0 };
  jobs.set(id, job);
  const ws = fs.createWriteStream(inp);
  req.pipe(ws);
  req.on('error', () => { job.status = 'error'; job.error = 'Upload interrupted'; });
  ws.on('finish', async () => {
    json(res, 200, { id });
    job.status = 'encoding';
    const info = await probeFile(inp);
    const srcFps = info && info.fps, hdr = info && /^(arib-std-b67|smpte2084)$/.test(info.trc || '');
    // Same quality already? Then copy the video untouched, so nothing is lost.
    const canCopy = info && info.codec === 'h264' && info.pix === 'yuv420p' && !smooth && srcFps && Math.abs(srcFps - fps) < 0.6 && Math.min(info.w, info.h) <= h;
    job.mode = canCopy ? 'copy' : hdr ? 'encode-hdr' : 'encode';
    // Fit the short side to h (never upscale), keep the aspect ratio, even sizes only.
    const w = `trunc(if(gt(iw,ih),min(${h}*iw/ih,iw),min(${h},iw))/2)*2`, hh = `trunc(if(gt(iw,ih),min(${h},ih),min(${h}*ih/iw,ih))/2)*2`;
    let vf = `scale=w='${w}':h='${hh}':flags=lanczos+accurate_rnd+full_chroma_int,` + (smooth ? `minterpolate=fps=${fps}:mi_mode=mci` : `fps=${fps}`);
    // Phone HDR videos look washed out if they are only squeezed to 8 bit, so convert the brightness range properly.
    if (hdr) vf += ',zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
    const args = canCopy
      ? ['-y', '-i', inp, '-c', 'copy', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out]
      : ['-y', '-i', inp, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-threads', '2', '-crf', '15', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        ...(hdr ? ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'] : []),
        '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out];
    const ff = spawn('ffmpeg', args);
    let err = '';
    ff.stdout.on('data', d => { const m = /out_time_(?:us|ms)=(\d+)/.exec(d.toString()); if (m && job.dur) job.pct = Math.min(99, (Number(m[1]) / 1e6) / job.dur * 100); });
    ff.stderr.on('data', d => { err = (err + d).slice(-600); });
    ff.on('error', () => { job.status = 'error'; job.error = 'ffmpeg is not installed on the server'; });
    ff.on('close', code => {
      fs.unlink(inp, () => {});
      if (code === 0) { job.status = 'done'; job.pct = 100; job.size = fs.statSync(out).size; }
      else if (job.status !== 'error') { job.status = 'error'; job.error = 'ffmpeg failed: ' + err.split('\n').slice(-2).join(' '); }
      setTimeout(() => { fs.unlink(out, () => {}); jobs.delete(id); }, 30 * 60 * 1000);
    });
  });
}

const server = http.createServer((req, res) => {
  if (process.env.PASSWORD) { // optional: set PASSWORD to ask for a login before anything works
    const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
    const pass = m ? Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':') : '';
    if (pass !== process.env.PASSWORD) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Jakur"' }); return res.end('Password required'); }
  }
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/ping') return json(res, 200, { ok: true, ...tools });
  if (url.pathname.startsWith('/zproxy/')) {
    return forward(req, res, 'https://zernio.com/api' + url.pathname.slice(7) + url.search, url.pathname.endsWith('/media/presign'));
  }
  if (url.pathname === '/zput') {
    const target = url.searchParams.get('u');
    if (!allowedUploads.has(target)) { res.writeHead(403); return res.end('Upload URL not issued by Zernio'); }
    const h = { ...req.headers }; delete h.host;
    const u = new URL(target);
    const out = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'PUT',
      headers: { 'content-type': req.headers['content-type'], 'content-length': req.headers['content-length'] } },
      up => { res.writeHead(up.statusCode); up.pipe(res); });
    out.on('error', e => { res.writeHead(502); res.end(String(e.message)); });
    return req.pipe(out);
  }
  if (url.pathname === '/api/optimize' && req.method === 'POST') return optimize(req, res, url);
  if (url.pathname === '/api/job') {
    const j = jobs.get(url.searchParams.get('id'));
    return j ? json(res, 200, { status: j.status, pct: j.pct, error: j.error, size: j.size, mode: j.mode }) : json(res, 404, { error: 'Unknown job' });
  }
  if (url.pathname === '/api/result') {
    const j = jobs.get(url.searchParams.get('id'));
    if (!j || j.status !== 'done') { res.writeHead(404); return res.end('Not ready'); }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': j.size, 'content-disposition': 'attachment; filename="optimized.mp4"' });
    return fs.createReadStream(j.out).pipe(res);
  }
  if (url.pathname === '/api/inspect') return inspect(url.searchParams.get('url'), res);
  fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
    if (e) { res.writeHead(404); return res.end('index.html not found'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(d);
  });
});
module.exports = { parseTikTokHtml };
if (require.main === module) server.listen(PORT, () => console.log("Jaku'r running at http://localhost:" + PORT));
