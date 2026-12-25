import { expect, test, vi } from "vitest";
import { normalize, shortcut, prepare, saveAction } from "./assistant";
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
test("saves a valid transfer immediately using the original message ID", async () => {
  const rpc = vi.fn(() => ({ throwOnError: async () => ({ data: "saved" }) }));
  const action = make()!;
  const reply = await saveAction(
    { rpc } as unknown as Parameters<typeof saveAction>[0],
    action,
  );
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "whatsapp_action",
    expect.objectContaining({
      p_id: "msg",
      p_kind: "transfer",
      p_account: "1",
      p_target: "2",
    }),
  );
  expect(reply).toBe("Saved " + action.description);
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
