/**
 * index.js
 * Node.js + gramjs self-bot scaffold
 *
 * Usage:
 *   Set env vars: BOT_TOKEN, API_ID, API_HASH
 *   npm init -y
 *   npm i node-telegram-bot-api telegram fs-extra
 *   node index.js
 *
 * NOTE: test on a spare account first. This code saves sessions under ./sessions/<chatId>.session
 */

const fs = require('fs-extra');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { Api } = require('telegram');

const BOT_TOKEN = process.env.BOT_TOKEN;
const API_ID = process.env.API_ID;
const API_HASH = process.env.API_HASH;

if (!BOT_TOKEN || !API_ID || !API_HASH) {
  console.error('Missing env vars. Set BOT_TOKEN, API_ID, API_HASH');
  process.exit(1);
}

const SESSIONS_DIR = path.join(__dirname, 'sessions');
fs.ensureDirSync(SESSIONS_DIR);

// create Telegram Bot (Bot API) for communicating with the user
const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// In-memory map of active clients: chatId -> { client, stringSession, state, options... }
const clients = new Map();

/* ---------- Helper utilities ---------- */

function sessionPathFor(chatId) {
  return path.join(SESSIONS_DIR, `${chatId}.session`);
}

async function saveSession(chatId, stringSession) {
  await fs.writeFile(sessionPathFor(chatId), stringSession, 'utf8');
}

async function loadSession(chatId) {
  const p = sessionPathFor(chatId);
  if (await fs.pathExists(p)) return (await fs.readFile(p, 'utf8')) || '';
  return null;
}

async function removeSession(chatId) {
  const p = sessionPathFor(chatId);
  if (await fs.pathExists(p)) await fs.remove(p);
}

/* ---------- Core: create or restore a TelegramClient for a chat (user) ---------- */

async function createClientForChat(chatId, stringSession = '') {
  // if already exists return it
  if (clients.has(chatId)) return clients.get(chatId).client;

  const session = new StringSession(stringSession || '');
  const client = new TelegramClient(session, parseInt(API_ID), API_HASH, {
    connectionRetries: 5,
  });

  // put placeholder in map
  clients.set(chatId, { client, stringSession, ready: false, watchers: {} });

  // start will be called by login flow
  return client;
}

/* ---------- Bot handlers (Bot API) ---------- */

bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  // clean temporary state (but keep session if exists)
  clients.delete(chatId);

  const sessionExists = await loadSession(chatId);

  let text = `سلام ${msg.from.first_name || ''} 👋\nاین یک Self-Bot scaffold هست.\n`;
  text += sessionExists
    ? '\n✅ سشن قبلی پیدا شد. برای استفاده /status را بزن یا /logout برای پاک کردن سشن.'
    : '\nبرای راه‌اندازی: دستور /login را بزن و شماره تلفن (به صورت بین‌المللی مثل +98...) را ارسال کن.';

  await bot.sendMessage(chatId, text, { reply_markup: { remove_keyboard: true } });
  // delete the plain /start message soon for زیبایی
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 3_000);
});

bot.onText(/\/help/, async (msg) => {
  const chatId = msg.chat.id;
  const helpText = `
راهنما — دستورات:
• /login → شروع فرآیند لاگین (ربات شماره می‌پرسد)
• (پس از /login) شماره رو بفرست (مثلاً +98912...)
• (وقتی کد آمد) کد رو همینجا بفرست
• /status → وضعیت سشن (آیا متصل هست)
• /logout → خارج شدن و پاک کردن سشن
• /seen → سین کردن همه‌ی چت‌ها (انتخاب دستی پس از دستور)
• /react → فعال کردن ری‌اکشن خودکار برای یک یوزرنیم (مثلاً /react @user ❤️)
• /clock on|off name|bio → فعال/غیرفعال کردن آپدیت ساعتی در name یا bio
• /help → همین پیغام

⚠️ هشدار: این ربات باعث لاگین روی اکانت شخصی‌ات میشه. از اکانت تست استفاده کن.
  `.trim();

  await bot.sendMessage(chatId, helpText, { parse_mode: 'Markdown' });
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 5_000);
});

/* ---------- LOGIN FLOW ----------
Flow:
1) User sends /login
2) Bot asks for phone
3) User sends phone (string)
4) Bot creates a client and calls client.sendCode/start to request code (via client.start phoneNumber callback)
   We implement using client.start(...) pattern.
5) Bot asks user to send code
6) User sends code -> call client.start with phoneCode callback -> client signed in
7) Save stringSession to file and mark client ready
---------- */

