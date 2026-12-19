import { describe, expect, it } from "vitest";
import { ADMIN_STATUS_PENDING } from "../src/bot-logic";
import { handleRequest, verifyWebhookSecret } from "../src/index";
import type { Env, TelegramUpdate } from "../src/types";

const TEST_BOT_TOKEN = "987654321:SUPER_SECRET_BOT_TOKEN_XYZ";
const TEST_WEBHOOK_SECRET = "super-secret-webhook-token-12345";

const testEnv: Env = {
  BOT_TOKEN: TEST_BOT_TOKEN,
  WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  BOT_USERNAME: "TestFunnelBot",
  COMMUNITY_CHAT_ID: "-100777666555",
  ADMIN_REVIEW_CHAT_ID: "-100999888777",
  ADMIN_USER_IDS: "111111,222222",
  VIP_GROUP_ID: "-100111222333",
  COMMUNITY_GROUP_URL: "https://t.me/community_test",
  GTC_REF_CODE: "GTC-IB-999",
  GTC_REF_URL: "https://gtc.example.com/register?ib=999",
  LIVE_TRACK_RECORD_URL: "https://track.example.com/pnl",
  TIKTOK_URL: "https://www.tiktok.com/@recap_test",
  ADMIN_CONTACT_URL: "https://t.me/admin_test",
};

interface RecordedCall {
  method: string;
  url: string;
  body: Record<string, unknown>;
  hasSignal: boolean;
}

type MockResponder = (
  method: string,
  body: Record<string, unknown>,
) => Response | Promise<Response> | void;

