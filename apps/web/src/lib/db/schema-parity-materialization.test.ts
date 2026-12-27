import { expect, it } from "vitest";
import { orderParityModel } from "./schema-parity-materialization";

it("replays the PG18 NOT NULL collision in migration order without changing SQL", () => {
  const requests =
    'CREATE TABLE "advertising_campaign_capacity_requests" (created_transaction_id bigint NOT NULL);';
  const receipts = requests.replace("requests", "receipts");
  const index = "CREATE UNIQUE INDEX idx ON t (id);";
  const alter = "ALTER TABLE t ADD COLUMN name text;";
  const other = 'CREATE TABLE "t" (id bigint);';
  const raw = [receipts, other, requests, alter, index];
  const original = [...raw];
  const expected = [requests, other, receipts, index, alter];
  expect(orderParityModel(raw, "180007")).toEqual({
    ordered: expected,
    capacityTableOrderRestored: true,
  });
  expect(raw).toEqual(original);
  expect(orderParityModel(expected, "180007")).toEqual({
    ordered: expected,
    capacityTableOrderRestored: false,
  });
  expect(orderParityModel(raw, "170009").ordered).toEqual([
    receipts,
    other,
    requests,
    index,
    alter,
  ]);
  expect(orderParityModel([receipts, other], "180007").ordered).toEqual([
    receipts,
    other,
  ]);
});
