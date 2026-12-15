import type {
  Env,
  ForceReplyMarkup,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  TelegramMessage,
  TelegramUser,
  Tier,
} from "./types";

export const ADMIN_STATUS_PENDING = "Trạng thái: ⏳ Chờ duyệt";
export const ADMIN_STATUS_APPROVED_PREFIX = "Trạng thái: ✅ ĐÃ DUYỆT bởi ";
export const ADMIN_STATUS_REJECTED_PREFIX = "Trạng thái: ❌ ĐÃ TỪ CHỐI bởi ";
export const MAX_TELEGRAM_CALLBACK_BYTES = 64;
export const MAX_TELEGRAM_CAPTION_LENGTH = 1024;
export const MAX_TELEGRAM_MESSAGE_LENGTH = 4096;

export type CallbackAction =
  | { type: "menu"; screen: "main" | "3A" | "3B" }
  | { type: "submit"; tier: Tier }
  | { type: "decision"; decision: "ok" | "no"; tier: Tier; userId: number };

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
const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i;
const FORCE_REPLY_TAG_RE = /\[REF:(3A|3B)\]$/;
const DECISION_CALLBACK_RE = /^(ok|no):(3A|3B):([1-9]\d{0,18})$/;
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

export function parseForceReplyTag(
  replyTo: TelegramMessage | undefined,
  expectedBotId?: number,
): Tier | null {
  if (!replyTo) return null;
  if (replyTo.from?.is_bot !== true) return null;
  if (expectedBotId !== undefined && replyTo.from.id !== expectedBotId) return null;

  const content = (replyTo.text ?? replyTo.caption ?? "").trimEnd();
  const match = FORCE_REPLY_TAG_RE.exec(content);
  if (!match) return null;
  return match[1] as Tier;
}

export function encodeCallbackData(action: CallbackAction): string {
  let encoded: string;
  if (action.type === "menu") {
    encoded = `menu:${action.screen}`;
  } else if (action.type === "submit") {
    encoded = `submit:${action.tier}`;
  } else {
    if (!Number.isSafeInteger(action.userId) || action.userId <= 0) {
      throw new Error("Invalid userId for callback_data");
    }
    encoded = `${action.decision}:${action.tier}:${action.userId}`;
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
    case "menu:3A":
      return { type: "menu", screen: "3A" };
    case "menu:3B":
      return { type: "menu", screen: "3B" };
    case "submit:3A":
      return { type: "submit", tier: "3A" };
    case "submit:3B":
      return { type: "submit", tier: "3B" };
    default:
      break;
  }

  const match = DECISION_CALLBACK_RE.exec(raw);
  if (!match) return null;
  const userIdStr = match[3];
  const userId = Number(userIdStr);
  if (!Number.isSafeInteger(userId) || userId <= 0 || String(userId) !== userIdStr) {
    return null;
  }

  return {
    type: "decision",
    decision: match[1] as "ok" | "no",
    tier: match[2] as Tier,
    userId,
  };
}

