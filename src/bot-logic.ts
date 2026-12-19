import type {
  Env,
  ForceReplyMarkup,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  TelegramMessage,
  TelegramUser,
} from "./types";

export const ADMIN_STATUS_PENDING = "Trạng thái: ⏳ Chờ duyệt";
export const ADMIN_STATUS_APPROVED_PREFIX = "Trạng thái: ✅ ĐÃ DUYỆT bởi ";
export const ADMIN_STATUS_REJECTED_PREFIX = "Trạng thái: ❌ ĐÃ TỪ CHỐI bởi ";
export const MAX_TELEGRAM_CALLBACK_BYTES = 64;
export const MAX_TELEGRAM_CAPTION_LENGTH = 1024;
export const MAX_TELEGRAM_MESSAGE_LENGTH = 4096;

export type CallbackAction =
  | { type: "menu"; screen: "main" | "vip" }
  | { type: "submit" }
  | { type: "decision"; decision: "ok" | "no"; userId: number };

export interface ScreenMessage {
  text: string;
  replyMarkup: InlineKeyboardMarkup;
}

export type ProofMedia =
  | { kind: "photo"; fileId: string; userNote: string }
  | { kind: "document"; fileId: string; fileName?: string; userNote: string }
  | { kind: "text"; userNote: string }
  | { kind: "unsupported" };

