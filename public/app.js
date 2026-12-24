const state = { jobId: null, job: null, lines: [] };

const $ = (id) => document.getElementById(id);
const songInput = $('songInput');
const fileLabel = $('fileLabel');
const fileMeta = $('fileMeta');
const uploadBtn = $('uploadBtn');
const uploadStatus = $('uploadStatus');
const player = $('player');
const lyricsInput = $('lyricsInput');
const fitBtn = $('fitBtn');
const fitStatus = $('fitStatus');
const timingBody = $('timingBody');
const timingMeta = $('timingMeta');
const generateBtn = $('generateBtn');
const genStatus = $('genStatus');
const outputBox = $('outputBox');
const addLineBtn = $('addLineBtn');
const saveTimingBtn = $('saveTimingBtn');
const timingStatus = $('timingStatus');
const aiDraftBtn = $('aiDraftBtn');
const topicInput = $('topicInput');
const refInput = $('refInput');

function setStatus(el, msg, kind) {
  el.textContent = msg;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function fmtDur(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return 'duration unknown';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2,'0')} (${sec.toFixed(1)}s)`;
}

songInput.addEventListener('change', () => {
  const f = songInput.files && songInput.files[0];
  if (!f) return;
  fileLabel.textContent = f.name;
  fileMeta.textContent = `${(f.size/1024/1024).toFixed(2)} MB`;
  player.src = URL.createObjectURL(f);
});

uploadBtn.addEventListener('click', async () => {
  const file = songInput.files && songInput.files[0];
  if (!file) return setStatus(uploadStatus, 'Pehle song select karein.', 'err');
  uploadBtn.disabled = true;
  setStatus(uploadStatus, 'Uploading & analyzing...', '');
  try {
    const fd = new FormData();
    fd.append('song', file);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Upload failed');
    state.jobId = data.job.id;
    state.job = data.job;
    setStatus(uploadStatus, `Uploaded. ${fmtDur(data.job.song?.duration)}`, 'ok');
    setStatus(fitStatus, 'Ab lyrics paste karke fit karein.', '');
    if (data.job.song?.url) {
      // keep local blob for instant play; server url also works
    }
  } catch (e) {
    setStatus(uploadStatus, e.message, 'err');
  } finally {
    uploadBtn.disabled = false;
  }
});

aiDraftBtn.addEventListener('click', () => {
  const topic = (topicInput.value || '').trim() || 'sapno ka safar';
  const clean = topic.replace(/[^\p{L}\p{N}\s,-]/gu, '').trim() || 'sapno ka safar';
  const parts = clean.split(/[,\-]/).map(s=>s.trim()).filter(Boolean);
  const theme = parts[0] || 'sapno ka safar';
  const mood = parts[1] || 'hopeful';
  const draft = [
    `${theme} ka shor hai, dil mein ek nayi door hai`,
    `Raat bhar chale hum, par mann mein ${mood} noor hai`,
    `Jo tha kal ka bojh, aaj halka sa lagne laga`,
    `Tere naam ki dhun pe dil phir se sajne laga`,
    `Kadmon ki aahat mein, ek naya raasta mila`,
    `Toote khwabon ko bhi, phir se hausla mila`,
    `Gaao mere saath ye, dil ki ye kahani hai`,
    `Naye lafzon mein ab, apni hi zubaani hai`
  ].join('\n');
  lyricsInput.value = draft;
  setStatus(fitStatus, 'AI draft ready. Edit karein, phir Fit dabayein.', 'ok');
});

fitBtn.addEventListener('click', async () => {
  const lyrics = lyricsInput.value.trim();
  if (!state.jobId) return setStatus(fitStatus, 'Pehle song upload karein.', 'err');
  if (!lyrics) return setStatus(fitStatus, 'Lyrics paste karein.', 'err');
  fitBtn.disabled = true;
  setStatus(fitStatus, 'Lyrics fit ho rahi hain...', '');
  try {
    const res = await fetch('/api/fit-lyrics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: state.jobId, lyrics })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Fit failed');
    state.job = data.job;
    state.lines = (data.job.lyrics?.fitted || []).map(x => ({...x}));
    renderLines();
    setStatus(fitStatus, `Fit ho gaya (${state.lines.length} lines, ${data.job.lyrics?.strategy || 'auto'}).`, 'ok');
  } catch (e) {
    setStatus(fitStatus, e.message, 'err');
  } finally {
    fitBtn.disabled = false;
  }
});

function renderLines() {
  timingBody.innerHTML = '';
  if (!state.lines.length) {
    timingBody.innerHTML = '<tr class="empty-row"><td colspan="5">Fit karne ke baad lines yahan dikhenge.</td></tr>';
    timingMeta.textContent = 'Abhi koi fitted lyrics nahi.';
    return;
  }
  const dur = state.job?.song?.duration;
  timingMeta.textContent = `${state.lines.length} lines • song ${fmtDur(dur)} • start/end edit karke timing theek karein`;
  state.lines.forEach((line, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td><input class="cell-input cell-time" type="number" min="0" step="0.1" value="${Number(line.start).toFixed(2)}" data-i="${idx}" data-k="start"></td>
      <td><input class="cell-input cell-time" type="number" min="0" step="0.1" value="${Number(line.end).toFixed(2)}" data-i="${idx}" data-k="end"></td>
      <td><input class="cell-input" type="text" value="${escapeAttr(line.text)}" data-i="${idx}" data-k="text"></td>
      <td><button class="icon-btn" data-del="${idx}" title="Delete">✕</button></td>`;
    timingBody.appendChild(tr);
  });
}

