import { authorized, parseLine } from "@/lib/shortcut";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { handle } from "@/whatsapp/handle";
import { messageId } from "@/whatsapp/core";

export const maxDuration = 45;
function respond(reply: string, ack = false, status = 200) {
  return Response.json(
    { reply, receipt: ack ? "processed" : "pending" },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(request: Request) {
  if (
    !authorized(
      request.headers.get("authorization"),
      process.env.LEDGERLY_SHORTCUT_TOKEN,
    )
  )
    return respond(
      "Check the Ledgerly Shortcut token. Entry still queued.",
      false,
      401,
    );
  const key = process.env.OPEN_ROUTER;
  if (!key)
    return respond(
      "OpenRouter is not configured. Entry still queued.",
      false,
      503,
    );
  if (Number(request.headers.get("content-length")) > 16000)
    return respond("Entry too long.", false, 413);
  const body = await request.json().catch(() => null);
  const item = parseLine(body?.entry);
  if (!item)
    return respond(
      "Invalid queue line or device clock. Check the queue file.",
      false,
      400,
    );
  try {
    const db = getSupabaseAdmin();
    const sender = "iphone-shortcut";
    const { data } = await db
      .from("transactions")
      .select("id")
      .eq("id", messageId(sender, item.id))
      .maybeSingle()
      .throwOnError();
    if (data) return respond("Already recorded in Ledgerly.", true);
    const reply = await handle(db, key, sender, item.text, item.id, item.time);
    return respond(reply ?? "Already recorded in Ledgerly.", true);
  } catch {
    return respond(
      "Could not verify the result. Run sync to retry this same entry.",
      false,
      503,
    );
  }
}
