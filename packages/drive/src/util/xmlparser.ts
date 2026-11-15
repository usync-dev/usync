import { parseXml } from "@usync/xml-parser";
import type { IXMLParser } from "../types";

interface XMLParserOptions {
  ignoreAttributes?: boolean;
  removeNSPrefix?: boolean;
}

/** Default parser; works without DOMParser (e.g. in service workers). Text values are strings. */
export class XMLParser implements IXMLParser {
  constructor(private options: XMLParserOptions = {}) {}

  parse(xml: string): any {
    return parseXml(xml, this.options).node;
  }
}
