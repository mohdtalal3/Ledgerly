import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { DEFAULT_PROFILE_ID } from "../lib/constants";
import type { Catalog } from "./core";

export const help = [
  "Send one completed entry at a time:",
  "500 ka lunch Cash",
  "Received $200 freelancing Payoneer",
  "Transferred 5000 from HBL to Cash",
  "Ali ko 2000 udhar diye Cash se",
  "Ali returned 500 to Cash",
  "Paid 1000 tax from HBL at 5%",
  "Ask: balance · HBL balance · loans · tax · summary · recent · list",
  "Try: How much did I spend on food last month?",
  "Transfers (no fee), loans and tax require confirmation. Records only — no money moves.",
].join("\n");

export const reports = [
  "balance",
  "loans",
  "tax",
  "summary",
  "recent",
] as const;
export const actions = [
  "transfer",
  "lend",
  "repayment",
  "tax_payment",
] as const;
const money = (n: number, c = "PKR") =>
  c + " " + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const match = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const reportSchema = z.object({
  kind: z.enum(reports),
  account: z.string().default(""),
  person: z.string().default(""),
  label: z.string().default(""),
  start: z.string().default(""),
  date: z.string().default(""),
});
export function shortcut(text: string, catalog: Catalog) {
  const s = text.toLowerCase().trim().replace(/\?$/, "").trim();
  if (["balances", "total balance", "all balances", "balance"].includes(s))
    return { kind: "balance" };
  if (reports.some((r) => r === s)) return { kind: s };
  const asksPeople =
    /\b(?:kitn(?:e|ay|y|ey)\s+log(?:o|on|oun)?|kin kin logon|kon kon|kaun kaun)\b/.test(
      s,
    );
  const owedToMe =
    /\b(?:log(?:o|on|oun)?|kon|kaun)\s+n[ae]e?\b/.test(s) &&
    /\b(?:pais[ae]y?|pes[ae]y?|paysay|udhaar|udhar|qarz|loan)\b/.test(s) &&
    /\b(?:d[ae]i?n[ae]y?|denay|wap[ia]s|lotan[ae]y?)\b/.test(s);
  if (
    (asksPeople && owedToMe) ||
    /\b(?:how many people owe me|who owes me)\b/.test(s)
  )
    return { kind: "loans" };
  const account = catalog.accounts.find((a) =>
    [
      a.name.toLowerCase() + " balance",
      "balance " + a.name.toLowerCase(),
    ].includes(s),
  );
  if (account) return { kind: "balance", account: account.name };
}

