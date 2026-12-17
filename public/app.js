const SAMPLES = {
  'part1-work': `Part 1: Work and Study
1. Do you work or are you a student?
2. Why did you choose this job or major?
3. What do you enjoy most about your daily work or studies?
4. Do you prefer working alone or in a team?
5. What are your plans for the next five years?`,

  'part1-hometown': `Part 1: Hometown
1. Where is your hometown?
2. What do you like most about living there?
3. Has your hometown changed much in recent years?
4. Is it a good place for young people to live?`,

  'part2-trip': `Part 2: Cue Card
Describe a memorable trip you took recently.
You should say:
- Where you went and who you went with
- What you did during the trip
- What made it so memorable
And explain whether you would like to visit that place again.`,

  'part3-ai': `Part 3: Artificial Intelligence & Society
1. How is artificial intelligence changing the way people work today?
2. Do you think AI will replace teachers in the future? Why or why not?
3. What are the biggest risks of relying too much on technology?
4. How should governments regulate rapidly advancing AI technologies?`,
};

const state = {
  catalog: null,
  providerId: localStorage.getItem('ielts_provider') || 'ovhcloud-ai-endpoints',
  modelId: localStorage.getItem('ielts_model') || '',
  apiKeys: JSON.parse(localStorage.getItem('ielts_keys') || '{}'),
  mode: localStorage.getItem('ielts_mode') || 'practice',
  targetBand: localStorage.getItem('ielts_band') || '7.5',
  autoSpeak: localStorage.getItem('ielts_autospeak') !== 'false',
  autoFallback: localStorage.getItem('ielts_fallback') !== 'false',
  handsFree: localStorage.getItem('ielts_handsfree') === 'true',
  allowFollowUp: localStorage.getItem('ielts_followup') !== 'false',
  useGroqWhisper: localStorage.getItem('ielts_groq_whisper') === 'true',
  useGeminiPron: localStorage.getItem('ielts_gemini_pron') === 'true',
  speechRate: Number(localStorage.getItem('ielts_rate') || '1.0'),
  micLang: localStorage.getItem('ielts_miclang') || 'en-US',

  // Active session
  topic: null,
  currentIdx: 0,
  lastAnsweredIdx: null,
  isRetryMode: false,
  followedUpForIdx: -1,
  history: [],
  busy: false,
  lastReport: null,
  activeRecallPhrases: [],

  // Theme (luxe | velvet)
  theme: localStorage.getItem('ielts_theme') || 'luxe',
  isVercel: false,

  // Saved data (localStorage + optional local disk sync)
  vocab: JSON.parse(localStorage.getItem('ielts_vocab_v2') || '[]'),
  sessions: JSON.parse(localStorage.getItem('ielts_history_v2') || '[]'),

  // Speech & Audio Recording
  recognition: null,
  isRecording: false,
  recordStartTime: 0,
  recordTimerId: null,
  silenceTimerId: null,
  silenceTickId: null,
  part2TimerId: null,

  // MediaRecorder for Self-Playback + Whisper + Gemini Audio
  mediaRecorder: null,
  mediaStream: null,
  audioChunks: [],
  lastRecordedBlob: null,
  lastRecordedUrl: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      resolve(res.includes(',') ? res.split(',')[1] : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// ==================== TEXT-TO-SPEECH ====================
let voices = [];
function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
  const sel = $('voiceSelect');
  const saved = localStorage.getItem('ielts_voice') || '';
  sel.innerHTML = '';
  if (!voices.length) {
    sel.innerHTML = '<option value="">Default Browser Voice</option>';
    return;
  }
  voices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.name;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.name === saved) opt.selected = true;
    sel.appendChild(opt);
  });
  if (!saved) {
    const preferred = voices.find((v) => /Google UK English|Natural|Samantha|Daniel|Libby|Sonia/i.test(v.name)) || voices[0];
    if (preferred) sel.value = preferred.name;
  }
}

function speakText(text, { triggerHandsFree = false } = {}) {
  if (!('speechSynthesis' in window) || !text) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = state.speechRate;
  const chosenName = $('voiceSelect').value;
  const v = voices.find((x) => x.name === chosenName);
  if (v) utter.voice = v;
  utter.lang = v ? v.lang : 'en-GB';
  utter.onend = () => {
    if (triggerHandsFree && state.handsFree && !$('speakingView').classList.contains('hidden') && !state.busy && !state.isRecording) {
      setTimeout(() => {
        if (state.handsFree && !state.busy && !state.isRecording) startRecording();
      }, 350);
    }
  };
  window.speechSynthesis.speak(utter);
}

function stopSpeaking() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

// ==================== AUDIO RECORDING + SPEECH-TO-TEXT ====================
function clearSilenceTimers() {
  if (state.silenceTimerId) {
    clearTimeout(state.silenceTimerId);
    state.silenceTimerId = null;
  }
  if (state.silenceTickId) {
    clearInterval(state.silenceTickId);
    state.silenceTickId = null;
  }
  $('silenceCountdown').classList.add('hidden');
}

function scheduleHandsFreeAutoSend() {
  clearSilenceTimers();
  if (!state.handsFree || !state.isRecording) return;

  let secondsLeft = 3;
  $('silenceCountdown').textContent = `Tự gửi sau ${secondsLeft}s…`;
  $('silenceCountdown').classList.remove('hidden');

  state.silenceTickId = setInterval(() => {
    secondsLeft -= 1;
    if (secondsLeft > 0) {
      $('silenceCountdown').textContent = `Tự gửi sau ${secondsLeft}s…`;
    }
  }, 950);

  state.silenceTimerId = setTimeout(async () => {
    clearSilenceTimers();
    if (state.isRecording && $('answerInput').value.trim()) {
      await stopRecording({ autoSendAfter: true });
    }
  }, 2850);
}

async function startMediaCapture() {
  state.audioChunks = [];
  state.lastRecordedBlob = null;
  if (!navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.mediaStream = stream;
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const mr = new MediaRecorder(stream, { mimeType: mime });
    mr.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) state.audioChunks.push(e.data);
    };
    mr.start(250);
    state.mediaRecorder = mr;
  } catch {
    // Mic permission denied or unavailable for MediaRecorder; Web Speech may still work
  }
}

function stopMediaCapture() {
  return new Promise((resolve) => {
    if (!state.mediaRecorder || state.mediaRecorder.state === 'inactive') {
      resolve(null);
      return;
    }
    const mr = state.mediaRecorder;
    mr.onstop = () => {
      const blob = state.audioChunks.length ? new Blob(state.audioChunks, { type: mr.mimeType || 'audio/webm' }) : null;
      if (state.mediaStream) {
        state.mediaStream.getTracks().forEach((t) => t.stop());
        state.mediaStream = null;
      }
      state.mediaRecorder = null;
      state.lastRecordedBlob = blob;
      state.lastRecordedUrl = blob ? URL.createObjectURL(blob) : null;
      resolve(blob);
    };
    try {
      mr.stop();
    } catch {
      resolve(null);
    }
  });
}

function setupSpeechRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    $('micStatus').textContent = 'Trình duyệt không hỗ trợ Web Speech (dùng Chrome/Edge hoặc Groq Whisper).';
    return;
  }
  const rec = new SR();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = state.micLang;

  let finalTranscript = '';

  rec.onstart = () => {
    finalTranscript = $('answerInput').value.trim();
    if (finalTranscript) finalTranscript += ' ';
  };

  rec.onresult = (event) => {
    if (!state.isRecording) return;
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const chunk = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalTranscript += chunk + ' ';
      } else {
        interim += chunk;
      }
    }
    const combined = (finalTranscript + interim).trim();
    $('answerInput').value = combined;
    if (combined.length > 2) scheduleHandsFreeAutoSend();
  };

  rec.onerror = (event) => {
    if (event.error !== 'no-speech' && event.error !== 'aborted') {
      $('micStatus').textContent = `Lỗi Mic: ${event.error}. Bạn có thể thử lại hoặc gõ trực tiếp.`;
    }
  };

  state.recognition = rec;
}

async function startRecording() {
  if (state.isRecording) return;
  stopSpeaking();
  clearSilenceTimers();
  state.isRecording = true;

  $('btnMic').classList.add('recording');
  $('micBtnLabel').textContent = '⏹️ Dừng thu âm';
  $('micStatus').textContent = state.handsFree
    ? '🎙️ Hands-Free đang nghe (ngừng nói ~3s sẽ tự gửi)...'
    : 'Đang nghe & ghi âm giọng nói của bạn...';

  state.recordStartTime = Date.now();
  $('speakDuration').classList.remove('hidden');
  $('speakDuration').textContent = '00:00';
  state.recordTimerId = setInterval(() => {
    const sec = Math.floor((Date.now() - state.recordStartTime) / 1000);
    $('speakDuration').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }, 500);

  await startMediaCapture();

  if (state.recognition) {
    state.recognition.lang = state.micLang;
    try {
      state.recognition.start();
    } catch {}
  }
}

async function stopRecording({ autoSendAfter = false } = {}) {
  if (!state.isRecording) return;
  state.isRecording = false;
  clearSilenceTimers();

  if (state.recognition) {
    try {
      state.recognition.stop();
    } catch {}
  }

  $('btnMic').classList.remove('recording');
  $('micBtnLabel').textContent = '🎙️ Bấm để nói (English)';
  if (state.recordTimerId) {
    clearInterval(state.recordTimerId);
    state.recordTimerId = null;
  }

  const blob = await stopMediaCapture();

  // Optional: Upgrade transcript with Groq Whisper Free if enabled + key present
  const groqKey = state.apiKeys['groq'] || '';
  if (blob && state.useGroqWhisper && (groqKey || state.catalog?.envConfigured?.['groq'])) {
    $('micStatus').textContent = '⏳ Groq Whisper đang chuyển giọng nói thành chữ siêu chuẩn...';
    try {
      const audioBase64 = await blobToBase64(blob);
      const res = await fetch('/api/transcribe-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64, mimeType: blob.type || 'audio/webm', groqApiKey: groqKey }),
      });
      const data = await res.json();
      if (res.ok && data.text) {
        $('answerInput').value = data.text;
        $('micStatus').textContent = '✓ Đã nhận diện bằng Groq Whisper!';
      } else {
        $('micStatus').textContent = 'Đã dừng thu âm (dùng bản Web Speech).';
      }
    } catch {
      $('micStatus').textContent = 'Đã dừng thu âm (dùng bản Web Speech).';
    }
  } else {
    $('micStatus').textContent = 'Đã dừng thu âm. Kiểm tra lại text rồi bấm Gửi trả lời.';
  }

  if (autoSendAfter && $('answerInput').value.trim()) {
    sendAnswer();
  }
}

function toggleMic() {
  if (state.isRecording) stopRecording({ autoSendAfter: false });
  else startRecording();
}

// ==================== PROVIDERS & MODELS ====================
async function loadProviders() {
  const res = await fetch('/api/providers');
  const data = await res.json();
  state.catalog = data;
  state.isVercel = Boolean(data.isVercel);

  // If user has no saved provider choice and server has Groq/Gemini env key, auto-pick it!
  if (!localStorage.getItem('ielts_provider')) {
    if (data.envConfigured?.['groq']) {
      state.providerId = 'groq';
    } else if (data.envConfigured?.['google-gemini']) {
      state.providerId = 'google-gemini';
    }
  }

  const sel = $('providerSelect');
  sel.innerHTML = '';

  const groups = {
    nokey: { label: '⚡ Chạy ngay (Không cần API Key)', items: [] },
    rec: { label: '🔑 Free API Key (Khuyên dùng - Nhanh & Mạnh)', items: [] },
    other: { label: '🌐 Nhà cung cấp Free khác', items: [] },
  };

  for (const p of data.providers) {
    if (!p.requiresKey) groups.nokey.items.push(p);
    else if (p.recommended) groups.rec.items.push(p);
    else groups.other.items.push(p);
  }

  for (const g of Object.values(groups)) {
    if (!g.items.length) continue;
    const og = document.createElement('optgroup');
    og.label = g.label;
    for (const p of g.items) {
      const opt = document.createElement('option');
      opt.value = p.id;
      const prefix = p.requiresKey ? '🔑' : '⚡';
      opt.textContent = `${prefix} ${p.name} (${p.models.length} models)`;
      og.appendChild(opt);
    }
    sel.appendChild(og);
  }

  if (data.providers.some((p) => p.id === state.providerId)) {
    sel.value = state.providerId;
  } else {
    state.providerId = data.providers[0]?.id || '';
    sel.value = state.providerId;
  }
  renderSelectedProvider();
}

function getSelectedProvider() {
  return state.catalog?.providers?.find((p) => p.id === state.providerId);
}

function renderSelectedProvider() {
  const p = getSelectedProvider();
  if (!p) return;

  localStorage.setItem('ielts_provider', p.id);
  const badgeHtml = p.requiresKey
    ? '<span class="tag-key">🔑 Free API Key</span>'
    : '<span class="tag-free">⚡ No API Key</span>';
  $('providerInfo').innerHTML = `${badgeHtml} ${escapeHtml(p.description)}`;

  const modelSel = $('modelSelect');
  modelSel.innerHTML = '';
  p.models.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name || m.id;
    modelSel.appendChild(opt);
  });

  if (p.models.some((m) => m.id === state.modelId)) {
    modelSel.value = state.modelId;
  } else {
    const preferred =
      p.models.find((m) => /Meta-Llama-3_3-70B-Instruct|nemotron-3\.5-lightning|gpt-oss-120b|gemini-3\.8-flash|gemma-4-31b/i.test(m.id)) ||
      p.models[0];
    state.modelId = preferred?.id || '';
    modelSel.value = state.modelId;
  }
  localStorage.setItem('ielts_model', state.modelId);
  renderSelectedModel();

  if (p.requiresKey) {
    $('apiKeyGroup').classList.remove('hidden');
    $('getKeyLink').href = p.url || '#';
    $('apiKeyInput').value = state.apiKeys[p.id] || '';
    const hasEnv = Boolean(state.catalog?.envConfigured?.[p.id]);
    $('envKeyHint').classList.toggle('hidden', !hasEnv);
  } else {
    $('apiKeyGroup').classList.add('hidden');
  }

  // Update compact sidebar card
  $('sidebarModelBadge').className = p.requiresKey ? 'tag-key' : 'tag-free';
  $('sidebarModelBadge').textContent = p.requiresKey ? '🔑 Free Key' : '⚡ No-Key';
  $('sidebarProviderName').textContent = p.name;
  $('sidebarModelName').textContent = state.modelId;
}

