# Telegram Funnel & IB/VIP Approval Bot (Cloudflare Workers)

Bot Telegram phễu cộng đồng & duyệt vào **Nhóm VIP All-in-One miễn phí** (VIP Kèo + Hoàn phí Backcom + VIP Bot Tự Động qua mã IB GTC) chạy trực tiếp trên **Cloudflare Workers** — 0 runtime dependencies, 0 database/KV, chi phí $0.

## Cấu trúc dự án

- `src/types.ts` — Kiểu dữ liệu tối giản cho Telegram Update & Worker `Env`.
- `src/bot-logic.ts` — Pure domain logic (HTML escaping, ForceReply parser, callback codec `<= 64` bytes, màn hình phễu, kiểm tra quyền Admin fail-closed & idempotency).
- `src/telegram.ts` — Thin Telegram Bot HTTP API client (`native fetch` + `AbortSignal.timeout(8000)` + redact secret trong lỗi).
- `src/index.ts` — Worker entry (`GET /health`, `POST /webhook` xác thực constant-time SHA-256 + điều phối).

## 1. Tạo Bot qua `@BotFather`

1. Mở Telegram, nhắn `@BotFather` -> `/newbot` -> đặt tên & username bot.
2. Lưu lại `BOT_TOKEN`.
3. Tạo một chuỗi ngẫu nhiên dài (ví dụ `openssl rand -hex 32`) làm `WEBHOOK_SECRET`.

## 2. Cấp quyền Bot ở các Nhóm Telegram

1. **Nhóm VIP All-in-One** (`VIP_GROUP_ID`):
   - Thêm bot vào nhóm VIP và cấp quyền **Admin -> Invite Users via Link** (bắt buộc để bot tạo link mời 1 lần, hết hạn 24 giờ).
2. **Nhóm / Kênh Cộng Đồng** (`COMMUNITY_CHAT_ID`):
   - Thêm bot vào nhóm/kênh Cộng Đồng với quyền **Admin -> Post Messages** (nếu là Channel, để chạy `/post_community`) và **Delete Messages** (nếu là Group, để tự dọn tin nhắn rác).
3. **Nhóm duyệt đơn Admin** (`ADMIN_REVIEW_CHAT_ID`):
   - Thêm bot vào nhóm duyệt (cấp quyền gửi tin nhắn/ảnh và chỉnh sửa tin nhắn của chính bot). Admin có thể gõ `/post_community` trong nhóm này để đăng bài ghim phễu VIP vào `COMMUNITY_CHAT_ID`.
4. **Danh sách Admin được duyệt (`ADMIN_USER_IDS`)**:
   - **Bắt buộc cấu hình** dạng các numeric Telegram user ID cách nhau bởi dấu phẩy (ví dụ `111111111,222222222`).
   - Cơ chế **fail-closed 100%**: nếu để trống hoặc sai định dạng, mọi thao tác duyệt/từ chối sẽ bị từ chối.

## 3. Chạy Local

```bash
cp .dev.vars.example .dev.vars
# Điền đầy đủ 13 biến trong .dev.vars
npm install
npm run dev
```

## 4. Deploy lên Cloudflare Workers

Đăng nhập Wrangler (`npx wrangler login`), nạp các biến bí mật lên Cloudflare rồi deploy:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put BOT_USERNAME
npx wrangler secret put COMMUNITY_CHAT_ID
npx wrangler secret put ADMIN_REVIEW_CHAT_ID
npx wrangler secret put ADMIN_USER_IDS
npx wrangler secret put VIP_GROUP_ID
npx wrangler secret put COMMUNITY_GROUP_URL
npx wrangler secret put GTC_REF_CODE
npx wrangler secret put GTC_REF_URL
npx wrangler secret put LIVE_TRACK_RECORD_URL
npx wrangler secret put TIKTOK_URL
npx wrangler secret put ADMIN_CONTACT_URL

npm run deploy
```

> Lưu ý: Các biến non-secret (URL, `GTC_REF_CODE`) cũng có thể khai báo trong mục `[vars]` của `wrangler.toml` thay vì `wrangler secret put`. Tuyệt đối không đưa `BOT_TOKEN`, `WEBHOOK_SECRET` hoặc chat ID nội bộ vào `wrangler.toml`.

## 5. Đăng ký Webhook (1 lệnh `curl`)

Thay `<BOT_TOKEN>`, `<WORKER_URL>` và `<WEBHOOK_SECRET>` rồi chạy:

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://<WORKER_URL>/webhook","secret_token":"<WEBHOOK_SECRET>","allowed_updates":["message","callback_query"]}'
```

Kiểm tra nhanh sau khi deploy:
- `curl https://<WORKER_URL>/health` -> trả `200 ok`.
- Gửi `POST https://<WORKER_URL>/webhook` không kèm header `X-Telegram-Bot-Api-Secret-Token` -> trả `401 Unauthorized`.

## 6. Kiểm chứng Local

```bash
npm run typecheck
npm test
npx wrangler deploy --dry-run
```
