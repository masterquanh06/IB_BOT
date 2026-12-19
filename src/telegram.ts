import type { InlineKeyboardMarkup, ReplyMarkup } from "./types";

const TELEGRAM_TIMEOUT_MS = 8000;

export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let result = text;
  for (const secret of secrets) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (!trimmed) continue;

    result = result.split(trimmed).join("[REDACTED]");
    if (secret !== trimmed) {
      result = result.split(secret).join("[REDACTED]");
    }
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      result = result.split(encoded).join("[REDACTED]");
    }
  }
  result = result.replace(/\/bot[^/\s"'`]+/gi, "/bot[REDACTED]");
  result = result.replace(/\bbot\d+:[A-Za-z0-9_-]+/gi, "bot[REDACTED]");
  return result;
}

export class TelegramApiError extends Error {
  readonly method: string;
  readonly status: number;
  readonly description: string;

  constructor(
    method: string,
    status: number,
    description: string,
    secrets: readonly (string | undefined)[] = [],
  ) {
    const safeDescription = redactSecrets(description, secrets);
    super(`Telegram API ${method} failed (${status}): ${safeDescription}`);
    this.name = "TelegramApiError";
    this.method = method;
    this.status = status;
    this.description = safeDescription;
  }
}

export function isMessageNotModifiedError(err: unknown): boolean {
  return (
    err instanceof TelegramApiError &&
    err.status === 400 &&
    err.description.toLowerCase().includes("message is not modified")
  );
}

interface TelegramApiResponse<T> {
  ok?: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

export interface TelegramClient {
  sendMessage(params: {
    chat_id: number | string;
    text: string;
    parse_mode?: "HTML";
    reply_markup?: ReplyMarkup;
    link_preview_options?: { is_disabled: boolean };
  }): Promise<unknown>;
  editMessageText(params: {
    chat_id: number | string;
    message_id: number;
    text: string;
    parse_mode?: "HTML";
    reply_markup?: InlineKeyboardMarkup;
    link_preview_options?: { is_disabled: boolean };
  }): Promise<unknown>;
  editMessageCaption(params: {
    chat_id: number | string;
    message_id: number;
    caption: string;
    parse_mode?: "HTML";
    reply_markup?: InlineKeyboardMarkup;
  }): Promise<unknown>;
  editMessageReplyMarkup(params: {
    chat_id: number | string;
    message_id: number;
    reply_markup: InlineKeyboardMarkup;
  }): Promise<unknown>;
  sendPhoto(params: {
    chat_id: number | string;
    photo: string;
    caption?: string;
    parse_mode?: "HTML";
    reply_markup?: InlineKeyboardMarkup;
  }): Promise<unknown>;
  sendDocument(params: {
    chat_id: number | string;
    document: string;
    caption?: string;
    parse_mode?: "HTML";
    reply_markup?: InlineKeyboardMarkup;
  }): Promise<unknown>;
  answerCallbackQuery(params: {
    callback_query_id: string;
    text?: string;
    show_alert?: boolean;
  }): Promise<unknown>;
  createChatInviteLink(params: {
    chat_id: number | string;
    member_limit: number;
    expire_date: number;
  }): Promise<{ invite_link: string }>;
  revokeChatInviteLink(params: {
    chat_id: number | string;
    invite_link: string;
  }): Promise<unknown>;
  deleteMessage(params: {
    chat_id: number | string;
    message_id: number;
  }): Promise<unknown>;
}

export function createTelegramClient(
  botToken: string,
  fetchImpl?: typeof fetch,
  extraSecrets: readonly (string | undefined)[] = [],
): TelegramClient {
  const transport: typeof fetch = fetchImpl ?? ((input, init) => fetch(input, init));
  const token = botToken.trim();
  const secrets = [botToken, token, ...extraSecrets];

  async function call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await transport(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new TelegramApiError(method, 0, msg, secrets);
    }

    let data: TelegramApiResponse<T>;
    try {
      const parsed = (await response.json()) as unknown;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("Non-object JSON payload");
      }
      data = parsed as TelegramApiResponse<T>;
    } catch {
      throw new TelegramApiError(method, response.status, "Invalid JSON response from Telegram", secrets);
    }

    if (!response.ok || data.ok !== true) {
      const status = typeof data.error_code === "number" ? data.error_code : response.status;
      const description =
        typeof data.description === "string" ? data.description : `HTTP ${response.status}`;
      throw new TelegramApiError(method, status, description, secrets);
    }

    return data.result as T;
  }

  return {
    sendMessage: (params) => call("sendMessage", params),
    editMessageText: (params) => call("editMessageText", params),
    editMessageCaption: (params) => call("editMessageCaption", params),
    editMessageReplyMarkup: (params) => call("editMessageReplyMarkup", params),
    sendPhoto: (params) => call("sendPhoto", params),
    sendDocument: (params) => call("sendDocument", params),
    answerCallbackQuery: (params) => call("answerCallbackQuery", params),
    createChatInviteLink: async (params) => {
      const result = await call<{ invite_link?: string }>("createChatInviteLink", params);
      if (!result?.invite_link) {
        throw new TelegramApiError(
          "createChatInviteLink",
          500,
          "Missing invite_link in Telegram response",
          secrets,
        );
      }
      return { invite_link: result.invite_link };
    },
    revokeChatInviteLink: (params) => call("revokeChatInviteLink", params),
    deleteMessage: (params) => call("deleteMessage", params),
  };
}
