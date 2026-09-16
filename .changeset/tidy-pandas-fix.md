---
"@usync/drive": patch
---

Fix WebDAV `propFind` crash on servers (oCIS/OpenCloud/Nextcloud) returning multiple `<propstat>` blocks per `<response>` (e.g. 200 OK + 404 for `oc:has-preview`). Normalize `propstat` to array and merge 200-only props, per RFC 4918. Fixes violentmonkey/violentmonkey#2674.
