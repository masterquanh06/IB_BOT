import { describe, expect, it } from "vitest";
import {
  ADMIN_STATUS_PENDING,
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
  parseBotIdFromToken,
  parseForceReplyTag,
  parseStartPayload,
  safeUrl,
  shouldDeleteGroupNoise,
  truncateText,
} from "../src/bot-logic";
import {
  TelegramApiError,
  isMessageNotModifiedError,
  redactSecrets,
} from "../src/telegram";
import type { Env, TelegramMessage, TelegramUser } from "../src/types";

const baseEnv: Env = {
  BOT_TOKEN: "987654321:TEST_TOKEN_DO_NOT_USE",
  WEBHOOK_SECRET: "test-secret",
  BOT_USERNAME: "TestFunnelBot",
  COMMUNITY_CHAT_ID: "-100777666555",
  ADMIN_REVIEW_CHAT_ID: "-100999888777",
  ADMIN_USER_IDS: "111111, 222222",
  VIP_GROUP_ID: "-100111222333",
  COMMUNITY_GROUP_URL: "https://t.me/community_test",
  GTC_REF_CODE: "GTC-IB-999",
  GTC_REF_URL: "https://gtc.example.com/register?ib=999",
  LIVE_TRACK_RECORD_URL: "https://track.example.com/pnl",
  TIKTOK_URL: "https://www.tiktok.com/@recap_test",
  ADMIN_CONTACT_URL: "https://t.me/admin_test",
};

describe("escapeHtml & text utilities", () => {
  it("escapes HTML special characters against injection", () => {
    expect(escapeHtml(`<script>alert("xss")</script> & <b>bold</b>`)).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;",
    );
  });

  it("truncates safely by Unicode code points without splitting emoji", () => {
    const input = "🔥✅🚀🎯💎";
    expect(truncateText(input, 3)).toBe("🔥✅…");
    expect(truncateText(input, 5)).toBe(input);
    expect(truncateText("abcdef", 0)).toBe("");
  });

  it("validates allowed URL protocols only and rejects whitespace/control chars or hostless tg: URIs", () => {
    expect(safeUrl("https://t.me/abc")).toBe("https://t.me/abc");
    expect(safeUrl("http://example.com")).toBe("http://example.com");
    expect(safeUrl("tg://resolve?domain=test")).toBe("tg://resolve?domain=test");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,hi")).toBeNull();
    expect(safeUrl("https://t.me/my group")).toBeNull();
    expect(safeUrl("https://t.me/abc\ndef")).toBeNull();
    expect(safeUrl("tg:foo")).toBeNull();
    expect(safeUrl("not-a-url")).toBeNull();
    expect(safeUrl("   ")).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
  });

  it("parses bot id from BOT_TOKEN safely", () => {
    expect(parseBotIdFromToken("123456:ABC_xyz")).toBe(123456);
    expect(parseBotIdFromToken("invalid")).toBeUndefined();
    expect(parseBotIdFromToken("0:ABC")).toBeUndefined();
    expect(parseBotIdFromToken(undefined)).toBeUndefined();
  });
});

describe("parseStartPayload", () => {
  it("matches /start and deep link payloads case-insensitively", () => {
    expect(parseStartPayload("/start")).toEqual({ matched: true, payload: "" });
    expect(parseStartPayload("/START")).toEqual({ matched: true, payload: "" });
    expect(parseStartPayload("/Start web")).toEqual({ matched: true, payload: "web" });
    expect(parseStartPayload("/start web")).toEqual({ matched: true, payload: "web" });
    expect(parseStartPayload("/start tiktok")).toEqual({ matched: true, payload: "tiktok" });
    expect(parseStartPayload("/start@MyFunnelBot web")).toEqual({ matched: true, payload: "web" });
    expect(parseStartPayload("  /start@MyFunnelBot  ")).toEqual({ matched: true, payload: "" });
  });

  it("does not match non-start messages or prefix lookalikes", () => {
    expect(parseStartPayload("/starter")).toEqual({ matched: false });
    expect(parseStartPayload("/start_now")).toEqual({ matched: false });
    expect(parseStartPayload("xin chao /start")).toEqual({ matched: false });
    expect(parseStartPayload(undefined)).toEqual({ matched: false });
  });
});