function renderSelectedModel() {
  const p = getSelectedProvider();
  const m = p?.models?.find((x) => x.id === state.modelId);
  $('modelMeta').innerHTML = m
    ? `Context: <strong>${escapeHtml(m.context)}</strong> · Rate limit: <strong>${escapeHtml(m.rateLimit)}</strong>`
    : '';
  $('sidebarModelName').textContent = state.modelId || '—';
}

function getApiPayloadAuth() {
  return {
    providerId: state.providerId,
    modelId: state.modelId,
    apiKey: state.apiKeys[state.providerId] || '',
    autoFallback: state.autoFallback,
  };
}

// ==================== VOCAB BANK & ACTIVE RECALL ====================
async function loadVocab() {
  renderVocabSidebar();
  try {
    const res = await fetch('/api/vocab');
    const data = await res.json();
    if (data.storage === 'disk' && Array.isArray(data.items) && data.items.length) {
      state.vocab = data.items;
      localStorage.setItem('ielts_vocab_v2', JSON.stringify(state.vocab));
      renderVocabSidebar();
    }
  } catch {}
}

function renderVocabSidebar() {
  $('vocabCount').textContent = String(state.vocab.length);
  const el = $('vocabList');
  if (!state.vocab.length) {
    el.innerHTML = '<div class="empty-mini">Chưa lưu cụm từ nào. Bấm ⭐ trên các cụm từ Band cao khi luyện nói để lưu vào sổ tay nhé!</div>';
    return;
  }
  el.innerHTML = state.vocab
    .map(
      (v) => `
    <div class="vocab-card">
      <div class="vocab-card-top">
        <span class="vocab-phrase">${escapeHtml(v.phrase)}</span>
        <div class="row-gap">
          <button class="speak-mini" data-say="${escapeHtml(v.phrase)}" title="Nghe phát âm">🔊</button>
          <button class="speak-mini" data-delvocab="${escapeHtml(v.id)}" title="Xóa">✕</button>
        </div>
      </div>
      <span class="vocab-meaning">${escapeHtml(v.meaningVi)}</span>
    </div>`
    )
    .join('');

  el.querySelectorAll('button[data-say]').forEach((b) => b.addEventListener('click', () => speakText(b.dataset.say)));
  el.querySelectorAll('button[data-delvocab]').forEach((b) =>
    b.addEventListener('click', async () => {
      const id = b.dataset.delvocab;
      state.vocab = state.vocab.filter((x) => x.id !== id);
      localStorage.setItem('ielts_vocab_v2', JSON.stringify(state.vocab));
      renderVocabSidebar();
      refreshActiveRecallBanner();
      fetch(`/api/vocab/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    })
  );
}

async function saveVocabItem(phraseObj, btnEl) {
  const phrase = (phraseObj.upgraded || phraseObj.phrase || '').trim();
  if (!phrase) return;
  const newItem = {
    id: Date.now().toString(36),
    phrase,
    meaningVi: phraseObj.meaningVi || '',
    bandLevel: phraseObj.bandLevel || phraseObj.band || 'Band 7.5+',
    topic: state.topic?.topicTitle || '',
    savedAt: new Date().toISOString(),
  };

  if (!state.vocab.some((x) => x.phrase.toLowerCase() === phrase.toLowerCase())) {
    state.vocab.unshift(newItem);
    state.vocab = state.vocab.slice(0, 300);
    localStorage.setItem('ielts_vocab_v2', JSON.stringify(state.vocab));
  }
  renderVocabSidebar();
  refreshActiveRecallBanner();
  if (btnEl) {
    btnEl.classList.add('saved');
    btnEl.textContent = '★ Đã lưu';
  }

  fetch('/api/vocab', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(newItem),
  }).catch(() => {});
}

function refreshActiveRecallBanner() {
  const banner = $('activeRecallBanner');
  if (!state.vocab.length || $('speakingView').classList.contains('hidden')) {
    banner.classList.add('hidden');
    state.activeRecallPhrases = [];
    return;
  }
  // Pick up to 2 saved phrases for Active Recall
  const shuffled = [...state.vocab].sort(() => 0.5 - Math.random()).slice(0, 2);
  state.activeRecallPhrases = shuffled.map((x) => x.phrase);
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div>
      🎯 <strong>Thử thách Active Recall:</strong> Thử dùng cụm đã lưu vào câu trả lời:
      ${shuffled.map((x) => `<span class="recall-tag" title="${escapeHtml(x.meaningVi)}">${escapeHtml(x.phrase)}</span>`).join('')}
    </div>
    <button class="btn-ghost btn-xs" id="btnShuffleRecall" title="Đổi cụm từ khác">↻</button>
  `;
  $('btnShuffleRecall')?.addEventListener('click', refreshActiveRecallBanner);
}

// ==================== SESSION HISTORY ====================
async function loadHistory() {
  renderHistorySidebar();
  try {
    const res = await fetch('/api/history');
    const data = await res.json();
    if (data.storage === 'disk' && Array.isArray(data.sessions) && data.sessions.length) {
      state.sessions = data.sessions;
      localStorage.setItem('ielts_history_v2', JSON.stringify(state.sessions));
      renderHistorySidebar();
    }
  } catch {}
}

function renderHistorySidebar() {
  $('historyCount').textContent = String(state.sessions.length);
  const el = $('historyList');
  const trend = $('historyTrend');

  const scored = state.sessions.filter((s) => typeof s.overallBand === 'number');
  if (scored.length >= 2) {
    const avg = (scored.reduce((a, b) => a + b.overallBand, 0) / scored.length).toFixed(1);
    const latest = scored[0].overallBand;
    const prev = scored[1].overallBand;
    const diff = (latest - prev).toFixed(1);
    const arrow = latest > prev ? `▲ +${diff}` : latest < prev ? `▼ ${diff}` : '● ổn định';
    trend.classList.remove('hidden');
    trend.innerHTML = `📈 TB: <strong>Band ${avg}</strong> · Gần nhất: <strong>${latest}</strong> (${arrow})`;
  } else {
    trend.classList.add('hidden');
  }

  if (!state.sessions.length) {
    el.innerHTML = '<div class="empty-mini">Chưa có buổi học nào được chấm tổng kết.</div>';
    return;
  }

  el.innerHTML = state.sessions
    .map((s) => {
      const dateStr = new Date(s.createdAt).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return `
      <div class="history-card" data-sid="${escapeHtml(s.id)}">
        <div class="history-card-top">
          <strong>${escapeHtml(s.topicTitle)}</strong>
          <span class="tag-free">Band ${escapeHtml(s.overallBand ?? '—')}</span>
        </div>
        <div class="history-card-top">
          <span class="vocab-meaning">${escapeHtml(s.part)} · ${dateStr}</span>
          <button class="speak-mini" data-delhist="${escapeHtml(s.id)}" title="Xóa">✕</button>
        </div>
      </div>`;
    })
    .join('');

  el.querySelectorAll('.history-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button[data-delhist]')) return;
      const sess = state.sessions.find((x) => x.id === card.dataset.sid);
      if (sess?.report) {
        state.lastReport = sess.report;
        $('reportModal').classList.remove('hidden');
        renderReportModal(sess.report, null, sess.topicTitle, sess.part);
      }
    });
  });

  el.querySelectorAll('button[data-delhist]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.delhist;
      state.sessions = state.sessions.filter((x) => x.id !== id);
      localStorage.setItem('ielts_history_v2', JSON.stringify(state.sessions));
      renderHistorySidebar();
      fetch(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    });
  });
}