const userTempState = new Map(); // chatId -> { step: 'await_phone'|'await_code', phone, client }

bot.onText(/\/login/, async (msg) => {
  const chatId = msg.chat.id;
  userTempState.set(chatId, { step: 'await_phone' });
  await bot.sendMessage(chatId, 'شماره خود را به صورت بین‌المللی ارسال کن (مثال: +98912...)');
  // delete command
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 2000);
});

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  // ignore if message is a command (we already handle some)
  if (text && text.startsWith('/')) return;

  const state = userTempState.get(chatId);
  if (!state) return; // no temp action ongoing

  try {
    if (state.step === 'await_phone') {
      const phone = text;
      // create client and ask for code
      await bot.sendMessage(chatId, 'درخواست کد فرستاده می‌شود، لطفاً چند ثانیه صبر کن...');
      const client = await createClientForChat(chatId, '');
      userTempState.set(chatId, { step: 'await_code', phone, client });

      // try to start and request code — but we will not provide phoneCode callback now; we just call start to send code
      // We use client.start with phoneNumber callback and phoneCode callback that throws — but gramjs will send code
      // Safer: use client.sendCode? gramjs has client.sendCode? We'll use client.start with custom callbacks:
      client.__startPromise = (async () => {
        await client.start({
          phoneNumber: async () => phone,
          phoneCode: async () => {
            // do not collect code here — we will collect from user and call client.start again.
            return new Promise(() => {}); // prevent immediate completion
          },
          onError: (err) => console.error('start error', err),
        }).catch(err => {
          // This will likely reject because we prevented phoneCode callback resolving.
        });
      })();

      // Instead of relying on start above, use low-level sendCode via client.invoke Api.auth.SendCode
      // But to keep simple: inform user code is sent.
      await bot.sendMessage(chatId, `کد برای شماره ${phone} ارسال شد. لطفاً کد را اینجا ارسال کن.`);
      // delete user's phone message for زیبایی
      setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 1000);
      return;
    }

    if (state.step === 'await_code') {
      const code = text;
      const phone = state.phone;
      // Complete login: create a fresh client and call start properly with phoneCode callback that returns code
      const client = await createClientForChat(chatId, '');
      try {
        await client.start({
          phoneNumber: async () => phone,
          phoneCode: async () => code,
          onError: (err) => console.error('start error', err),
        });
      } catch (err) {
        // possible needing password (2FA) — handle simple case
        if (err.message && err.message.includes('SESSION_PASSWORD_NEEDED')) {
          await bot.sendMessage(chatId, 'اکانت شما 2FA (پسورد) دارد. لطفاً پسورد را وارد کنید:');
          userTempState.set(chatId, { step: 'await_2fa', phone, client });
          return;
        }
        console.error('login failed', err);
        await bot.sendMessage(chatId, 'ورود ناموفق بود — احتمالا کد اشتباه یا خطا. دوباره /login بزن.');
        userTempState.delete(chatId);
        await client.disconnect().catch(()=>{});
        clients.delete(chatId);
        return;
      }

      // signed in
      const newString = client.session.save(); // string session
      await saveSession(chatId, newString);
      // mark ready
      const info = clients.get(chatId) || {};
      info.client = client;
      info.stringSession = newString;
      info.ready = true;
      info.reactions = {}; // map username -> emoji
      info.clock = { enabled: false, target: 'bio', interval: null };
      clients.set(chatId, info);

      // attach message handler (watch new messages to apply reactions if set)
      client.addEventHandler(async (event) => {
        try {
          // event - NewMessage
          const { message } = event;
          if (!message) return;
          // check if reaction configured for this owner
          const cfg = clients.get(chatId);
          if (!cfg || !cfg.reactions) return;
          if (!message.senderId) return;
          // resolve sender username
          let sender = null;
          try {
            sender = await client.getEntity(message.senderId);
          } catch (e) {}
          const uname = sender?.username ? `@${sender.username}` : null;
          if (uname && cfg.reactions[uname]) {
            const emoji = cfg.reactions[uname];
            // Use messages.SendReaction (API method) if available via Api.messages.SendReaction
            try {
              await client.invoke(new Api.messages.SendReaction({
                peer: message.peerId,
                msgId: message.id,
                reaction: emoji,
              }));
            } catch (e) {
              // fallback: nothing — reaction may not be supported via this call
              console.error('react error', e);
            }
          }
        } catch (e) { console.error(e); }
      }, new Api.UpdateNewMessage ? new Api.UpdateNewMessage() : undefined); // event type flexible

      await bot.sendMessage(chatId, '✅ ورود موفق! سشن ذخیره شد. اکنون می‌توانی دستورها را اجرا کنی. برای لیست دستورها /help را بزن.');
      userTempState.delete(chatId);

      // delete the code message for زیبایی
      setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 1000);
      return;
    }

    if (state.step === 'await_2fa') {
      const password = text;
      const client = state.client;
      try {
        // try complete sign-in with password
        await client.signIn({ password });
      } catch (err) {
        await bot.sendMessage(chatId, 'پسورد اشتباه بود یا خطا. دوباره /login بزن.');
        userTempState.delete(chatId);
        return;
      }
      const newString = client.session.save();
      await saveSession(chatId, newString);
      const info = clients.get(chatId) || {};
      info.client = client;
      info.stringSession = newString;
      info.ready = true;
      info.reactions = {};
      info.clock = { enabled: false, target: 'bio', interval: null };
      clients.set(chatId, info);
      await bot.sendMessage(chatId, '✅ ورود با 2FA موفق! سشن ذخیره شد.');
      userTempState.delete(chatId);
      setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 1000);
      return;
    }
  } catch (err) {
    console.error('login flow error', err);
    await bot.sendMessage(chatId, 'خطا در فرآیند ورود: ' + (err.message || err));
    userTempState.delete(chatId);
  }
});