export function isAdminAuthorized(
  chatId: number | string | undefined,
  fromUserId: number | undefined,
  env: Pick<Env, "ADMIN_REVIEW_CHAT_ID" | "ADMIN_USER_IDS">,
): boolean {
  const expectedChatId = env.ADMIN_REVIEW_CHAT_ID?.trim();
  if (!expectedChatId || !CHAT_ID_RE.test(expectedChatId) || chatId === undefined) return false;
  if (String(chatId).trim() !== expectedChatId) return false;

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
      text: "🎯 Nhóm VIP Kèo + Backcom (Miễn phí qua IB GTC)",
      callback_data: encodeCallbackData({ type: "menu", screen: "3A" }),
    },
  ]);

  rows.push([
    {
      text: "🤖 Nhóm VIP Bot Tự Động (Xem Track Record & Ưu đãi)",
      callback_data: encodeCallbackData({ type: "menu", screen: "3B" }),
    },
  ]);

  const tiktokUrl = safeUrl(env.TIKTOK_URL);
  if (tiktokUrl) {
    rows.push([{ text: "🎬 TikTok Recap Kèo & Hướng Dẫn", url: tiktokUrl }]);
  }

  const text = [
    "👋 <b>Chào mừng bạn đến với Hệ thống Cộng đồng &amp; VIP Trading!</b>",
    "",
    "Chọn mục bạn quan tâm bên dưới để xem quyền lợi và hướng dẫn tham gia nhanh:",
  ].join("\n");

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildScreen3A(env: Env): ScreenMessage {
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(liên hệ Admin)");
  const refUrl = safeUrl(env.GTC_REF_URL);

  const step1Line = refUrl
    ? `1) <b>Tạo TK GTC mới:</b> Đăng ký qua link gắn sẵn mã IB: ${escapeHtml(refUrl)}`
    : `1) <b>Tạo TK GTC mới:</b> Mở tài khoản mới và điền mã IB <code>${refCode}</code>.`;

  const text = [
    "🎯 <b>GÓI 3A — NHÓM VIP KÈO + HOÀN PHÍ GIAO DỊCH (BACKCOM)</b>",
    "",
    `✅ <b>Quyền lợi:</b> Vào nhóm VIP Kèo <b>miễn phí</b> + nhận <b>hoàn phí giao dịch (Backcom)</b> tự động dưới mã IB GTC: <code>${refCode}</code>.`,
    "",
    "📌 <b>Hướng dẫn tham gia (chọn 1 trong 2):</b>",
    step1Line,
    `2) <b>Chuyển IB cho TK GTC cũ:</b> Nếu đã có tài khoản GTC, gửi yêu cầu chuyển IB trên cổng khách hàng/hỗ trợ GTC về mã IB <code>${refCode}</code>.`,
    "",
    "👇 Sau khi hoàn tất, bấm nút gửi ảnh minh chứng kèm ID tài khoản GTC để Admin duyệt vào nhóm VIP:",
  ].join("\n");

  const rows: InlineKeyboardButton[][] = [];
  if (refUrl) {
    rows.push([{ text: "📝 Tạo TK GTC mới (Mã IB)", url: refUrl }]);
  }
  rows.push([
    {
      text: "📤 Gửi ảnh minh chứng xét duyệt 3A",
      callback_data: encodeCallbackData({ type: "submit", tier: "3A" }),
    },
  ]);
  rows.push([
    {
      text: "⬅️ Quay lại",
      callback_data: encodeCallbackData({ type: "menu", screen: "main" }),
    },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildScreen3B(env: Env): ScreenMessage {
  const priceNote = escapeHtml(env.VIP_BOT_PRICE_NOTE?.trim() || "Liên hệ Admin để xem biểu phí mới nhất");
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(liên hệ Admin)");
  const trackUrl = safeUrl(env.LIVE_TRACK_RECORD_URL);
  const contactUrl = safeUrl(env.ADMIN_CONTACT_URL);

  const text = [
    "🤖 <b>GÓI 3B — NHÓM VIP BOT TỰ ĐỘNG</b>",
    "",
    "📊 Xem lịch sử PnL thực tế ở nút <b>Live Track Record</b> ngay bên dưới trước khi đăng ký.",
    "",
    "📌 <b>2 hướng tham gia Nhóm VIP Bot:</b>",
    `1) <b>Đóng phí theo tháng:</b> ${priceNote}`,
    `2) <b>Ưu đãi giảm phí / dùng thử:</b> Khi gắn IB GTC dưới mã <code>${refCode}</code> (kết hợp từ gói 3A sang 3B).`,
    "",
    "👇 Chọn gửi minh chứng thanh toán / IB hoặc nhắn trực tiếp Admin để được hỗ trợ:",
  ].join("\n");

  const rows: InlineKeyboardButton[][] = [];
  if (trackUrl) {
    rows.push([{ text: "📊 Xem Live Track Record (Lịch PnL thật)", url: trackUrl }]);
  }
  rows.push([
    {
      text: "📤 Gửi minh chứng thanh toán / IB 3B",
      callback_data: encodeCallbackData({ type: "submit", tier: "3B" }),
    },
  ]);
  if (contactUrl) {
    rows.push([{ text: "💬 Liên hệ Admin", url: contactUrl }]);
  }
  rows.push([
    {
      text: "⬅️ Quay lại",
      callback_data: encodeCallbackData({ type: "menu", screen: "main" }),
    },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildForceReplyPrompt(
  tier: Tier,
  env: Env,
): { text: string; replyMarkup: ForceReplyMarkup } {
  const refCode = escapeHtml(env.GTC_REF_CODE?.trim() || "(mã IB GTC)");
  const detail =
    tier === "3A"
      ? `Vui lòng <b>trả lời (Reply) trực tiếp tin nhắn này</b> bằng ảnh chụp màn hình tài khoản GTC + ID tài khoản dưới mã IB <code>${refCode}</code>.`
      : `Vui lòng <b>trả lời (Reply) trực tiếp tin nhắn này</b> bằng ảnh chụp bill chuyển khoản hoặc minh chứng gắn IB GTC (<code>${refCode}</code>) kèm ghi chú.`;

  return {
    text: `📤 <b>NỘP MINH CHỨNG XÉT DUYỆT GÓI ${tier}</b>\n\n${detail}\n\n[REF:${tier}]`,
    replyMarkup: { force_reply: true, selective: true },
  };
}

export function buildUnrepliedGuideScreen(): ScreenMessage {
  return {
    text: "ℹ️ Để gửi minh chứng xét duyệt đúng gói, vui lòng bấm nút gói bên dưới rồi <b>trả lời (Reply)</b> trực tiếp tin nhắn hướng dẫn của bot:",
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: "📤 Nộp minh chứng 3A (VIP Kèo + Backcom)",
            callback_data: encodeCallbackData({ type: "submit", tier: "3A" }),
          },
        ],
        [
          {
            text: "📤 Nộp minh chứng 3B (VIP Bot Tự Động)",
            callback_data: encodeCallbackData({ type: "submit", tier: "3B" }),
          },
        ],
      ],
    },
  };
}

export function buildAdminReviewCaption(params: {
  tier: Tier;
  user: TelegramUser;
  note: string;
  fileName?: string;
  maxLength: number;
}): string {
  const { tier, user, note, fileName, maxLength } = params;

  const fullNameRaw =
    sanitizeSingleLine([user.first_name, user.last_name].filter(Boolean).join(" ")) || "Người dùng";
  const usernameRaw = user.username ? sanitizeSingleLine(user.username) : "";
  const usernameDisplay = usernameRaw
    ? `@${fitEscapedText(usernameRaw, 64)}`
    : "(chưa đặt username)";

  const headerLines = [
    `📥 <b>YÊU CẦU DUYỆT GÓI ${tier}</b>`,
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

export function buildAdminDecisionKeyboard(tier: Tier, userId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: "✅ Duyệt",
          callback_data: encodeCallbackData({ type: "decision", decision: "ok", tier, userId }),
        },
        {
          text: "❌ Từ chối",
          callback_data: encodeCallbackData({ type: "decision", decision: "no", tier, userId }),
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

export function buildApprovalDmText(tier: Tier, inviteLink: string): string {
  const tierLabel = tier === "3A" ? "Nhóm VIP Kèo + Backcom (3A)" : "Nhóm VIP Bot Tự Động (3B)";
  const safeLink = escapeHtml(inviteLink);
  return [
    `🎉 <b>Chúc mừng! Yêu cầu ${tierLabel} của bạn đã được duyệt.</b>`,
    "",
    `🔗 <b>Link vào nhóm (dùng 1 lần, hết hạn sau 24 giờ):</b>`,
    safeLink,
    "",
    "⚠️ Vui lòng bấm tham gia ngay và không chia sẻ link cho người khác.",
  ].join("\n");
}

export function buildRejectionDm(tier: Tier, env: Env): ScreenMessage {
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: `📤 Gửi lại minh chứng gói ${tier}`,
        callback_data: encodeCallbackData({ type: "submit", tier }),
      },
    ],
  ];

  const contactUrl = safeUrl(env.ADMIN_CONTACT_URL);
  if (contactUrl) {
    rows.push([{ text: "💬 Liên hệ Admin hỗ trợ", url: contactUrl }]);
  }

  const text = [
    `❌ <b>Minh chứng gói ${tier} của bạn chưa đạt yêu cầu xét duyệt.</b>`,
    "",
    "Vui lòng kiểm tra lại ảnh chụp / mã IB GTC / thông tin thanh toán và bấm nút bên dưới để gửi lại minh chứng rõ nét hơn.",
  ].join("\n");

  return { text, replyMarkup: { inline_keyboard: rows } };
}