// ==================== TOPIC PARSING ====================
async function parseTopic(useAI) {
  const rawText = $('rawTopicInput').value.trim();
  if (!rawText) {
    $('parseStatus').className = 'status-text err';
    $('parseStatus').textContent = 'Vui lòng dán đề IELTS Speaking hoặc chọn 1 đề mẫu ở trên.';
    return;
  }

  $('parseStatus').className = 'status-text';
  $('parseStatus').textContent = useAI ? '⏳ AI đang phân tích và tách câu hỏi...' : '⏳ Đang tách câu hỏi...';
  $('btnParseAI').disabled = true;

  try {
    const res = await fetch('/api/parse-topic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawText, useAI, ...getApiPayloadAuth() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi phân tích đề');

    state.topic = data.parsed;
    renderParsedPreview();
    $('parseStatus').className = 'status-text ok';
    $('parseStatus').textContent = data.warning
      ? `✓ Đã tách nhanh theo dòng (AI fallback: ${data.warning})`
      : `✓ Đã tách thành ${data.parsed.questions.length} câu hỏi (${data.parsed.part}). Bạn có thể sửa lại rồi bấm Bắt đầu!`;
  } catch (err) {
    $('parseStatus').className = 'status-text err';
    $('parseStatus').textContent = `❌ ${err.message}`;
  } finally {
    $('btnParseAI').disabled = false;
  }
}

function renderParsedPreview() {
  const t = state.topic;
  if (!t) return;
  $('parsedPreviewCard').classList.remove('hidden');
  $('previewPartBadge').textContent = t.part || 'Part 1';
  $('previewTitleInput').value = t.topicTitle || 'IELTS Speaking';

  if (t.cueCardPoints?.length) {
    $('previewCueCard').classList.remove('hidden');
    $('previewCueCard').innerHTML = `<strong>📌 Cue Card Points:</strong><ul>${t.cueCardPoints.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}</ul>`;
  } else {
    $('previewCueCard').classList.add('hidden');
  }

  const editor = $('parsedQuestionsEditor');
  editor.innerHTML = '';
  t.questions.forEach((q, idx) => {
    const row = document.createElement('div');
    row.className = 'q-edit-row';
    row.innerHTML = `
      <span class="q-num">Q${idx + 1}</span>
      <input type="text" class="input" value="${escapeHtml(q)}" data-qidx="${idx}" />
      <button class="btn-ghost btn-xs" data-del="${idx}" title="Xóa câu này">✕</button>
    `;
    editor.appendChild(row);
  });

  editor.querySelectorAll('input[data-qidx]').forEach((inp) => {
    inp.addEventListener('input', (e) => (state.topic.questions[Number(e.target.dataset.qidx)] = e.target.value));
  });
  editor.querySelectorAll('button[data-del]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = Number(e.target.dataset.del);
      if (state.topic.questions.length > 1) {
        state.topic.questions.splice(idx, 1);
        renderParsedPreview();
      }
    });
  });
}

// ==================== LIVE SPEAKING SESSION ====================
function startSession() {
  if (!state.topic || !state.topic.questions.length) return;
  state.topic.topicTitle = $('previewTitleInput').value.trim() || state.topic.topicTitle;
  state.topic.questions = state.topic.questions.map((q) => q.trim()).filter(Boolean);
  if (!state.topic.questions.length) return;

  state.currentIdx = 0;
  state.lastAnsweredIdx = null;
  state.isRetryMode = false;
  state.followedUpForIdx = -1;
  state.history = [];
  state.lastReport = null;

  $('setupView').classList.add('hidden');
  $('speakingView').classList.remove('hidden');
  $('progressPanel').classList.remove('hidden');
  $('ideaHintBox').classList.add('hidden');
  $('btnRetryQuestion').classList.add('hidden');

  $('sessionPartBadge').textContent = state.topic.part;
  $('sessionTopicTitle').textContent = state.topic.topicTitle;
  $('chatStream').innerHTML = '';
  $('coachingContent').innerHTML = '<div class="empty-coach"><p>Trả lời câu hỏi để AI sửa lỗi, chấm phát âm & nâng Band ngay tại đây!</p></div>';
  $('latestBandBadge').classList.add('hidden');

  const isPart2 = /part\s*2/i.test(state.topic.part);
  $('part2TimerBox').classList.toggle('hidden', !isPart2);
  $('handsFreePill').classList.toggle('hidden', !state.handsFree);

  if (state.topic.cueCardPoints?.length) {
    $('cueCardBanner').classList.remove('hidden');
    $('cueCardBanner').innerHTML = `<strong>📌 Part 2 Cue Card — ${escapeHtml(state.topic.topicTitle)}</strong><ul>${state.topic.cueCardPoints.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}</ul>`;
  } else {
    $('cueCardBanner').classList.add('hidden');
  }

  applyModeLayout();
  renderProgressList();
  refreshActiveRecallBanner();

  const opening = `Hello! Welcome to your IELTS Speaking ${state.topic.part} practice on "${state.topic.topicTitle}". Let's begin with the first question: ${state.topic.questions[0]}`;
  appendChatMessage('examiner', opening);
  if (state.autoSpeak) speakText(opening, { triggerHandsFree: true });
}

function applyModeLayout() {
  const isExam = state.mode === 'exam';
  $('coachingPanel').classList.toggle('hidden', isExam);
  document.querySelector('.speaking-body')?.classList.toggle('exam-layout', isExam);
}

function renderProgressList() {
  const list = $('questionProgressList');
  list.innerHTML = '';
  const total = state.topic?.questions?.length || 0;
  $('sessionCounter').textContent = `Câu ${Math.min(state.currentIdx + 1, total)} / ${total}`;

  (state.topic?.questions || []).forEach((q, i) => {
    const li = document.createElement('li');
    const answered = state.history.some((h) => h.qIndex === i);
    li.className = i === state.currentIdx ? 'current' : answered ? 'done' : '';
    li.textContent = (answered ? '✓ ' : '') + (q.length > 46 ? q.slice(0, 44) + '…' : q);
    li.title = q;
    li.addEventListener('click', () => {
      state.currentIdx = i;
      state.isRetryMode = false;
      $('ideaHintBox').classList.add('hidden');
      renderProgressList();
      const prompt = `Let's jump to question ${i + 1}: ${q}`;
      appendChatMessage('examiner', prompt);
      if (state.autoSpeak) speakText(prompt, { triggerHandsFree: true });
    });
    list.appendChild(li);
  });
}

function appendChatMessage(role, text, metaText = '', audioInfo = null) {
  const stream = $('chatStream');
  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  if (role === 'examiner' || role === 'user') {
    const img = document.createElement('img');
    img.className = 'chat-avatar';
    img.src = role === 'examiner' ? '/assets/chibi-examiner.jpg' : '/assets/chibi-student.jpg';
    img.alt = role === 'examiner' ? 'Chibi Examiner' : 'Chibi Student';
    row.appendChild(img);
  }

  const div = document.createElement('div');
  div.className = `msg ${role}`;
  const label = role === 'examiner' ? 'Examiner' : role === 'user' ? 'Bạn' : '✨ Hệ thống';
  const speakBtn = role === 'examiner' ? '<button class="speak-mini" type="button" title="Nghe lại">🔊 Nghe</button>' : '';

  div.innerHTML = `
    <div class="msg-header">
      <span>${label}${metaText ? ` · ${escapeHtml(metaText)}` : ''}</span>
      ${speakBtn}
    </div>
    <div>${escapeHtml(text).replace(/\n/g, '<br/>')}</div>
  `;

  if (role === 'examiner') {
    div.querySelector('.speak-mini')?.addEventListener('click', () => speakText(text));
  }

  if (role === 'user' && audioInfo?.url) {
    const bar = document.createElement('div');
    bar.className = 'user-audio-bar';
    bar.innerHTML = `
      <audio controls src="${audioInfo.url}"></audio>
      <button class="speak-mini" type="button" title="Gửi file ghi âm lên Google Gemini Free để chấm phát âm (-s/-ed, trọng âm, ngữ điệu)">🎙️ Chấm phát âm (Gemini)</button>
    `;
    const pronBtn = bar.querySelector('button');
    pronBtn.addEventListener('click', () => runGeminiPronunciation(audioInfo.blob, audioInfo.question, text, pronBtn));
    div.appendChild(bar);
  }

  row.appendChild(div);
  stream.appendChild(row);
  stream.scrollTop = stream.scrollHeight;
}

