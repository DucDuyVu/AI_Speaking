const http = require('http');
const fs = require('fs');
const path = require('path');

// Load .env if present (zero dependencies)
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}
loadEnv();

const PORT = Number(process.env.PORT || 3456);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_PATH = path.join(DATA_DIR, 'free-models.json');
const VOCAB_PATH = path.join(DATA_DIR, 'vocab.json');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const ENV_KEY_MAP = {
  'groq': 'GROQ_API_KEY',
  'google-gemini': 'GEMINI_API_KEY',
  'openrouter': 'OPENROUTER_API_KEY',
  'runcrate': 'RUNCRATE_API_KEY',
  'nvidia-nim': 'NVIDIA_API_KEY',
  'cohere': 'COHERE_API_KEY',
  'z-ai-zhipu-ai': 'ZAI_API_KEY',
};

const NO_KEY_PROVIDERS = new Set(['OVHcloud AI Endpoints', 'Kilo Code', 'LLM7.io']);
const RECOMMENDED_PROVIDERS = new Set(['Groq', 'Google Gemini', 'OpenRouter', 'Kilo Code', 'OVHcloud AI Endpoints', 'Runcrate', 'NVIDIA NIM']);

const NO_KEY_FALLBACKS = [
  { providerId: 'ovhcloud-ai-endpoints', modelId: 'Meta-Llama-3_3-70B-Instruct' },
  { providerId: 'ovhcloud-ai-endpoints', modelId: 'Mistral-Small-3.2-24B-Instruct-2506' },
  { providerId: 'ovhcloud-ai-endpoints', modelId: 'Qwen3.5-397B-A17B' },
  { providerId: 'kilo-code', modelId: 'nvidia/nemotron-3.5-lightning:free' },
  { providerId: 'llm7-io', modelId: 'gpt-oss:20b' },
];

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function loadCatalog() {
  return JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
}

function getProvider(providerId) {
  const catalog = loadCatalog();
  return catalog.providers.find((p) => p.id === providerId);
}

function resolveApiKey(providerId, clientKey) {
  if (clientKey && clientKey.trim()) return clientKey.trim();
  const envName = ENV_KEY_MAP[providerId];
  if (envName && process.env[envName]) return process.env[envName].trim();
  return '';
}

function stripThinking(text) {
  if (!text) return '';
  return String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function extractJSON(rawText) {
  const cleaned = stripThinking(rawText);
  try {
    return JSON.parse(cleaned);
  } catch {}
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {}
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {}
  }
  return null;
}

