import { expect, it } from "vitest";
import { fixturePdf } from "../evaluation/pdf-fixture";
import { extractPdf } from "./pdf-extractor";

const run = (input: Uint8Array) =>
  extractPdf(input, new AbortController().signal);
it("refuses non-PDF bytes and incomplete documents", async () => {
  for (const bytes of [Buffer.from("<html>"), fixturePdf().slice(0, 150)])
    await expect(run(bytes)).rejects.toMatchObject({ status: 422 });
});

it.runIf(process.env.VERIFY_BRAND_PDF === "1")(
  "runs selectable text through the isolated Poppler process",
  async () => {
    expect(await run(fixturePdf())).toHaveLength(6);
    expect(
      await run(
        fixturePdf([
          "Brand name: North",
          "Name: South",
          "NAME: North",
          "Target Audience: Designers",
          "Secret: omitted",
        ]),
      ),
    ).toEqual([
      { field: "name", options: ["North", "South"] },
      { field: "whoBuys", options: ["Designers"] },
    ]);
    for (const bytes of [
      fixturePdf([]),
      fixturePdf(["Unsupported document"]),
      Buffer.from("%PDF-1.7\ninvalid\n%%EOF"),
    ])
      await expect(run(bytes)).rejects.toMatchObject({ status: 422 });
  },
);
