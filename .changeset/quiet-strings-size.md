---
"@usync/drive": patch
---

Normalize XML text values in WebDAV and S3 providers so string-only parsers work: WebDAV `size` is now always a number, and empty elements no longer produce object names or invalid dates.
