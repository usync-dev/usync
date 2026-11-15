import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { parseXml, type ParseOptions, type XmlValue } from ".";

const parse = (xml: string, opts?: ParseOptions): Record<string, XmlValue> =>
  parseXml(xml, opts).node;

function record(v: XmlValue): Record<string, XmlValue> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error("expected object");
  }
  return v;
}

describe("parseXml", () => {
  describe("basic elements", () => {
    it("parses simple text element", () => {
      assert.deepEqual(parse("<name>hello</name>"), { name: "hello" });
    });

    it("keeps numeric text as a string", () => {
      assert.deepEqual(parse("<size>1234</size>"), { size: "1234" });
    });

    it("keeps zero as a string", () => {
      assert.deepEqual(parse("<size>0</size>"), { size: "0" });
    });

    it("parses empty element", () => {
      assert.deepEqual(parse("<empty/>"), { empty: {} });
      assert.deepEqual(parse("<empty></empty>"), { empty: {} });
    });

    it("parses nested elements", () => {
      assert.deepEqual(parse("<root><a>1</a><b>2</b></root>"), { root: { a: "1", b: "2" } });
    });
  });

  describe("attributes", () => {
    it("parses attributes with @ prefix", () => {
      assert.deepEqual(parse('<item id="42" name="foo"/>'), {
        item: { "@id": "42", "@name": "foo" },
      });
    });

    it("skips xmlns attributes", () => {
      const result = parse('<root xmlns="http://example.com"><child>ok</child></root>');
      assert.equal(record(result.root)["@xmlns"], undefined);
      assert.equal(record(result.root).child, "ok");
    });

    it("skips xmlns:prefix attributes", () => {
      const result = parse(
        '<s3:root xmlns:s3="http://s3.amazonaws.com/"><s3:child>ok</s3:child></s3:root>',
      );
      assert.equal(record(result.root)["@xmlns:s3"], undefined);
      assert.equal(record(result.root).child, "ok");
    });
  });

  describe("options", () => {
    it("ignores attributes when ignoreAttributes is true", () => {
      const result = parse('<item id="42"><name>foo</name></item>', { ignoreAttributes: true });
      assert.deepEqual(result, { item: { name: "foo" } });
    });

    it("preserves namespace prefixes when removeNSPrefix is false", () => {
      const result = parse('<D:root xmlns:D="DAV:"><D:child>text</D:child></D:root>', {
        removeNSPrefix: false,
      });
      assert.ok(record(result)["D:root"]);
      assert.equal(record(record(result)["D:root"])["D:child"], "text");
    });

    it("strips namespace prefixes by default", () => {
      const result = parse(
        '<D:multistatus xmlns:D="DAV:"><D:response>ok</D:response></D:multistatus>',
      );
      assert.ok(record(result).multistatus);
      assert.equal(record(record(result).multistatus).response, "ok");
    });
  });

  describe("arrays", () => {
    it("returns array for repeated sibling elements", () => {
      assert.deepEqual(parse("<root><item>a</item><item>b</item><item>c</item></root>"), {
        root: { item: ["a", "b", "c"] },
      });
    });

    it("does not wrap single element in array", () => {
      assert.deepEqual(parse("<root><item>a</item></root>"), { root: { item: "a" } });
    });
  });

  describe("XML declarations and comments", () => {
    it("strips XML declaration", () => {
      assert.deepEqual(parse('<?xml version="1.0" encoding="utf-8"?><root>ok</root>'), {
        root: "ok",
      });
    });

    it("strips comments", () => {
      assert.deepEqual(parse("<root><!-- comment --><child>text</child></root>"), {
        root: { child: "text" },
      });
    });
  });

  describe("warnings", () => {
    it("returns warnings for duplicate attributes", () => {
      const { warnings } = parseXml('<root id="a" id="b"/>');
      assert.ok(warnings.length > 0);
      assert.ok(warnings[0].message?.includes("Duplicate"));
    });

    it("returns empty string for empty input", () => {
      assert.deepEqual(parseXml(""), { node: {}, warnings: [] });
    });
  });

  describe("WebDAV PROPFIND response", () => {
    it("parses a real PROPFIND response", () => {
      const xml =
        '<?xml version="1.0" encoding="utf-8"?>\n' +
        '<D:multistatus xmlns:D="DAV:">\n' +
        "  <D:response>\n" +
        "    <D:href>/test/</D:href>\n" +
        "    <D:propstat>\n" +
        "      <D:prop>\n" +
        "        <D:displayname>Test</D:displayname>\n" +
        "        <D:resourcetype><D:collection/></D:resourcetype>\n" +
        "        <D:getlastmodified>Mon, 12 Jun 2023 10:00:00 GMT</D:getlastmodified>\n" +
        "      </D:prop>\n" +
        "      <D:status>HTTP/1.1 200 OK</D:status>\n" +
        "    </D:propstat>\n" +
        "  </D:response>\n" +
        "  <D:response>\n" +
        "    <D:href>/test/file.txt</D:href>\n" +
        "    <D:propstat>\n" +
        "      <D:prop>\n" +
        "        <D:displayname>file.txt</D:displayname>\n" +
        "        <D:getcontentlength>1234</D:getcontentlength>\n" +
        "        <D:getlastmodified>Mon, 12 Jun 2023 11:00:00 GMT</D:getlastmodified>\n" +
        "      </D:prop>\n" +
        "      <D:status>HTTP/1.1 200 OK</D:status>\n" +
        "    </D:propstat>\n" +
        "  </D:response>\n" +
        "</D:multistatus>";

      const result = parse(xml);
      const multistatus = record(result.multistatus);
      const response = multistatus.response;
      const items = !Array.isArray(response) ? (response ? [response] : []) : response;

      assert.equal(items.length, 2);

      const folder = record(items[0]);
      assert.equal(folder.href, "/test/");
      const fProp = record(record(folder.propstat).prop);
      assert.equal(fProp.displayname, "Test");
      assert.deepEqual(record(fProp.resourcetype).collection, {});
      assert.equal(
        new Date(String(fProp.getlastmodified)).toISOString(),
        "2023-06-12T10:00:00.000Z",
      );

      const file = record(items[1]);
      assert.equal(file.href, "/test/file.txt");
      const pProp = record(record(file.propstat).prop);
      assert.equal(pProp.displayname, "file.txt");
      assert.equal(pProp.getcontentlength, "1234");
    });
  });

  describe("S3 ListBucket response", () => {
    it("parses a real ListBucket response", () => {
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
        "<ListBucketResult>\n" +
        "  <Contents>\n" +
        "    <Key>photos/cat.jpg</Key>\n" +
        "    <LastModified>2023-06-12T10:00:00.000Z</LastModified>\n" +
        "    <Size>12345</Size>\n" +
        "  </Contents>\n" +
        "  <Contents>\n" +
        "    <Key>photos/dog.jpg</Key>\n" +
        "    <LastModified>2023-06-12T11:00:00.000Z</LastModified>\n" +
        "    <Size>67890</Size>\n" +
        "  </Contents>\n" +
        "  <CommonPrefixes>\n" +
        "    <Prefix>photos/cats/</Prefix>\n" +
        "  </CommonPrefixes>\n" +
        "  <NextContinuationToken>abc123</NextContinuationToken>\n" +
        "</ListBucketResult>";

      const result = parse(xml);
      const listResult = record(result.ListBucketResult);
      const contents = listResult.Contents;
      const items = !Array.isArray(contents) ? [contents] : contents;

      assert.equal(items.length, 2);
      assert.equal(record(items[0]).Key, "photos/cat.jpg");
      assert.equal(record(items[0]).Size, "12345");
      assert.equal(record(items[1]).Key, "photos/dog.jpg");

      assert.equal(record(listResult.CommonPrefixes).Prefix, "photos/cats/");
      assert.equal(listResult.NextContinuationToken, "abc123");
    });

    it("handles single Contents element (not array)", () => {
      const result = parse(
        "<ListBucketResult><Contents><Key>file.txt</Key><Size>100</Size></Contents></ListBucketResult>",
      );
      const contents = record(record(result).ListBucketResult).Contents;
      assert.equal(record(contents).Key, "file.txt");
      assert.equal(record(contents).Size, "100");
    });
  });

  describe("CDATA", () => {
    it("parses CDATA sections as text", () => {
      const result = parse("<root><![CDATA[hello <world>]]></root>");
      assert.equal(result.root, "hello <world>");
    });

    it("mixes CDATA with element children", () => {
      const result = parse("<root>before<![CDATA[<inner>]]><child>a</child></root>");
      assert.equal(record(result.root).child, "a");
    });
  });

  describe("entity references", () => {
    it("decodes named entities in text", () => {
      assert.equal(parse("<name>Tom &amp; Jerry</name>").name, "Tom & Jerry");
      assert.equal(parse("<text>a &lt; b &gt; c</text>").text, "a < b > c");
      assert.equal(parse("<text>it&apos;s &quot;quoted&quot;</text>").text, 'it\'s "quoted"');
    });

    it("decodes numeric character references in text", () => {
      assert.equal(parse("<text>&#39;</text>").text, "'");
      assert.equal(parse("<text>&#x27;</text>").text, "'");
      assert.equal(parse("<text>&#X27;</text>").text, "'");
    });

    it("decodes entities in attribute values", () => {
      const result = parse('<item id="a&amp;b" title="Tom&#39;s"/>');
      assert.equal(record(result.item)["@id"], "a&b");
      assert.equal(record(result.item)["@title"], "Tom's");
    });

    it("decodes entities in unquoted attribute values", () => {
      const result = parse("<item id=a&amp;b/>");
      assert.equal(record(result.item)["@id"], "a&b");
    });

    it("does not decode entities inside CDATA", () => {
      assert.equal(parse("<root><![CDATA[a &amp; b]]></root>").root, "a &amp; b");
    });

    it("keeps unknown and malformed entities as-is", () => {
      assert.equal(parse("<text>&foo;</text>").text, "&foo;");
      assert.equal(parse("<text>a & b</text>").text, "a & b");
    });

    it("decodes nested entities once", () => {
      assert.equal(parse("<text>&amp;amp;</text>").text, "&amp;");
    });

    it("decodes entities in numeric-looking text", () => {
      assert.equal(parse("<size>1&amp;2</size>").size, "1&2");
    });
  });

  describe("numeric-looking text", () => {
    it("is returned verbatim as a string", () => {
      for (const text of [
        "-42",
        "3.14",
        "0x8D4BCC2E4835CD0",
        "00123",
        "12345678901234567890",
        "Infinity",
        "-Infinity",
        "1e3",
        "-0",
        "1.50",
        "+1",
        ".5",
        "1.",
        "0b101",
      ]) {
        assert.equal(parse(`<v>${text}</v>`).v, text, text);
      }
    });
  });

  describe("DOCTYPE and prolog", () => {
    it("skips a DOCTYPE declaration", () => {
      const xml =
        '<?xml version="1.0"?>\n<!DOCTYPE note SYSTEM "note.dtd">\n<note><to>Tove</to></note>';
      const { node, warnings } = parseXml(xml);
      assert.deepEqual(node, { note: { to: "Tove" } });
      assert.deepEqual(warnings, []);
    });

    it("skips a DOCTYPE with an internal subset", () => {
      const xml =
        '<!DOCTYPE note [\n  <!ELEMENT note (to)>\n  <!ENTITY x "a>]b">\n]>\n<note><to>Tove</to></note>';
      assert.deepEqual(parse(xml), { note: { to: "Tove" } });
    });

    it("skips comments and processing instructions before the root", () => {
      const xml =
        '<?xml version="1.0"?><!-- c --><?xml-stylesheet href="a.xsl"?><!DOCTYPE r><r>ok</r>';
      assert.deepEqual(parse(xml), { r: "ok" });
    });

    it("warns on an unclosed DOCTYPE", () => {
      const { node, warnings } = parseXml("<!DOCTYPE r [");
      assert.deepEqual(node, {});
      assert.equal(warnings[0].message, "Unclosed DOCTYPE");
    });
  });

  describe("Object.prototype names", () => {
    it("handles child elements named after prototype properties", () => {
      assert.deepEqual(
        parse("<r><constructor>1</constructor><toString>a</toString><toString>b</toString></r>"),
        { r: { constructor: "1", toString: ["a", "b"] } },
      );
    });

    it("stores __proto__ as an own property", () => {
      const r = record(parse("<r><__proto__>x</__proto__></r>").r);
      assert.ok(Object.hasOwn(r, "__proto__"));
      assert.equal(Object.getPrototypeOf(r), Object.prototype);
      assert.deepEqual(Object.keys(r), ["__proto__"]);
    });

    it("does not report prototype attribute names as duplicates", () => {
      const { node, warnings } = parseXml('<r constructor="1" __proto__="2"/>');
      assert.deepEqual(warnings, []);
      assert.equal(record(node.r)["@constructor"], "1");
      assert.ok(Object.hasOwn(record(node.r), "@__proto__"));
    });
  });

  describe("empty input", () => {
    it("returns empty node for empty string", () => {
      assert.deepEqual(parse(""), {});
    });

    it("returns empty node for whitespace only", () => {
      assert.deepEqual(parse("   "), {});
    });
  });
});