async function callSingleLLM({ providerId, modelId, apiKey, messages, temperature = 0.6, maxTokens = 1600, timeoutMs = 45000 }) {
  const provider = getProvider(providerId);
  if (!provider) throw new Error(`Provider "${providerId}" not found.`);

  const key = resolveApiKey(providerId, apiKey);
  if (provider.requiresKey && !key) {
    throw new Error(`Provider "${provider.name}" cần API key miễn phí. Hãy mở ⚙️ Cài đặt để nhập key hoặc chọn provider No-Key (OVHcloud / Kilo Code).`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    let url = provider.chatEndpoint;
    let headers = { 'Content-Type': 'application/json' };
    let body;

    if (provider.apiStyle === 'cohere') {
      headers['Authorization'] = `Bearer ${key}`;
      body = { model: modelId, messages, temperature, max_tokens: maxTokens };
    } else if (provider.apiStyle === 'cloudflare') {
      throw new Error('Cloudflare Workers AI cần Account ID riêng. Hãy dùng OVHcloud, Groq, Gemini, OpenRouter hoặc Kilo Code.');
    } else {
      if (key) headers['Authorization'] = `Bearer ${key}`;
      if (provider.id === 'openrouter') {
        headers['HTTP-Referer'] = 'http://localhost:' + PORT;
        headers['X-Title'] = 'IELTS Speaking AI Coach';
      }
      body = { model: modelId, messages, temperature, max_tokens: maxTokens };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const rawBody = await res.text();
    if (!res.ok) {
      let detail = rawBody.slice(0, 300);
      try {
        const parsed = JSON.parse(rawBody);
        detail = parsed?.error?.message || parsed?.message || detail;
      } catch {}
      const err = new Error(`[${provider.name} ${res.status}] ${detail}`);
      err.status = res.status;
      throw err;
    }

    const data = JSON.parse(rawBody);
    let content = '';
    if (provider.apiStyle === 'cohere') {
      content = data?.message?.content?.[0]?.text || '';
    } else {
      content = data?.choices?.[0]?.message?.content || '';
    }

    const cleanedContent = stripThinking(content);
    if (!cleanedContent) {
      const err = new Error(`[${provider.name}] Model trả về nội dung rỗng (có thể hết token suy luận).`);
      err.status = 502;
      throw err;
    }

    return {
      content: cleanedContent,
      latencyMs: Date.now() - startedAt,
      usedProvider: provider.name,
      usedProviderId: provider.id,
      usedModel: modelId,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callLLMWithFallback(opts) {
  const tryCall = async (callOpts) => {
    const res = await callSingleLLM(callOpts);
    if (opts.expectJSON) {
      const parsed = extractJSON(res.content);
      if (!parsed) {
        const err = new Error(`[${res.usedProvider}] Model không trả về JSON hợp lệ.`);
        err.status = 502;
        throw err;
      }
      res.parsed = parsed;
    }
    return res;
  };

  try {
    return await tryCall(opts);
  } catch (err) {
    const provider = getProvider(opts.providerId);
    if (!opts.autoFallback || (provider && provider.requiresKey && err.status !== 429 && err.status !== 502)) {
      throw err;
    }
    const errors = [err.message];
    for (const fb of NO_KEY_FALLBACKS) {
      if (fb.providerId === opts.providerId && fb.modelId === opts.modelId) continue;
      try {
        const res = await tryCall({
          ...opts,
          providerId: fb.providerId,
          modelId: fb.modelId,
          apiKey: '',
          timeoutMs: 30000,
        });
        res.fallbackFrom = `${opts.providerId}/${opts.modelId}`;
        return res;
      } catch (fbErr) {
        errors.push(fbErr.message);
      }
    }
    throw new Error(`Không thể gọi AI (đã thử fallback). Chi tiết: ${errors.join(' | ')}`);
  }
}

// Groq Whisper Free STT (whisper-large-v3-turbo)
async function transcribeWithGroq({ audioBase64, mimeType = 'audio/webm', groqApiKey }) {
  const key = resolveApiKey('groq', groqApiKey);
  if (!key) throw new Error('Cần Groq API Key miễn phí để dùng Whisper STT.');

  const buffer = Buffer.from(audioBase64, 'base64');
  const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType }), `speech.${ext}`);
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');
  form.append('response_format', 'json');

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });

  const raw = await res.text();
  if (!res.ok) throw new Error(`[Groq Whisper ${res.status}] ${raw.slice(0, 250)}`);
  const data = JSON.parse(raw);
  return (data.text || '').trim();
}