function escapeAttr(s) {
  return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

timingBody.addEventListener('input', (e) => {
  const t = e.target;
  const i = Number(t.getAttribute('data-i'));
  const k = t.getAttribute('data-k');
  if (!Number.isFinite(i) || !k || !state.lines[i]) return;
  if (k === 'text') state.lines[i].text = t.value;
  else state.lines[i][k] = Number(t.value);
});

timingBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-del]');
  if (!btn) return;
  const i = Number(btn.getAttribute('data-del'));
  state.lines.splice(i, 1);
  renderLines();
});

addLineBtn.addEventListener('click', () => {
  const last = state.lines[state.lines.length - 1];
  const start = last ? Number(last.end) : 0;
  const end = start + 3;
  state.lines.push({ start: +start.toFixed(2), end: +end.toFixed(2), text: 'Nayi line...' });
  renderLines();
});

saveTimingBtn.addEventListener('click', async () => {
  if (!state.jobId) return setStatus(timingStatus, 'Pehle song upload karein.', 'err');
  if (!state.lines.length) return setStatus(timingStatus, 'Koi lines nahi hain.', 'err');
  saveTimingBtn.disabled = true;
  setStatus(timingStatus, 'Timing save ho rahi hai...', '');
  try {
    const res = await fetch('/api/update-timing', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ jobId: state.jobId, lines: state.lines })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Save failed');
    state.job = data.job;
    state.lines = (data.job.lyrics?.fitted || []).map(x=>({...x}));
    renderLines();
    setStatus(timingStatus, 'Timing save ho gayi.', 'ok');
  } catch (e) {
    setStatus(timingStatus, e.message, 'err');
  } finally { saveTimingBtn.disabled = false; }
});

async function uploadReferenceIfAny() {
  const f = refInput.files && refInput.files[0];
  if (!f || !state.jobId) return;
  const fd = new FormData();
  fd.append('jobId', state.jobId);
  fd.append('reference', f);
  const res = await fetch('/api/upload-reference', { method: 'POST', body: fd });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || 'Reference upload failed');
  state.job = data.job;
}

generateBtn.addEventListener('click', async () => {
  if (!state.jobId) return setStatus(genStatus, 'Pehle song upload karein.', 'err');
  if (!state.lines.length) return setStatus(genStatus, 'Pehle lyrics fit karein.', 'err');
  generateBtn.disabled = true;
  setStatus(genStatus, 'Generate ho raha hai... (separation/mix me time lag sakta hai)', '');
  outputBox.innerHTML = '<p class="muted">Processing...</p>';
  try {
    // save latest timing edits before generating
    await fetch('/api/update-timing', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ jobId: state.jobId, lines: state.lines }) }).catch(()=>{});
    await uploadReferenceIfAny();
    const voiceMode = (document.querySelector('input[name="voiceMode"]:checked') || {}).value || 'demo_tts';
    const res = await fetch('/api/generate', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ jobId: state.jobId, voiceMode })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Generate failed');
    state.job = data.job;
    renderOutput(data.job);
    setStatus(genStatus, 'Preview ready.', 'ok');
  } catch (e) {
    outputBox.innerHTML = `<p class="status err">${escapeHtml(e.message)}</p>`;
    setStatus(genStatus, e.message, 'err');
  } finally { generateBtn.disabled = false; }
});

function escapeHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function renderOutput(job) {
  const o = job.outputs || {};
  const links = [];
  if (o.previewVideo) links.push(`<a class="out-link" href="${o.previewVideo}" target="_blank" download>Preview video download</a>`);
  if (o.mixedAudio) links.push(`<a class="out-link" href="${o.mixedAudio}" target="_blank" download>Mixed audio</a>`);
  if (o.instrumental) links.push(`<a class="out-link alt" href="${o.instrumental}" target="_blank" download>Instrumental</a>`);
  if (o.extractedVocals) links.push(`<a class="out-link alt" href="${o.extractedVocals}" target="_blank" download>Original vocals (ref)</a>`);
  if (o.guideVocal) links.push(`<a class="out-link alt" href="${o.guideVocal}" target="_blank" download>Guide vocal</a>`);
  if (o.lyricsVtt) links.push(`<a class="out-link alt" href="${o.lyricsVtt}" target="_blank" download>Lyrics VTT</a>`);
  if (o.lyricsSrt) links.push(`<a class="out-link alt" href="${o.lyricsSrt}" target="_blank" download>Lyrics SRT</a>`);

  const notes = (job.notes || []).map(n => `<li>${escapeHtml(n)}</li>`).join('');
  outputBox.innerHTML = `
    ${o.previewVideo ? `<video class="preview-video" controls src="${o.previewVideo}"></video>` : ''}
    <div class="out-links">${links.join('') || '<span class="muted">Koi output file nahi bani.</span>'}</div>
    <div class="muted" style="font-size:12px;margin-top:6px;">Mode: <strong>${escapeHtml(job.voice?.mode || '')}</strong>${job.voice?.hasReference ? ' • reference sample attached' : ''}</div>
    ${notes ? `<ul class="log">${notes}</ul>` : ''}
  `;
}
