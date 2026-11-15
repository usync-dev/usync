import { describe, expect, it } from "vitest";
import type { IAuthConfig, IXMLParser } from "../types";
import { S3 } from "./s3";

function makeDrive(pages: unknown[]) {
  let index = 0;
  const fetchImpl: typeof fetch = async () => new Response("<ListBucketResult/>");
  const xmlParser: IXMLParser = { parse: () => pages[index++] };
  const authConfig: IAuthConfig = {
    authProvider: "password",
    user: "AKID",
    password: "secret",
    serverOptions: { endpoint: "https://s3.example", bucket: "bucket" },
  };
  return new S3(authConfig, { fetch: fetchImpl, xmlParser });
}

async function collectList(drive: S3) {
  const items: any[] = [];
  for await (const batch of drive.list()) items.push(...batch);
  return items;
}

describe("S3 list", () => {
  it("keeps string text values from the XML parser", async () => {
    // @violentmonkey/xml-parser returns all text as strings, so a key of "0"
    // must not be dropped and Size must become a number.
    const drive = makeDrive([
      {
        ListBucketResult: {
          Contents: { Key: "0", LastModified: "2026-09-15T17:29:48.000Z", Size: "8986" },
          CommonPrefixes: { Prefix: "1/" },
          NextContinuationToken: "2",
        },
      },
      {
        ListBucketResult: {
          Contents: [{ Key: "a.js", LastModified: "2026-09-15T17:29:48.000Z", Size: "0" }],
        },
      },
    ]);
    const items = await collectList(drive);
    expect(items).toEqual([
      expect.objectContaining({ id: "0", name: "0", kind: "file", size: 8986 }),
      expect.objectContaining({ id: "1", name: "1", kind: "folder", size: 0 }),
      expect.objectContaining({ id: "a.js", name: "a.js", kind: "file", size: 0 }),
    ]);
  });

  it("treats empty elements as empty strings", async () => {
    const drive = makeDrive([
      {
        ListBucketResult: {
          Contents: { Key: "b.js", LastModified: {}, Size: {} },
          NextContinuationToken: {},
        },
      },
    ]);
    const items = await collectList(drive);
    expect(items).toEqual([
      expect.objectContaining({ id: "b.js", kind: "file", size: 0, modifiedTime: "" }),
    ]);
  });
});
