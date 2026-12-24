const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const JOBS = path.join(DATA, 'jobs');
for (const d of [DATA, UPLOADS, JOBS]) fs.mkdirSync(d, { recursive: true });

const PORT = process.env.PORT || 8787;

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}
function notFound(res) { json(res, 404, { error: 'Not found' }); }

function readBody(req, limit = 1024 * 1024 * 30) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return ({ '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'application/javascript; charset=utf-8',
    '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml',
    '.mp3':'audio/mpeg', '.wav':'audio/wav', '.mp4':'video/mp4', '.m4a':'audio/mp4', '.webm':'video/webm', '.vtt':'text/vtt; charset=utf-8' })[ext] || 'application/octet-stream';
}

function safeName(name) { return (name || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'file'; }

function parseMultipart(buffer, contentTypeHeader) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentTypeHeader || '');
  if (!m) throw new Error('Missing multipart boundary');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = [];
  let pos = 0;
  while (true) {
    const start = buffer.indexOf(boundary, pos);
    if (start === -1) break;
    let headerStart = start + boundary.length;
    if (buffer.slice(headerStart, headerStart + 2).toString() === '--') break;
    if (buffer.slice(headerStart, headerStart + 2).toString() === '\r\n') headerStart += 2;
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (headerEnd === -1) break;
    const headersRaw = buffer.slice(headerStart, headerEnd).toString('utf8');
    const next = buffer.indexOf(boundary, headerEnd + 4);
    if (next === -1) break;
    let dataEnd = next - 2; // trim \r\n before boundary
    if (dataEnd < headerEnd + 4) dataEnd = headerEnd + 4;
    const data = buffer.slice(headerEnd + 4, dataEnd);
    const headers = {};
    for (const line of headersRaw.split('\r\n')) {
      const i = line.indexOf(':'); if (i > -1) headers[line.slice(0,i).trim().toLowerCase()] = line.slice(i+1).trim();
    }
    const disp = headers['content-disposition'] || '';
    const name = /name="([^"]+)"/.exec(disp); const filename = /filename="([^"]*)"/.exec(disp);
    parts.push({ name: name ? name[1] : '', filename: filename ? filename[1] : '', contentType: headers['content-type'] || '', data });
    pos = next;
  }
  return parts;
}