async function runGeminiPronunciation(blob, question, transcript, triggerBtn = null) {
  const geminiKey = state.apiKeys['google-gemini'] || '';
  if (!geminiKey && !state.catalog?.envConfigured?.['google-gemini']) {
    alert('Để AI nghe trực tiếp file ghi âm và chấm phát âm (-s/-ed, trọng âm, ngữ điệu), hãy bấm ⚙️ Cài đặt và dán Google Gemini API Key miễn phí (aistudio.google.com/app/apikey).');
    openModal('settingsModal');
    return;
  }

  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '⏳ Đang nghe giọng bạn...';
  }

  try {
    const audioBase64 = await blobToBase64(blob);
    const res = await fetch('/api/pronunciation-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64,
        mimeType: blob.type || 'audio/webm',
        geminiApiKey: geminiKey,
        question,
        transcript,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi chấm phát âm');

    renderPronunciationCard(data.pronunciation);
    if (triggerBtn) triggerBtn.textContent = `✓ Phát âm: Band ${data.pronunciation.pronunciationBand ?? '—'}`;
  } catch (err) {
    alert(`Lỗi Gemini Audio: ${err.message}`);
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = '🎙️ Chấm phát âm (Gemini)';
    }
  }
}

function renderPronunciationCard(p) {
  if (!p) return;
  const existing = $('pronunciationBlock');
  if (existing) existing.remove();

  const block = document.createElement('div');
  block.id = 'pronunciationBlock';
  block.className = 'coach-block';
  block.innerHTML = `
    <div class="phrase-top">
      <h4>🎙️ Chấm Phát âm từ Audio (Gemini)</h4>
      <span class="tag-free">Band ${escapeHtml(p.pronunciationBand ?? '—')}</span>
    </div>
    ${p.endingSoundsVi ? `<div class="phrase-meaning"><strong>Âm cuối (-s/-ed):</strong> ${escapeHtml(p.endingSoundsVi)}</div>` : ''}
    ${p.wordStressIntonationVi ? `<div class="phrase-meaning"><strong>Trọng âm & Ngữ điệu:</strong> ${escapeHtml(p.wordStressIntonationVi)}</div>` : ''}
    ${p.fluencyPausesVi ? `<div class="phrase-meaning"><strong>Nhịp nói & Ngập ngừng:</strong> ${escapeHtml(p.fluencyPausesVi)}</div>` : ''}
    ${
      p.wordsToPractice?.length
        ? p.wordsToPractice
            .map(
              (w) => `
          <div class="phrase-item">
            <div class="phrase-top">
              <span class="phrase-upgraded">${escapeHtml(w.word)} <small style="color:#94a3b8">${escapeHtml(w.ipa || '')}</small></span>
              <button class="speak-mini" data-say="${escapeHtml(w.word)}">🔊</button>
            </div>
            <span class="phrase-meaning">${escapeHtml(w.tipVi)}</span>
          </div>`
            )
            .join('')
        : ''
    }
  `;
  block.querySelectorAll('button[data-say]').forEach((b) => b.addEventListener('click', () => speakText(b.dataset.say)));
  $('coachingContent').prepend(block);
}

