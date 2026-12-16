# @usync/oauth2-cli

[![NPM](https://img.shields.io/npm/v/@usync/oauth2-cli.svg)](https://npmx.dev/package/@usync/oauth2-cli)
![License](https://img.shields.io/npm/l/@usync/oauth2-cli.svg)

`usync-oauth2` lets you sign in with Dropbox, Google, Microsoft, or an OpenID
Connect provider and get access tokens for scripts. You can configure multiple
OAuth clients and sign in to multiple accounts.

## Quick start

```sh
npm install -g @usync/oauth2-cli
usync-oauth2 setup work --type google --dummy
```

Fill in your OAuth client settings in `oauth2-config.json`. Register
`http://localhost:5678/callback` as the redirect URL with your provider,
or configure the redirect URL you already registered. To request more permissions,
set `scope` in the config, keeping `openid email`. Add `offline_access` if your
provider needs it for refresh tokens, as Microsoft does.

```sh
usync-oauth2 login work
```

Open the URL it prints to sign in. Then use the printed account key or email
to get an access token:

```sh
usync-oauth2 token '<account-key-or-email>'
```

Your saved tokens are stored in `oauth2-data.json`.
