export interface Env {
  BOT_TOKEN?: string;
  WEBHOOK_SECRET?: string;
  BOT_USERNAME?: string;
  COMMUNITY_CHAT_ID?: string;
  ADMIN_REVIEW_CHAT_ID?: string;
  ADMIN_USER_IDS?: string;
  VIP_GROUP_ID?: string;
  COMMUNITY_GROUP_URL?: string;
  GTC_REF_CODE?: string;
  GTC_REF_URL?: string;
  LIVE_TRACK_RECORD_URL?: string;
  TIKTOK_URL?: string;
  ADMIN_CONTACT_URL?: string;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

export interface TelegramPhotoSize {
  file_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramDocument {
  file_id: string;
  file_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  date?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  reply_to_message?: TelegramMessage;
  new_chat_members?: TelegramUser[];
  left_chat_member?: TelegramUser;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ForceReplyMarkup {
  force_reply: true;
  selective?: boolean;
  input_field_placeholder?: string;
}

export type ReplyMarkup = InlineKeyboardMarkup | ForceReplyMarkup;
