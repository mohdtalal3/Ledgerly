import { handle } from "./handle";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState as loadAuthState,
  jidNormalizedUser,
  type WAMessage,
} from "baileys";
import qr from "qrcode-terminal";
import { createClient } from "@supabase/supabase-js";
import { parseOwners, allowed } from "./core";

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
      db,
      apiKey,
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
