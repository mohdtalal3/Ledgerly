import { expect, test, vi } from "vitest";
import { authorized, parseLine } from "./shortcut";
import { handle } from "../whatsapp/handle";

test("shortcut requires its own full bearer credential", () => {
  const secret = "x".repeat(64);
  expect(authorized(null, secret)).toBe(false);
  expect(authorized("Bearer " + secret, undefined)).toBe(false);
  expect(authorized("Bearer test", "test")).toBe(false);
  expect(authorized("Bearer " + secret + "y", secret)).toBe(false);
  expect(authorized("Bearer " + secret, secret)).toBe(true);
});
test("offline capture survives retries with Karachi date and stable transaction key", async () => {
  const line = "2025-01-01T01:02:03.456+05:00|83742157|500%20lunch";
  const capture = parseLine(line)!;
  expect(capture.text).toBe("500 lunch");
  expect(parseLine(line)).toEqual(capture);
  expect(parseLine(line.replace("83742157", "12345678"))?.id).not.toBe(
    capture.id,
  );
  const db = {
    from: vi.fn((table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        single: () => builder,
        throwOnError: () => ({
          data:
            table === "app_settings"
              ? {
                  default_currency: "PKR",
                  usd_to_pkr_rate: 280,
                  tax_percentage: 5,
                }
              : [{ id: "1", name: table === "accounts" ? "Cash" : "Food" }],
        }),
      };
      return builder;
    }),
    rpc: vi.fn((name: string, args: Record<string, unknown>) => ({
      name,
      args,
      throwOnError: () => ({ data: "saved" }),
    })),
  };
  vi.stubGlobal("fetch", async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              kind: "expense",
              account: "Cash",
              amount: 500,
              currency: "PKR",
              label: "Food",
              date: "2025-01-01",
              description: "Lunch",
              taxable: false,
            }),
          },
        },
      ],
    }),
  );
  try {
    for (let i = 0; i < 2; i++)
      await handle(
        db as unknown as Parameters<typeof handle>[0],
        "sample",
        "iphone-shortcut",
        capture.text,
        capture.id,
        capture.time,
      );
    const [first, second] = db.rpc.mock.calls;
    expect(first[1]).toMatchObject({ entry_date: "2025-01-01", amount: 500 });
    expect(second[1].message_uuid).toBe(first[1].message_uuid);
  } finally {
    vi.unstubAllGlobals();
  }
});
test("rejects malformed and future entries", () => {
  for (const value of [
    null,
    "bad",
    "2025-01-01T00:00:00Z|1|%ff",
    "2025-01-01T00:00:00Z|1|%20",
    "2999-12-31T01:02:03Z|1|hello",
  ])
    expect(parseLine(value)).toBeUndefined();
});
