import {
  MAX_TELEGRAM_CAPTION_LENGTH,
  MAX_TELEGRAM_MESSAGE_LENGTH,
  buildAdminDecisionKeyboard,
  buildAdminReviewCaption,
  buildApprovalDmText,
  buildBotStartVipUrl,
  buildCommunityPost,
  buildForceReplyPrompt,
  buildMainScreen,
  buildRejectionDm,
  buildUnrepliedGuideScreen,
  buildUpdatedAdminCardText,
  buildVipScreen,
  decodeCallbackData,
  encodeCallbackData,
  escapeHtml,
  extractProofMedia,
  formatUserDisplay,
  isAdminAuthorized,
  isAlreadyProcessed,
  isPostCommunityCommand,
  isValidChatId,
  parseBotIdFromToken,
  parseForceReplyTag,
  parseStartPayload,
  shouldDeleteGroupNoise,
} from "./bot-logic";
import {
  TelegramApiError,
  createTelegramClient,
  isMessageNotModifiedError,
  redactSecrets,
  type TelegramClient,
} from "./telegram";
import type {
  Env,
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramUpdate,
} from "./types";

const UTF8_ENCODER = new TextEncoder();
const INVITE_TTL_SECONDS = 86400;

export interface HandlerDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  logError?: (msg: string) => void;
}