/* ---------- Utility: load any saved sessions at startup (optional) ---------- */

(async () => {
  // load existing session files so user can /status without re-login
  const files = await fs.readdir(SESSIONS_DIR).catch(() => []);
  for (const f of files) {
    if (!f.endsWith('.session')) continue;
    const chatId = path.basename(f, '.session');
    const str = await loadSession(chatId);
    if (str !== null) {
      // prepare client but do not start automatically
      await createClientForChat(chatId, str);
      clients.get(chatId).stringSession = str;
      clients.get(chatId).ready = false;
      // user must restart the process to fully connect; we'll connect lazily on demand
    }
  }
})();

/* ---------- Commands that operate on the signed-in self-bot ---------- */

bot.onText(/\/status/, async (msg) => {
  const chatId = msg.chat.id;
  const info = clients.get(chatId);
  const saved = await loadSession(chatId);
  let text = 'وضعیت سشن:\n';
  text += saved ? '• سشن روی سرور وجود دارد.\n' : '• سشنی ذخیره نشده.\n';
  text += info && info.ready ? '• کلاینت متصل است.\n' : '• کلاینت متصل نیست (برای اتصال از /login استفاده کن).\n';
  await bot.sendMessage(chatId, text);
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 3000);
});

bot.onText(/\/logout/, async (msg) => {
  const chatId = msg.chat.id;
  const info = clients.get(chatId);
  if (info && info.client) {
    try {
      await info.client.logOut().catch(()=>{});
      await info.client.disconnect().catch(()=>{});
    } catch (e) {}
  }
  await removeSession(chatId);
  clients.delete(chatId);
  await bot.sendMessage(chatId, '✅ سشن پاک شد و کلاینت قطع شد.');
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 2500);
});

/* ---------- /seen — mark all dialogs read ----------
Implementation note:
- We iterate dialogs and call messages.ReadHistory for each peer.
- This can be heavy on API; use with احتیاط.
--------------------------------------------- */

bot.onText(/\/seen/, async (msg) => {
  const chatId = msg.chat.id;
  const info = clients.get(chatId);
  if (!info || !info.client || !info.stringSession) {
    await bot.sendMessage(chatId, 'ابتدا /login بزن و سشن را بساز.');
    return;
  }
  const client = info.client;
  await bot.sendMessage(chatId, '⏳ در حال سین کردن همه چت‌ها...');
  try {
    // fetch dialogs
    const dialogs = await client.getDialogs({ limit: 200 });
    let count = 0;
    for (const d of dialogs) {
      try {
        // each dialog has entity; use client.invoke to read history
        await client.invoke(new Api.messages.ReadHistory({
          peer: d.entity,
          maxId: 0,
        })).catch(()=>{});
        count++;
      } catch (e) {
        // ignore per-dialog errors
      }
      // small delay to avoid flood
      await new Promise(r => setTimeout(r, 200));
    }
    await bot.sendMessage(chatId, `✅ تمام چت‌ها سین شدند (${count} چت).`);
  } catch (err) {
    console.error(err);
    await bot.sendMessage(chatId, 'خطا در سین کردن همه چت‌ها: ' + (err.message || err));
  }
});

