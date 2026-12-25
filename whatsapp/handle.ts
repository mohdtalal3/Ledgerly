import {
  normalize,
  help,
  saveAction,
  shortcut,
  report,
  prepare,
} from "./assistant";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_PROFILE_ID } from "../lib/constants";
import { extract, messageId, validate } from "./core";

async function choices(db: SupabaseClient, table: string) {
  const { data } = await db
    .from(table)
    .select("id,name")
    .eq("profile_id", DEFAULT_PROFILE_ID)
    .eq("is_archived", false)
    .throwOnError();
  return data;
}

export async function handle(
  db: SupabaseClient,
  apiKey: string,
  sender: string,
  text: string,
  id: string,
  time: number,
) {
  if (text.length > 500 || /^help$/i.test(text)) return help;
  const [accounts, expense, income, settings] = await Promise.all([
    choices(db, "accounts"),
    choices(db, "expense_categories"),
    choices(db, "income_sources"),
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
  const action = prepare(
    raw,
    catalog,
    today,
    process.env.WHATSAPP_DEFAULT_ACCOUNT || "Cash",
    text,
    messageId(sender, id),
    Number(settings.data.tax_percentage),
  );
  if (action) return saveAction(db, action);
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
