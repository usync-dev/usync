---
"@usync/xml-parser": minor
"@usync/drive": patch
---

Add `@usync/xml-parser`, a DOMParser-free XML parser copied from `@violentmonkey/xml-parser`, and use it as the default parser in `@usync/drive`. Drive providers now work in service workers without injecting `xmlParser`, and the default parser returns all text values as strings.
