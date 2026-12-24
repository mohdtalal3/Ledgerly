import {
  normalize,
  help,
  Confirmations,
  shortcut,
  report,
  prepare,
} from "./assistant";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState as loadAuthState,
  jidNormalizedUser,
  type WAMessage,
} from "baileys";
import qr from "qrcode-terminal";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_PROFILE_ID } from "../lib/constants";
import { parseOwners, allowed, extract, messageId, validate } from "./core";

process.umask(0o077);
function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw Error("Missing " + name + " in .env or .env.local");
  return value;
}
const owners = parseOwners(required("WHATSAPP_OWNER"));
const apiKey = required("OPEN_ROUTER");
const db = createClient(
  required("NEXT_PUBLIC_SUPABASE_URL"),
  required("SUPABASE_SERVICE_ROLE_KEY"),
  {
    auth: { persistSession: false, autoRefreshToken: false },
  },
);
const confirmations = new Confirmations();
async function choices(table: string) {
  const { data } = await db
    .from(table)
    .select("id,name")
    .eq("profile_id", DEFAULT_PROFILE_ID)
    .eq("is_archived", false)
    .throwOnError();
  return data;
}

async function handle(sender: string, text: string, id: string, time: number) {
  if (text.length > 500 || /^help$/i.test(text)) return help;
  if (/^cancel$/i.test(text)) {
    confirmations.cancel(sender);
    return "Draft cleared.";
  }
  if (/^confirm\b/i.test(text)) {
    const draft = confirmations.take(sender, text);
    if (!draft) return "No matching active confirmation. Nothing saved.";
    const { data } = await db.rpc("whatsapp_action", draft.args).throwOnError();
    return data === "saved" ? "Saved " + draft.description : String(data);
  }
  const [accounts, expense, income, settings] = await Promise.all([
    choices("accounts"),
    choices("expense_categories"),
    choices("income_sources"),
    db
      .from("app_settings")
      .select("default_currency,usd_to_pkr_rate,tax_percentage")
      .eq("profile_id", DEFAULT_PROFILE_ID)
      .single()
      .throwOnError(),
  ]);
  const catalog = { accounts, expense, income };
  if (/^list$/i.test(text))
    return Object.entries(catalog)
      .map(([k, v]) => k + ": " + v.map((i) => i.name).join(", "))
      .join("\n");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(time * 1000);
  const parsed =
    shortcut(text, catalog) ??
    (await extract(
      text,
      catalog,
      today,
      settings.data.default_currency,
      apiKey,
    ));
  const raw = normalize(parsed, text, today, settings.data.default_currency);
  const answer = await report(
    db,
    raw,
    catalog,
    today,
    Number(settings.data.usd_to_pkr_rate),
  );
  if (answer !== undefined) return answer;
  if (
    /\?|\b(how much|kitn[aiye]|balance|summary|report|total|what|show me)\b/i.test(
      text,
    )
  )
    return "No matching report. Nothing saved. " + help;
  const draft = prepare(
    raw,
    catalog,
    today,
    process.env.WHATSAPP_DEFAULT_ACCOUNT || "Cash",
    text,
    messageId(sender, id),
    Number(settings.data.tax_percentage),
  );
  if (draft) return confirmations.offer(sender, draft);
  if (
    /\b(transfer(?:red)?|loans?|lend|lent|udhar|qarz|repayment|tax payment|paid tax)\b/i.test(
      text,
    )
  )
    return "Nothing saved. " + help;
  const e = validate(
    raw,
    catalog,
    today,
    process.env.WHATSAPP_DEFAULT_ACCOUNT || "Cash",
    text,
  );
  if (!e) return "Nothing saved. " + help;
  const { data } = await db
    .rpc("whatsapp_record", {
      message_uuid: messageId(sender, id),
      account_uuid: e.account.id,
      label_uuid: e.label.id,
      kind: e.kind,
      amount: e.amount,
      currency_name: e.currency,
      entry_date: e.date,
      memo: e.description,
      taxable: e.taxable,
    })
    .throwOnError();
  if (data === "duplicate") return;
  if (data === "insufficient")
    return "Nothing saved. Insufficient balance in " + e.account.name + ".";
  if (data !== "saved") throw Error("Unexpected database response");
  return `Saved ${e.kind} · ${e.currency} ${e.amount} · ${e.label.name} · ${e.account.name} · ${e.date}`;
}

let queue = Promise.resolve();
async function connect() {
  const { state, saveCreds } = await loadAuthState(".whatsapp");
  const socket = makeWASocket({
    auth: state,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  socket.ev.on("creds.update", saveCreds);
  socket.ev.on(
    "connection.update",
    ({ connection, qr: code, lastDisconnect }) => {
      if (code) qr.generate(code, { small: true });
      if (connection === "open") {
        if (
          owners.some(
            (owner) =>
              jidNormalizedUser(socket.user?.id) === owner + "@s.whatsapp.net",
          )
        ) {
          console.error("Pair the dedicated spare number.");
          process.exit(1);
        }
        console.log("Ledgerly connected.");
      }
      if (connection === "close") {
        const status = (
          lastDisconnect?.error as { output?: { statusCode: number } }
        )?.output?.statusCode;
        if (
          status === DisconnectReason.loggedOut ||
          status === DisconnectReason.connectionReplaced
        ) {
          console.error(
            "Session ended. Check linked devices before restarting.",
          );
          process.exit(1);
        }
        setTimeout(connect, 5000);
      }
    },
  );
  async function receive(m: WAMessage) {
    const { key, message } = m;
    if (!key.id || !key.remoteJid || key.fromMe || !m.messageTimestamp) return;
    const remoteJidAlt =
      key.remoteJidAlt ||
      (key.remoteJid.endsWith("@lid")
        ? await socket.signalRepository.lidMapping.getPNForLID(key.remoteJid)
        : null);
    const sender = owners.find((owner) =>
      allowed({ ...key, remoteJidAlt }, owner),
    );
    if (!sender) return;
    const text = (
      message?.conversation || message?.extendedTextMessage?.text
    )?.trim();
    if (!text) return;
    const reply = await handle(
      sender,
      text,
      key.id,
      Number(m.messageTimestamp),
    ).catch((err) => {
      console.error(
        "Processing failed",
        err?.code ||
          (String(err?.message).match(/^OpenRouter \d+$/)?.[0] ??
            "Check configuration"),
      );
      return "Could not confirm saving. Check Ledgerly before resending.";
    });
    if (reply) await socket.sendMessage(key.remoteJid, { text: reply });
  }
  socket.ev.on("messages.upsert", ({ type, messages }) => {
    if (type !== "notify") return;
    for (const m of messages)
      queue = queue
        .then(() => receive(m))
        .catch(() => console.error("Could not send reply."));
  });
}
await connect();
