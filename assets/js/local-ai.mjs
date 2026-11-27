// Máy AI trung gian (cầu nối Antigravity) gọi trực tiếp từ trình duyệt qua Tailscale. Địa chỉ chỉ lưu trên thiết bị này.
// Thiết bị phải bật Tailscale; không được thì tự chuyển sang Gemini/Groq. Token đăng nhập Supabase dùng làm Bearer, máy tự xác minh.
export const LOCAL_AI_STORAGE_KEY = 'kgpt.localAi.v1';
export const LOCAL_AI_TIMEOUT_MS = 60000;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.ts\.net$/i;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@+\-]{0,99}$/;

// Chỉ nhận HTTPS tới tên miền *.ts.net; trả về dạng https://host[:port]/v1 hoặc '' nếu không hợp lệ.
export function normalizeLocalBase(input) {
    const raw = String(input || '').trim();
    if (!raw || raw.length > 300 || /[\s?#\\@]/.test(raw)) return '';
    let url;
    try { url = new URL(raw); } catch (_) { return ''; }
    if (url.protocol !== 'https:' || !HOST_RE.test(url.hostname) || url.username || url.password) return '';
    const path = url.pathname.replace(/\/+$/, '');
    if (path && !/^\/v1(\/chat\/completions)?$/i.test(path)) return '';
    return 'https://' + url.host + '/v1';
}

export function readLocalConfig(storage) {
    try {
        const value = JSON.parse(storage.getItem(LOCAL_AI_STORAGE_KEY) || 'null');
        const base = normalizeLocalBase(value?.base);
        if (!base) return null;
        return { base, model: MODEL_RE.test(value.model || '') ? value.model : '', mode: value.mode === 'fallback' ? 'fallback' : 'priority' };
    } catch (_) { return null; }
}
export function saveLocalConfig(storage, config) {
    const base = normalizeLocalBase(config?.base);
    if (!base) throw new Error('Địa chỉ phải là HTTPS của máy Tailscale, ví dụ https://ten-may.ten-mang.ts.net');
    const model = String(config?.model || '').trim();
    if (model && !MODEL_RE.test(model)) throw new Error('Tên mô hình không hợp lệ.');
    storage.setItem(LOCAL_AI_STORAGE_KEY, JSON.stringify({ base, model, mode: config?.mode === 'fallback' ? 'fallback' : 'priority' }));
    return readLocalConfig(storage);
}
export const clearLocalConfig = storage => storage.removeItem(LOCAL_AI_STORAGE_KEY);

// Chuyển các phần kiểu Gemini sang tin nhắn OpenAI. Trả null nếu có phần máy không đọc được (PDF, HEIC...).
export function partsToMessages(parts, json) {
    const content = [];
    for (const part of parts) {
        if (typeof part?.text === 'string') { content.push({ type: 'text', text: part.text }); continue; }
        const data = part?.inline_data || part?.inlineData, mime = data?.mime_type || data?.mimeType;
        if (!data || !/^image\/(jpeg|png|webp)$/.test(mime || '') || typeof data.data !== 'string') return null;
        content.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${data.data}` } });
    }
    return [
        { role: 'system', content: 'Trả lời bằng tiếng Việt. Chỉ dùng dữ liệu được cung cấp; không bịa mã phụ tùng, giá hoặc độ tương thích.' + (json ? ' Chỉ trả về một JSON hợp lệ, không kèm giải thích hay markdown.' : '') },
        { role: 'user', content },
    ];
}

const authHeaders = token => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + token });

// Trả về {output, model, provider:'local', slot:'local', attempts:[]} hoặc null nếu máy không dùng được.
export async function generateViaLocal({ config, parts, genConfig = {}, token, signal, fetchImpl = fetch }) {
    if (!config?.base || !config.model || !token) return null;
    const json = genConfig.responseMimeType === 'application/json';
    const messages = partsToMessages(parts, json);
    if (!messages) return null;
    const signals = [AbortSignal.timeout(LOCAL_AI_TIMEOUT_MS)];
    if (signal) signals.push(signal);
    try {
        const response = await fetchImpl(config.base + '/chat/completions', {
            method: 'POST', headers: authHeaders(token), signal: AbortSignal.any(signals),
            body: JSON.stringify({ model: config.model, stream: false, temperature: genConfig.temperature ?? 0.1, max_tokens: genConfig.maxOutputTokens ?? 4096, messages }),
        });
        if (!response.ok) return null;
        const data = await response.json();
        const choice = data?.choices?.[0];
        if (choice?.finish_reason === 'length') return null;
        let text = choice?.message?.content;
        if (Array.isArray(text)) text = text.map(item => item?.text || '').join('');
        const output = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        if (!output || (json && !/[{[]/.test(output))) return null;
        return { output, model: config.model, provider: 'local', slot: 'local', attempts: [] };
    } catch (_) { return null; }
}

// Kiểm tra kết nối + lấy danh sách mô hình. Ném Error với thông báo tiếng Việt dễ hiểu.
export async function fetchLocalModels({ base, token, fetchImpl = fetch }) {
    let response;
    try { response = await fetchImpl(base + '/models', { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000) }); }
    catch (_) { throw new Error('Không kết nối được máy. Hãy bật Tailscale trên thiết bị này và kiểm tra máy trung gian đang chạy.'); }
    if (response.status === 401 || response.status === 403) {
        const details = await response.json().catch(() => null);
        throw new Error(details?.error?.message || 'Máy từ chối tài khoản này (cầu nối chưa cập nhật hoặc email khác với chủ máy).');
    }
    if (!response.ok) throw new Error('Máy trả lỗi HTTP ' + response.status + '.');
    const data = await response.json().catch(() => ({}));
    return (Array.isArray(data.data) ? data.data : []).map(item => String(item?.id || '')).filter(id => MODEL_RE.test(id) && !/embed|tts|image|whisper/i.test(id));
}