export async function verifyWebhookSecret(
  provided: string | null,
  expected: string | undefined,
): Promise<boolean> {
  if (!provided || !expected || expected.trim().length === 0) return false;

  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", UTF8_ENCODER.encode(provided)),
    crypto.subtle.digest("SHA-256", UTF8_ENCODER.encode(expected)),
  ]);

  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function handlePostCommunityCommand(
  msg: TelegramMessage,
  env: Env,
  tg: TelegramClient,
  logSafe: (context: string, err?: unknown) => void,
): Promise<void> {
  if (!isAdminAuthorized(msg.chat.id, msg.from?.id, env)) {
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: "⛔ Bạn không có quyền sử dụng lệnh /post_community.",
    });
    return;
  }

  const communityChatId = env.COMMUNITY_CHAT_ID?.trim();
  if (!communityChatId || !isValidChatId(communityChatId)) {
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: "⚠️ Chưa cấu hình COMMUNITY_CHAT_ID hợp lệ.",
    });
    return;
  }

  if (!buildBotStartVipUrl(env.BOT_USERNAME)) {
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: "⚠️ Chưa cấu hình BOT_USERNAME hợp lệ nên không thể tạo nút link bot.",
    });
    return;
  }

  const post = buildCommunityPost(env);
  try {
    await tg.sendMessage({
      chat_id: communityChatId,
      text: post.text,
      parse_mode: "HTML",
      reply_markup: post.replyMarkup,
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    logSafe("Failed to post community gatekeeper message", err);
    const reason = err instanceof TelegramApiError ? err.description : "Lỗi gửi tin nhắn";
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: `⚠️ Không đăng được bài vào Cộng Đồng (<code>${escapeHtml(communityChatId)}</code>). Hãy kiểm tra bot đã là Admin có quyền đăng bài chưa.\nChi tiết: <code>${escapeHtml(reason)}</code>`,
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage({
    chat_id: msg.chat.id,
    text: "✅ Đã đăng bài phễu VIP (nút URL) vào Cộng Đồng thành công! Bạn có thể ghim bài viết đó lên đầu.",
  });
}

async function handleIncomingMessage(
  msg: TelegramMessage,
  env: Env,
  tg: TelegramClient,
  botId: number | undefined,
  logSafe: (context: string, err?: unknown) => void,
): Promise<void> {
  if (!msg.chat) return;

  if (msg.chat.type === "private") {
    if (msg.from?.is_bot === true) return;

    const start = parseStartPayload(msg.text);
    if (start.matched) {
      const screen =
        start.payload.toLowerCase() === "vip" ? buildVipScreen(env) : buildMainScreen(env);
      await tg.sendMessage({
        chat_id: msg.chat.id,
        text: screen.text,
        parse_mode: "HTML",
        reply_markup: screen.replyMarkup,
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    if (parseForceReplyTag(msg.reply_to_message, botId)) {
      await handleProofSubmission(msg, env, tg, logSafe);
      return;
    }

    const guide = buildUnrepliedGuideScreen();
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: guide.text,
      parse_mode: "HTML",
      reply_markup: guide.replyMarkup,
    });
    return;
  }

  const adminChatId = env.ADMIN_REVIEW_CHAT_ID?.trim();
  if (
    msg.from?.is_bot !== true &&
    isPostCommunityCommand(msg.text) &&
    adminChatId &&
    String(msg.chat.id) === adminChatId
  ) {
    await handlePostCommunityCommand(msg, env, tg, logSafe);
    return;
  }

  if (msg.from?.id !== botId && shouldDeleteGroupNoise(msg, env)) {
    try {
      await tg.deleteMessage({
        chat_id: msg.chat.id,
        message_id: msg.message_id,
      });
    } catch (err) {
      logSafe("Best-effort deleteMessage for group noise failed", err);
    }
  }
}

async function handleProofSubmission(
  msg: TelegramMessage,
  env: Env,
  tg: TelegramClient,
  logSafe: (context: string, err?: unknown) => void,
): Promise<void> {
  const media = extractProofMedia(msg);
  if (media.kind === "unsupported") {
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: "⚠️ Định dạng này chưa được hỗ trợ để xét duyệt VIP. Vui lòng bấm nút bên dưới rồi trả lời bằng <b>ảnh chụp màn hình, tệp tin hoặc tin nhắn văn bản</b>.",
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "📤 Gửi lại minh chứng duyệt VIP",
              callback_data: encodeCallbackData({ type: "submit" }),
            },
          ],
        ],
      },
    });
    return;
  }

  const adminChatId = env.ADMIN_REVIEW_CHAT_ID?.trim();
  if (!adminChatId) {
    logSafe("Missing ADMIN_REVIEW_CHAT_ID configuration");
    await tg.sendMessage({
      chat_id: msg.chat.id,
      text: "⚠️ Hệ thống duyệt đơn đang tạm bảo trì cấu hình. Vui lòng thử lại sau hoặc liên hệ Admin.",
    });
    return;
  }

  const user = msg.from ?? { id: msg.chat.id, first_name: "Người dùng" };
  const decisionKeyboard = buildAdminDecisionKeyboard(user.id);

  try {
    if (media.kind === "photo") {
      const caption = buildAdminReviewCaption({
        user,
        note: media.userNote,
        maxLength: MAX_TELEGRAM_CAPTION_LENGTH,
      });
      await tg.sendPhoto({
        chat_id: adminChatId,
        photo: media.fileId,
        caption,
        parse_mode: "HTML",
        reply_markup: decisionKeyboard,
      });
    } else if (media.kind === "document") {
      const caption = buildAdminReviewCaption({
        user,
        note: media.userNote,
        fileName: media.fileName,
        maxLength: MAX_TELEGRAM_CAPTION_LENGTH,
      });
      await tg.sendDocument({
        chat_id: adminChatId,
        document: media.fileId,
        caption,
        parse_mode: "HTML",
        reply_markup: decisionKeyboard,
      });
    } else {
      const text = buildAdminReviewCaption({
        user,
        note: media.userNote,
        maxLength: MAX_TELEGRAM_MESSAGE_LENGTH,
      });
      await tg.sendMessage({
        chat_id: adminChatId,
        text,
        parse_mode: "HTML",
        reply_markup: decisionKeyboard,
      });
    }
  } catch (err) {
    logSafe("Failed to forward proof to admin review chat", err);
    try {
      await tg.sendMessage({
        chat_id: msg.chat.id,
        text: "⚠️ Hệ thống tạm thời không chuyển được minh chứng đến Admin. Vui lòng bấm gửi lại sau ít phút.",
      });
    } catch (notifyErr) {
      logSafe("Failed to notify user of proof forwarding error", notifyErr);
    }
    return;
  }

  await tg.sendMessage({
    chat_id: msg.chat.id,
    text: "✅ Đã tiếp nhận minh chứng xét duyệt VIP của bạn! Admin sẽ kiểm tra và gửi link vào Nhóm VIP ngay tại đây sau khi duyệt.",
    parse_mode: "HTML",
  });
}