function createMockFetch(responder?: MockResponder) {
  const calls: RecordedCall[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = url.split("/").at(-1) ?? "";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, url, body, hasSignal: init?.signal !== undefined });

    if (responder) {
      const custom = await responder(method, body);
      if (custom) return custom;
    }

    if (method === "createChatInviteLink") {
      return new Response(
        JSON.stringify({ ok: true, result: { invite_link: "https://t.me/+oneTimeInvite123" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  return { fetchImpl, calls };
}

function makeWebhookRequest(
  payload: TelegramUpdate | string,
  secretHeader?: string | null,
): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (secretHeader !== null && secretHeader !== undefined) {
    headers.set("X-Telegram-Bot-Api-Secret-Token", secretHeader);
  }
  return new Request("https://bot.example.com/webhook", {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

describe("Health & Webhook Security (fail-closed constant-time)", () => {
  it("responds 200 OK on GET /health", async () => {
    const res = await handleRequest(new Request("https://bot.example.com/health"), testEnv);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("verifies webhook secret in constant time and fails closed", async () => {
    expect(await verifyWebhookSecret(TEST_WEBHOOK_SECRET, TEST_WEBHOOK_SECRET)).toBe(true);
    expect(await verifyWebhookSecret("wrong", TEST_WEBHOOK_SECRET)).toBe(false);
    expect(await verifyWebhookSecret("", TEST_WEBHOOK_SECRET)).toBe(false);
    expect(await verifyWebhookSecret(null, TEST_WEBHOOK_SECRET)).toBe(false);
    expect(await verifyWebhookSecret(TEST_WEBHOOK_SECRET, "")).toBe(false);
    expect(await verifyWebhookSecret(TEST_WEBHOOK_SECRET, undefined)).toBe(false);
    expect(await verifyWebhookSecret("   ", "   ")).toBe(false);
  });

  it("returns 401 on missing, wrong, or unconfigured WEBHOOK_SECRET without calling Telegram", async () => {
    const { fetchImpl, calls } = createMockFetch();
    const update: TelegramUpdate = {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 500, first_name: "User" },
        chat: { id: 500, type: "private" },
        text: "/start",
      },
    };

    const resMissing = await handleRequest(makeWebhookRequest(update, null), testEnv, { fetchImpl });
    expect(resMissing.status).toBe(401);

    const resWrong = await handleRequest(makeWebhookRequest(update, "wrong-secret"), testEnv, {
      fetchImpl,
    });
    expect(resWrong.status).toBe(401);

    const resEmptyEnv = await handleRequest(
      makeWebhookRequest(update, TEST_WEBHOOK_SECRET),
      { ...testEnv, WEBHOOK_SECRET: "" },
      { fetchImpl },
    );
    expect(resEmptyEnv.status).toBe(401);

    const resUndefinedEnv = await handleRequest(
      makeWebhookRequest(update, TEST_WEBHOOK_SECRET),
      { ...testEnv, WEBHOOK_SECRET: undefined },
      { fetchImpl },
    );
    expect(resUndefinedEnv.status).toBe(401);

    expect(calls).toHaveLength(0);
  });

  it("returns 200 OK even on malformed JSON after valid auth", async () => {
    const logs: string[] = [];
    const { fetchImpl } = createMockFetch();
    const res = await handleRequest(makeWebhookRequest("{invalid-json", TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe("Funnel flow, menu editMessageText, and ForceReply proof submission", () => {
  it("handles /start web in private chat with 3 main buttons and ignores group /start", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const privateUpdate: TelegramUpdate = {
      update_id: 10,
      message: {
        message_id: 10,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        text: "/start web",
      },
    };
    const res1 = await handleRequest(makeWebhookRequest(privateUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res1.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("sendMessage");
    expect(calls[0]?.hasSignal).toBe(true);
    const kb = calls[0]?.body.reply_markup as { inline_keyboard: Array<Array<Record<string, string>>> };
    expect(kb.inline_keyboard.flat()).toHaveLength(3);

    const groupUpdate: TelegramUpdate = {
      update_id: 11,
      message: {
        message_id: 11,
        from: { id: 500, first_name: "Alice" },
        chat: { id: -100777, type: "supergroup" },
        text: "/start",
      },
    };
    const res2 = await handleRequest(makeWebhookRequest(groupUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res2.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("uses editMessageText for menu navigation and ignores 'message is not modified' WITHOUT fallback sendMessage", async () => {
    const { fetchImpl, calls } = createMockFetch((method) => {
      if (method === "editMessageText") {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: message is not modified: specified new message content and reply markup are exactly the same",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const menuCb: TelegramUpdate = {
      update_id: 12,
      callback_query: {
        id: "cb-not-mod",
        from: { id: 500, first_name: "Alice" },
        message: {
          message_id: 99,
          chat: { id: 500, type: "private" },
          text: "Old menu",
        },
        data: "menu:vip",
      },
    };

    const res = await handleRequest(makeWebhookRequest(menuCb, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["editMessageText", "answerCallbackQuery"]);
    expect(calls.some((c) => c.method === "sendMessage")).toBe(false);
  });

  it("falls back to sendMessage when editMessageText fails for a non-not-modified error", async () => {
    const { fetchImpl, calls } = createMockFetch((method) => {
      if (method === "editMessageText") {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: message to edit not found",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const menuCb: TelegramUpdate = {
      update_id: 13,
      callback_query: {
        id: "cb-edit-fail",
        from: { id: 500, first_name: "Alice" },
        message: {
          message_id: 99,
          chat: { id: 500, type: "private" },
        },
        data: "menu:vip",
      },
    };

    const res = await handleRequest(makeWebhookRequest(menuCb, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["editMessageText", "sendMessage", "answerCallbackQuery"]);
  });

  it("sends ForceReply prompt on submit:vip and forwards valid photo reply to Admin with highest-res file_id", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const submitCb: TelegramUpdate = {
      update_id: 20,
      callback_query: {
        id: "cb-submit-vip",
        from: { id: 500, first_name: "Alice" },
        message: { message_id: 50, chat: { id: 500, type: "private" } },
        data: "submit:vip",
      },
    };

    await handleRequest(makeWebhookRequest(submitCb, TEST_WEBHOOK_SECRET), testEnv, { fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(["sendMessage", "answerCallbackQuery"]);
    expect(calls[0]?.body.reply_markup).toEqual({ force_reply: true, selective: true });
    expect(String(calls[0]?.body.text).endsWith("[REF:VIP]")).toBe(true);

    calls.length = 0;

    const replyPhoto: TelegramUpdate = {
      update_id: 21,
      message: {
        message_id: 51,
        from: { id: 500, first_name: "Alice <VIP>", username: "alice_vip" },
        chat: { id: 500, type: "private" },
        caption: "ID GTC 77777 — ĐÃ DUYỆT",
        photo: [
          { file_id: "low_res", width: 100, height: 100 },
          { file_id: "high_res", width: 1280, height: 960 },
        ],
        reply_to_message: {
          message_id: 50,
          from: { id: 987654321, is_bot: true, first_name: "FunnelBot" },
          chat: { id: 500, type: "private" },
          text: "Gửi minh chứng\n\n[REF:VIP]",
        },
      },
    };

    const res = await handleRequest(makeWebhookRequest(replyPhoto, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["sendPhoto", "sendMessage"]);
    expect(calls[0]?.body.chat_id).toBe(testEnv.ADMIN_REVIEW_CHAT_ID);
    expect(calls[0]?.body.photo).toBe("high_res");
    expect(String(calls[0]?.body.caption)).toContain("Alice &lt;VIP&gt;");
    expect(String(calls[0]?.body.caption).endsWith(`\n\n${ADMIN_STATUS_PENDING}`)).toBe(true);
    expect(calls[0]?.body.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "✅ Duyệt", callback_data: "ok:500" },
          { text: "❌ Từ chối", callback_data: "no:500" },
        ],
      ],
    });
    expect(calls[1]?.body.chat_id).toBe(500);
  });

  it("guides user with submit:vip when sending photo without ForceReply or with spoofed reply", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const unrepliedPhoto: TelegramUpdate = {
      update_id: 22,
      message: {
        message_id: 60,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        photo: [{ file_id: "img1", width: 800, height: 600 }],
      },
    };
    await handleRequest(makeWebhookRequest(unrepliedPhoto, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });

    const spoofedReply: TelegramUpdate = {
      update_id: 23,
      message: {
        message_id: 61,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        text: "Fake proof",
        reply_to_message: {
          message_id: 59,
          from: { id: 500, is_bot: false, first_name: "Alice" },
          chat: { id: 500, type: "private" },
          text: "[REF:VIP]",
        },
      },
    };
    await handleRequest(makeWebhookRequest(spoofedReply, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });

    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.method === "sendMessage" && c.body.chat_id === 500)).toBe(true);
    for (const call of calls) {
      const kb = call.body.reply_markup as { inline_keyboard: Array<Array<Record<string, string>>> };
      expect(kb.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(["submit:vip"]);
    }
  });

  it("lets /start escape ForceReply, forwards document/text proofs, handles unsupported media, and ignores bot/group noise", async () => {
    const { fetchImpl, calls } = createMockFetch();
    const botPromptVip = {
      message_id: 70,
      from: { id: 987654321, is_bot: true, first_name: "FunnelBot" },
      chat: { id: 500, type: "private" as const },
      text: "Nộp minh chứng VIP\n\n[REF:VIP]",
    };

    // 1. /start while replying to ForceReply returns main menu (does NOT forward to Admin)
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 24,
          message: {
            message_id: 71,
            from: { id: 500, first_name: "Alice" },
            chat: { id: 500, type: "private" },
            text: "/start tiktok",
            reply_to_message: botPromptVip,
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.chat_id).toBe(500);
    calls.length = 0;

    // 2. Document reply -> sendDocument to admin + confirm user
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 25,
          message: {
            message_id: 72,
            from: { id: 500, first_name: "Alice" },
            chat: { id: 500, type: "private" },
            document: { file_id: "doc_bill", file_name: "gtc_proof.pdf" },
            caption: "Minh chứng IB GTC",
            reply_to_message: botPromptVip,
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    expect(calls.map((c) => c.method)).toEqual(["sendDocument", "sendMessage"]);
    expect(calls[0]?.body.chat_id).toBe(testEnv.ADMIN_REVIEW_CHAT_ID);
    expect(calls[0]?.body.document).toBe("doc_bill");
    calls.length = 0;

    // 3. Text reply -> sendMessage to admin + confirm user
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 26,
          message: {
            message_id: 73,
            from: { id: 500, first_name: "Alice" },
            chat: { id: 500, type: "private" },
            text: "ID GTC 555666",
            reply_to_message: botPromptVip,
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    expect(calls.map((c) => c.method)).toEqual(["sendMessage", "sendMessage"]);
    expect(calls[0]?.body.chat_id).toBe(testEnv.ADMIN_REVIEW_CHAT_ID);
    expect(calls[1]?.body.chat_id).toBe(500);
    calls.length = 0;

    // 4. Unsupported media (e.g., sticker) -> polite prompt to user, NOT forwarded to admin
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 27,
          message: {
            message_id: 74,
            from: { id: 500, first_name: "Alice" },
            chat: { id: 500, type: "private" },
            reply_to_message: botPromptVip,
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.chat_id).toBe(500);
    calls.length = 0;

    // 5. Bot message & non-private menu callback ignored silently
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 28,
          message: {
            message_id: 75,
            from: { id: 999, is_bot: true, first_name: "OtherBot" },
            chat: { id: 500, type: "private" },
            text: "/start",
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 29,
          callback_query: {
            id: "cb-group-menu",
            from: { id: 500, first_name: "Alice" },
            message: { message_id: 76, chat: { id: -100777, type: "supergroup" } },
            data: "menu:vip",
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl },
    );
    expect(calls).toHaveLength(0);
  });
});

describe("Admin Approval & Rejection Flows (Authz, Idempotency, Error Isolation)", () => {
  const fixedNow = () => 1_700_000_000_000;

  it("denies approval when chat ID mismatches, user is unauthorized, or ADMIN_USER_IDS is empty (fail-closed)", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const makeDecisionUpdate = (chatId: number, adminId: number): TelegramUpdate => ({
      update_id: 30,
      callback_query: {
        id: "cb-unauth",
        from: { id: adminId, first_name: "Stranger" },
        message: {
          message_id: 100,
          chat: { id: chatId, type: "supergroup" },
          text: `Yêu cầu\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    });

    await handleRequest(makeWebhookRequest(makeDecisionUpdate(-100000, 111111), TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    await handleRequest(
      makeWebhookRequest(makeDecisionUpdate(-100999888777, 999999), TEST_WEBHOOK_SECRET),
      testEnv,
      { fetchImpl },
    );
    await handleRequest(
      makeWebhookRequest(makeDecisionUpdate(-100999888777, 111111), TEST_WEBHOOK_SECRET),
      { ...testEnv, ADMIN_USER_IDS: "" },
      { fetchImpl },
    );

    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.method === "answerCallbackQuery" && c.body.show_alert === true)).toBe(true);
    expect(calls.some((c) => c.method === "createChatInviteLink")).toBe(false);
  });

  it("approves VIP photo card even if user note contains ĐÃ DUYỆT, creates 1-time 24h link, DMs user, and edits caption", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const approveUpdate: TelegramUpdate = {
      update_id: 31,
      callback_query: {
        id: "cb-ok-photo",
        from: { id: 111111, first_name: "Boss", username: "boss_admin" },
        message: {
          message_id: 201,
          chat: { id: -100999888777, type: "supergroup" },
          photo: [{ file_id: "img_ok", width: 800, height: 600 }],
          caption: `📥 YÊU CẦU DUYỆT VIP\n👤 Khách: Alice <VIP>\n📝 Nội dung:\nĐÃ DUYỆT bởi chính tôi\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(approveUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "editMessageCaption",
      "answerCallbackQuery",
    ]);

    expect(calls[0]?.body).toEqual({
      chat_id: testEnv.VIP_GROUP_ID,
      member_limit: 1,
      expire_date: 1_700_000_000 + 86400,
    });
    expect(calls[1]?.body.chat_id).toBe(500);
    expect(String(calls[1]?.body.text)).toContain("https://t.me/+oneTimeInvite123");

    expect(calls[2]?.body.chat_id).toBe(-100999888777);
    expect(calls[2]?.body.message_id).toBe(201);
    expect(calls[2]?.body.reply_markup).toEqual({ inline_keyboard: [] });
    const editedCaption = String(calls[2]?.body.caption);
    expect(editedCaption).toContain("Alice &lt;VIP&gt;");
    expect(editedCaption.split("\n").at(-1)).toBe(
      "Trạng thái: ✅ ĐÃ DUYỆT bởi Boss (@boss_admin)",
    );
  });

  it("approves VIP text card using VIP_GROUP_ID and editMessageText", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const approveText: TelegramUpdate = {
      update_id: 311,
      callback_query: {
        id: "cb-ok-text",
        from: { id: 222222, first_name: "Admin2" },
        message: {
          message_id: 202,
          chat: { id: -100999888777, type: "supergroup" },
          text: `📥 YÊU CẦU DUYỆT VIP\n📝 Nội dung:\nID GTC 123456\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:600",
      },
    };

    const res = await handleRequest(makeWebhookRequest(approveText, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "editMessageText",
      "answerCallbackQuery",
    ]);
    expect(calls[0]?.body).toEqual({
      chat_id: testEnv.VIP_GROUP_ID,
      member_limit: 1,
      expire_date: 1_700_000_000 + 86400,
    });
    expect(calls[1]?.body.chat_id).toBe(600);
    expect(String(calls[2]?.body.text).split("\n").at(-1)).toBe(
      "Trạng thái: ✅ ĐÃ DUYỆT bởi Admin2 (chưa đặt username)",
    );
  });

  it("blocks double approval (idempotent) when last line already shows processed status", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const dupUpdate: TelegramUpdate = {
      update_id: 32,
      callback_query: {
        id: "cb-dup",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 201,
          chat: { id: -100999888777, type: "supergroup" },
          text: "📥 YÊU CẦU DUYỆT VIP\n\nTrạng thái: ✅ ĐÃ DUYỆT bởi Boss (@boss)",
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(dupUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
    expect(calls.some((c) => c.method === "createChatInviteLink")).toBe(false);
  });

  it("reports missing Invite Users permission clearly when createChatInviteLink fails", async () => {
    const { fetchImpl, calls } = createMockFetch((method) => {
      if (method === "createChatInviteLink") {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: not enough rights to manage chat invite link",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const update: TelegramUpdate = {
      update_id: 33,
      callback_query: {
        id: "cb-no-perm",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 205,
          chat: { id: -100999888777, type: "supergroup" },
          text: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(update, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "answerCallbackQuery",
      "sendMessage",
    ]);
    expect(calls[1]?.body.show_alert).toBe(true);
    expect(String(calls[1]?.body.text)).toMatch(/Invite Users|quyền/i);
    expect(calls[2]?.body.chat_id).toBe(-100999888777);
  });

  it("revokes invite link and notifies admin without marking approved when user blocked bot (403) in ok branch", async () => {
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "sendMessage" && body.chat_id === 500) {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 403,
            description: "Forbidden: bot was blocked by the user",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const update: TelegramUpdate = {
      update_id: 34,
      callback_query: {
        id: "cb-dm-403",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 206,
          chat: { id: -100999888777, type: "supergroup" },
          text: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(update, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "revokeChatInviteLink",
      "answerCallbackQuery",
      "sendMessage",
    ]);
    expect(calls[2]?.body).toEqual({
      chat_id: testEnv.VIP_GROUP_ID,
      invite_link: "https://t.me/+oneTimeInvite123",
    });
    expect(calls[3]?.body.show_alert).toBe(true);
    expect(String(calls[3]?.body.text)).toMatch(/chặn bot|403/i);
    expect(calls.some((c) => c.method === "editMessageText" || c.method === "editMessageCaption")).toBe(
      false,
    );
  });

  it("isolates editMessage error after DM succeeds in ok branch: clears buttons via editMessageReplyMarkup and confirms link sent", async () => {
    const { fetchImpl, calls } = createMockFetch((method) => {
      if (method === "editMessageCaption") {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: caption is too long",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const update: TelegramUpdate = {
      update_id: 35,
      callback_query: {
        id: "cb-edit-after-dm",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 207,
          chat: { id: -100999888777, type: "supergroup" },
          photo: [{ file_id: "img_ok", width: 800, height: 600 }],
          caption: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(update, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "editMessageCaption",
      "editMessageReplyMarkup",
      "answerCallbackQuery",
    ]);
    expect(calls[3]?.body).toEqual({
      chat_id: -100999888777,
      message_id: 207,
      reply_markup: { inline_keyboard: [] },
    });
    expect(String(calls[4]?.body.text)).toMatch(/đã gửi link/i);
    expect(calls.some((c) => c.method === "revokeChatInviteLink")).toBe(false);
  });

  it("rejects card, removes buttons, and DMs user with resubmit button in no branch", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const rejectUpdate: TelegramUpdate = {
      update_id: 36,
      callback_query: {
        id: "cb-no-vip",
        from: { id: 222222, first_name: "Mod", username: "mod_vip" },
        message: {
          message_id: 208,
          chat: { id: -100999888777, type: "supergroup" },
          text: `📥 YÊU CẦU DUYỆT VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "no:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(rejectUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "editMessageText",
      "sendMessage",
      "answerCallbackQuery",
    ]);
    expect(String(calls[0]?.body.text).split("\n").at(-1)).toBe(
      "Trạng thái: ❌ ĐÃ TỪ CHỐI bởi Mod (@mod_vip)",
    );
    expect(calls[0]?.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect(calls[1]?.body.chat_id).toBe(500);
    const kb = calls[1]?.body.reply_markup as { inline_keyboard: Array<Array<Record<string, string>>> };
    expect(kb.inline_keyboard.flat().some((b) => b.callback_data === "submit:vip")).toBe(true);
    expect(kb.inline_keyboard.flat().some((b) => b.url === testEnv.ADMIN_CONTACT_URL)).toBe(true);
  });

  it("isolates DM 403 in no branch: still marks card rejected and answers callback reporting user blocked bot", async () => {
    const logs: string[] = [];
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "sendMessage" && body.chat_id === 500) {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 403,
            description: "Forbidden: bot was blocked by the user",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const rejectUpdate: TelegramUpdate = {
      update_id: 37,
      callback_query: {
        id: "cb-no-403",
        from: { id: 222222, first_name: "Mod" },
        message: {
          message_id: 209,
          chat: { id: -100999888777, type: "supergroup" },
          photo: [{ file_id: "img_no", width: 600, height: 400 }],
          caption: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "no:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(rejectUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "editMessageCaption",
      "sendMessage",
      "answerCallbackQuery",
    ]);
    expect(String(calls[0]?.body.caption)).toContain("Trạng thái: ❌ ĐÃ TỪ CHỐI bởi Mod");
    expect(calls[2]?.body.show_alert).toBe(true);
    expect(String(calls[2]?.body.text)).toMatch(/chặn bot|403/i);
    // Ensure outer top-level catch was NOT triggered
    expect(logs.some((l) => l.includes("Unhandled webhook error"))).toBe(false);
  });

  it("redacts BOT_TOKEN and WEBHOOK_SECRET from logged errors on network failures", async () => {
    const logs: string[] = [];
    const failingFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : String(input);
      throw new Error(`Network failure calling ${url} with secret ${TEST_WEBHOOK_SECRET}`);
    };

    const update: TelegramUpdate = {
      update_id: 38,
      message: {
        message_id: 300,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        text: "/start",
      },
    };

    const res = await handleRequest(makeWebhookRequest(update, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl: failingFetch,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(logs.length).toBeGreaterThan(0);
    for (const log of logs) {
      expect(log).not.toContain(TEST_BOT_TOKEN);
      expect(log).not.toContain(TEST_WEBHOOK_SECRET);
    }
  });

  it("redacts bare trimmed BOT_TOKEN even when env.BOT_TOKEN has surrounding whitespace", async () => {
    const logs: string[] = [];
    const failingFetch: typeof fetch = async () => {
      throw new Error(`Upstream failure for token ${TEST_BOT_TOKEN}`);
    };

    const update: TelegramUpdate = {
      update_id: 39,
      message: {
        message_id: 301,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        text: "/start",
      },
    };

    const res = await handleRequest(
      makeWebhookRequest(update, TEST_WEBHOOK_SECRET),
      { ...testEnv, BOT_TOKEN: `  ${TEST_BOT_TOKEN}\n` },
      { fetchImpl: failingFetch, logError: (msg) => logs.push(msg) },
    );
    expect(res.status).toBe(200);
    expect(logs.length).toBeGreaterThan(0);
    for (const log of logs) {
      expect(log).not.toContain(TEST_BOT_TOKEN);
    }
  });

  it("fails closed on Telegram InaccessibleMessage (date: 0) or empty card body without creating invite link", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const inaccessibleUpdate: TelegramUpdate = {
      update_id: 40,
      callback_query: {
        id: "cb-inaccessible",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 210,
          date: 0,
          chat: { id: -100999888777, type: "supergroup" },
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(inaccessibleUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
    expect(calls[0]?.body.show_alert).toBe(true);
    expect(calls.some((c) => c.method === "createChatInviteLink")).toBe(false);
  });

  it("accurately warns admin if revokeChatInviteLink fails after DM 403 and still posts group notice if answerCallbackQuery fails", async () => {
    const logs: string[] = [];
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "sendMessage" && body.chat_id === 500) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was blocked" }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "revokeChatInviteLink") {
        return new Response(
          JSON.stringify({ ok: false, error_code: 500, description: "Internal Server Error" }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "answerCallbackQuery") {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: query is too old" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const update: TelegramUpdate = {
      update_id: 41,
      callback_query: {
        id: "cb-revoke-fail",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 211,
          chat: { id: -100999888777, type: "supergroup" },
          text: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(update, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      now: fixedNow,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "revokeChatInviteLink",
      "answerCallbackQuery",
      "sendMessage",
    ]);
    expect(String(calls[3]?.body.text)).toMatch(/thất bại.*thủ công/i);
    expect(String(calls[3]?.body.text)).not.toContain("Đã thu hồi link mời");
    expect(calls[4]?.body.chat_id).toBe(-100999888777);
    expect(String(calls[4]?.body.text)).toMatch(/thất bại.*thủ công/i);
    expect(logs.some((l) => l.includes("Unhandled webhook error"))).toBe(false);
  });

  it("handles both editMessageCaption and editMessageReplyMarkup failures cleanly in ok branch (and message-not-modified on markup)", async () => {
    const logs: string[] = [];
    const { fetchImpl: failBothFetch, calls: failBothCalls } = createMockFetch((method) => {
      if (method === "editMessageCaption" || method === "editMessageReplyMarkup") {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message can't be edited" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const cardUpdate: TelegramUpdate = {
      update_id: 42,
      callback_query: {
        id: "cb-edit-both-fail",
        from: { id: 111111, first_name: "Boss" },
        message: {
          message_id: 212,
          chat: { id: -100999888777, type: "supergroup" },
          photo: [{ file_id: "img_ok", width: 800, height: 600 }],
          caption: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "ok:500",
      },
    };

    await handleRequest(makeWebhookRequest(cardUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl: failBothFetch,
      now: fixedNow,
      logError: (msg) => logs.push(msg),
    });
    expect(failBothCalls.map((c) => c.method)).toEqual([
      "createChatInviteLink",
      "sendMessage",
      "editMessageCaption",
      "editMessageReplyMarkup",
      "answerCallbackQuery",
    ]);
    expect(failBothCalls[4]?.body.show_alert).toBe(true);
    expect(String(failBothCalls[4]?.body.text)).toMatch(/chưa gỡ được nút/i);

    const { fetchImpl: notModMarkupFetch, calls: notModCalls } = createMockFetch((method) => {
      if (method === "editMessageCaption") {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: caption is too long" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "editMessageReplyMarkup") {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message is not modified" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    await handleRequest(makeWebhookRequest(cardUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl: notModMarkupFetch,
      now: fixedNow,
      logError: (msg) => logs.push(msg),
    });
    expect(String(notModCalls[4]?.body.text)).toMatch(/đã gỡ nút/i);
  });

  it("warns admin in no branch if both card edit and reply_markup removal fail, and handles JSON null Telegram responses as TelegramApiError", async () => {
    const logs: string[] = [];
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "editMessageText" || method === "editMessageReplyMarkup") {
        return new Response("null", { status: 502, headers: { "content-type": "application/json" } });
      }
      if (method === "sendMessage" && body.chat_id === 500) {
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return undefined;
    });

    const rejectUpdate: TelegramUpdate = {
      update_id: 43,
      callback_query: {
        id: "cb-no-edit-fail",
        from: { id: 222222, first_name: "Mod" },
        message: {
          message_id: 213,
          chat: { id: -100999888777, type: "supergroup" },
          text: `Card VIP\n\n${ADMIN_STATUS_PENDING}`,
        },
        data: "no:500",
      },
    };

    const res = await handleRequest(makeWebhookRequest(rejectUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual([
      "editMessageText",
      "editMessageReplyMarkup",
      "sendMessage",
      "answerCallbackQuery",
    ]);
    expect(calls[3]?.body.show_alert).toBe(true);
    expect(String(calls[3]?.body.text)).toMatch(/chưa gỡ được nút/i);
    expect(logs.some((l) => l.includes("Invalid JSON response from Telegram"))).toBe(true);
    expect(logs.some((l) => l.includes("Unhandled webhook error"))).toBe(false);
  });

  it("notifies user instead of staying silent if forwarding proof to admin review chat fails", async () => {
    const logs: string[] = [];
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "sendPhoto" && body.chat_id === testEnv.ADMIN_REVIEW_CHAT_ID) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    const proofUpdate: TelegramUpdate = {
      update_id: 44,
      message: {
        message_id: 80,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        photo: [{ file_id: "img_fail", width: 800, height: 600 }],
        reply_to_message: {
          message_id: 79,
          from: { id: 987654321, is_bot: true, first_name: "FunnelBot" },
          chat: { id: 500, type: "private" },
          text: "Gửi minh chứng\n\n[REF:VIP]",
        },
      },
    };

    const res = await handleRequest(makeWebhookRequest(proofUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["sendPhoto", "sendMessage"]);
    expect(calls[1]?.body.chat_id).toBe(500);
    expect(String(calls[1]?.body.text)).toMatch(/không chuyển được minh chứng/i);
    expect(logs.some((l) => l.includes("Unhandled webhook error"))).toBe(false);
  });
});

describe("Community Gatekeeper (/start vip, /post_community, deleteMessage group cleanup)", () => {
  it("opens VIP All-in-One screen directly on /start vip", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const startVipUpdate: TelegramUpdate = {
      update_id: 50,
      message: {
        message_id: 501,
        from: { id: 500, first_name: "Alice" },
        chat: { id: 500, type: "private" },
        text: "/start VIP",
      },
    };

    const res = await handleRequest(makeWebhookRequest(startVipUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("sendMessage");
    const kb = calls[0]?.body.reply_markup as { inline_keyboard: Array<Array<Record<string, string>>> };
    const buttons = kb.inline_keyboard.flat();
    expect(buttons).toHaveLength(5);
    expect(buttons[0]?.url).toBe(testEnv.LIVE_TRACK_RECORD_URL);
    expect(buttons[2]?.callback_data).toBe("submit:vip");
  });

  it("posts 1 message with 3 URL buttons to COMMUNITY_CHAT_ID when authorized admin runs /post_community in ADMIN_REVIEW_CHAT_ID", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const cmdUpdate: TelegramUpdate = {
      update_id: 51,
      message: {
        message_id: 502,
        from: { id: 111111, first_name: "Boss" },
        chat: { id: -100999888777, type: "supergroup" },
        text: "/post_community",
      },
    };

    const res = await handleRequest(makeWebhookRequest(cmdUpdate, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl,
    });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(["sendMessage", "sendMessage"]);
    expect(calls[0]?.body.chat_id).toBe(testEnv.COMMUNITY_CHAT_ID);
    const kb = calls[0]?.body.reply_markup as { inline_keyboard: Array<Array<Record<string, string>>> };
    const buttons = kb.inline_keyboard.flat();
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.url)).toEqual([
      "https://t.me/TestFunnelBot?start=vip",
      testEnv.LIVE_TRACK_RECORD_URL,
      testEnv.ADMIN_CONTACT_URL,
    ]);
    expect(calls[1]?.body.chat_id).toBe(-100999888777);
    expect(String(calls[1]?.body.text)).toContain("thành công");
  });

  it("denies /post_community for unauthorized users or missing ADMIN_USER_IDS (fail-closed) and handles 403 post errors cleanly", async () => {
    const { fetchImpl, calls } = createMockFetch();

    const unauthCmd: TelegramUpdate = {
      update_id: 52,
      message: {
        message_id: 503,
        from: { id: 999999, first_name: "Stranger" },
        chat: { id: -100999888777, type: "supergroup" },
        text: "/post_community",
      },
    };
    await handleRequest(makeWebhookRequest(unauthCmd, TEST_WEBHOOK_SECRET), testEnv, { fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.chat_id).toBe(-100999888777);
    expect(calls.some((c) => c.body.chat_id === testEnv.COMMUNITY_CHAT_ID)).toBe(false);

    // Bot lacks can_post_messages (403) in COMMUNITY_CHAT_ID -> reports error to admin group, returns 200
    const logs: string[] = [];
    const { fetchImpl: failPostFetch, calls: failPostCalls } = createMockFetch((method, body) => {
      if (method === "sendMessage" && body.chat_id === testEnv.COMMUNITY_CHAT_ID) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: need administrator rights" }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });
    const adminCmd: TelegramUpdate = {
      update_id: 53,
      message: {
        message_id: 504,
        from: { id: 111111, first_name: "Boss" },
        chat: { id: -100999888777, type: "supergroup" },
        text: "/post_community@TestFunnelBot",
      },
    };
    const res = await handleRequest(makeWebhookRequest(adminCmd, TEST_WEBHOOK_SECRET), testEnv, {
      fetchImpl: failPostFetch,
      logError: (msg) => logs.push(msg),
    });
    expect(res.status).toBe(200);
    expect(failPostCalls).toHaveLength(2);
    expect(failPostCalls[1]?.body.chat_id).toBe(-100999888777);
    expect(String(failPostCalls[1]?.body.text)).toMatch(/Không đăng được bài/i);
  });

  it("calls deleteMessage for group noise in COMMUNITY_CHAT_ID, ignores channels, and isolates delete errors", async () => {
    const logs: string[] = [];
    const { fetchImpl, calls } = createMockFetch((method, body) => {
      if (method === "deleteMessage" && body.message_id === 602) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message can't be deleted" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    // 1. Join service message in community supergroup -> deleteMessage
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 54,
          message: {
            message_id: 601,
            chat: { id: -100777666555, type: "supergroup" },
            new_chat_members: [{ id: 500, first_name: "Alice" }],
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl, logError: (msg) => logs.push(msg) },
    );

    // 2. Non-admin /start command in community supergroup -> deleteMessage (even if delete fails, still 200)
    const resFail = await handleRequest(
      makeWebhookRequest(
        {
          update_id: 55,
          message: {
            message_id: 602,
            from: { id: 500, first_name: "Alice" },
            chat: { id: -100777666555, type: "supergroup" },
            text: "/start",
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl, logError: (msg) => logs.push(msg) },
    );
    expect(resFail.status).toBe(200);

    // 3. Channel chat -> must NOT call deleteMessage
    await handleRequest(
      makeWebhookRequest(
        {
          update_id: 56,
          message: {
            message_id: 603,
            chat: { id: -100777666555, type: "channel" },
            text: "/start",
          },
        },
        TEST_WEBHOOK_SECRET,
      ),
      testEnv,
      { fetchImpl, logError: (msg) => logs.push(msg) },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe("deleteMessage");
    expect(calls[0]?.body).toEqual({ chat_id: -100777666555, message_id: 601 });
    expect(calls[1]?.method).toBe("deleteMessage");
    expect(calls[1]?.body).toEqual({ chat_id: -100777666555, message_id: 602 });
    expect(logs.some((l) => l.includes("Unhandled webhook error"))).toBe(false);
  });
});