// Google Gemini Native Audio Pronunciation Analysis
async function analyzePronunciationWithGemini({ audioBase64, mimeType = 'audio/webm', geminiApiKey, modelId = 'gemini-2.5-flash-lite', question, transcript }) {
  const key = resolveApiKey('google-gemini', geminiApiKey);
  if (!key) throw new Error('Cần Google Gemini API Key miễn phí để AI nghe trực tiếp file ghi âm và chấm phát âm.');

  const safeModel = /^gemini-/i.test(modelId) ? modelId : 'gemini-2.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(safeModel)}:generateContent?key=${encodeURIComponent(key)}`;

  const prompt = `You are a certified IELTS Speaking Examiner specializing in Pronunciation and Fluency for Vietnamese learners.
Listen carefully to the candidate's audio recording answering the question: "${question || 'IELTS Speaking question'}".
${transcript ? `Reference transcript: "${transcript}"` : ''}

Return ONLY valid JSON:
{
  "pronunciationBand": 6.5,
  "heardTranscript": "Accurate transcript of what the candidate actually said",
  "endingSoundsVi": "Nhận xét cụ thể về âm cuối (-s, -es, -ed, /t/, /d/, /k/) và các từ bị nuốt âm",
  "wordStressIntonationVi": "Nhận xét về trọng âm từ, ngữ điệu lên xuống và nhịp nói",
  "fluencyPausesVi": "Nhận xét về tốc độ nói, từ đệm (uh/um), độ ngập ngừng",
  "wordsToPractice": [
    { "word": "example", "ipa": "/ɪɡˈzɑːmpəl/", "tipVi": "Mẹo sửa phát âm ngắn gọn bằng tiếng Việt" }
  ]
}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType.split(';')[0] || 'audio/webm', data: audioBase64 } },
          ],
        },
      ],
      generationConfig: { temperature: 0.3, maxOutputTokens: 1200 },
    }),
  });

  const raw = await res.text();
  if (!res.ok) throw new Error(`[Gemini Audio ${res.status}] ${raw.slice(0, 250)}`);
  const data = JSON.parse(raw);
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  const parsed = extractJSON(text);
  if (!parsed) throw new Error('Gemini Audio không trả về JSON hợp lệ.');
  return parsed;
}

function localParseTopic(rawText) {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const lower = rawText.toLowerCase();
  let part = 'Part 1';
  if (lower.includes('part 2') || lower.includes('describe a ') || lower.includes('you should say')) {
    part = 'Part 2';
  } else if (lower.includes('part 3')) {
    part = 'Part 3';
  }

  let topicTitle = lines[0]?.replace(/^(part\s*[123][:.\-\s]*|topic[:.\-\s]*)/i, '').trim() || 'IELTS Speaking Practice';
  if (topicTitle.length > 80) topicTitle = topicTitle.slice(0, 77) + '...';

  if (part === 'Part 2') {
    const cueCardPoints = lines
      .filter((l) => /^[-•*]\s*/.test(l) || /^(what|who|when|where|why|how|and explain)/i.test(l))
      .map((l) => l.replace(/^[-•*]\s*/, '').trim());
    const mainPrompt = lines.find((l) => /describe/i.test(l)) || lines[0];
    return {
      part: 'Part 2',
      topicTitle,
      cueCardPoints,
      questions: [
        mainPrompt + (cueCardPoints.length ? ' — ' + cueCardPoints.join('; ') : ''),
        'Thank you. Could you tell me one more detail about how you felt about this experience?',
      ],
    };
  }

  const questions = lines
    .map((l) => l.replace(/^\d+[.)]\s*|^[-•*]\s*|^Q\d*[:.\s]*/i, '').trim())
    .filter((l) => l.length > 6 && !/^part\s*[123](\b|:)/i.test(l) && !/^topic\s*:/i.test(l));

  return {
    part,
    topicTitle,
    cueCardPoints: [],
    questions: questions.length ? questions : [rawText.trim()],
  };
}

async function syncFromGitHub() {
  const res = await fetch('https://raw.githubusercontent.com/mnfst/awesome-free-llm-apis/main/data.json');
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  const raw = await res.json();

  const providers = raw.providers.map((p) => {
    const id = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const requiresKey = !NO_KEY_PROVIDERS.has(p.name);
    let apiStyle = 'openai';
    let chatEndpoint = p.baseUrl ? `${p.baseUrl.replace(/\/$/, '')}/chat/completions` : '';
    if (p.name === 'Google Gemini') {
      apiStyle = 'gemini-openai';
      chatEndpoint = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
    } else if (p.name === 'Cohere') {
      apiStyle = 'cohere';
      chatEndpoint = 'https://api.cohere.com/v2/chat';
    } else if (p.name === 'Cloudflare Workers AI') {
      apiStyle = 'cloudflare';
    }
    const validModels = (p.models || [])
      .filter((m) => m.id && !String(m.modality || '').toLowerCase().includes('embeddings'))
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        context: m.context || '—',
        maxOutput: m.maxOutput || '—',
        modality: m.modality || 'Text',
        rateLimit: m.rateLimit || '—',
      }));
    return {
      id,
      name: p.name,
      category: p.category,
      flag: p.flag || '',
      url: p.url,
      baseUrl: p.baseUrl,
      chatEndpoint,
      apiStyle,
      requiresKey,
      recommended: RECOMMENDED_PROVIDERS.has(p.name),
      description: p.description,
      models: validModels,
    };
  }).filter((p) => p.models.length > 0);

  providers.sort((a, b) => {
    const score = (p) => (p.recommended ? 2 : 0) + (!p.requiresKey ? 3 : 0);
    return score(b) - score(a);
  });

  const payload = {
    source: 'https://github.com/mnfst/awesome-free-llm-apis',
    lastUpdated: raw.lastUpdated,
    providerCount: providers.length,
    modelCount: providers.reduce((s, p) => s + p.models.length, 0),
    providers,
  };
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function readJsonBody(req, maxBytes = 12_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  let reqPath = (req.url || '/').split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  const urlPath = (req.url || '/').split('?')[0];

  try {
    // 1. GET /api/providers
    if (req.method === 'GET' && urlPath === '/api/providers') {
      const catalog = loadCatalog();
      const envConfigured = {};
      for (const [pid, envVar] of Object.entries(ENV_KEY_MAP)) {
        envConfigured[pid] = Boolean(process.env[envVar] && process.env[envVar].trim());
      }
      return sendJson(res, 200, { ...catalog, envConfigured });
    }

    // 2. POST /api/providers/sync
    if (req.method === 'POST' && urlPath === '/api/providers/sync') {
      const updated = await syncFromGitHub();
      return sendJson(res, 200, { ok: true, ...updated });
    }

    // 3. POST /api/test
    if (req.method === 'POST' && urlPath === '/api/test') {
      const { providerId, modelId, apiKey } = await readJsonBody(req);
      const result = await callSingleLLM({
        providerId,
        modelId,
        apiKey,
        messages: [
          { role: 'system', content: 'You are an IELTS Speaking examiner. Reply in 1 short sentence.' },
          { role: 'user', content: 'Say hello and confirm you are ready for IELTS Speaking practice.' },
        ],
        maxTokens: 256,
        timeoutMs: 25000,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // 4. VOCAB BANK (/api/vocab)
    if (req.method === 'GET' && urlPath === '/api/vocab') {
      return sendJson(res, 200, { items: readJsonFile(VOCAB_PATH, []) });
    }
    if (req.method === 'POST' && urlPath === '/api/vocab') {
      const item = await readJsonBody(req);
      if (!item.phrase) return sendJson(res, 400, { error: 'Missing phrase' });
      const list = readJsonFile(VOCAB_PATH, []);
      const exists = list.some((x) => x.phrase.toLowerCase() === item.phrase.toLowerCase());
      if (!exists) {
        list.unshift({
          id: Date.now().toString(36),
          phrase: item.phrase.trim(),
          meaningVi: item.meaningVi || '',
          bandLevel: item.bandLevel || 'Band 7.5+',
          topic: item.topic || '',
          savedAt: new Date().toISOString(),
        });
        writeJsonFile(VOCAB_PATH, list.slice(0, 300));
      }
      return sendJson(res, 200, { ok: true, items: list });
    }
    if (req.method === 'DELETE' && urlPath.startsWith('/api/vocab/')) {
      const id = decodeURIComponent(urlPath.slice('/api/vocab/'.length));
      const list = readJsonFile(VOCAB_PATH, []).filter((x) => x.id !== id);
      writeJsonFile(VOCAB_PATH, list);
      return sendJson(res, 200, { ok: true, items: list });
    }

    // 5. SESSION HISTORY (/api/history)
    if (req.method === 'GET' && urlPath === '/api/history') {
      return sendJson(res, 200, { sessions: readJsonFile(HISTORY_PATH, []) });
    }
    if (req.method === 'POST' && urlPath === '/api/history') {
      const entry = await readJsonBody(req);
      const sessions = readJsonFile(HISTORY_PATH, []);
      const record = {
        id: Date.now().toString(36),
        createdAt: new Date().toISOString(),
        part: entry.part || 'Part 1',
        topicTitle: entry.topicTitle || 'IELTS Speaking',
        overallBand: entry.overallBand ?? null,
        criteria: entry.criteria || null,
        questionCount: entry.questionCount || 0,
        report: entry.report || null,
      };
      sessions.unshift(record);
      writeJsonFile(HISTORY_PATH, sessions.slice(0, 50));
      return sendJson(res, 200, { ok: true, sessions });
    }
    if (req.method === 'DELETE' && urlPath.startsWith('/api/history/')) {
      const id = decodeURIComponent(urlPath.slice('/api/history/'.length));
      const sessions = readJsonFile(HISTORY_PATH, []).filter((x) => x.id !== id);
      writeJsonFile(HISTORY_PATH, sessions);
      return sendJson(res, 200, { ok: true, sessions });
    }

    // 6. POST /api/transcribe-audio (Groq Whisper Free)
    if (req.method === 'POST' && urlPath === '/api/transcribe-audio') {
      const { audioBase64, mimeType, groqApiKey } = await readJsonBody(req, 12_000_000);
      if (!audioBase64) return sendJson(res, 400, { error: 'Thiếu dữ liệu audio.' });
      const text = await transcribeWithGroq({ audioBase64, mimeType, groqApiKey });
      return sendJson(res, 200, { ok: true, text });
    }

    // 7. POST /api/pronunciation-audio (Gemini Native Audio)
    if (req.method === 'POST' && urlPath === '/api/pronunciation-audio') {
      const { audioBase64, mimeType, geminiApiKey, modelId, question, transcript } = await readJsonBody(req, 12_000_000);
      if (!audioBase64) return sendJson(res, 400, { error: 'Thiếu dữ liệu audio.' });
      const result = await analyzePronunciationWithGemini({ audioBase64, mimeType, geminiApiKey, modelId, question, transcript });
      return sendJson(res, 200, { ok: true, pronunciation: result });
    }

    // 8. POST /api/hint (Quick Idea & Vocab Cue when stuck)
    if (req.method === 'POST' && urlPath === '/api/hint') {
      const { providerId, modelId, apiKey, autoFallback = true, question, part = 'Part 1', targetBand = '7.5' } = await readJsonBody(req);
      if (!question) return sendJson(res, 400, { error: 'Thiếu câu hỏi.' });

      const aiRes = await callLLMWithFallback({
        providerId,
        modelId,
        apiKey,
        autoFallback,
        expectJSON: true,
        messages: [
          {
            role: 'system',
            content: `You are an IELTS Speaking Coach. Give a quick brainstorming hint for a Vietnamese learner (do NOT write a full paragraph answer).
Return ONLY valid JSON:
{
  "ideasVi": ["Ý tưởng ngắn 1 (kèm từ khóa tiếng Anh)", "Ý tưởng ngắn 2", "Ý tưởng ngắn 3"],
  "usefulPhrases": [
    { "phrase": "Band ${targetBand}+ phrase", "meaningVi": "nghĩa ngắn" }
  ],
  "starter": "A natural 4-6 word opening phrase in English to kick off the answer"
}`,
          },
          { role: 'user', content: `Part: ${part}\nQuestion: ${question}` },
        ],
        temperature: 0.6,
        maxTokens: 1200,
      });

      return sendJson(res, 200, { ok: true, hint: aiRes.parsed });
    }

    // 9. POST /api/parse-topic
    if (req.method === 'POST' && urlPath === '/api/parse-topic') {
      const { rawText, providerId, modelId, apiKey, useAI = true, autoFallback = true } = await readJsonBody(req);
      if (!rawText || !rawText.trim()) return sendJson(res, 400, { error: 'Vui lòng nhập đề IELTS Speaking.' });

      if (!useAI) {
        return sendJson(res, 200, { ok: true, parsed: localParseTopic(rawText), method: 'local' });
      }

      const systemPrompt = `You are an IELTS Speaking test designer. Extract the user's pasted IELTS Speaking prompt into clean JSON.
Return ONLY valid JSON:
{
  "part": "Part 1" | "Part 2" | "Part 3" | "Full Test",
  "topicTitle": "Short clear topic title in English",
  "cueCardPoints": ["bullet 1", "bullet 2"],
  "questions": ["Question 1?", "Question 2?", "..."]
}
Rules:
- If Part 2 Cue Card, put bullets in "cueCardPoints", questions[0] is the full Cue Card prompt, plus 1-2 short rounding-off questions.
- If only a short topic name (e.g. "Technology"), generate 5 realistic IELTS Speaking questions.
- Output ONLY valid JSON.`;

      try {
        const aiRes = await callLLMWithFallback({
          providerId,
          modelId,
          apiKey,
          autoFallback,
          expectJSON: true,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: rawText },
          ],
          temperature: 0.3,
          maxTokens: 1500,
        });
        if (aiRes.parsed && Array.isArray(aiRes.parsed.questions) && aiRes.parsed.questions.length > 0) {
          return sendJson(res, 200, {
            ok: true,
            parsed: aiRes.parsed,
            method: 'ai',
            meta: { provider: aiRes.usedProvider, model: aiRes.usedModel, latencyMs: aiRes.latencyMs },
          });
        }
      } catch (e) {
        return sendJson(res, 200, {
          ok: true,
          parsed: localParseTopic(rawText),
          method: 'local-fallback',
          warning: e.message,
        });
      }

      return sendJson(res, 200, { ok: true, parsed: localParseTopic(rawText), method: 'local-fallback' });
    }

    // 10. POST /api/turn
    if (req.method === 'POST' && urlPath === '/api/turn') {
      const {
        providerId,
        modelId,
        apiKey,
        autoFallback = true,
        mode = 'practice',
        targetBand = '7.5',
        part = 'Part 1',
        topicTitle = 'General',
        currentQuestion,
        nextQuestion,
        userAnswer,
        isRetry = false,
        allowFollowUp = true,
        alreadyFollowedUp = false,
        targetVocab = [],
        history = [],
      } = await readJsonBody(req);

      if (!userAnswer || !userAnswer.trim()) {
        return sendJson(res, 400, { error: 'Câu trả lời đang trống.' });
      }

      const wordCount = userAnswer.trim().split(/\s+/).length;
      const shouldAskFollowUp =
        allowFollowUp &&
        !isRetry &&
        !alreadyFollowedUp &&
        !/part\s*2/i.test(part) &&
        wordCount < 12;

      const historySnippet = history.slice(-6).map((h) => `Q: ${h.question}\nA: ${h.answer}`).join('\n\n');
      const vocabNote = targetVocab.length
        ? `The learner is trying to actively practice these saved phrases if natural: ${targetVocab.join(', ')}. Mention briefly if they used any!`
        : '';

      if (mode === 'exam') {
        const examSystem = `You are a real, warm, professional British IELTS Speaking Examiner conducting a realistic ${part} test on "${topicTitle}".
Do NOT give corrections or scores during the exam.
${
  shouldAskFollowUp
    ? `The candidate's answer was very brief (${wordCount} words). Ask 1 natural, short follow-up question (like "Why do you feel that way?" or "Could you expand on that a little?") and set "advanceQuestion": false.`
    : nextQuestion
    ? `Respond naturally in 1 brief sentence, then smoothly ask the next question: "${nextQuestion}" and set "advanceQuestion": true.`
    : 'This was the final question. Politely thank the candidate and conclude the test. Set "advanceQuestion": true.'
}
Return ONLY valid JSON:
{
  "examinerReply": "Your natural spoken response",
  "isFollowUp": ${shouldAskFollowUp},
  "advanceQuestion": ${!shouldAskFollowUp}
}`;

        const aiRes = await callLLMWithFallback({
          providerId,
          modelId,
          apiKey,
          autoFallback,
          expectJSON: true,
          messages: [
            { role: 'system', content: examSystem },
            {
              role: 'user',
              content: `${historySnippet ? `Previous turns:\n${historySnippet}\n\n` : ''}Current Question: ${currentQuestion}\nCandidate Answer: ${userAnswer}`,
            },
          ],
          temperature: 0.65,
          maxTokens: 1200,
        });

        return sendJson(res, 200, {
          ok: true,
          mode: 'exam',
          ...aiRes.parsed,
          meta: {
            provider: aiRes.usedProvider,
            model: aiRes.usedModel,
            latencyMs: aiRes.latencyMs,
            fallbackFrom: aiRes.fallbackFrom || null,
          },
        });
      }

      // PRACTICE MODE
      const practiceSystem = `You are an expert IELTS Speaking Examiner and Band 9.0 Coach helping a Vietnamese learner reach Band ${targetBand}+.
Topic: "${topicTitle}" (${part}).
Current Question: "${currentQuestion}"
${isRetry ? 'NOTE: This is a RETRY attempt by the learner trying to improve their previous answer! Acknowledge their improvement.' : ''}
${vocabNote}
${
  shouldAskFollowUp
    ? `The candidate's answer was quite short (${wordCount} words). In "examinerReply", react warmly and ask 1 brief follow-up question to encourage them to extend their answer, and set "advanceQuestion": false, "isFollowUp": true.`
    : nextQuestion
    ? `Next Question: "${nextQuestion}". In "examinerReply", react warmly in 1 sentence then smoothly ask the next question, and set "advanceQuestion": true, "isFollowUp": false.`
    : 'This is the LAST question. In "examinerReply", congratulate them warmly on completing the set! Set "advanceQuestion": true, "isFollowUp": false.'
}

Return ONLY valid JSON with this exact schema:
{
  "examinerReply": "Spoken-friendly reaction + next question or follow-up (NO markdown, NO asterisks)",
  "isFollowUp": ${shouldAskFollowUp},
  "advanceQuestion": ${!shouldAskFollowUp},
  "estimatedBand": 6.5,
  "strengthsVi": "1-2 câu khen ngắn gọn bằng tiếng Việt về điểm tốt (và nhận xét cải thiện nếu là lần nói lại).",
  "corrections": [
    {
      "original": "exact wrong or unnatural phrase from candidate's answer",
      "corrected": "natural grammatically correct version",
      "explanationVi": "Giải thích ngắn gọn dễ hiểu bằng tiếng Việt"
    }
  ],
  "betterPhrases": [
    {
      "basic": "simple word/phrase used or implied",
      "upgraded": "high-band collocation, idiom, or C1/C2 phrase",
      "bandLevel": "Band 7.5+",
      "meaningVi": "Nghĩa tiếng Việt & cách dùng ngắn gọn"
    }
  ],
  "upgradedAnswer": "A natural, spoken Band ${targetBand}+ rewrite of the candidate's OWN ideas (3-5 sentences for Part 1/3, or a cohesive paragraph for Part 2)."
}
Output ONLY valid JSON.`;

      const aiRes = await callLLMWithFallback({
        providerId,
        modelId,
        apiKey,
        autoFallback,
        expectJSON: true,
        messages: [
          { role: 'system', content: practiceSystem },
          {
            role: 'user',
            content: `${historySnippet ? `Earlier in this session:\n${historySnippet}\n\n` : ''}Current Question: ${currentQuestion}\nCandidate Answer: ${userAnswer}`,
          },
        ],
        temperature: 0.5,
        maxTokens: 4096,
      });

      return sendJson(res, 200, {
        ok: true,
        mode: 'practice',
        ...aiRes.parsed,
        meta: {
          provider: aiRes.usedProvider,
          model: aiRes.usedModel,
          latencyMs: aiRes.latencyMs,
          fallbackFrom: aiRes.fallbackFrom || null,
        },
      });
    }

    // 11. POST /api/evaluate
    if (req.method === 'POST' && urlPath === '/api/evaluate') {
      const {
        providerId,
        modelId,
        apiKey,
        autoFallback = true,
        targetBand = '7.5',
        part = 'Part 1',
        topicTitle = 'IELTS Speaking',
        transcript = [],
      } = await readJsonBody(req);

      if (!transcript.length) return sendJson(res, 400, { error: 'Chưa có câu trả lời nào để chấm điểm.' });

      const formattedTranscript = transcript
        .map((t, i) => `Q${i + 1}: ${t.question}\nCandidate: ${t.answer}`)
        .join('\n\n');

      const evalSystem = `You are a certified senior IELTS Speaking Examiner evaluating a full speaking session for a Vietnamese candidate aiming for Band ${targetBand}.
Topic: "${topicTitle}" (${part}).

Return ONLY valid JSON:
{
  "overallBand": 6.5,
  "criteria": {
    "fluencyCoherence": { "score": 6.5, "commentVi": "Nhận xét chi tiết bằng tiếng Việt..." },
    "lexicalResource": { "score": 6.5, "commentVi": "Nhận xét về vốn từ, collocations..." },
    "grammaticalRange": { "score": 6.0, "commentVi": "Nhận xét về độ đa dạng cấu trúc câu và lỗi ngữ pháp..." },
    "deliveryNotes": { "score": 6.5, "commentVi": "Nhận xét về độ tự nhiên, ngắt quãng và lưu ý phát âm..." }
  },
  "summaryVi": "Tổng kết 2-3 câu bằng tiếng Việt về điểm mạnh và điểm cần ưu tiên sửa.",
  "questionReviews": [
    {
      "question": "Question text",
      "userAnswer": "Candidate answer",
      "keyCorrectionsVi": ["Lỗi sai -> Sửa đúng (giải thích ngắn)"],
      "upgradedPhrases": ["phrase 1 (nghĩa)"],
      "modelAnswer": "Natural Band ${targetBand}+ model answer based on candidate's ideas"
    }
  ],
  "vocabBank": [
    { "phrase": "high-band expression", "band": "Band 8.0", "meaningVi": "nghĩa tiếng Việt", "example": "Short example sentence" }
  ],
  "actionPlanVi": ["Bước 1", "Bước 2", "Bước 3"]
}
Output ONLY valid JSON.`;

      const aiRes = await callLLMWithFallback({
        providerId,
        modelId,
        apiKey,
        autoFallback,
        expectJSON: true,
        messages: [
          { role: 'system', content: evalSystem },
          { role: 'user', content: formattedTranscript },
        ],
        temperature: 0.4,
        maxTokens: 6000,
        timeoutMs: 60000,
      });

      return sendJson(res, 200, {
        ok: true,
        report: aiRes.parsed,
        meta: {
          provider: aiRes.usedProvider,
          model: aiRes.usedModel,
          latencyMs: aiRes.latencyMs,
          fallbackFrom: aiRes.fallbackFrom || null,
        },
      });
    }

    if (req.method === 'GET') {
      return serveStatic(req, res);
    }

    sendJson(res, 404, { error: 'Endpoint not found' });
  } catch (err) {
    console.error('[API Error]', err.message);
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, () => {
  console.log(`\n🎙️  IELTS Speaking AI Coach đang chạy tại: http://localhost:${PORT}`);
  console.log(`📚  Catalog: ${DATA_PATH}\n`);
});
