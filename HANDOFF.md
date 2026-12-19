# Hướng dẫn bàn giao — Hoàn tất Deploy `IB_BOT` (`@AdOmniBot`)

## 1. Trạng thái hiện tại
- **Code & kiểm thử đã xong 100%:** Gộp 1 luồng **VIP All-in-One** + **Community Gatekeeper** (`/start vip`, `/post_community`, dọn rác group).
- **Đã pass local:** `npm run typecheck`, `npm test` (53/53), `npx wrangler deploy --dry-run`.
- **Chưa làm:**
  1. Lấy `VIP_GROUP_ID` và `ADMIN_REVIEW_CHAT_ID` từ Telegram.
  2. Bật quyền đăng bài cho bot ở kênh **Omni Trade**.
  3. Đăng nhập Cloudflare (`wrangler`), deploy Worker và nạp đủ 13 biến môi trường.
  4. Gắn Webhook, kiểm chứng production và gõ `/post_community`.
  5. Commit & push các thay đổi local hiện tại lên `origin/main` (chưa push vì còn thay đổi chưa commit).

> **Lưu ý bảo mật:** Tuyệt đối **không** ghi `BOT_TOKEN`, `WEBHOOK_SECRET` hoặc tạo file `.dev.vars` rồi commit lên Git. Nhắn trực tiếp `BOT_TOKEN` qua kênh bảo mật riêng (DM / trình quản lý mật khẩu).

---

## 2. Việc cần làm trên Telegram (2 phút)

1. **Kênh `Omni Trade` (`-1005919024097`):**
   - `@AdOmniBot` đã là Admin nhưng đang **tắt quyền đăng bài** (`can_post_messages: false`).
   - Vào *Administrators → Omni Bot* và **bật quyền `Post Messages`** (nếu không lệnh `/post_community` sẽ lỗi `403`).
2. **Nhóm `Omni Trade VN ( VIP )` (`VIP_GROUP_ID`):**
   - Đảm bảo `@AdOmniBot` đã ở trong nhóm và có quyền **Admin → `Invite Users via Link`**.
   - Nhắn `/ping@AdOmniBot` vào nhóm.
3. **Nhóm `Admin Duyệt VIP` (`ADMIN_REVIEW_CHAT_ID`):**
   - Đảm bảo `@AdOmniBot` đã ở trong nhóm (có quyền gửi tin và sửa tin của bot).
   - Nhắn `/ping@AdOmniBot` vào nhóm.
4. **Lấy 2 Chat ID vừa ping:**
   ```bash
   BOT_TOKEN="<NHẬN_TỪ_CHỦ_DỰ_ÁN>"
   curl -s "https://api.telegram.org/bot${BOT_TOKEN}/getUpdates" | jq '.result[] | {chat: (.message.chat // .channel_post.chat | {id, type, title}), text: (.message.text // .channel_post.text)}'
   ```
   Ghi lại `id` (dạng `-100...`) của:
   - `Omni Trade VN ( VIP )` → `VIP_GROUP_ID`
   - `Admin Duyệt VIP` → `ADMIN_REVIEW_CHAT_ID`

---

## 3. Danh sách 13 biến môi trường cần nạp

| Biến | Trạng thái / Giá trị |
|---|---|
| `BOT_TOKEN` | Xin qua kênh riêng (không commit) |
| `WEBHOOK_SECRET` | Tự sinh bằng `openssl rand -hex 32` |
| `BOT_USERNAME` | `AdOmniBot` |
| `COMMUNITY_CHAT_ID` | `-1005919024097` |
| `COMMUNITY_GROUP_URL` | `https://t.me/OmniTradeDaily` |
| `ADMIN_USER_IDS` | `5513976350` |
| `ADMIN_CONTACT_URL` | `https://t.me/MasterQuanh` |
| `GTC_REF_CODE` | `130230761` |
| `GTC_REF_URL` | `https://web.mygtc.app/login/register?ref=130230761` |
| `VIP_GROUP_ID` | **Cần lấy ở Bước 2** |
| `ADMIN_REVIEW_CHAT_ID` | **Cần lấy ở Bước 2** |
| `LIVE_TRACK_RECORD_URL` | **Xin link thật từ chủ dự án** (nếu chưa có thì để trống, nút sẽ tự ẩn) |
| `TIKTOK_URL` | **Xin link thật từ chủ dự án** (nếu chưa có thì để trống, nút sẽ tự ẩn) |