const UTF8_ENCODER = new TextEncoder();
const POSITIVE_INT_RE = /^[1-9]\d{0,18}$/;
const CHAT_ID_RE = /^-?[1-9]\d{0,18}$/;
const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,31}$/;
const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i;
const POST_COMMUNITY_COMMAND_RE = /^\/post_community(?:@[A-Za-z0-9_]+)?$/i;
const FORCE_REPLY_TAG_RE = /\[REF:VIP\]$/;
const DECISION_CALLBACK_RE = /^(ok|no):([1-9]\d{0,18})$/;
const URL_FORBIDDEN_CHARS_RE = /[\s\x00-\x1f\x7f]/;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function sanitizeSingleLine(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

export function truncateText(input: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const chars = Array.from(input);
  if (chars.length <= maxChars) return input;
  if (maxChars === 1) return chars[0] ?? "";
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function fitEscapedText(raw: string, maxEscapedLength: number): string {
  if (maxEscapedLength <= 0 || raw.length === 0) return "";
  const fullEscaped = escapeHtml(raw);
  if (fullEscaped.length <= maxEscapedLength) return fullEscaped;

  const chars = Array.from(raw);
  const ellipsis = "…";
  if (maxEscapedLength < ellipsis.length) return "";

  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = escapeHtml(chars.slice(0, mid).join("")) + ellipsis;
    if (candidate.length <= maxEscapedLength) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return low === 0 ? ellipsis : escapeHtml(chars.slice(0, low).join("")) + ellipsis;
}

export function safeUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || URL_FORBIDDEN_CHARS_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.hostname.length > 0 ? trimmed : null;
    }
    if (parsed.protocol === "tg:") {
      return trimmed.toLowerCase().startsWith("tg://") && parsed.hostname.length > 0
        ? trimmed
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseBotIdFromToken(botToken: string | undefined): number | undefined {
  if (!botToken) return undefined;
  const colonIdx = botToken.indexOf(":");
  if (colonIdx <= 0) return undefined;
  const rawId = botToken.slice(0, colonIdx).trim();
  if (!POSITIVE_INT_RE.test(rawId)) return undefined;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export function parseStartPayload(
  text: string | undefined,
): { matched: true; payload: string } | { matched: false } {
  if (!text) return { matched: false };
  const match = START_COMMAND_RE.exec(text.trim());
  if (!match) return { matched: false };
  return { matched: true, payload: (match[1] ?? "").trim() };
}

export function isPostCommunityCommand(text: string | undefined): boolean {
  if (!text) return false;
  return POST_COMMUNITY_COMMAND_RE.test(text.trim());
}

export function isValidChatId(raw: string | undefined): boolean {
  if (!raw) return false;
  return CHAT_ID_RE.test(raw.trim());
}

export function buildBotStartVipUrl(botUsername: string | undefined): string | null {
  if (!botUsername) return null;
  const clean = botUsername.trim().replace(/^@+/, "");
  if (!BOT_USERNAME_RE.test(clean)) return null;
  return safeUrl(`https://t.me/${clean}?start=vip`);
}

export function parseForceReplyTag(
  replyTo: TelegramMessage | undefined,
  expectedBotId?: number,
): boolean {
  if (!replyTo) return false;
  if (replyTo.from?.is_bot !== true) return false;
  if (expectedBotId !== undefined && replyTo.from.id !== expectedBotId) return false;

  const content = (replyTo.text ?? replyTo.caption ?? "").trimEnd();
  return FORCE_REPLY_TAG_RE.test(content);
}

export function encodeCallbackData(action: CallbackAction): string {
  let encoded: string;
  if (action.type === "menu") {
    encoded = `menu:${action.screen}`;
  } else if (action.type === "submit") {
    encoded = "submit:vip";
  } else {
    if (!Number.isSafeInteger(action.userId) || action.userId <= 0) {
      throw new Error("Invalid userId for callback_data");
    }
    encoded = `${action.decision}:${action.userId}`;
  }

  if (UTF8_ENCODER.encode(encoded).byteLength > MAX_TELEGRAM_CALLBACK_BYTES) {
    throw new Error("Encoded callback_data exceeds 64 bytes");
  }
  return encoded;
}

export function decodeCallbackData(raw: string | undefined): CallbackAction | null {
  if (!raw) return null;
  if (UTF8_ENCODER.encode(raw).byteLength > MAX_TELEGRAM_CALLBACK_BYTES) return null;

  switch (raw) {
    case "menu:main":
      return { type: "menu", screen: "main" };
    case "menu:vip":
      return { type: "menu", screen: "vip" };
    case "submit:vip":
      return { type: "submit" };
    default:
      break;
  }

  const match = DECISION_CALLBACK_RE.exec(raw);
  if (!match) return null;
  const userIdStr = match[2];
  const userId = Number(userIdStr);
  if (!Number.isSafeInteger(userId) || userId <= 0 || String(userId) !== userIdStr) {
    return null;
  }

  return {
    type: "decision",
    decision: match[1] as "ok" | "no",
    userId,
  };
}

export function isAdminUserId(
  fromUserId: number | undefined,
  env: Pick<Env, "ADMIN_USER_IDS">,
): boolean {
  if (typeof fromUserId !== "number" || !Number.isSafeInteger(fromUserId) || fromUserId <= 0) {
    return false;
  }

  const rawAdminIds = env.ADMIN_USER_IDS?.trim();
  if (!rawAdminIds) return false;

  const allowedIds = new Set<string>();
  for (const token of rawAdminIds.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    if (POSITIVE_INT_RE.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0 && String(parsed) === trimmed) {
        allowedIds.add(trimmed);
      }
    }
  }

  if (allowedIds.size === 0) return false;
  return allowedIds.has(String(fromUserId));
}

export function isAdminAuthorized(
  chatId: number | string | undefined,
  fromUserId: number | undefined,
  env: Pick<Env, "ADMIN_REVIEW_CHAT_ID" | "ADMIN_USER_IDS">,
): boolean {
  const expectedChatId = env.ADMIN_REVIEW_CHAT_ID?.trim();
  if (!expectedChatId || !CHAT_ID_RE.test(expectedChatId) || chatId === undefined) return false;
  if (String(chatId).trim() !== expectedChatId) return false;

  return isAdminUserId(fromUserId, env);
}

export function shouldDeleteGroupNoise(
  msg: TelegramMessage,
  env: Pick<Env, "COMMUNITY_CHAT_ID" | "ADMIN_REVIEW_CHAT_ID" | "VIP_GROUP_ID" | "ADMIN_USER_IDS">,
): boolean {
  if (!msg.chat || (msg.chat.type !== "group" && msg.chat.type !== "supergroup")) return false;

  const communityChatId = env.COMMUNITY_CHAT_ID?.trim();
  if (!communityChatId || !CHAT_ID_RE.test(communityChatId)) return false;

  const msgChatId = String(msg.chat.id);
  if (msgChatId !== communityChatId) return false;
  if (msgChatId === env.ADMIN_REVIEW_CHAT_ID?.trim() || msgChatId === env.VIP_GROUP_ID?.trim()) {
    return false;
  }

  const isServiceNoise =
    (Array.isArray(msg.new_chat_members) && msg.new_chat_members.length > 0) ||
    msg.left_chat_member !== undefined;
  if (isServiceNoise) return true;

  const isCommand = Boolean(msg.text && msg.text.trim().startsWith("/"));
  return isCommand && !isAdminUserId(msg.from?.id, env);
}

export function isAlreadyProcessed(textOrCaption: string | undefined): boolean {
  if (!textOrCaption) return false;
  const trimmed = textOrCaption.trimEnd();
  if (!trimmed) return false;

  const lastNewline = trimmed.lastIndexOf("\n");
  const lastLine = (lastNewline === -1 ? trimmed : trimmed.slice(lastNewline + 1)).trim();
  return (
    lastLine.startsWith("Trạng thái: ✅ ĐÃ DUYỆT") ||
    lastLine.startsWith("Trạng thái: ❌ ĐÃ TỪ CHỐI")
  );
}

export function formatUserDisplay(user: TelegramUser | undefined): string {
  if (!user) return "Admin";
  const fullName = sanitizeSingleLine(
    [user.first_name, user.last_name].filter(Boolean).join(" "),
  ) || "Người dùng";
  const username = user.username ? sanitizeSingleLine(user.username) : "";
  return username ? `${fullName} (@${username})` : `${fullName} (chưa đặt username)`;
}

export function extractProofMedia(msg: TelegramMessage): ProofMedia {
  if (msg.photo && msg.photo.length > 0) {
    let best = msg.photo[0];
    let bestPixels = best.width * best.height;
    let bestSize = best.file_size ?? 0;

    for (let i = 1; i < msg.photo.length; i++) {
      const candidate = msg.photo[i];
      const pixels = candidate.width * candidate.height;
      const size = candidate.file_size ?? 0;
      if (pixels > bestPixels || (pixels === bestPixels && size >= bestSize)) {
        best = candidate;
        bestPixels = pixels;
        bestSize = size;
      }
    }

    return {
      kind: "photo",
      fileId: best.file_id,
      userNote: (msg.caption ?? "").trim(),
    };
  }

  if (msg.document) {
    return {
      kind: "document",
      fileId: msg.document.file_id,
      fileName: msg.document.file_name,
      userNote: (msg.caption ?? "").trim(),
    };
  }

  if (msg.text && msg.text.trim().length > 0) {
    return {
      kind: "text",
      userNote: msg.text.trim(),
    };
  }

  return { kind: "unsupported" };
}

export function buildMainScreen(env: Env): ScreenMessage {
  const rows: InlineKeyboardButton[][] = [];

  const communityUrl = safeUrl(env.COMMUNITY_GROUP_URL);
  if (communityUrl) {
    rows.push([{ text: "👥 Vào Nhóm Cộng Đồng", url: communityUrl }]);
  }

  rows.push([
    {
      text: "🎯 Vào Nhóm VIP Miễn Phí (Kèo + Backcom + Bot Tự Động)",
      callback_data: encodeCallbackData({ type: "menu", screen: "vip" }),
    },
  ]);

  const tiktokUrl = safeUrl(env.TIKTOK_URL);
  if (tiktokUrl) {
    rows.push([{ text: "🎬 Kênh TikTok Recap & Hướng Dẫn", url: tiktokUrl }]);
  }

  const text = [
    "👋 <b>Chào mừng bạn đến với Hệ thống Cộng đồng &amp; VIP Trading!</b>",
    "",
    "Chọn mục bạn quan tâm bên dưới để xem quyền lợi và hướng dẫn tham gia nhanh:",
  ].join("\n");

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildVipScreen(env: Env): ScreenMessage {
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(liên hệ Admin)");
  const refUrl = safeUrl(env.GTC_REF_URL);
  const trackUrl = safeUrl(env.LIVE_TRACK_RECORD_URL);
  const contactUrl = safeUrl(env.ADMIN_CONTACT_URL);

  const step1Line = refUrl
    ? `1) <b>Tạo TK GTC mới:</b> Đăng ký qua link gắn sẵn mã IB: ${escapeHtml(refUrl)}`
    : `1) <b>Tạo TK GTC mới:</b> Mở tài khoản mới và điền mã IB <code>${refCode}</code>.`;

  const text = [
    "🎯 <b>NHÓM VIP ALL-IN-ONE — MIỄN PHÍ 100% QUA IB GTC</b>",
    "",
    `✅ <b>Quyền lợi trọn gói (Miễn phí hoàn toàn):</b> Vào <b>VIP Kèo</b> + nhận <b>hoàn phí giao dịch (Backcom)</b> + sử dụng <b>VIP Bot Tự Động</b>, chỉ cần gắn tài khoản dưới mã IB GTC: <code>${refCode}</code>.`,
    "",
    "📊 Xem lịch sử PnL thực tế ở nút <b>Xem Live Track Record</b> ngay bên dưới.",
    "",
    "📌 <b>Hướng dẫn thao tác GTC (chọn 1 trong 2):</b>",
    step1Line,
    `2) <b>Chuyển IB cho TK GTC cũ:</b> Nếu đã có tài khoản GTC, gửi yêu cầu chuyển IB trên cổng khách hàng/hỗ trợ GTC về mã IB <code>${refCode}</code>.`,
    "",
    "👇 Sau khi hoàn tất, bấm nút gửi ảnh minh chứng kèm ID tài khoản GTC để Admin duyệt vào Nhóm VIP:",
  ].join("\n");

  const rows: InlineKeyboardButton[][] = [];
  if (trackUrl) {
    rows.push([{ text: "📊 Xem Live Track Record", url: trackUrl }]);
  }
  if (refUrl) {
    rows.push([{ text: "📝 Tạo TK GTC mới", url: refUrl }]);
  }
  rows.push([
    {
      text: "📤 Gửi ảnh minh chứng duyệt VIP",
      callback_data: encodeCallbackData({ type: "submit" }),
    },
  ]);
  if (contactUrl) {
    rows.push([{ text: "💬 Liên hệ Admin", url: contactUrl }]);
  }
  rows.push([
    {
      text: "⬅️ Quay lại menu",
      callback_data: encodeCallbackData({ type: "menu", screen: "main" }),
    },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildForceReplyPrompt(
  env: Env,
): { text: string; replyMarkup: ForceReplyMarkup } {
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(mã IB GTC)");

  return {
    text: `📤 <b>NỘP MINH CHỨNG XÉT DUYỆT VIP</b>\n\nVui lòng <b>trả lời (Reply) trực tiếp tin nhắn này</b> bằng ảnh chụp màn hình tài khoản GTC + ID tài khoản dưới mã IB <code>${refCode}</code>.\n\n[REF:VIP]`,
    replyMarkup: { force_reply: true, selective: true },
  };
}

export function buildUnrepliedGuideScreen(): ScreenMessage {
  return {
    text: "ℹ️ Để gửi minh chứng xét duyệt VIP, vui lòng bấm nút bên dưới rồi <b>trả lời (Reply)</b> trực tiếp tin nhắn hướng dẫn của bot:",
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: "📤 Gửi ảnh minh chứng duyệt VIP",
            callback_data: encodeCallbackData({ type: "submit" }),
          },
        ],
      ],
    },
  };
}

export function buildAdminReviewCaption(params: {
  user: TelegramUser;
  note: string;
  fileName?: string;
  maxLength: number;
}): string {
  const { user, note, fileName, maxLength } = params;

  const fullNameRaw =
    sanitizeSingleLine([user.first_name, user.last_name].filter(Boolean).join(" ")) || "Người dùng";
  const usernameRaw = user.username ? sanitizeSingleLine(user.username) : "";
  const usernameDisplay = usernameRaw
    ? `@${fitEscapedText(usernameRaw, 64)}`
    : "(chưa đặt username)";

  const headerLines = [
    "📥 <b>YÊU CẦU DUYỆT VIP</b>",
    `👤 <b>Khách:</b> ${fitEscapedText(fullNameRaw, 120)}`,
    `🔖 <b>Username:</b> ${usernameDisplay}`,
    `🆔 <b>User ID:</b> <code>${user.id}</code>`,
  ];

  const cleanFileName = fileName ? sanitizeSingleLine(fileName) : "";
  if (cleanFileName) {
    headerLines.push(`📎 <b>Tệp:</b> ${fitEscapedText(cleanFileName, 120)}`);
  }

  const header = headerLines.join("\n");
  const footer = `\n\n${ADMIN_STATUS_PENDING}`;

  // Reserve room so subsequent approval/rejection footer replacement stays within Telegram's limit.
  const reservedLimit = maxLength > 240 ? maxLength - 120 : maxLength;
  const targetLimit = Math.min(maxLength, Math.max(reservedLimit, header.length + footer.length));

  const trimmedNote = note.trim();
  if (!trimmedNote) {
    return `${header}${footer}`;
  }

  const notePrefix = "\n📝 <b>Nội dung:</b>\n";
  const availableForNote = targetLimit - header.length - notePrefix.length - footer.length;
  if (availableForNote <= 0) {
    return `${header}${footer}`;
  }

  const safeNote = fitEscapedText(trimmedNote, availableForNote);
  return `${header}${notePrefix}${safeNote}${footer}`;
}

export function buildAdminDecisionKeyboard(userId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: "✅ Duyệt",
          callback_data: encodeCallbackData({ type: "decision", decision: "ok", userId }),
        },
        {
          text: "❌ Từ chối",
          callback_data: encodeCallbackData({ type: "decision", decision: "no", userId }),
        },
      ],
    ],
  };
}

