import { describe, expect, it } from "vitest";
import type { IAuthConfig, IXMLParser } from "../types";
import { WebDav } from "./webdav";

// Regression for https://github.com/violentmonkey/violentmonkey/issues/2674
// oCIS/OpenCloud/Nextcloud returns multiple <propstat> per <response>
// (one per status group, e.g. 200 OK + 404 for oc:has-preview), which is
// valid per RFC 4918. The XML parser yields object for single propstat and
// array for multiple, so propFind must normalize and merge 200-only props.

const MULTI_PROPSTAT_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:s="http://sabredav.org/ns" xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/</d:href>
    <d:propstat>
      <d:prop>
        <oc:name>Violentmonkey</oc:name>
        <d:displayname>Violentmonkey</d:displayname>
        <d:getetag>"etag-1"</d:getetag>
        <d:resourcetype><d:collection/></d:resourcetype>
        <d:getlastmodified>Tue, 15 Sep 2026 17:48:08 GMT</d:getlastmodified>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop>
        <oc:has-preview></oc:has-preview>
      </d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/example.user.js</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>example.user.js</d:displayname>
        <d:resourcetype></d:resourcetype>
        <d:getcontentlength>8986</d:getcontentlength>
        <d:getlastmodified>Tue, 15 Sep 2026 17:29:48 GMT</d:getlastmodified>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

function makeDrive(
  xml: string,
  baseUrl = "https://cloud.example/dav/spaces/SPACE-ID/_backups/Violentmonkey/",
  xmlParser?: IXMLParser,
) {
  const fetchImpl: typeof fetch = async () =>
    new Response(xml, {
      status: 207,
      headers: { "content-type": "application/xml" },
    });
  const authConfig: IAuthConfig = {
    authProvider: "password",
    user: "u",
    password: "p",
    serverOptions: { baseUrl },
  };
  return new WebDav(authConfig, { fetch: fetchImpl, xmlParser });
}

async function collectList(drive: WebDav, parent?: any) {
  const items: any[] = [];
  for await (const batch of drive.list(parent)) items.push(...batch);
  return items;
}

describe("WebDav propFind", () => {
  it("handles multiple propstat blocks per response (200 + 404)", async () => {
    const drive = makeDrive(MULTI_PROPSTAT_XML);
    const items = await collectList(drive);
    // Self collection is filtered out by list(), leaving the file.
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      name: "example.user.js",
      kind: "file",
      size: 8986,
    });
    // Listing with a non-matching parent keeps the self collection so we
    // can assert the folder was detected despite the extra 404 propstat.
    const all = await collectList(drive, { path: "other" });
    const folder = all.find((i) => i.kind === "folder");
    expect(folder).toMatchObject({ name: "Violentmonkey", kind: "folder" });
    // find() on the file must not throw either.
    const file = await drive.find({ path: "example.user.js" });
    expect(file.kind).toBe("file");
  });

  it("ignores 404-only props and prefers the 200 block", async () => {
    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/</d:href>
    <d:propstat>
      <d:prop><d:displayname>base</d:displayname><d:resourcetype><d:collection/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><oc:has-preview/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;
    const drive = makeDrive(xml);
    const all = await collectList(drive, { path: "other" });
    expect(all).toHaveLength(1);
    // 404-only prop must not leak into the merged result as displayname.
    expect(all[0]).toMatchObject({ name: "base", kind: "folder" });
  });

  it("treats missing resourcetype as file instead of throwing", async () => {
    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/</d:href>
    <d:propstat>
      <d:prop><d:displayname>base</d:displayname><d:resourcetype><d:collection/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/odd.js</d:href>
    <d:propstat>
      <d:prop><d:displayname>odd.js</d:displayname></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><d:getcontentlength>5</d:getcontentlength></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;
    const drive = makeDrive(xml);
    const items = await collectList(drive);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: "odd.js", kind: "file" });
  });

  it("coerces string text values from the XML parser", async () => {
    // @violentmonkey/xml-parser returns all text as strings, including numbers.
    const xmlParser = {
      parse: () => ({
        multistatus: {
          response: [
            {
              href: "/dav/spaces/SPACE-ID/_backups/Violentmonkey/",
              propstat: {
                status: "HTTP/1.1 200 OK",
                prop: { displayname: "base", resourcetype: { collection: {} } },
              },
            },
            {
              href: "/dav/spaces/SPACE-ID/_backups/Violentmonkey/0",
              propstat: {
                status: "HTTP/1.1 200 OK",
                prop: {
                  displayname: "0",
                  resourcetype: {},
                  getcontentlength: "8986",
                  getlastmodified: "Tue, 15 Sep 2026 17:29:48 GMT",
                },
              },
            },
          ],
        },
      }),
    };
    const drive = makeDrive("", undefined, xmlParser);
    const items = await collectList(drive);
    expect(items).toEqual([
      {
        id: "https://cloud.example/dav/spaces/SPACE-ID/_backups/Violentmonkey/0",
        name: "0",
        kind: "file",
        size: 8986,
        modifiedTime: "2026-09-15T17:29:48.000Z",
      },
    ]);
  });

  it("handles empty displayname, getcontentlength and getlastmodified", async () => {
    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/spaces/SPACE-ID/_backups/Violentmonkey/empty%20props.js</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname/>
        <d:resourcetype/>
        <d:getcontentlength/>
        <d:getlastmodified/>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;
    const drive = makeDrive(xml);
    const items = await collectList(drive);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      name: "empty props.js",
      kind: "file",
      size: 0,
      modifiedTime: "",
    });
  });

  // lighttpd adds `ns0:dt` attributes to some props.
  it("reads text from elements with attributes (lighttpd)", async () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:ns0="urn:uuid:c2f41010-65b3-11d1-a29f-00aa00c14882/">
<D:response>
<D:href>/dav/backups/</D:href>
<D:propstat>
<D:prop>
<D:getcontentlength>4096</D:getcontentlength><D:getcontenttype>httpd/unix-directory</D:getcontenttype><D:getetag>"4082396913"</D:getetag><D:getlastmodified ns0:dt="dateTime.rfc1123">Tue, 06 Oct 2026 16:14:05 GMT</D:getlastmodified><D:resourcetype><D:collection/></D:resourcetype></D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
</D:response>
<D:response>
<D:href>/dav/backups/file%40data.json</D:href>
<D:propstat>
<D:prop>
<D:getcontentlength ns0:dt="int">123</D:getcontentlength><D:getetag>"1234"</D:getetag><D:getlastmodified ns0:dt="dateTime.rfc1123">Wed, 07 Oct 2026 08:00:00 GMT</D:getlastmodified><D:resourcetype/></D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
</D:response>
</D:multistatus>`;
    const drive = makeDrive(xml, "https://dav.example/dav/backups/");
    const all = await collectList(drive, { path: "other" });
    expect(all).toEqual([
      {
        id: "https://dav.example/dav/backups/",
        name: "backups",
        kind: "folder",
        size: 0,
        modifiedTime: "2026-10-06T16:14:05.000Z",
      },
      {
        id: "https://dav.example/dav/backups/file%40data.json",
        name: "file@data.json",
        kind: "file",
        size: 123,
        modifiedTime: "2026-10-07T08:00:00.000Z",
      },
    ]);
  });
});