function run(cmd, args, opts={}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

function ffprobeDuration(file) {
  const r = run('ffprobe', ['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1', file]);
  const d = parseFloat((r.stdout||'').trim());
  return Number.isFinite(d) && d > 0 ? d : null;
}

function detectSegments(file, duration) {
  // Rough energy-based segmentation using silencedetect; fallback to even slices.
  const r = run('ffmpeg', ['-i', file, '-af', 'silencedetect=noise=-30dB:d=0.6', '-f', 'null', '-'], { timeout: 120000 });
  const text = (r.stderr || '') + (r.stdout || '');
  const ends = []; const starts = [];
  let m;
  const endRe = /silence_end:\s*([0-9.]+)/g;
  const startRe = /silence_start:\s*([0-9.]+)/g;
  while ((m = endRe.exec(text))) ends.push(parseFloat(m[1]));
  while ((m = startRe.exec(text))) starts.push(parseFloat(m[1]));
  // Build vocal-ish segments between silences
  const points = [{t:0,type:'start'}];
  for (const t of starts) points.push({t, type:'silence_start'});
  for (const t of ends) points.push({t, type:'silence_end'});
  points.push({t:duration, type:'end'});
  points.sort((a,b)=>a.t-b.t);
  const segs = [];
  let cur = 0; let inSilence = false;
  for (const p of points) {
    if (p.type === 'silence_start') { if (!inSilence && p.t - cur > 1.5) segs.push({start:cur,end:p.t}); inSilence = true; cur = p.t; }
    else if (p.type === 'silence_end') { inSilence = false; cur = p.t; }
    else if (p.type === 'end') { if (!inSilence && p.t - cur > 1.0) segs.push({start:cur,end:p.t}); }
  }
  if (segs.length) return segs.map(s=>({start:+Math.max(0,s.start).toFixed(2), end:+Math.min(duration,s.end).toFixed(2)})).filter(s=>s.end-s.start>0.8);
  // fallback: 8s chunks
  const out = []; const step = Math.max(6, Math.min(12, duration/8));
  for (let t=0;t<duration;t+=step) out.push({start:+t.toFixed(2), end:+Math.min(duration,t+step).toFixed(2)});
  return out;
}

function fitLyrics(lyricsText, duration, segments) {
  const rawLines = String(lyricsText||'').replace(/\r\n/g,'\n').split('\n').map(s=>s.trim()).filter(Boolean);
  if (!rawLines.length) return { lines: [], duration };
  // Expand long lines a bit by splitting on punctuation if too few lines
  let lines = [];
  for (const line of rawLines) {
    if (line.length > 80 && /[,.!?;،]/.test(line)) {
      const parts = line.split(/(?<=[,.!?;،])\s+/).map(s=>s.trim()).filter(Boolean);
      lines.push(...(parts.length ? parts : [line]));
    } else lines.push(line);
  }
  // Weight by syllable-ish count (vowel groups / word chunks) so longer lines get more time
  const weight = (s) => {
    const words = s.split(/\s+/).filter(Boolean).length;
    const chars = s.replace(/\s+/g,'').length;
    return Math.max(1, words * 1.2 + chars * 0.05);
  };
  const weights = lines.map(weight);
  const totalW = weights.reduce((a,b)=>a+b,0) || 1;
  const usableStart = Math.min(2, duration * 0.05);
  const usableEnd = Math.max(usableStart + 1, duration - Math.min(2, duration * 0.03));
  const usable = Math.max(1, usableEnd - usableStart);

  // If we have segments, map lines across segments proportionally
  let cursor = usableStart;
  const timed = [];
  if (segments && segments.length >= 2 && segments.length <= lines.length * 2) {
    // distribute lines over segments in order
    const segTotal = segments.reduce((a,s)=>a + Math.max(0.5, s.end-s.start), 0) || 1;
    let li = 0;
    for (let si=0; si<segments.length && li < lines.length; si++) {
      const seg = segments[si];
      const segDur = Math.max(0.5, seg.end - seg.start);
      const share = segDur / segTotal;
      const count = si === segments.length - 1 ? (lines.length - li) : Math.max(1, Math.round(lines.length * share));
      const chunk = lines.slice(li, li + count);
      li += chunk.length;
      const chunkW = chunk.reduce((a,l)=>a+weight(l),0) || 1;
      let t = Math.max(cursor, seg.start);
      for (const line of chunk) {
        const dur = Math.max(1.2, (weight(line)/chunkW) * Math.max(1.2, seg.end - Math.max(seg.start,cursor)));
        const start = +t.toFixed(2);
        const end = +Math.min(usableEnd, t + dur).toFixed(2);
        timed.push({ start, end: Math.max(end, start+0.8), text: line });
        t = end;
      }
      cursor = Math.max(cursor, seg.end);
    }
    // any leftover lines
    while (li < lines.length) {
      const remaining = lines.slice(li);
      const remW = remaining.reduce((a,l)=>a+weight(l),0) || 1;
      let t = timed.length ? timed[timed.length-1].end : usableStart;
      for (const line of remaining) {
        const dur = Math.max(1.2, (weight(line)/remW) * Math.max(1.2, usableEnd - t));
        const start=+t.toFixed(2); const end=+Math.min(usableEnd,t+dur).toFixed(2);
        timed.push({start,end:Math.max(end,start+0.8),text:line}); t=end;
      }
      break;
    }
  } else {
    for (let i=0;i<lines.length;i++) {
      const dur = Math.max(1.5, (weights[i]/totalW) * usable);
      const start = +cursor.toFixed(2);
      const end = +(i === lines.length-1 ? usableEnd : Math.min(usableEnd, cursor + dur)).toFixed(2);
      timed.push({ start, end: Math.max(end, start+0.8), text: lines[i] });
      cursor = end;
    }
  }
  // normalize overlaps/gaps
  for (let i=0;i<timed.length;i++) {
    if (i>0 && timed[i].start < timed[i-1].end) timed[i].start = timed[i-1].end;
    if (timed[i].end <= timed[i].start) timed[i].end = +(timed[i].start + 1).toFixed(2);
    if (timed[i].end > duration) timed[i].end = +duration.toFixed(2);
  }
  return { lines: timed, duration, strategy: (segments && segments.length>=2) ? 'segments' : 'even-weighted' };
}

function toVtt(timedLines) {
  const fmt = (s) => {
    const ms = Math.max(0, Math.round(s*1000));
    const h = Math.floor(ms/3600000); const m = Math.floor((ms%3600000)/60000); const sec = Math.floor((ms%60000)/1000); const milli = ms%1000;
    return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0')+'.'+String(milli).padStart(3,'0');
  };
  let out = 'WEBVTT\n\n';
  timedLines.forEach((l,i)=>{ out += `${i+1}\n${fmt(l.start)} --> ${fmt(l.end)}\n${l.text}\n\n`; });
  return out;
}

function toSrt(timedLines) {
  const fmt = (s) => {
    const ms = Math.max(0, Math.round(s*1000));
    const h = Math.floor(ms/3600000); const m = Math.floor((ms%3600000)/60000); const sec = Math.floor((ms%60000)/1000); const milli = ms%1000;
    return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0')+','+String(milli).padStart(3,'0');
  };
  return timedLines.map((l,i)=>`${i+1}\n${fmt(l.start)} --> ${fmt(l.end)}\n${l.text}\n`).join('\n');
}

function makePreviewVideo(audioPath, timedLines, outPath, duration) {
  // Create a simple dark video with lyrics burned as drawtext is tricky for unicode; use subtitles filter with srt if possible.
  const srtPath = outPath.replace(/\.[^.]+$/, '.srt');
  fs.writeFileSync(srtPath, toSrt(timedLines), 'utf8');
  // escape path for ffmpeg subtitle filter on windows
  const srtEsc = srtPath.replace(/\\/g,'/').replace(/:/g,'\\:').replace(/'/g,"'\\''");
  const args = ['-y','-f','lavfi','-i',`color=c=#0b1020:s=720x1280:d=${Math.max(1, duration||30)}`,
    '-i', audioPath,
    '-vf', `subtitles='${srtEsc}':force_style='FontName=Arial,FontSize=16,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Alignment=2,MarginV=120'`,
    '-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k', outPath];
  const r = run('ffmpeg', args, { timeout: 300000 });
  return { ok: r.ok, stderr: (r.stderr||'').slice(-2000), srtPath };
}

function loadJob(id) {
  const p = path.join(JOBS, id + '.json');
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function saveJob(job) { fs.writeFileSync(path.join(JOBS, job.id + '.json'), JSON.stringify(job, null, 2)); }

function makeJobId() { return Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'); }

async function handleApi(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/upload') {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('multipart/form-data')) return json(res, 400, { error: 'multipart/form-data required' });
    const body = await readBody(req, 1024 * 1024 * 80);
    const parts = parseMultipart(body, ct);
    const song = parts.find(p => p.name === 'song' && p.filename);
    if (!song || !song.data.length) return json(res, 400, { error: 'Song file required (field: song)' });
    const id = makeJobId();
    const ext = path.extname(safeName(song.filename)) || '.mp3';
    const songPath = path.join(UPLOADS, id + ext);
    fs.writeFileSync(songPath, song.data);
    const duration = ffprobeDuration(songPath);
    const job = {
      id, createdAt: new Date().toISOString(), status: 'uploaded',
      song: { name: safeName(song.filename), path: songPath, duration },
      lyrics: { original: '', fitted: [] },
      voice: { mode: 'demo_tts', referenceName: null, referencePath: null },
      outputs: {}, notes: []
    };
    saveJob(job);
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (req.method === 'POST' && url.pathname === '/api/fit-lyrics') {
    const body = JSON.parse((await readBody(req, 2*1024*1024)).toString('utf8') || '{}');
    const job = loadJob(body.jobId);
    if (!job) return json(res, 404, { error: 'Job not found' });
    const lyrics = String(body.lyrics || '').trim();
    if (!lyrics) return json(res, 400, { error: 'Lyrics required' });
    const duration = job.song.duration || Number(body.duration) || 60;
    const segments = detectSegments(job.song.path, duration);
    const fit = fitLyrics(lyrics, duration, segments);
    job.lyrics.original = lyrics;
    job.lyrics.fitted = fit.lines;
    job.lyrics.strategy = fit.strategy;
    job.status = 'lyrics_fitted';
    saveJob(job);
    return json(res, 200, { ok: true, job: publicJob(job), segments });
  }

  if (req.method === 'POST' && url.pathname === '/api/update-timing') {
    const body = JSON.parse((await readBody(req, 2*1024*1024)).toString('utf8') || '{}');
    const job = loadJob(body.jobId);
    if (!job) return json(res, 404, { error: 'Job not found' });
    const lines = Array.isArray(body.lines) ? body.lines : [];
    job.lyrics.fitted = lines.map(l => ({ start: +Number(l.start||0).toFixed(2), end: +Number(l.end||0).toFixed(2), text: String(l.text||'').trim() })).filter(l=>l.text);
    job.status = 'lyrics_fitted';
    saveJob(job);
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (req.method === 'POST' && url.pathname === '/api/generate') {
    const body = JSON.parse((await readBody(req, 2*1024*1024)).toString('utf8') || '{}');
    const job = loadJob(body.jobId);
    if (!job) return json(res, 404, { error: 'Job not found' });
    if (!job.lyrics.fitted || !job.lyrics.fitted.length) return json(res, 400, { error: 'Fit lyrics first' });
    const mode = String(body.voiceMode || job.voice.mode || 'demo_tts');
    job.voice.mode = mode;
    job.status = 'processing';
    job.notes = [];
    saveJob(job);

    const outDir = path.join(JOBS, job.id);
    fs.mkdirSync(outDir, { recursive: true });
    const vttPath = path.join(outDir, 'lyrics.vtt');
    const srtPath = path.join(outDir, 'lyrics.srt');
    fs.writeFileSync(vttPath, toVtt(job.lyrics.fitted), 'utf8');
    fs.writeFileSync(srtPath, toSrt(job.lyrics.fitted), 'utf8');
    job.outputs.lyricsVtt = vttPath;
    job.outputs.lyricsSrt = srtPath;

    // Vocal separation (optional, best effort)
    let instrumental = job.song.path;
    const demucs = run('python', ['-m','demucs','--version']);
    if (demucs.ok) {
      job.notes.push('Demucs found. Attempting vocal separation...');
      const sepOut = path.join(outDir, 'separated');
      fs.mkdirSync(sepOut, { recursive: true });
      const sep = run('python', ['-m','demucs','-n','htdemucs','--two-stems=vocals','-o', sepOut, job.song.path], { timeout: 1000*60*30 });
      if (sep.ok) {
        // find no_vocals file
        const found = findFile(sepOut, /no_vocals\.(wav|mp3|flac)$/i);
        const vocal = findFile(sepOut, /(^|[\\/])vocals\.(wav|mp3|flac)$/i);
        if (found) { instrumental = found; job.outputs.instrumental = found; job.notes.push('Instrumental separated.'); }
        if (vocal) { job.outputs.extractedVocals = vocal; job.notes.push('Original vocal extracted (reference).'); }
        if (!found) job.notes.push('Demucs ran but instrumental file not found; using original audio.');
      } else {
        job.notes.push('Demucs separation failed; using original audio. ' + tail(sep.stderr));
      }
    } else {
      job.notes.push('Demucs not installed; using original song as backing track. Install with: python -m pip install demucs');
    }

    // Voice generation
    let vocalTrack = null;
    if (mode === 'demo_tts') {
      vocalTrack = makeWindowsTts(job.lyrics.fitted, path.join(outDir, 'guide-vocal.wav'), job.song.duration || 60);
      if (vocalTrack) { job.outputs.guideVocal = vocalTrack; job.notes.push('Demo guide vocal generated with Windows TTS (not singer-like).'); }
      else job.notes.push('TTS demo unavailable on this system.');
    } else if (mode === 'original_singer_clone') {
      job.notes.push('Original-singer voice mode selected. This prototype needs a configured voice model (RVC/So-VITS-SVC/OpenVoice API). See README for integration.');
      job.notes.push('Using extracted/original audio as reference only; no cloned singing generated in this local demo.');
      // If a reference was uploaded, keep note
      if (job.voice.referencePath) job.notes.push('Reference voice sample attached: ' + job.voice.referenceName);
    } else if (mode === 'upload_guide') {
      job.notes.push('Guide-vocal mode: upload/record your sung vocal and use Mix to combine with instrumental.');
    }

    // Mix if we have a vocal track
    let finalAudio = instrumental;
    if (vocalTrack && fs.existsSync(vocalTrack)) {
      const mixed = path.join(outDir, 'mixed-preview.mp3');
      const mix = run('ffmpeg', ['-y','-i', instrumental,'-i', vocalTrack,'-filter_complex',
        '[0:a]volume=0.85[a0];[1:a]volume=1.0,apad[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[a]',
        '-map','[a]','-c:a','libmp3lame','-b:a','192k', mixed], { timeout: 300000 });
      if (mix.ok) { finalAudio = mixed; job.outputs.mixedAudio = mixed; job.notes.push('Mixed preview audio created.'); }
      else job.notes.push('Mix failed: ' + tail(mix.stderr));
    } else {
      job.outputs.previewAudio = instrumental;
    }

    // Preview video with new lyrics
    const previewVideo = path.join(outDir, 'preview.mp4');
    const pv = makePreviewVideo(finalAudio, job.lyrics.fitted, previewVideo, job.song.duration || 60);
    if (pv.ok) { job.outputs.previewVideo = previewVideo; job.notes.push('Lyric preview video created.'); }
    else job.notes.push('Preview video failed: ' + tail(pv.stderr));

    job.status = 'done';
    saveJob(job);
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (req.method === 'POST' && url.pathname === '/api/upload-reference') {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('multipart/form-data')) return json(res, 400, { error: 'multipart/form-data required' });
    const body = await readBody(req, 1024 * 1024 * 40);
    const parts = parseMultipart(body, ct);
    const jobId = (parts.find(p=>p.name==='jobId')?.data || Buffer.from('')).toString('utf8').trim();
    const ref = parts.find(p => p.name === 'reference' && p.filename);
    const job = loadJob(jobId);
    if (!job) return json(res, 404, { error: 'Job not found' });
    if (!ref) return json(res, 400, { error: 'Reference file required' });
    const ext = path.extname(safeName(ref.filename)) || '.wav';
    const refPath = path.join(JOBS, job.id); fs.mkdirSync(refPath,{recursive:true});
    const file = path.join(refPath, 'reference' + ext);
    fs.writeFileSync(file, ref.data);
    job.voice.referenceName = safeName(ref.filename);
    job.voice.referencePath = file;
    saveJob(job);
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/job/')) {
    const id = url.pathname.split('/').pop();
    const job = loadJob(id);
    if (!job) return json(res, 404, { error: 'Job not found' });
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, ffmpeg: run('ffmpeg',['-version']).ok, ffprobe: run('ffprobe',['-version']).ok, python: run('python',['--version']).ok });
  }

  return notFound(res);
}

function tail(s, n=500){ s=String(s||''); return s.length>n ? s.slice(-n) : s; }
function findFile(dir, re) {
  let out = null;
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (re.test(p)) out = out || p;
    }
  }
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

function makeWindowsTts(timedLines, outPath, duration) {
  // Best-effort demo voice using Windows System.Speech. This is NOT singer-like.
  const text = timedLines.map(l => l.text).join('. ');
  const psPath = outPath.replace(/\.[^.]+$/, '.ps1');
  const safe = text.replace(/'/g, "''").slice(0, 4000);
  const ps = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 0
$synth.SetOutputToWaveFile('${outPath.replace(/'/g, "''")}')
$synth.Speak('${safe}')
$synth.Dispose()
`;
  fs.writeFileSync(psPath, ps, 'utf8');
  const r = run('powershell', ['-ExecutionPolicy','Bypass','-File', psPath], { timeout: 120000 });
  try { fs.unlinkSync(psPath); } catch {}
  if (r.ok && fs.existsSync(outPath)) {
    // pad/trim to duration roughly
    const padded = outPath.replace(/\.wav$/i, '-padded.wav');
    const rr = run('ffmpeg', ['-y','-i', outPath, '-af', `apad,atrim=0:${Math.max(5, duration||30)}`, padded], { timeout: 120000 });
    if (rr.ok && fs.existsSync(padded)) return padded;
    return outPath;
  }
  return null;
}

function publicJob(job) {
  const out = { ...job };
  // expose download URLs instead of absolute paths
  out.outputs = {};
  for (const [k,v] of Object.entries(job.outputs || {})) {
    if (v && typeof v === 'string' && fs.existsSync(v)) out.outputs[k] = '/api/file/' + encodeURIComponent(job.id) + '/' + encodeURIComponent(k);
  }
  out.song = { name: job.song.name, duration: job.song.duration, url: '/api/file/' + encodeURIComponent(job.id) + '/song' };
  out.voice = { ...job.voice, referencePath: undefined, hasReference: !!job.voice.referencePath };
  return out;
}

async function serveFileApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api file :id :key
  const id = parts[2]; const key = parts[3];
  const job = loadJob(id);
  if (!job) return notFound(res);
  let filePath = null;
  if (key === 'song') filePath = job.song.path;
  else filePath = (job.outputs || {})[key];
  if (!filePath || !fs.existsSync(filePath)) return notFound(res);
  const stat = fs.statSync(filePath);
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    if (m) {
      const start = parseInt(m[1],10);
      const end = m[2] ? parseInt(m[2],10) : stat.size - 1;
      res.writeHead(206, { 'Content-Type': contentType(filePath), 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges':'bytes', 'Content-Length': end-start+1 });
      fs.createReadStream(filePath, {start,end}).pipe(res); return;
    }
  }
  res.writeHead(200, { 'Content-Type': contentType(filePath), 'Content-Length': stat.size, 'Accept-Ranges':'bytes' });
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, url) {
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) return notFound(res);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return notFound(res);
  const data = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': contentType(file), 'Content-Length': data.length });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/file/')) return await serveFileApi(req, res, url);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message || 'Internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`LyricSwap running at http://localhost:${PORT}`);
});