export function buildUpdatedAdminCardText(
  originalBody: string,
  status: "approved" | "rejected",
  adminLabel: string,
  maxLength: number,
): string {
  const cleanAdmin = sanitizeSingleLine(adminLabel) || "Admin";
  const statusPrefix =
    status === "approved" ? ADMIN_STATUS_APPROVED_PREFIX : ADMIN_STATUS_REJECTED_PREFIX;
  const maxAdminLen = Math.min(120, Math.max(0, maxLength - statusPrefix.length));
  const statusLine = `${statusPrefix}${fitEscapedText(cleanAdmin, maxAdminLen)}`;

  const trimmed = originalBody.trimEnd();
  const lastNewline = trimmed.lastIndexOf("\n");
  const lastLine = (lastNewline === -1 ? trimmed : trimmed.slice(lastNewline + 1)).trim();
  const bodyWithoutPending =
    lastLine === ADMIN_STATUS_PENDING
      ? (lastNewline === -1 ? "" : trimmed.slice(0, lastNewline)).trimEnd()
      : trimmed;

  if (!bodyWithoutPending) {
    return statusLine;
  }

  const availableForBody = maxLength - statusLine.length - 2;
  if (availableForBody <= 0) {
    return statusLine;
  }

  const safeBody = fitEscapedText(bodyWithoutPending, availableForBody);
  return `${safeBody}\n\n${statusLine}`;
}