// ==================== IDEA HINT ====================
async function requestIdeaHint() {
  if (!state.topic) return;
  const q = state.topic.questions[state.currentIdx] || state.topic.questions[0];
  const box = $('ideaHintBox');
  box.classList.remove('hidden');
  box.innerHTML = '⏳ Đang gợi ý nhanh ý tưởng & từ khóa...';

  try {
    const res = await fetch('/api/hint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...getApiPayloadAuth(),
        question: q,
        part: state.topic.part,
        targetBand: state.targetBand,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi gợi ý');

    const h = data.hint;
    box.innerHTML = `
      <div class="phrase-top">
        <strong>💡 Gợi ý ý tưởng nhanh (không lộ bài mẫu)</strong>
        <button class="btn-ghost btn-xs" id="btnCloseHint">✕</button>
      </div>
      ${h.starter ? `<div><strong>Câu mở đầu gợi ý:</strong> <em>"${escapeHtml(h.starter)}..."</em></div>` : ''}
      ${h.ideasVi?.length ? `<ul>${h.ideasVi.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}
      ${
        h.usefulPhrases?.length
          ? `<div class="sample-chips">${h.usefulPhrases
              .map((p) => `<span class="recall-tag" title="${escapeHtml(p.meaningVi)}">${escapeHtml(p.phrase)}</span>`)
              .join('')}</div>`
          : ''
      }
    `;
    $('btnCloseHint')?.addEventListener('click', () => box.classList.add('hidden'));
  } catch (err) {
    box.innerHTML = `<span class="status-text err">❌ ${escapeHtml(err.message)}</span>`;
  }
}

// ==================== SEND ANSWER ====================
async function sendAnswer() {
  if (state.busy) return;
  if (state.isRecording) await stopRecording({ autoSendAfter: false });

  const answer = $('answerInput').value.trim();
  if (!answer) return;

  const questions = state.topic.questions;
  const activeIdx = state.isRetryMode && state.lastAnsweredIdx !== null ? state.lastAnsweredIdx : state.currentIdx;
  const currentQuestion = questions[activeIdx] || questions[questions.length - 1];
  const nextQuestion = questions[activeIdx + 1] || null;

  const recordedBlob = state.lastRecordedBlob;
  const recordedUrl = state.lastRecordedUrl;
  state.lastRecordedBlob = null;
  state.lastRecordedUrl = null;

  $('answerInput').value = '';
  $('ideaHintBox').classList.add('hidden');
  appendChatMessage(
    'user',
    answer,
    state.isRetryMode ? '🔄 Lần nói lại' : '',
    recordedUrl ? { url: recordedUrl, blob: recordedBlob, question: currentQuestion } : null
  );

  state.busy = true;
  $('btnSendAnswer').disabled = true;
  $('btnSendAnswer').textContent = '⏳ Đang chấm...';

  const wasRetry = state.isRetryMode;
  state.isRetryMode = false;

  try {
    const res = await fetch('/api/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...getApiPayloadAuth(),
        mode: state.mode,
        targetBand: state.targetBand,
        part: state.topic.part,
        topicTitle: state.topic.topicTitle,
        currentQuestion,
        nextQuestion,
        userAnswer: answer,
        isRetry: wasRetry,
        allowFollowUp: state.allowFollowUp,
        alreadyFollowedUp: state.followedUpForIdx === activeIdx,
        targetVocab: state.activeRecallPhrases,
        history: state.history.map((h) => ({ question: h.question, answer: h.answer })),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi kết nối AI');

    state.lastAnsweredIdx = activeIdx;
    state.history.push({
      qIndex: activeIdx,
      question: currentQuestion,
      answer,
      coaching: data.mode === 'practice' ? data : null,
    });

    const metaLabel = data.meta
      ? `${data.meta.provider} (${(data.meta.latencyMs / 1000).toFixed(1)}s)${data.isFollowUp ? ' · Hỏi vặn' : ''}`
      : '';

    if (data.examinerReply) {
      appendChatMessage('examiner', data.examinerReply, metaLabel);
      if (state.autoSpeak) speakText(data.examinerReply, { triggerHandsFree: Boolean(nextQuestion || data.isFollowUp) });
    }

    if (data.mode === 'practice') {
      renderCoachingPanel(data);
      $('btnRetryQuestion').classList.remove('hidden');

      // Auto-run Gemini Audio Pronunciation if user enabled it + has key + recorded audio
      const geminiKey = state.apiKeys['google-gemini'] || '';
      if (recordedBlob && state.useGeminiPron && (geminiKey || state.catalog?.envConfigured?.['google-gemini'])) {
        runGeminiPronunciation(recordedBlob, currentQuestion, answer);
      }
    }

    if (data.isFollowUp) {
      state.followedUpForIdx = activeIdx;
    } else if (data.advanceQuestion !== false && activeIdx < questions.length - 1) {
      state.currentIdx = activeIdx + 1;
    } else if (!nextQuestion) {
      appendChatMessage(
        'system-note',
        '🎉 Bạn đã hoàn thành toàn bộ đề! Hãy bấm "📊 Chấm điểm tổng kết" ở cột trái để nhận điểm IELTS 4 tiêu chí & lưu vào Lịch sử.'
      );
    }

    renderProgressList();
    refreshActiveRecallBanner();
  } catch (err) {
    appendChatMessage('system-note', `❌ ${err.message}`);
  } finally {
    state.busy = false;
    $('btnSendAnswer').disabled = false;
    $('btnSendAnswer').textContent = 'Gửi trả lời ➤';
  }
}

function renderCoachingPanel(data) {
  const container = $('coachingContent');
  if (data.estimatedBand) {
    $('latestBandBadge').textContent = `Est. Band ${data.estimatedBand}`;
    $('latestBandBadge').classList.remove('hidden');
  }

  let html = '';
  if (data.strengthsVi) {
    html += `<div class="coach-block"><h4>👍 Điểm tốt</h4><p class="strength-text">${escapeHtml(data.strengthsVi)}</p></div>`;
  }

  if (Array.isArray(data.corrections) && data.corrections.length) {
    html += `
      <div class="coach-block">
        <h4>🔍 Sửa lỗi ngữ pháp & diễn đạt</h4>
        ${data.corrections
          .map(
            (c) => `
          <div class="correction-item">
            <span class="corr-wrong">${escapeHtml(c.original)}</span>
            <span class="corr-right">→ ${escapeHtml(c.corrected)}</span>
            <span class="corr-why">${escapeHtml(c.explanationVi)}</span>
          </div>`
          )
          .join('')}
      </div>`;
  }

  if (Array.isArray(data.betterPhrases) && data.betterPhrases.length) {
    html += `
      <div class="coach-block">
        <h4>💎 Cụm từ ăn điểm Band cao</h4>
        ${data.betterPhrases
          .map((p, idx) => {
            const alreadySaved = state.vocab.some((v) => v.phrase.toLowerCase() === String(p.upgraded || '').toLowerCase());
            return `
          <div class="phrase-item">
            <div class="phrase-top">
              <span class="phrase-upgraded">${escapeHtml(p.upgraded)}</span>
              <div class="row-gap">
                <button class="speak-mini" data-say="${escapeHtml(p.upgraded)}" title="Nghe phát âm">🔊</button>
                <button class="speak-mini ${alreadySaved ? 'saved' : ''}" data-saveidx="${idx}" title="Lưu vào Sổ từ vựng">${alreadySaved ? '★ Đã lưu' : '☆ Lưu'}</button>
              </div>
            </div>
            ${p.basic ? `<span class="phrase-basic">Thay cho: "${escapeHtml(p.basic)}" · ${escapeHtml(p.bandLevel || 'Band 7.5+')}</span>` : ''}
            <span class="phrase-meaning">${escapeHtml(p.meaningVi)}</span>
          </div>`;
          })
          .join('')}
      </div>`;
  }

  if (data.upgradedAnswer) {
    html += `
      <div class="coach-block">
        <div class="phrase-top">
          <h4>🚀 Câu trả lời nâng cấp (Band ${escapeHtml(state.targetBand)}+)</h4>
          <button class="speak-mini" data-say="${escapeHtml(data.upgradedAnswer)}">🔊 Nghe mẫu</button>
        </div>
        <div class="upgraded-box">${escapeHtml(data.upgradedAnswer)}</div>
      </div>`;
  }

  container.innerHTML = html || '<div class="empty-coach">Không có gợi ý sửa lỗi cho câu này.</div>';
  container.querySelectorAll('button[data-say]').forEach((btn) => btn.addEventListener('click', () => speakText(btn.dataset.say)));
  container.querySelectorAll('button[data-saveidx]').forEach((btn) => {
    btn.addEventListener('click', () => saveVocabItem(data.betterPhrases[Number(btn.dataset.saveidx)], btn));
  });
}

// ==================== FINAL EVALUATION REPORT ====================
async function generateFinalReport() {
  if (!state.history.length) {
    alert('Bạn cần trả lời ít nhất 1 câu hỏi trước khi chấm điểm tổng kết!');
    return;
  }

  openModal('reportModal');
  $('reportBody').innerHTML = '<p>⏳ Giám khảo AI đang chấm điểm 4 tiêu chí IELTS Speaking và tổng hợp từ vựng...</p>';

  try {
    const res = await fetch('/api/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...getApiPayloadAuth(),
        targetBand: state.targetBand,
        part: state.topic.part,
        topicTitle: state.topic.topicTitle,
        transcript: state.history.map((h) => ({ question: h.question, answer: h.answer })),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi chấm điểm');

    state.lastReport = data.report;
    renderReportModal(data.report, data.meta, state.topic.topicTitle, state.topic.part);

    // Save to client localStorage (works on Vercel + local) & sync local disk if self-hosted
    const record = {
      id: Date.now().toString(36),
      createdAt: new Date().toISOString(),
      part: state.topic.part,
      topicTitle: state.topic.topicTitle,
      overallBand: data.report.overallBand,
      criteria: data.report.criteria,
      questionCount: state.history.length,
      report: data.report,
    };
    state.sessions.unshift(record);
    state.sessions = state.sessions.slice(0, 50);
    localStorage.setItem('ielts_history_v2', JSON.stringify(state.sessions));
    renderHistorySidebar();

    fetch('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    }).catch(() => {});
  } catch (err) {
    $('reportBody').innerHTML = `<p class="status-text err">❌ ${escapeHtml(err.message)}</p>`;
  }
}

function renderReportModal(r, meta, title = '', part = '') {
  const c = r.criteria || {};
  $('reportBody').innerHTML = `
    <div class="band-hero">
      <div class="band-circle">
        <span>Overall</span>
        <strong>${escapeHtml(r.overallBand ?? '—')}</strong>
      </div>
      <div>
        <h3 style="margin:0 0 6px">${escapeHtml(title || state.topic?.topicTitle || 'IELTS Speaking')} (${escapeHtml(part || state.topic?.part || '')})</h3>
        <p style="margin:0;color:#cbd5e1">${escapeHtml(r.summaryVi || '')}</p>
        ${meta ? `<small style="color:#94a3b8">Chấm bởi: ${escapeHtml(meta.provider)} / ${escapeHtml(meta.model)}</small>` : ''}
      </div>
    </div>

    <div class="criteria-grid">
      ${[
        ['Fluency & Coherence', c.fluencyCoherence],
        ['Lexical Resource', c.lexicalResource],
        ['Grammatical Range & Accuracy', c.grammaticalRange],
        ['Delivery & Pronunciation Notes', c.deliveryNotes],
      ]
        .map(
          ([label, item]) => `
        <div class="crit-card">
          <div class="crit-head"><span>${label}</span><span class="crit-score">Band ${escapeHtml(item?.score ?? '—')}</span></div>
          <p>${escapeHtml(item?.commentVi || '')}</p>
        </div>`
        )
        .join('')}
    </div>

    ${
      r.vocabBank?.length
        ? `<div class="coach-block">
            <h4>📚 Kho cụm từ Band cao rút ra từ buổi học</h4>
            ${r.vocabBank
              .map(
                (v, i) => `
              <div class="phrase-item">
                <div class="phrase-top">
                  <span class="phrase-upgraded">${escapeHtml(v.phrase)} <small style="color:#94a3b8">(${escapeHtml(v.band || '')})</small></span>
                  <div class="row-gap">
                    <button class="speak-mini" data-say="${escapeHtml(v.phrase)}">🔊</button>
                    <button class="speak-mini" data-repvocab="${i}">☆ Lưu</button>
                  </div>
                </div>
                <span class="phrase-meaning">${escapeHtml(v.meaningVi)}</span>
                ${v.example ? `<span class="phrase-basic">Ex: ${escapeHtml(v.example)}</span>` : ''}
              </div>`
              )
              .join('')}
          </div>`
        : ''
    }

    ${
      r.questionReviews?.length
        ? `<div class="coach-block">
            <h4>📝 Chi tiết từng câu hỏi & Câu mẫu nâng cấp</h4>
            ${r.questionReviews
              .map(
                (q, i) => `
              <div class="correction-item" style="gap:6px">
                <strong>Q${i + 1}: ${escapeHtml(q.question)}</strong>
                <div style="color:#94a3b8">Bạn trả lời: "${escapeHtml(q.userAnswer)}"</div>
                ${q.keyCorrectionsVi?.length ? `<div><strong>Sửa lỗi:</strong> ${q.keyCorrectionsVi.map((x) => `<div>• ${escapeHtml(x)}</div>`).join('')}</div>` : ''}
                <div class="upgraded-box"><strong>Model Answer:</strong><br/>${escapeHtml(q.modelAnswer)}</div>
              </div>`
              )
              .join('')}
          </div>`
        : ''
    }

    ${
      r.actionPlanVi?.length
        ? `<div class="coach-block">
            <h4>🎯 Lộ trình cải thiện</h4>
            <ul style="margin:0;padding-left:18px;color:#cbd5e1">${r.actionPlanVi.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
          </div>`
        : ''
    }
  `;

  $('reportBody').querySelectorAll('button[data-say]').forEach((b) => b.addEventListener('click', () => speakText(b.dataset.say)));
  $('reportBody').querySelectorAll('button[data-repvocab]').forEach((b) => {
    b.addEventListener('click', () => saveVocabItem(r.vocabBank[Number(b.dataset.repvocab)], b));
  });
}

function copyReportMarkdown() {
  const r = state.lastReport;
  if (!r) return;
  const c = r.criteria || {};
  const lines = [
    `# IELTS Speaking Report — ${state.topic?.topicTitle || 'Session'}`,
    `**Overall Band:** ${r.overallBand}`,
    '',
    `- **Fluency & Coherence:** ${c.fluencyCoherence?.score} — ${c.fluencyCoherence?.commentVi}`,
    `- **Lexical Resource:** ${c.lexicalResource?.score} — ${c.lexicalResource?.commentVi}`,
    `- **Grammatical Range & Accuracy:** ${c.grammaticalRange?.score} — ${c.grammaticalRange?.commentVi}`,
    `- **Delivery Notes:** ${c.deliveryNotes?.score} — ${c.deliveryNotes?.commentVi}`,
    '',
    '## Vocabulary Bank',
    ...(r.vocabBank || []).map((v) => `- **${v.phrase}** (${v.band}): ${v.meaningVi} — _${v.example || ''}_`),
  ];
  navigator.clipboard.writeText(lines.join('\n'));
  $('btnCopyReport').textContent = '✓ Đã copy!';
  setTimeout(() => ($('btnCopyReport').textContent = '📋 Copy Markdown'), 1800);
}

// ==================== MODALS & TIMERS ====================
function openModal(id) {
  $(id).classList.remove('hidden');
}
function closeModal(id) {
  $(id).classList.add('hidden');
}

function startCountdown(seconds) {
  if (state.part2TimerId) clearInterval(state.part2TimerId);
  let left = seconds;
  const render = () => {
    $('part2TimerDisplay').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
  };
  render();
  state.part2TimerId = setInterval(() => {
    left -= 1;
    render();
    if (left <= 0) {
      clearInterval(state.part2TimerId);
      state.part2TimerId = null;
      speakText('Time is up.');
    }
  }, 1000);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('ielts_theme', theme);
  const btn = $('btnToggleTheme');
  if (btn) {
    btn.innerHTML =
      theme === 'velvet'
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  }
}

// ==================== EVENTS & INIT ====================
function bindEvents() {
  applyTheme(state.theme);
  $('btnToggleTheme')?.addEventListener('click', () => {
    applyTheme(state.theme === 'velvet' ? 'luxe' : 'velvet');
  });

  $('btnOpenSettings').addEventListener('click', () => openModal('settingsModal'));
  $('activeModelCard').addEventListener('click', () => openModal('settingsModal'));
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => closeModal(el.dataset.close)));

  // Sidebar tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      $('tabVocab').classList.toggle('hidden', btn.dataset.tab !== 'vocab');
      $('tabHistory').classList.toggle('hidden', btn.dataset.tab !== 'history');
    });
  });

  $('providerSelect').addEventListener('change', (e) => {
    state.providerId = e.target.value;
    state.modelId = '';
    renderSelectedProvider();
  });

  $('modelSelect').addEventListener('change', (e) => {
    state.modelId = e.target.value;
    localStorage.setItem('ielts_model', state.modelId);
    renderSelectedModel();
  });

  $('apiKeyInput').addEventListener('input', (e) => {
    state.apiKeys[state.providerId] = e.target.value.trim();
    localStorage.setItem('ielts_keys', JSON.stringify(state.apiKeys));
    if (state.providerId === 'groq') $('groqAudioKeyInput').value = state.apiKeys['groq'] || '';
    if (state.providerId === 'google-gemini') $('geminiAudioKeyInput').value = state.apiKeys['google-gemini'] || '';
  });

  // Audio enhancement keys
  $('useGroqWhisperToggle').checked = state.useGroqWhisper;
  $('useGroqWhisperToggle').addEventListener('change', (e) => {
    state.useGroqWhisper = e.target.checked;
    localStorage.setItem('ielts_groq_whisper', String(state.useGroqWhisper));
  });
  $('groqAudioKeyInput').value = state.apiKeys['groq'] || '';
  $('groqAudioKeyInput').addEventListener('input', (e) => {
    state.apiKeys['groq'] = e.target.value.trim();
    localStorage.setItem('ielts_keys', JSON.stringify(state.apiKeys));
  });

  $('useGeminiPronToggle').checked = state.useGeminiPron;
  $('useGeminiPronToggle').addEventListener('change', (e) => {
    state.useGeminiPron = e.target.checked;
    localStorage.setItem('ielts_gemini_pron', String(state.useGeminiPron));
  });
  $('geminiAudioKeyInput').value = state.apiKeys['google-gemini'] || '';
  $('geminiAudioKeyInput').addEventListener('input', (e) => {
    state.apiKeys['google-gemini'] = e.target.value.trim();
    localStorage.setItem('ielts_keys', JSON.stringify(state.apiKeys));
  });

  $('autoFallbackToggle').checked = state.autoFallback;
  $('autoFallbackToggle').addEventListener('change', (e) => {
    state.autoFallback = e.target.checked;
    localStorage.setItem('ielts_fallback', String(state.autoFallback));
  });

  $('handsFreeToggle').checked = state.handsFree;
  $('handsFreeToggle').addEventListener('change', (e) => {
    state.handsFree = e.target.checked;
    localStorage.setItem('ielts_handsfree', String(state.handsFree));
    $('handsFreePill').classList.toggle('hidden', !state.handsFree);
  });

  $('followUpToggle').checked = state.allowFollowUp;
  $('followUpToggle').addEventListener('change', (e) => {
    state.allowFollowUp = e.target.checked;
    localStorage.setItem('ielts_followup', String(state.allowFollowUp));
  });

  $('btnSyncCatalog').addEventListener('click', async () => {
    $('testStatus').className = 'status-text';
    $('testStatus').textContent = '⏳ Đang đồng bộ từ GitHub...';
    try {
      const res = await fetch('/api/providers/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await loadProviders();
      $('testStatus').className = 'status-text ok';
      $('testStatus').textContent = `✓ Đã cập nhật ${data.providerCount} providers, ${data.modelCount} models.`;
    } catch (err) {
      $('testStatus').className = 'status-text err';
      $('testStatus').textContent = `❌ ${err.message}`;
    }
  });

  $('btnTestModel').addEventListener('click', async () => {
    $('testStatus').className = 'status-text';
    $('testStatus').textContent = '⏳ Đang test model...';
    $('btnTestModel').disabled = true;
    try {
      const res = await fetch('/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(getApiPayloadAuth()),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      $('testStatus').className = 'status-text ok';
      $('testStatus').textContent = `✓ OK (${(data.latencyMs / 1000).toFixed(2)}s): "${data.content.slice(0, 65)}"`;
    } catch (err) {
      $('testStatus').className = 'status-text err';
      $('testStatus').textContent = `❌ ${err.message}`;
    } finally {
      $('btnTestModel').disabled = false;
    }
  });

  document.querySelectorAll('#modeSegmented .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      localStorage.setItem('ielts_mode', state.mode);
      document.querySelectorAll('#modeSegmented .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      applyModeLayout();
    });
  });

  $('targetBandSelect').value = state.targetBand;
  $('targetBandSelect').addEventListener('change', (e) => {
    state.targetBand = e.target.value;
    localStorage.setItem('ielts_band', state.targetBand);
  });

  $('autoSpeakToggle').checked = state.autoSpeak;
  $('autoSpeakToggle').addEventListener('change', (e) => {
    state.autoSpeak = e.target.checked;
    localStorage.setItem('ielts_autospeak', String(state.autoSpeak));
  });

  $('voiceSelect').addEventListener('change', (e) => localStorage.setItem('ielts_voice', e.target.value));

  $('speechRate').value = String(state.speechRate);
  $('speechRateVal').textContent = `${state.speechRate.toFixed(2)}x`;
  $('speechRate').addEventListener('input', (e) => {
    state.speechRate = Number(e.target.value);
    $('speechRateVal').textContent = `${state.speechRate.toFixed(2)}x`;
    localStorage.setItem('ielts_rate', String(state.speechRate));
  });

  $('micLangSelect').value = state.micLang;
  $('micLangSelect').addEventListener('change', (e) => {
    state.micLang = e.target.value;
    localStorage.setItem('ielts_miclang', state.micLang);
  });

  document.querySelectorAll('.chip[data-sample]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip[data-sample]').forEach((c) => c.classList.toggle('active', c === chip));
      $('rawTopicInput').value = SAMPLES[chip.dataset.sample] || '';
      parseTopic(false);
    });
  });

  $('btnClearTopic')?.addEventListener('click', () => {
    $('rawTopicInput').value = '';
    $('parseStatus').textContent = '';
    $('parsedPreviewCard').classList.add('hidden');
    document.querySelectorAll('.chip[data-sample]').forEach((c) => c.classList.remove('active'));
    $('rawTopicInput').focus();
  });

  $('btnParseAI').addEventListener('click', () => parseTopic(true));
  $('btnParseLocal').addEventListener('click', () => parseTopic(false));
  $('btnAddQuestion').addEventListener('click', () => {
    if (!state.topic) return;
    state.topic.questions.push('');
    renderParsedPreview();
  });
  $('btnStartSession').addEventListener('click', startSession);

  $('btnNewTopic').addEventListener('click', () => {
    stopSpeaking();
    if (state.isRecording) stopRecording({ autoSendAfter: false });
    $('speakingView').classList.add('hidden');
    $('progressPanel').classList.add('hidden');
    $('setupView').classList.remove('hidden');
  });

  $('btnMic').addEventListener('click', toggleMic);
  $('btnIdeaHint').addEventListener('click', requestIdeaHint);
  $('btnSendAnswer').addEventListener('click', sendAnswer);
  $('answerInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendAnswer();
    }
  });

  $('btnRetryQuestion').addEventListener('click', () => {
    if (state.lastAnsweredIdx === null || !state.topic) return;
    state.isRetryMode = true;
    const q = state.topic.questions[state.lastAnsweredIdx];
    $('answerInput').value = '';
    $('answerInput').focus();
    appendChatMessage('system-note', `🔄 Chế độ Nói lại (Retry) cho câu: "${q}" — Hãy thử áp dụng các cụm từ Band cao vừa gợi ý!`);
    if (state.handsFree) startRecording();
  });

  $('btnSkipQuestion').addEventListener('click', () => {
    if (!state.topic) return;
    if (state.currentIdx < state.topic.questions.length - 1) {
      state.currentIdx += 1;
      state.isRetryMode = false;
      $('ideaHintBox').classList.add('hidden');
      renderProgressList();
      const q = state.topic.questions[state.currentIdx];
      appendChatMessage('examiner', `Alright, let's move on to the next question: ${q}`);
      if (state.autoSpeak) speakText(q, { triggerHandsFree: true });
    }
  });

  $('btnStopAudio').addEventListener('click', stopSpeaking);
  $('btnPrepTimer').addEventListener('click', () => startCountdown(60));
  $('btnSpeakTimer').addEventListener('click', () => startCountdown(120));
  $('btnEvaluateNow').addEventListener('click', generateFinalReport);
  $('btnCopyReport').addEventListener('click', copyReportMarkdown);
}

(async function init() {
  bindEvents();
  setupSpeechRecognition();
  loadVoices();
  if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = loadVoices;
  await Promise.all([loadProviders(), loadVocab(), loadHistory()]);
})();
