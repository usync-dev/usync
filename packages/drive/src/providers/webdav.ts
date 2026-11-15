import type { ChildRef, EntryRef, IAuthConfig, IRemoteFile } from "../types";
import { b64encode } from "@usync/util";
import { XMLParser, simpleRequest, toArray, xmlText } from "../util";

import {
  AuthenticatedDriveBase,
  type DriveContext,
  type IRequestFunction,
  type ITypedRequestOptions,
  withDelay,
} from "./base";

function decodeName(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

interface IPropStat {
  status?: string;
  prop?: Record<string, any>;
}

function getResponseProp(item: any): Record<string, any> {
  // RFC 4918 allows multiple <propstat> per <response>, one per status group
  // (e.g. oCIS/Nextcloud returns 200 OK + 404 for oc:has-preview).
  // The XML parser yields object for single propstat, array for multiple,
  // so normalize and merge 200-only props, ignoring 404/403 blocks.
  const stats = toArray<IPropStat>(item?.["propstat"]);
  const ok = stats.filter((s) => String(s?.status ?? "").includes("200"));
  const sources = (ok.length ? ok : stats.slice(0, 1)).map((s) => s?.prop ?? {});
  return Object.assign({}, ...sources);
}

export interface IWebDavAuthInfo {
  anonymous?: boolean;
  user?: string;
  password?: string;
  serverOptions: {
    baseUrl: string;
    id?: string;
    name?: string;
    avatar?: string;
  };
}

export class WebDav extends AuthenticatedDriveBase {
  constructor(authConfig: IAuthConfig, context: DriveContext) {
    super(authConfig, context);
    let baseUrl = authConfig.serverOptions?.baseUrl as string;
    if (!baseUrl) throw new Error("baseUrl is required");
    if (!baseUrl.endsWith("/")) baseUrl += "/";
    this.baseUrl = baseUrl;
  }

  initRequest() {
    let request: IRequestFunction = <T>(url: string, options: ITypedRequestOptions) => {
      const { responseType, headers: inputHeaders, ...rest } = options;
      const headers = new Headers(inputHeaders);
      const { serverOptions = {}, user, password } = this.authConfig;
      if (serverOptions && !serverOptions.anonymous) {
        const auth = b64encode(new TextEncoder().encode(`${user}:${password}`));
        headers.set("authorization", `Basic ${auth}`);
      }
      if (url.startsWith("/")) url = `.${url}`;
      return simpleRequest(
        new URL(url, this.baseUrl),
        {
          // Bypass login CSRF protection in NextCloud by not sending cookies
          credentials: "omit",
          ...rest,
          headers,
        },
        this.context?.fetch,
      )[responseType]() as Promise<T>;
    };
    request = withDelay(request);
    return request;
  }

  async getAccount() {
    const { serverOptions = {} } = this.authConfig;
    this.account = {
      id: `${serverOptions.id || "webdav"}`,
      name: `${serverOptions.name || "WebDav"}`,
      avatar: `${serverOptions.avatar || ""}`,
    };
    return this.account;
  }

  private getWebDavPath(param: EntryRef | undefined, allowEmpty: boolean) {
    let path = param?.path || param?.id || "";
    if (path[0] === "/") path = path.slice(1);
    if (!path && !allowEmpty) throw new Error("Invalid path");
    return path;
  }

  private getFullUrl(url: string) {
    return new URL(url, this.baseUrl).href;
  }

  private normalizeUrl(url: string) {
    return url.replace(/\/+$/, "");
  }

  async mkdir(param: ChildRef) {
    const path = [this.getWebDavPath(param.parent, true), param.name].filter(Boolean).join("/");
    await this.request(path, {
      method: "MKCOL",
      responseType: "blob",
    });
    const item: IRemoteFile = {
      id: this.getFullUrl(path),
      name: param.name,
      size: 0,
      kind: "folder",
      modifiedTime: new Date().toISOString(),
    };
    return item;
  }

  private async propFind(path: string) {
    const parser = this.context?.xmlParser || new XMLParser();
    const xml = await this.request<string>(path, {
      method: "PROPFIND",
      headers: {
        depth: "1",
      },
      responseType: "text",
    });
    const doc = await parser.parse(xml);
    const response = toArray<any>(doc?.["multistatus"]?.["response"]);
    return response.map((item: any): IRemoteFile => {
      const prop = getResponseProp(item);
      const isDir = prop["resourcetype"]?.["collection"] !== undefined;
      const href = xmlText(item["href"]);
      const lastSegment =
        new URL(href, this.baseUrl).pathname.split("/").filter(Boolean).pop() || "";
      const modified = new Date(xmlText(prop["getlastmodified"]));
      return {
        id: this.getFullUrl(href),
        name: xmlText(prop["displayname"]) || decodeName(lastSegment),
        kind: isDir ? "folder" : "file",
        size: isDir ? 0 : Number(xmlText(prop["getcontentlength"]) || 0),
        modifiedTime: Number.isNaN(modified.getTime()) ? "" : modified.toISOString(),
      };
    });
  }

  async find(param: EntryRef) {
    const path = this.getWebDavPath(param, false);
    const fullUrl = this.getFullUrl(path);
    const items = await this.propFind(path);
    const item = items.find((item) => this.normalizeUrl(item.id) === this.normalizeUrl(fullUrl));
    if (!item) throw new Error("Item not found");
    return item;
  }

  async *list(parent?: EntryRef) {
    const path = this.getWebDavPath(parent, true);
    const fullUrl = this.getFullUrl(path);
    let items = await this.propFind(path);
    items = items.filter((item) => this.normalizeUrl(item.id) !== this.normalizeUrl(fullUrl));
    yield items;
  }

  async get(param: EntryRef) {
    const path = this.getWebDavPath(param, false);
    return this.request<Blob>(path, { responseType: "blob" });
  }

  async remove(param: EntryRef) {
    const path = this.getWebDavPath(param, false);
    await this.request(path, {
      method: "DELETE",
      responseType: "blob",
    });
  }

  async put(param: EntryRef | ChildRef, data: Blob) {
    const path = param.parent
      ? [this.getWebDavPath(param.parent, true), param.name].filter(Boolean).join("/")
      : this.getWebDavPath(param, true);
    if (!path) throw new Error("Invalid path");
    await this.request(path, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
      },
      body: data,
      responseType: "blob",
    });
    const item: IRemoteFile = {
      id: this.getFullUrl(path),
      name: path.slice(path.lastIndexOf("/") + 1),
      size: data.size,
      kind: "file",
      modifiedTime: new Date().toISOString(),
    };
    return item;
  }
}
