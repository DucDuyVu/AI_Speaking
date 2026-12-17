# 🎙️ IELTS Speaking AI Voice Coach (Free Multi-LLM)

Ứng dụng Web luyện nói **IELTS Speaking** chạy local bằng Node.js (không cần cài thêm thư viện npm), tích hợp toàn bộ danh sách **17 nhà cung cấp & 76 model AI miễn phí** từ [`mnfst/awesome-free-llm-apis`](https://github.com/mnfst/awesome-free-llm-apis).

## ✨ Tính năng chính

- **Đưa đề IELTS lên (Put Đề)**: Dán đề Part 1, Part 2 (Cue Card), Part 3 hoặc chỉ nhập chủ đề — AI tự tách câu hỏi (hoặc tách nhanh theo dòng) và hỏi bạn từng câu một.
- **Trò chuyện bằng giọng nói (Voice)**:
  - **Mic (Speech-to-Text)**: Bấm nói tiếng Anh trực tiếp trên Chrome / Edge.
  - **Loa (Text-to-Speech)**: Giám khảo AI đọc câu hỏi & phản hồi bằng giọng Anh-Anh / Anh-Mỹ, có chỉnh tốc độ đọc.
  - **Đồng hồ Part 2**: Tích hợp sẵn đồng hồ 1 phút chuẩn bị + 2 phút nói.
- **2 chế độ luyện tập linh hoạt**:
  - **Practice Mode**: Sửa lỗi ngữ pháp, giải thích tiếng Việt, gợi ý cụm từ / idioms ăn điểm Band 7.5–8.5+, và viết lại câu trả lời chuẩn Band mục tiêu ngay sau từng câu.
  - **Exam Mode**: Hỏi liền mạch như thi thật, kết thúc buổi bấm **Chấm điểm & Báo cáo tổng kết** để xem điểm 4 tiêu chí IELTS (FC, LR, GRA, Delivery) + xuất Markdown.
- **Đa dạng Model AI Miễn phí**:
  - **Không cần API Key (chạy ngay)**: Kilo Code (`kilo-auto/free`), OVHcloud AI Endpoints (`Meta-Llama-3_3-70B-Instruct`, `Qwen3.5-397B-A17B`), LLM7.io.
  - **Free API Key (không cần thẻ tín dụng — khuyên dùng)**: Groq (siêu nhanh), Google Gemini, OpenRouter, Runcrate, NVIDIA NIM.
  - Nút **↻ Sync** cập nhật danh sách model mới nhất trực tiếp từ GitHub.

## 🚀 Cách chạy

```bash
node server.js
```

Sau đó mở trình duyệt (khuyên dùng **Chrome** hoặc **Microsoft Edge** để hỗ trợ Mic tiếng Anh tốt nhất) và truy cập:

👉 `http://localhost:3456`

## 🔑 Lấy API Key Miễn phí (Tùy chọn, để nhanh & ổn định hơn)

Bạn có thể dán key trực tiếp trên giao diện Web (lưu trong `localStorage` của trình duyệt) hoặc copy `.env.example` thành `.env`:

- **Groq** (nhanh nhất cho luyện nói, 1.000 req/ngày): https://console.groq.com/keys
- **Google Gemini** (chấm IELTS rất tốt): https://aistudio.google.com/app/apikey
- **OpenRouter** (nhiều model `:free`): https://openrouter.ai/keys