---

## 4. Deploy Cloudflare Workers & nạp secrets

```bash
cd /path/to/IB_BOT
npm install          # nếu chạy trên máy khác
npx wrangler login   # đăng nhập Cloudflare trên trình duyệt

# Deploy Worker để lấy <WORKER_URL> (dạng https://telegram-funnel-bot.<account>.workers.dev)
npm run deploy

# Sinh secret webhook (lưu tạm trong shell, không ghi ra file repo)
WEBHOOK_SECRET="$(openssl rand -hex 32)"

# Nạp đủ 13 biến (thay giá trị thật cho các biến <...>)
put_secret() { printf "%s" "$2" | npx wrangler secret put "$1"; }

put_secret BOT_TOKEN "$BOT_TOKEN"
put_secret WEBHOOK_SECRET "$WEBHOOK_SECRET"
put_secret BOT_USERNAME "AdOmniBot"
put_secret COMMUNITY_CHAT_ID "-1005919024097"
put_secret COMMUNITY_GROUP_URL "https://t.me/OmniTradeDaily"
put_secret ADMIN_REVIEW_CHAT_ID "<ADMIN_REVIEW_CHAT_ID>"
put_secret ADMIN_USER_IDS "5513976350"
put_secret VIP_GROUP_ID "<VIP_GROUP_ID>"
put_secret GTC_REF_CODE "130230761"
put_secret GTC_REF_URL "https://web.mygtc.app/login/register?ref=130230761"
put_secret LIVE_TRACK_RECORD_URL "<LINK_TRACK_RECORD>"
put_secret TIKTOK_URL "<LINK_TIKTOK>"
put_secret ADMIN_CONTACT_URL "https://t.me/MasterQuanh"
```

---

## 5. Gắn Webhook & Kiểm chứng Production

```bash
WORKER_URL="https://<TEN_WORKER>.workers.dev"

# 1) Gắn webhook
curl -s -X POST "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"${WORKER_URL}/webhook\",\"secret_token\":\"${WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\",\"callback_query\"]}"

# 2) Kiểm tra /health -> phải trả HTTP 200 (ok)
curl -i "${WORKER_URL}/health"

# 3) Kiểm tra bảo mật /webhook (không header) -> phải trả HTTP 401
curl -i -X POST "${WORKER_URL}/webhook" -H "Content-Type: application/json" -d '{}'

# 4) Kiểm tra getWebhookInfo -> url đúng và last_error_message trống
curl -s "https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo"
```

## 6. Test thực tế & Chốt Git

1. Vào nhóm **`Admin Duyệt VIP`**, gõ **`/post_community`** → bot đăng 1 bài gồm 3 nút URL vào kênh **`Omni Trade`**. Ghim bài viết đó lên đầu kênh.
2. Bấm thử nút **Vào Nhóm VIP Miễn Phí** → xác nhận bot mở thẳng màn hình VIP → bấm nộp ảnh minh chứng (reply tin nhắn ForceReply) → vào nhóm Admin bấm **Duyệt** để xác nhận nhận link mời 1 lần (hạn 24h).
3. Kiểm tra lại `git status` (đảm bảo không có `.dev.vars` hay file chứa secret), sau đó commit & push code mới nhất lên `origin/main`:
   ```bash
   git status
   git add .
   git commit -m "feat: consolidate VIP All-in-One flow and add Community Gatekeeper"
   git push origin main
   ```
