---
"@usync/oauth2": patch
---

Throw an `OAuth2ResponseError` with a readable message, `status`, and `data` when the Dropbox, Google, or Microsoft token endpoint rejects a request, instead of a plain object. Store the replacement refresh token returned when refreshing Microsoft tokens.