describe("parseForceReplyTag", () => {
  it("matches [REF:VIP] only from genuine bot ForceReply messages", () => {
    const botReplyVip: TelegramMessage = {
      message_id: 10,
      from: { id: 987654321, is_bot: true, first_name: "Bot" },
      chat: { id: 500, type: "private" },
      text: "Vui lòng gửi ảnh minh chứng.\n\n[REF:VIP]  ",
    };

    expect(parseForceReplyTag(botReplyVip, 987654321)).toBe(true);
    expect(parseForceReplyTag(botReplyVip)).toBe(true);
  });

  it("rejects spoofed user replies, other bots, unknown tags, and middle-only tags", () => {
    const userSpoof: TelegramMessage = {
      message_id: 12,
      from: { id: 500, is_bot: false, first_name: "Spoofer" },
      chat: { id: 500, type: "private" },
      text: "[REF:VIP]",
    };
    const otherBot: TelegramMessage = {
      message_id: 13,
      from: { id: 12345, is_bot: true, first_name: "OtherBot" },
      chat: { id: 500, type: "private" },
      text: "[REF:VIP]",
    };
    const unknownTag: TelegramMessage = {
      message_id: 14,
      from: { id: 987654321, is_bot: true, first_name: "Bot" },
      chat: { id: 500, type: "private" },
      text: "Gửi minh chứng\n\n[REF:OLD]",
    };
    const middleTagOnly: TelegramMessage = {
      message_id: 15,
      from: { id: 987654321, is_bot: true, first_name: "Bot" },
      chat: { id: 500, type: "private" },
      text: "[REF:VIP] extra trailing text",
    };

    expect(parseForceReplyTag(userSpoof, 987654321)).toBe(false);
    expect(parseForceReplyTag(otherBot, 987654321)).toBe(false);
    expect(parseForceReplyTag(unknownTag, 987654321)).toBe(false);
    expect(parseForceReplyTag(middleTagOnly, 987654321)).toBe(false);
    expect(parseForceReplyTag(undefined, 987654321)).toBe(false);
  });
});

describe("callback_data codec (<= 64 bytes)", () => {
  it("encodes and decodes all valid actions within 64 UTF-8 bytes", () => {
    const actions = [
      { type: "menu" as const, screen: "main" as const },
      { type: "menu" as const, screen: "vip" as const },
      { type: "submit" as const },
      { type: "decision" as const, decision: "ok" as const, userId: 9007199254740991 },
      { type: "decision" as const, decision: "no" as const, userId: 123456789 },
    ];

    for (const action of actions) {
      const encoded = encodeCallbackData(action);
      expect(new TextEncoder().encode(encoded).byteLength).toBeLessThanOrEqual(64);
      expect(decodeCallbackData(encoded)).toEqual(action);
    }
  });

  it("rejects invalid userId on encode and malformed/oversized strings on decode", () => {
    expect(() =>
      encodeCallbackData({ type: "decision", decision: "ok", userId: 0 }),
    ).toThrow();
    expect(() =>
      encodeCallbackData({ type: "decision", decision: "ok", userId: -5 }),
    ).toThrow();
    expect(() =>
      encodeCallbackData({ type: "decision", decision: "ok", userId: 12.5 }),
    ).toThrow();

    expect(decodeCallbackData(undefined)).toBeNull();
    expect(decodeCallbackData("")).toBeNull();
    expect(decodeCallbackData("ok:legacy:12345")).toBeNull();
    expect(decodeCallbackData("ok:0")).toBeNull();
    expect(decodeCallbackData("ok:-10")).toBeNull();
    expect(decodeCallbackData("ok:abc")).toBeNull();
    expect(decodeCallbackData("menu:unknown")).toBeNull();
    expect(decodeCallbackData("submit:old")).toBeNull();
    expect(decodeCallbackData("a".repeat(65))).toBeNull();
  });
});

