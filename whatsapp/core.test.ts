import { expect, test } from "vitest";
import { parseOwners, allowed, messageId, validate } from "./core";

test("only owner DMs, including linked identity, pass", () => {
  const remoteJidAlt = "92300@s.whatsapp.net";
  expect(allowed({ remoteJid: remoteJidAlt }, "92300")).toBe(true);
  expect(allowed({ remoteJid: "42@lid", remoteJidAlt }, "92300")).toBe(true);
  for (const remoteJid of ["42@g.us", "status@broadcast", "123@s.whatsapp.net"])
    expect(allowed({ remoteJid, remoteJidAlt }, "92300")).toBe(false);
  expect(allowed({ remoteJid: remoteJidAlt, fromMe: true }, "92300")).toBe(
    false,
  );
});

test("delivery retries use the same UUID", () => {
  expect(messageId("123", "A")).toBe(messageId("123", "A"));
  expect(messageId("123", "B")).not.toBe(messageId("123", "A"));
});

test("requires real labels, dates, accounts and explicit amounts", () => {
  const catalog = {
    accounts: [{ id: "1", name: "Cash" }],
    expense: [{ id: "2", name: "Food" }],
    income: [{ id: "3", name: "Salary" }],
  };
  const raw = {
    kind: "expense",
    amount: 1500,
    currency: "PKR",
    account: "",
    label: "Food",
    description: "Lunch",
    date: "2026-12-24",
    taxable: false,
  };
  const parse = (overrides: Partial<typeof raw>) =>
    validate(
      { ...raw, ...overrides },
      catalog,
      raw.date,
      "Cash",
      "1,500 ka lunch",
    );
  expect(parse({})?.account.id).toBe("1");
  expect(parse({ kind: "income", label: "Salary" })?.label.id).toBe("3");
  for (const change of [
    { kind: "unclear" },
    { kind: "income" },
    { amount: 15 },
    { date: "2026-02-31" },
    { date: "2026-12-25" },
    { account: "Unknown" },
  ])
    expect(parse(change)).toBeUndefined();
});

test("both personal numbers can use the shared ledger", () => {
  const owners = parseOwners("+12025550101, 12025550102");
  for (const number of owners) {
    const remoteJid = number + "@s.whatsapp.net";
    expect(owners.find((owner) => allowed({ remoteJid }, owner))).toBe(number);
  }
  expect(owners).toEqual(["12025550101", "12025550102"]);
  expect(
    owners.some((owner) =>
      allowed({ remoteJid: "12025550100@s.whatsapp.net" }, owner),
    ),
  ).toBe(false);
  expect(messageId(owners[0], "A")).not.toBe(messageId(owners[1], "A"));
  expect(() => parseOwners("12025550101, *")).toThrow();
});