async function handleCallbackQuery(
  cb: TelegramCallbackQuery,
  env: Env,
  tg: TelegramClient,
  now: () => number,
  logSafe: (context: string, err?: unknown) => void,
): Promise<void> {
  if (!cb.id || !cb.from || cb.from.is_bot === true) return;

  const action = decodeCallbackData(cb.data);
  if (!action) {
    if (cb.message?.chat?.type === "private") {
      await tg.answerCallbackQuery({ callback_query_id: cb.id });
    }
    return;
  }

  if (action.type === "menu") {
    if (cb.message?.chat?.type !== "private") return;

    const screen = action.screen === "main" ? buildMainScreen(env) : buildVipScreen(env);

    try {
      await tg.editMessageText({
        chat_id: cb.message.chat.id,
        message_id: cb.message.message_id,
        text: screen.text,
        parse_mode: "HTML",
        reply_markup: screen.replyMarkup,
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        logSafe("editMessageText failed, falling back to sendMessage", err);
        await tg.sendMessage({
          chat_id: cb.message.chat.id,
          text: screen.text,
          parse_mode: "HTML",
          reply_markup: screen.replyMarkup,
          link_preview_options: { is_disabled: true },
        });
      }
    }

    await tg.answerCallbackQuery({ callback_query_id: cb.id });
    return;
  }

  if (action.type === "submit") {
    if (cb.message?.chat?.type !== "private") return;

    const prompt = buildForceReplyPrompt(env);
    await tg.sendMessage({
      chat_id: cb.message.chat.id,
      text: prompt.text,
      parse_mode: "HTML",
      reply_markup: prompt.replyMarkup,
    });
    await tg.answerCallbackQuery({ callback_query_id: cb.id });
    return;
  }

  await handleAdminDecision(cb, action.decision, action.userId, env, tg, now, logSafe);
}

async function handleAdminDecision(
  cb: TelegramCallbackQuery,
  decision: "ok" | "no",
  targetUserId: number,
  env: Env,
  tg: TelegramClient,
  now: () => number,
  logSafe: (context: string, err?: unknown) => void,
): Promise<void> {
  const reviewMessage = cb.message;
  if (!reviewMessage?.chat || !isAdminAuthorized(reviewMessage.chat.id, cb.from.id, env)) {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "⛔ Bạn không có quyền duyệt đơn trong nhóm này.",
      show_alert: true,
    });
    return;
  }

  const isMediaCard = Boolean(
    (reviewMessage.photo && reviewMessage.photo.length > 0) ||
      reviewMessage.document ||
      reviewMessage.caption !== undefined,
  );
  const currentBody = isMediaCard ? (reviewMessage.caption ?? "") : (reviewMessage.text ?? "");

  // Fail-closed on Telegram InaccessibleMessage (date === 0) or empty card body where status cannot be verified.
  if (reviewMessage.date === 0 || !currentBody.trim()) {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "⚠️ Không đọc được nội dung thẻ duyệt (tin nhắn quá cũ hoặc đã bị xóa). Vui lòng kiểm tra thủ công.",
      show_alert: true,
    });
    return;
  }

  // shortcut: stateless design without DB cannot serialize sub-second concurrent clicks from 2 admins
  if (isAlreadyProcessed(currentBody)) {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "ℹ️ Đơn này đã được xử lý trước đó.",
    });
    return;
  }

  const adminLabel = formatUserDisplay(cb.from);
  const reviewChatId = reviewMessage.chat.id;
  const reviewMessageId = reviewMessage.message_id;

  const safeAnswerCallbackQuery = async (params: {
    text?: string;
    show_alert?: boolean;
  }): Promise<void> => {
    try {
      await tg.answerCallbackQuery({
        callback_query_id: cb.id,
        ...params,
      });
    } catch (answerErr) {
      logSafe("answerCallbackQuery failed", answerErr);
    }
  };

  const updateAdminCard = async (status: "approved" | "rejected"): Promise<void> => {
    const maxLength = isMediaCard ? MAX_TELEGRAM_CAPTION_LENGTH : MAX_TELEGRAM_MESSAGE_LENGTH;
    const updatedBody = buildUpdatedAdminCardText(currentBody, status, adminLabel, maxLength);
    if (isMediaCard) {
      await tg.editMessageCaption({
        chat_id: reviewChatId,
        message_id: reviewMessageId,
        caption: updatedBody,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [] },
      });
    } else {
      await tg.editMessageText({
        chat_id: reviewChatId,
        message_id: reviewMessageId,
        text: updatedBody,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [] },
      });
    }
  };

  if (decision === "ok") {
    const vipGroupId = env.VIP_GROUP_ID?.trim();
    if (!vipGroupId) {
      await tg.answerCallbackQuery({
        callback_query_id: cb.id,
        text: "⚠️ Chưa cấu hình chat ID nhóm VIP (VIP_GROUP_ID).",
        show_alert: true,
      });
      return;
    }

    let inviteLink: string;
    try {
      const expireDate = Math.floor(now() / 1000) + INVITE_TTL_SECONDS;
      const created = await tg.createChatInviteLink({
        chat_id: vipGroupId,
        member_limit: 1,
        expire_date: expireDate,
      });
      inviteLink = created.invite_link;
    } catch (err) {
      logSafe("createChatInviteLink failed", err);
      const reason = err instanceof TelegramApiError ? err.description : "Lỗi tạo link mời";
      await safeAnswerCallbackQuery({
        text: "⚠️ Không tạo được link mời. Hãy kiểm tra quyền Admin 'Invite Users' của bot ở nhóm VIP.",
        show_alert: true,
      });
      try {
        await tg.sendMessage({
          chat_id: reviewChatId,
          text: `⚠️ <b>Không tạo được link mời VIP</b> cho user <code>${targetUserId}</code>.\nVui lòng kiểm tra bot đã là Admin có quyền <b>Invite Users</b> ở nhóm VIP chưa.\nChi tiết: <code>${escapeHtml(reason)}</code>`,
          parse_mode: "HTML",
        });
      } catch (notifyErr) {
        logSafe("Failed to post invite-link error notice to admin group", notifyErr);
      }
      return;
    }

    try {
      await tg.sendMessage({
        chat_id: targetUserId,
        text: buildApprovalDmText(inviteLink),
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      logSafe("Approval DM failed", err);
      let revoked = false;
      try {
        await tg.revokeChatInviteLink({ chat_id: vipGroupId, invite_link: inviteLink });
        revoked = true;
      } catch (revokeErr) {
        logSafe("Best-effort revokeChatInviteLink failed", revokeErr);
      }

      const isBlocked = err instanceof TelegramApiError && err.status === 403;
      const callbackText = isBlocked
        ? revoked
          ? "⚠️ Khách đã chặn bot (403). Đã thu hồi link mời, chưa đánh dấu duyệt."
          : "⚠️ Khách đã chặn bot (403). Thu hồi link mời thất bại — vui lòng thu hồi thủ công trong nhóm VIP!"
        : revoked
          ? "⚠️ Không gửi được DM cho khách. Đã thu hồi link mời, vui lòng thử lại."
          : "⚠️ Không gửi được DM và thu hồi link mời thất bại — vui lòng thu hồi thủ công trong nhóm VIP!";
      await safeAnswerCallbackQuery({ text: callbackText, show_alert: true });

      const groupNotice = isBlocked
        ? revoked
          ? `⚠️ User <code>${targetUserId}</code> đã chặn bot (HTTP 403) nên không gửi được link mời VIP. Bot đã thu hồi link mời để chống rò rỉ.`
          : `⚠️ User <code>${targetUserId}</code> đã chặn bot (HTTP 403) nên không gửi được link mời VIP. <b>Thu hồi link mời tự động thất bại</b> — Admin vui lòng vào nhóm VIP thu hồi link thủ công.`
        : revoked
          ? `⚠️ Gửi DM link mời VIP cho user <code>${targetUserId}</code> thất bại. Bot đã thu hồi link mời.`
          : `⚠️ Gửi DM link mời VIP cho user <code>${targetUserId}</code> thất bại và <b>thu hồi link mời tự động thất bại</b> — Admin vui lòng vào nhóm VIP thu hồi link thủ công.`;
      try {
        await tg.sendMessage({
          chat_id: reviewChatId,
          text: groupNotice,
          parse_mode: "HTML",
        });
      } catch (notifyErr) {
        logSafe("Failed to post DM error notice to admin group", notifyErr);
      }
      return;
    }

    try {
      await updateAdminCard("approved");
    } catch (editErr) {
      if (!isMessageNotModifiedError(editErr)) {
        logSafe("Admin card edit failed after approval DM succeeded", editErr);
        let markupCleared = false;
        try {
          await tg.editMessageReplyMarkup({
            chat_id: reviewChatId,
            message_id: reviewMessageId,
            reply_markup: { inline_keyboard: [] },
          });
          markupCleared = true;
        } catch (markupErr) {
          if (isMessageNotModifiedError(markupErr)) {
            markupCleared = true;
          } else {
            logSafe("Fallback editMessageReplyMarkup failed", markupErr);
          }
        }
        await tg.answerCallbackQuery({
          callback_query_id: cb.id,
          text: markupCleared
            ? "✅ Đã gửi link mời VIP cho khách, nhưng lỗi cập nhật thẻ duyệt (đã gỡ nút chống bấm đúp)."
            : "✅ Đã gửi link mời VIP cho khách, nhưng lỗi cập nhật thẻ và chưa gỡ được nút — không bấm lại.",
          show_alert: true,
        });
        return;
      }
    }

    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "✅ Đã duyệt và gửi link mời VIP cho khách.",
    });
    return;
  }

  // Rejection flow (decision === "no")
  let cardUpdated = false;
  let markupCleared = false;
  try {
    await updateAdminCard("rejected");
    cardUpdated = true;
    markupCleared = true;
  } catch (editErr) {
    if (isMessageNotModifiedError(editErr)) {
      cardUpdated = true;
      markupCleared = true;
    } else {
      logSafe("Admin card edit failed on rejection", editErr);
      try {
        await tg.editMessageReplyMarkup({
          chat_id: reviewChatId,
          message_id: reviewMessageId,
          reply_markup: { inline_keyboard: [] },
        });
        markupCleared = true;
      } catch (markupErr) {
        if (isMessageNotModifiedError(markupErr)) {
          markupCleared = true;
        } else {
          logSafe("Fallback editMessageReplyMarkup failed on rejection", markupErr);
        }
      }
    }
  }

  let dmOutcome: "ok" | "blocked" | "failed" = "ok";
  try {
    const rejectionDm = buildRejectionDm(env);
    await tg.sendMessage({
      chat_id: targetUserId,
      text: rejectionDm.text,
      parse_mode: "HTML",
      reply_markup: rejectionDm.replyMarkup,
      link_preview_options: { is_disabled: true },
    });
  } catch (dmErr) {
    logSafe("Rejection DM failed", dmErr);
    dmOutcome = dmErr instanceof TelegramApiError && dmErr.status === 403 ? "blocked" : "failed";
  }

  if (!cardUpdated && !markupCleared) {
    const text =
      dmOutcome === "blocked"
        ? "❌ Khách đã chặn bot (403); lỗi cập nhật thẻ duyệt và chưa gỡ được nút — kiểm tra thủ công."
        : dmOutcome === "failed"
          ? "❌ Không gửi được DM; lỗi cập nhật thẻ duyệt và chưa gỡ được nút — kiểm tra thủ công."
          : "❌ Đã nhắn từ chối cho khách, nhưng lỗi cập nhật thẻ duyệt và chưa gỡ được nút — kiểm tra thủ công.";
    await tg.answerCallbackQuery({ callback_query_id: cb.id, text, show_alert: true });
    return;
  }

  if (dmOutcome === "blocked") {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: cardUpdated
        ? "❌ Đã từ chối đơn. Lưu ý: khách đã chặn bot (403) nên không gửi được thông báo."
        : "❌ Đã từ chối đơn (đã gỡ nút). Lưu ý: khách đã chặn bot (403) nên không gửi được thông báo.",
      show_alert: true,
    });
  } else if (dmOutcome === "failed") {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: cardUpdated
        ? "❌ Đã từ chối đơn. Lưu ý: không gửi được DM thông báo cho khách."
        : "❌ Đã từ chối đơn (đã gỡ nút). Lưu ý: không gửi được DM thông báo cho khách.",
      show_alert: true,
    });
  } else {
    await tg.answerCallbackQuery({
      callback_query_id: cb.id,
      text: cardUpdated
        ? "❌ Đã từ chối đơn và thông báo khách gửi lại minh chứng."
        : "❌ Đã từ chối đơn (đã gỡ nút, lỗi sửa chữ thẻ) và thông báo khách gửi lại minh chứng.",
      show_alert: !cardUpdated,
    });
  }
}

