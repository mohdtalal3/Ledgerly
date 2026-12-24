import { expect, test, vi } from "vitest";
import { normalize, shortcut, prepare, Confirmations } from "./assistant";
const catalog = {
  accounts: [
    { id: "1", name: "Cash" },
    { id: "2", name: "HBL" },
  ],
  expense: [],
  income: [],
};
const day = "2026-01-04";
const transfer = {
  kind: "transfer",
  account: "Cash",
  destination: "HBL",
  amount: 500,
  person: "",
  currency: "PKR",
  rate: -1,
  date: day,
};
const make = (overrides = {}, text = "Transfer 500 from Cash to HBL") =>
  prepare({ ...transfer, ...overrides }, catalog, day, "Cash", text, "msg", 5);
test("account shortcuts and calendar boundaries", () => {
  expect(shortcut("hbl balance?", catalog)).toEqual({
    kind: "balance",
    account: "HBL",
  });
  expect(
    normalize({ kind: "summary" }, "last month food?", day, "PKR"),
  ).toMatchObject({ start: "2025-12-01", date: "2025-12-31" });
  expect(
    normalize(
      { kind: "repayment", destination: "HBL", currency: "" },
      "Ali returned 500",
      day,
      "PKR",
    ),
  ).toMatchObject({ account: "HBL", currency: "PKR" });
});
test("confirmation is private, expires and works once", () => {
  const c = new Confirmations(),
    draft = make()!;
  const offer = () => c.offer("A", draft).match(/confirm \d+/)![0];
  const code = offer();
  expect(c.take("B", code)).toBeUndefined();
  expect(c.take("A", code)).toBe(draft);
  expect(c.take("A", code)).toBeUndefined();
  const next = offer();
  c.cancel("A");
  expect(c.take("A", next)).toBeUndefined();
  vi.useFakeTimers();
  try {
    const expired = offer();
    vi.advanceTimersByTime(300001);
    expect(c.take("A", expired)).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
test("reject invalid movements, fees, invented amounts and missing contacts", () => {
  expect(make({ destination: "Cash" })).toBeUndefined();
  expect(make({}, "500 transfer with fee")).toBeUndefined();
  expect(make({ amount: 123 })).toBeUndefined();
  expect(make({ kind: "lend", person: "Ali" })).toBeUndefined();
  expect(make({ kind: "tax_payment", currency: "USD" })).toBeUndefined();
  expect(make({ kind: "tax_payment" }, "paid 500 tax")?.args.p_rate).toBe(5);
  expect(
    make({ kind: "lend", person: "Ali" }, "Ali ko 500 udhar diye")?.args
      .p_person,
  ).toBe("Ali");
});

test("recognizes questions about people owing me money", () => {
  for (const text of [
    "Acha wo kitnay logo na paisay dainay hai mery",
    "Kitne logon ne paise dene hain?",
    "How many people owe me?",
  ])
    expect(shortcut(text, catalog)).toEqual({ kind: "loans" });
  expect(
    shortcut("Mujhe kitne logon ko paise dene hain?", catalog),
  ).toBeUndefined();
});