export function buildApprovalDmText(inviteLink: string): string {
  const safeLink = escapeHtml(inviteLink);
  return [
    "🎉 <b>Chúc mừng! Yêu cầu vào Nhóm VIP (Kèo + Backcom + Bot Tự Động) của bạn đã được duyệt.</b>",
    "",
    "🔗 <b>Link vào nhóm (dùng 1 lần, hết hạn sau 24 giờ):</b>",
    safeLink,
    "",
    "⚠️ Vui lòng bấm tham gia ngay và không chia sẻ link cho người khác.",
  ].join("\n");
}

export function buildRejectionDm(env: Env): ScreenMessage {
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: "📤 Gửi lại minh chứng duyệt VIP",
        callback_data: encodeCallbackData({ type: "submit" }),
      },
    ],
  ];

  const contactUrl = safeUrl(env.ADMIN_CONTACT_URL);
  if (contactUrl) {
    rows.push([{ text: "💬 Liên hệ Admin hỗ trợ", url: contactUrl }]);
  }

  const text = [
    "❌ <b>Minh chứng xét duyệt VIP của bạn chưa đạt yêu cầu.</b>",
    "",
    "Vui lòng kiểm tra lại ảnh chụp tài khoản / mã IB GTC và bấm nút bên dưới để gửi lại minh chứng rõ nét hơn.",
  ].join("\n");

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildCommunityPost(env: Env): ScreenMessage {
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(liên hệ Admin)");
  const vipStartUrl = buildBotStartVipUrl(env.BOT_USERNAME);
  const trackUrl = safeUrl(env.LIVE_TRACK_RECORD_URL);
  const contactUrl = safeUrl(env.ADMIN_CONTACT_URL);

  const text = [
    "🚀 <b>CHÀO MỪNG ĐẾN VỚI CỘNG ĐỒNG TRADING!</b>",
    "",
    `🎯 Nhận trọn bộ <b>Nhóm VIP Miễn Phí 100%</b> (<b>VIP Kèo + Hoàn phí Backcom + VIP Bot Tự Động</b>) khi gắn tài khoản dưới mã IB GTC: <code>${refCode}</code>.`,
    "",
    "👇 Bấm nút bên dưới để mở Bot hướng dẫn xét duyệt tự động, xem Live Track Record hoặc nhắn trực tiếp Admin:",
  ].join("\n");

  const rows: InlineKeyboardButton[][] = [];
  if (vipStartUrl) {
    rows.push([{ text: "🎯 Vào Nhóm VIP Miễn Phí (Kèo + Backcom + Bot)", url: vipStartUrl }]);
  }
  if (trackUrl) {
    rows.push([{ text: "📊 Xem Live Track Record", url: trackUrl }]);
  }
  if (contactUrl) {
    rows.push([{ text: "💬 Liên hệ Admin hỗ trợ", url: contactUrl }]);
  }

  return { text, replyMarkup: { inline_keyboard: rows } };
}