export async function report(
  db: SupabaseClient,
  raw: unknown,
  catalog: Catalog,
  today: string,
  fx: number,
) {
  const query = reportSchema.safeParse(raw);
  if (!query.success) return;
  const q = query.data;
  const a = catalog.accounts.find((x) => match(x.name, q.account));
  if (q.account && !a) return "Unknown account. Send list.";
  if (q.kind === "recent") {
    let request = db
      .from("transactions")
      .select(
        "transaction_date,type,description,original_currency,original_amount,account_id",
      )
      .eq("profile_id", DEFAULT_PROFILE_ID)
      .is("deleted_at", null)
      .order("transaction_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(8);
    if (a) request = request.eq("account_id", a.id);
    const { data } = await request.throwOnError();
    return (
      data
        .map((t) =>
          [
            t.transaction_date,
            t.type,
            t.description,
            money(+t.original_amount, t.original_currency),
            catalog.accounts.find((x) => x.id === t.account_id)?.name,
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .join("\n") || "No transactions."
    );
  }
  if (q.kind === "summary") {
    const start = q.start || today.slice(0, 8) + "01",
      end = q.date || today;
    if (
      !z.string().date().safeParse(start).success ||
      !z.string().date().safeParse(end).success ||
      start > end ||
      end > today
    )
      return "Check the date range.";
    const { data } = await db
      .rpc("whatsapp_summary", {
        p_start: start,
        p_end: end,
        p_account: a?.id ?? null,
      })
      .throwOnError();
    const rows = (
      data as { label: string; kind: string; total: number }[]
    ).filter((r) => !q.label || match(r.label, q.label));
    if (
      q.label &&
      ![...catalog.expense, ...catalog.income].some((l) =>
        match(l.name, q.label),
      )
    )
      return "Unknown category or source. Send list.";
    const sum = (kind: string) =>
      rows.reduce((n, r) => n + (r.kind === kind ? +r.total : 0), 0);
    const income = sum("income"),
      spent = sum("expense");
    return [
      start +
        " – " +
        end +
        (a ? " · " + a.name : "") +
        (q.label ? " · " + q.label : ""),
      "Income " + money(income),
      "Expenses " + money(spent),
      "Net " + money(income - spent),
      ...rows.map((r) => r.kind + " · " + r.label + " " + money(+r.total)),
    ].join("\n");
  }
  if (q.kind === "balance") {
    const { data } = await db
      .from("account_balances")
      .select("id,name,current_balance,default_currency")
      .eq("profile_id", DEFAULT_PROFILE_ID)
      .eq("is_archived", false)
      .order("sort_order")
      .throwOnError();
    const rows = data.filter((r) => !a || r.id === a.id);
    const total = rows.reduce(
      (n, r) =>
        n + Number(r.current_balance) * (r.default_currency === "USD" ? fx : 1),
      0,
    );
    const lines = rows.map(
      (r) => r.name + " · " + money(+r.current_balance, r.default_currency),
    );
    if (!a)
      lines.unshift(
        "Total ≈ " + money(total) + " / " + money(total / fx, "USD"),
      );
    return lines.join("\n") || "Account unavailable.";
  }
  const groups = new Map<string, number>();
  for (let offset = 0; ; offset += 500) {
    const request =
      q.kind === "loans"
        ? db
            .from("loan_contact_balances")
            .select("id,name,outstanding_pkr")
            .eq("is_archived", false)
        : db
            .from("tax_liability_balances")
            .select("id,tax_percentage,amount_pkr,paid_pkr");
    const { data } = await request
      .eq("profile_id", DEFAULT_PROFILE_ID)
      .order("id")
      .range(offset, offset + 499)
      .throwOnError();
    for (const r of data) {
      const label = "name" in r ? r.name : r.tax_percentage + "%";
      const due =
        "name" in r
          ? +r.outstanding_pkr
          : Math.max(0, r.amount_pkr - r.paid_pkr);
      if (q.kind === "loans" && q.person && !match(label, q.person)) continue;
      groups.set(label, (groups.get(label) ?? 0) + due);
    }
    if (data.length < 500) break;
  }
  if (q.kind === "loans" && q.person && !groups.size)
    return "No loan contact found with that exact name.";
  const open = [...groups.values()].filter((v) => v > 0);
  const total = open.reduce((x, y) => x + y, 0);
  if (q.kind === "loans" && !q.person && !open.length)
    return "Nobody owes you money in Ledgerly.";
  const heading =
    q.kind === "tax"
      ? "Tax due"
      : q.person
        ? "Loans outstanding"
        : open.length === 1
          ? "1 person owes you"
          : open.length + " people owe you";
  return [
    heading + " · " + money(total),
    ...[...groups]
      .filter(([, v]) => v > 0 || q.person)
      .map(([name, v]) => name + " · " + money(v)),
  ].join("\n");
}

const actionSchema = z.object({
  kind: z.enum(actions),
  account: z.string(),
  destination: z.string(),
  person: z.string().trim().max(120),
  amount: z.number().positive().max(1e12),
  currency: z.enum(["PKR", "USD"]),
  date: z.string().date(),
  rate: z.number().min(-1).max(100),
});
export function prepare(
  raw: unknown,
  catalog: Catalog,
  today: string,
  fallback: string,
  text: string,
  id: string,
  defaultRate: number,
) {
  const result = actionSchema.safeParse(raw);
  if (!result.success) return;
  const e = result.data;
  const account = catalog.accounts.find((a) =>
    match(a.name, e.account || fallback),
  );
  const target = catalog.accounts.find((a) => match(a.name, e.destination));
  const loan = e.kind === "lend" || e.kind === "repayment";
  const tax = e.kind === "tax_payment";
  const numbers = text
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .match(/-?\d+(?:\.\d+)?%?/g);
  if (
    !account ||
    e.date > today ||
    !numbers?.some((n) => Number(n) === e.amount) ||
    Number(e.amount.toFixed(4)) !== e.amount
  )
    return;
  if (
    e.kind === "transfer" &&
    (!e.account ||
      !target ||
      target.id === account.id ||
      /fee|charges?|commission|%/i.test(text))
  )
    return;
  if (
    loan &&
    (!e.person || !text.toLowerCase().includes(e.person.toLowerCase()))
  )
    return;
  if (tax && e.currency !== "PKR") return;
  const rate = e.rate < 0 ? defaultRate : e.rate;
  const description = [
    e.kind.replace("_", " "),
    money(e.amount, e.currency),
    account.name,
    e.kind === "transfer" ? "→ " + target?.name : loan ? e.person : rate + "%",
    e.date,
  ].join(" · ");
  return {
    description,
    args: {
      p_id: id,
      p_kind: e.kind,
      p_account: account.id,
      p_target: target?.id ?? null,
      p_person: loan ? e.person : null,
      p_amount: e.amount,
      p_currency: e.currency,
      p_date: e.date,
      p_rate: tax ? rate : null,
    },
  };
}
type Draft = NonNullable<ReturnType<typeof prepare>>;
export class Confirmations {
  private pending = new Map<
    string,
    { code: string; expires: number; draft: Draft }
  >();
  offer(sender: string, draft: Draft) {
    const code = String(randomInt(100000, 1000000));
    this.pending.set(sender, { code, draft, expires: Date.now() + 300000 });
    return (
      draft.description +
      "\nRecord this in Ledgerly? Reply confirm " +
      code +
      " within 5 minutes or cancel."
    );
  }
  take(sender: string, text: string) {
    const current = this.pending.get(sender);
    if (
      !current ||
      !match(text, "confirm " + current.code) ||
      current.expires <= Date.now()
    )
      return;
    this.pending.delete(sender);
    return current.draft;
  }
  cancel(sender: string) {
    this.pending.delete(sender);
  }
}

// Calendar boundaries and defaults should not depend on the model doing arithmetic.
export function normalize(
  raw: unknown,
  text: string,
  today: string,
  currency: string,
) {
  if (!raw || typeof raw !== "object") return raw;
  const value: Record<string, unknown> = { ...raw };
  if (value.kind === "summary") {
    const month = today.slice(0, 8) + "01";
    const last = new Date(Date.parse(month) - 86400000)
      .toISOString()
      .slice(0, 10);
    if (
      /\b(last month|previous month|pichl[ae] mahin[ae]|pichl[ae] mehin[ae])\b/i.test(
        text,
      )
    ) {
      value.start = last.slice(0, 8) + "01";
      value.date = last;
    } else if (/\b(this month|is mahin[ae]|is mehin[ae])\b/i.test(text)) {
      value.start = month;
      value.date = today;
    } else if (/\b(today|aaj|aj)\b/i.test(text))
      value.start = value.date = today;
    else if (/\b(yesterday|kal)\b/i.test(text))
      value.start = value.date = new Date(Date.parse(today) - 86400000)
        .toISOString()
        .slice(0, 10);
  }
  if (value.kind === "repayment" && !value.account && value.destination)
    value.account = value.destination;
  if (!value.currency)
    value.currency = /\$|\busd\b/i.test(text)
      ? "USD"
      : /\b(?:pkr|rs|rupees)\b/i.test(text)
        ? "PKR"
        : currency;
  return value;
}