export async function handleRequest(
  request: Request,
  env: Env,
  deps: HandlerDeps = {},
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/health") {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    return new Response("ok", { status: 200 });
  }

  if (url.pathname !== "/webhook") {
    return new Response("Not Found", { status: 404 });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  const isSecretValid = await verifyWebhookSecret(secretHeader, env.WEBHOOK_SECRET);
  if (!isSecretValid) {
    return new Response("Unauthorized", { status: 401 });
  }

  const secrets = [
    env.BOT_TOKEN,
    env.BOT_TOKEN?.trim(),
    env.WEBHOOK_SECRET,
    env.WEBHOOK_SECRET?.trim(),
  ];
  const rawLogger = deps.logError ?? ((msg: string) => console.error(msg));
  const logSafe = (context: string, err?: unknown) => {
    const detail = err instanceof Error ? err.message : err !== undefined ? String(err) : "";
    const combined = detail ? `${context}: ${detail}` : context;
    rawLogger(redactSecrets(combined, secrets));
  };

  try {
    const update = (await request.json()) as TelegramUpdate | null;
    if (!update || typeof update !== "object") {
      return new Response("ok", { status: 200 });
    }
    const botToken = env.BOT_TOKEN?.trim();
    if (!botToken) {
      logSafe("Missing BOT_TOKEN configuration");
      return new Response("ok", { status: 200 });
    }

    const tg = createTelegramClient(botToken, deps.fetchImpl, [env.WEBHOOK_SECRET]);
    const now = deps.now ?? Date.now;
    const botId = parseBotIdFromToken(botToken);

    if (update.message) {
      await handleIncomingMessage(update.message, env, tg, botId, logSafe);
    } else if (update.callback_query) {
      await handleCallbackQuery(update.callback_query, env, tg, now, logSafe);
    }
  } catch (err) {
    logSafe("Unhandled webhook error", err);
  }

  return new Response("ok", { status: 200 });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