describe("isAdminAuthorized (100% fail-closed)", () => {
  it("authorizes only when both chat ID and numeric admin user ID match", () => {
    expect(isAdminAuthorized(-100999888777, 111111, baseEnv)).toBe(true);
    expect(isAdminAuthorized("-100999888777", 222222, baseEnv)).toBe(true);
    expect(isAdminAuthorized(-100999888777, 333333, baseEnv)).toBe(false);
    expect(isAdminAuthorized(-100000000000, 111111, baseEnv)).toBe(false);
  });

  it("fails closed (returns false) when ADMIN_USER_IDS is missing, empty, or invalid", () => {
    expect(
      isAdminAuthorized(-100999888777, 111111, {
        ADMIN_REVIEW_CHAT_ID: "-100999888777",
        ADMIN_USER_IDS: undefined,
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized(-100999888777, 111111, {
        ADMIN_REVIEW_CHAT_ID: "-100999888777",
        ADMIN_USER_IDS: "",
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized(-100999888777, 111111, {
        ADMIN_REVIEW_CHAT_ID: "-100999888777",
        ADMIN_USER_IDS: "   ,  ",
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized(-100999888777, 111111, {
        ADMIN_REVIEW_CHAT_ID: "-100999888777",
        ADMIN_USER_IDS: "abc, -5, 0",
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized(-100999888777, 111111, {
        ADMIN_REVIEW_CHAT_ID: "",
        ADMIN_USER_IDS: "111111",
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized("invalid-chat", 111111, {
        ADMIN_REVIEW_CHAT_ID: "invalid-chat",
        ADMIN_USER_IDS: "111111",
      }),
    ).toBe(false);

    expect(
      isAdminAuthorized(0, 111111, {
        ADMIN_REVIEW_CHAT_ID: "0",
        ADMIN_USER_IDS: "111111",
      }),
    ).toBe(false);
  });
});

describe("isAlreadyProcessed & anti-self-lock footer", () => {
  const sampleUser: TelegramUser = {
    id: 777,
    first_name: "Khách <VIP>",
    username: "khachvip",
  };

  it("does NOT lock card when user types ĐÃ DUYỆT / ĐÃ TỪ CHỐI or forged status line inside proof note", () => {
    const caption = buildAdminReviewCaption({
      user: sampleUser,
      note: "ID GTC 12345\nĐÃ DUYỆT\nĐÃ TỪ CHỐI\nTrạng thái: ✅ ĐÃ DUYỆT bởi FakeAdmin",
      maxLength: 1024,
    });

    expect(caption).toContain("YÊU CẦU DUYỆT VIP");
    expect(caption.endsWith(`\n\n${ADMIN_STATUS_PENDING}`)).toBe(true);
    expect(isAlreadyProcessed(caption)).toBe(false);
  });

  it("replaces only the trailing status line on approve/reject and detects processed status on last line", () => {
    const pendingCard = buildAdminReviewCaption({
      user: sampleUser,
      note: "ID <123> & ĐÃ DUYỆT",
      maxLength: 1024,
    });
    // Simulate Telegram returning decoded plain text on callback_query.message.caption
    const plainCardFromTelegram = pendingCard
      .replace(/<\/?b>/g, "")
      .replace(/<\/?code>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"');

    expect(isAlreadyProcessed(plainCardFromTelegram)).toBe(false);

    const approved = buildUpdatedAdminCardText(
      plainCardFromTelegram,
      "approved",
      "Admin <Boss>\nInjectedLine",
      1024,
    );
    expect(approved).toContain("&lt;123&gt;");
    expect(approved).toContain("&lt;Boss&gt;");
    expect(approved).not.toContain(ADMIN_STATUS_PENDING);
    expect(approved.split("\n").at(-1)).toBe("Trạng thái: ✅ ĐÃ DUYỆT bởi Admin &lt;Boss&gt; InjectedLine");
    expect(isAlreadyProcessed(approved)).toBe(true);

    const rejected = buildUpdatedAdminCardText(plainCardFromTelegram, "rejected", "Mod (@mod1)", 1024);
    expect(rejected).not.toContain(ADMIN_STATUS_PENDING);
    expect(rejected.split("\n").at(-1)).toBe("Trạng thái: ❌ ĐÃ TỪ CHỐI bởi Mod (@mod1)");
    expect(isAlreadyProcessed(rejected)).toBe(true);
  });

  it("keeps caption within 1024 chars with intact status footer even for extreme user input", () => {
    const hugeNote = "<script>&\"".repeat(300);
    const caption = buildAdminReviewCaption({
      user: { id: 888, first_name: '"<>&'.repeat(50) },
      fileName: '"<>&'.repeat(50) + ".pdf",
      note: hugeNote,
      maxLength: 1024,
    });

    expect(caption.length).toBeLessThanOrEqual(1024);
    expect(caption).toContain("(chưa đặt username)");
    expect(caption).not.toContain("@undefined");
    expect(caption.endsWith(`\n\n${ADMIN_STATUS_PENDING}`)).toBe(true);
    expect(isAlreadyProcessed(caption)).toBe(false);

    const updated = buildUpdatedAdminCardText(caption, "approved", "SuperAdmin (@boss)", 1024);
    expect(updated.length).toBeLessThanOrEqual(1024);
    expect(isAlreadyProcessed(updated)).toBe(true);

    const blankFileCaption = buildAdminReviewCaption({
      user: sampleUser,
      fileName: "   \n  ",
      note: "ID 12345",
      maxLength: 1024,
    });
    expect(blankFileCaption).not.toContain("Tệp:");
  });
});

describe("telegram helpers: redactSecrets & isMessageNotModifiedError", () => {
  it("redacts whitespace-padded, uppercase-prefixed, and URL-encoded secrets without corrupting spaces", () => {
    expect(redactSecrets("Missing BOT_TOKEN configuration", ["   "])).toBe(
      "Missing BOT_TOKEN configuration",
    );
    expect(
      redactSecrets("Bare token 987654321:SECRET_ABC leaked", [" 987654321:SECRET_ABC \n"]),
    ).toBe("Bare token [REDACTED] leaked");
    const encodedToken = encodeURIComponent("987654321:SECRET_ABC");
    expect(redactSecrets(`Encoded ${encodedToken} leaked`, ["987654321:SECRET_ABC"])).toBe(
      "Encoded [REDACTED] leaked",
    );
    expect(redactSecrets("Error calling BOT987654321:ABC_xyz", [])).toBe(
      "Error calling bot[REDACTED]",
    );
  });

  it("requires HTTP 400 status for isMessageNotModifiedError", () => {
    expect(
      isMessageNotModifiedError(
        new TelegramApiError("editMessageText", 400, "Bad Request: message is not modified"),
      ),
    ).toBe(true);
    expect(
      isMessageNotModifiedError(
        new TelegramApiError("editMessageText", 500, "message is not modified"),
      ),
    ).toBe(false);
    expect(
      isMessageNotModifiedError(
        new TelegramApiError("editMessageText", 0, "message is not modified"),
      ),
    ).toBe(false);
  });
});

describe("extractProofMedia & formatUserDisplay", () => {
  it("selects highest resolution photo, document, text, or unsupported", () => {
    const photoMsg: TelegramMessage = {
      message_id: 1,
      chat: { id: 1, type: "private" },
      caption: "  ID 999  ",
      photo: [
        { file_id: "small", width: 90, height: 90 },
        { file_id: "huge", width: 1280, height: 960 },
        { file_id: "medium", width: 320, height: 240 },
      ],
    };
    expect(extractProofMedia(photoMsg)).toEqual({
      kind: "photo",
      fileId: "huge",
      userNote: "ID 999",
    });

    const docMsg: TelegramMessage = {
      message_id: 2,
      chat: { id: 1, type: "private" },
      document: { file_id: "doc_1", file_name: "bill.pdf" },
      caption: "Bill VIP Bot",
    };
    expect(extractProofMedia(docMsg)).toEqual({
      kind: "document",
      fileId: "doc_1",
      fileName: "bill.pdf",
      userNote: "Bill VIP Bot",
    });

    const textMsg: TelegramMessage = {
      message_id: 3,
      chat: { id: 1, type: "private" },
      text: "  GTC ID: 88888  ",
    };
    expect(extractProofMedia(textMsg)).toEqual({
      kind: "text",
      userNote: "GTC ID: 88888",
    });

    const stickerMsg: TelegramMessage = {
      message_id: 4,
      chat: { id: 1, type: "private" },
    };
    expect(extractProofMedia(stickerMsg)).toEqual({ kind: "unsupported" });
  });

  it("formats user display without @undefined and collapses newlines", () => {
    expect(formatUserDisplay({ id: 1, first_name: "An\nBinh", username: "anbinh" })).toBe(
      "An Binh (@anbinh)",
    );
    expect(formatUserDisplay({ id: 2, first_name: "Minh" })).toBe("Minh (chưa đặt username)");
    expect(formatUserDisplay(undefined)).toBe("Admin");
  });
});

describe("funnel screens & business copy", () => {
  it("buildMainScreen renders 3 main buttons in order", () => {
    const screen = buildMainScreen(baseEnv);
    const buttons = screen.replyMarkup.inline_keyboard.flat();
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.url).toBe(baseEnv.COMMUNITY_GROUP_URL);
    expect(buttons[1]?.callback_data).toBe("menu:vip");
    expect(buttons[2]?.url).toBe(baseEnv.TIKTOK_URL);
  });

  it("buildVipScreen puts LIVE_TRACK_RECORD_URL first, emphasizes free All-in-One VIP under GTC_REF_CODE, and separates new GTC vs IB transfer", () => {
    const screen = buildVipScreen(baseEnv);
    expect(screen.text).toMatch(/miễn phí/i);
    expect(screen.text).toMatch(/vip kèo/i);
    expect(screen.text).toMatch(/hoàn phí giao dịch|backcom/i);
    expect(screen.text).toMatch(/vip bot tự động/i);
    expect(screen.text).toContain("GTC-IB-999");
    expect(screen.text).toMatch(/1[\).].*(tạo|mở).*(tk|tài khoản).*gtc.*mới/i);
    expect(screen.text).toMatch(/2[\).].*chuyển ib.*gtc.*(cũ|đã có)/i);
    expect(screen.text).toContain(escapeHtml(baseEnv.GTC_REF_URL!));

    const buttons = screen.replyMarkup.inline_keyboard.flat();
    expect(buttons).toHaveLength(5);
    expect(buttons[0]?.url).toBe(baseEnv.LIVE_TRACK_RECORD_URL);
    expect(buttons[1]?.url).toBe(baseEnv.GTC_REF_URL);
    expect(buttons[2]?.callback_data).toBe("submit:vip");
    expect(buttons[3]?.url).toBe(baseEnv.ADMIN_CONTACT_URL);
    expect(buttons[4]?.callback_data).toBe("menu:main");
  });

  it("builds ForceReply prompt, unreplied guide, admin decision buttons, and approval/rejection DMs", () => {
    const frVip = buildForceReplyPrompt(baseEnv);
    expect(frVip.text.endsWith("[REF:VIP]")).toBe(true);
    expect(frVip.replyMarkup).toEqual({ force_reply: true, selective: true });

    const guide = buildUnrepliedGuideScreen();
    expect(guide.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data)).toEqual([
      "submit:vip",
    ]);

    const kb = buildAdminDecisionKeyboard(4242);
    expect(kb.inline_keyboard[0]?.map((b) => b.callback_data)).toEqual(["ok:4242", "no:4242"]);

    const dmOk = buildApprovalDmText("https://t.me/+abc123");
    expect(dmOk).toContain("https://t.me/+abc123");
    expect(dmOk).toMatch(/1 lần|24/i);

    const dmNo = buildRejectionDm(baseEnv);
    const dmNoButtons = dmNo.replyMarkup.inline_keyboard.flat();
    expect(dmNoButtons.some((b) => b.callback_data === "submit:vip")).toBe(true);
    expect(dmNoButtons.some((b) => b.url === baseEnv.ADMIN_CONTACT_URL)).toBe(true);
  });

  it("builds Community Gatekeeper post with 3 URL buttons, validates /post_community, and detects group noise", () => {
    expect(buildBotStartVipUrl("@TestFunnelBot")).toBe("https://t.me/TestFunnelBot?start=vip");
    expect(buildBotStartVipUrl("TestFunnelBot")).toBe("https://t.me/TestFunnelBot?start=vip");
    expect(buildBotStartVipUrl("bad name")).toBeNull();
    expect(buildBotStartVipUrl(undefined)).toBeNull();

    expect(isPostCommunityCommand("/post_community")).toBe(true);
    expect(isPostCommunityCommand("/POST_COMMUNITY@TestFunnelBot")).toBe(true);
    expect(isPostCommunityCommand("/post_community extra")).toBe(false);
    expect(isPostCommunityCommand("hello")).toBe(false);

    const post = buildCommunityPost(baseEnv);
    const postButtons = post.replyMarkup.inline_keyboard.flat();
    expect(postButtons).toHaveLength(3);
    expect(postButtons.every((b) => Boolean(b.url) && b.callback_data === undefined)).toBe(true);
    expect(postButtons[0]?.url).toBe("https://t.me/TestFunnelBot?start=vip");
    expect(postButtons[1]?.url).toBe(baseEnv.LIVE_TRACK_RECORD_URL);
    expect(postButtons[2]?.url).toBe(baseEnv.ADMIN_CONTACT_URL);
    expect(post.text).toContain("GTC-IB-999");

    // Group noise detection in COMMUNITY_CHAT_ID (group/supergroup only)
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 1,
          chat: { id: -100777666555, type: "supergroup" },
          new_chat_members: [{ id: 500, first_name: "Newbie" }],
        },
        baseEnv,
      ),
    ).toBe(true);
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 2,
          chat: { id: -100777666555, type: "group" },
          left_chat_member: { id: 500, first_name: "Leaver" },
        },
        baseEnv,
      ),
    ).toBe(true);
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 3,
          from: { id: 500, first_name: "Member" },
          chat: { id: -100777666555, type: "supergroup" },
          text: "/start@TestFunnelBot",
        },
        baseEnv,
      ),
    ).toBe(true);
    // Normal chat, admin command, channel post, or unrelated group must NOT be deleted
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 4,
          from: { id: 500, first_name: "Member" },
          chat: { id: -100777666555, type: "supergroup" },
          text: "Hello everyone",
        },
        baseEnv,
      ),
    ).toBe(false);
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 5,
          from: { id: 111111, first_name: "Admin" },
          chat: { id: -100777666555, type: "supergroup" },
          text: "/start",
        },
        baseEnv,
      ),
    ).toBe(false);
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 6,
          chat: { id: -100777666555, type: "channel" },
          text: "/start",
        },
        baseEnv,
      ),
    ).toBe(false);
    expect(
      shouldDeleteGroupNoise(
        {
          message_id: 7,
          from: { id: 500, first_name: "Member" },
          chat: { id: -100000000000, type: "supergroup" },
          text: "/start",
        },
        baseEnv,
      ),
    ).toBe(false);
  });
});