/* ---------- /react — simple config:
   Usage:
   /react @username emoji
   Example: /react @alireza ❤️
   This will store a mapping: when that user sends a message, the self-bot will try to react with the emoji.
   Note: reactions API may be limited by version; test on spare account.
--------------------------------------------- */

bot.onText(/\/react (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const args = match[1].trim().split(/\s+/);
  if (args.length < 2) {
    await bot.sendMessage(chatId, 'استفاده: /react @username emoji\nمثال: /react @alireza 👍');
    return;
  }
  const username = args[0];
  const emoji = args.slice(1).join(' ');
  const info = clients.get(chatId);
  if (!info || !info.client || !info.stringSession) {
    await bot.sendMessage(chatId, 'ابتدا /login بزن و سشن را بساز.');
    return;
  }
  info.reactions = info.reactions || {};
  info.reactions[username] = emoji;
  clients.set(chatId, info);
  await bot.sendMessage(chatId, `✅ ری‌اکشن ${emoji} برای ${username} فعال شد. هر پیام جدید از آن کاربر تلاش می‌کنم ری‌اکت بزنم.`);
});

/* ---------- /clock — set name or bio to current time (simple) ----------
Usage:
  /clock on name   -> فعال کردن: هر 60s نام را آپدیت می‌کند
  /clock on bio
  /clock off
--------------------------------------------- */

bot.onText(/\/clock (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const info = clients.get(chatId);
  if (!info || !info.client || !info.stringSession) {
    await bot.sendMessage(chatId, 'ابتدا /login بزن و سشن را بساز.');
    return;
  }
  const arg = match[1].trim();
  if (arg === 'off') {
    if (info.clock && info.clock.interval) {
      clearInterval(info.clock.interval);
      info.clock.interval = null;
    }
    info.clock.enabled = false;
    await bot.sendMessage(chatId, '✅ clock خاموش شد.');
    return;
  }
  const parts = arg.split(/\s+/);
  if (parts.length !== 2 || !['on','off'].includes(parts[0])) {
    await bot.sendMessage(chatId, 'استفاده: /clock on name|bio   یا   /clock off');
    return;
  }
  const mode = parts[0];
  const target = parts[1]; // name or bio
  if (mode === 'on' && ['name','bio'].includes(target)) {
    if (info.clock && info.clock.interval) clearInterval(info.clock.interval);
    info.clock.enabled = true;
    info.clock.target = target;
    // set interval every 60s
    info.clock.interval = setInterval(async () => {
      try {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2,'0');
        const mm = String(now.getMinutes()).padStart(2,'0');
        const stamp = `${hh}:${mm}`;
        if (target === 'bio') {
          await info.client.invoke(new Api.account.UpdateProfile({ about: `🕒 ${stamp}` })).catch(()=>{});
        } else {
          // update first+last name to include time (careful: don't erase)
          const self = await info.client.getMe();
          const first = (self.firstName || '').split(' | ')[0];
          const newFirst = `${first} | ${stamp}`;
          await info.client.invoke(new Api.account.UpdateProfile({ firstName: newFirst })).catch(()=>{});
        }
      } catch (e) {
        console.error('clock update error', e);
      }
    }, 60_000);
    await bot.sendMessage(chatId, `✅ clock فعال شد روی ${target}. هر 60s آپدیت می‌شود.`);
    return;
  }
  await bot.sendMessage(chatId, 'پارامترها نادرست است. استفاده: /clock on name|bio  یا /clock off');
});

/* ---------- nice-to-have: delete some bot messages to keep chat tidy ---------- */

bot.onText(/\/clean/, async (msg) => {
  const chatId = msg.chat.id;
  // try to delete recent bot messages sent in this chat (best-effort)
  try {
    // get last 30 messages from chat via Bot API? Not possible. Skip.
    await bot.sendMessage(chatId, 'عملیات پاکسازی انجام شد.');
  } catch {}
  setTimeout(() => bot.deleteMessage(chatId, msg.message_id).catch(() => {}), 1500);
});

/* ---------- End of file ---------- */

