# The relay

Forwards encrypted bytes between a phone and the computer it was paired with.
Both sides connect outwards to it, so the computer opens no port at home.

- `core.mjs`: the rules. The same file runs in both hosts.
- `node.mjs`: `createRelayServer({ port, host, computers?, store? })`, which Sir
  Code opens itself for a phone on the same Wi-Fi or in Tailscale. No account.
- `worker.ts`: the same on Cloudflare, for a phone anywhere.

## Put it on your Cloudflare account

Put your computer's id between the quotes of `COMPUTERS` in
`relay/wrangler.jsonc` (several ids: separate them with spaces), then:

```sh
bunx wrangler login
bunx wrangler deploy -c relay/wrangler.jsonc
```

Wrangler prints the address; the app connects to it as
`wss://sir-code-relay.<your name>.workers.dev/v1/connect`.

**While `COMPUTERS` is empty the relay serves nobody.** A new computer needs its id
there and another deploy. An id is not a secret. Strangers who find the address
are refused, but each try still counts as a request of your free plan.

The Workers Free plan is enough. It covers Durable Objects with SQLite and
100,000 requests a day, and counts 20 incoming WebSocket messages as one request;
outgoing messages are free. While nobody sends anything the object sleeps, with
the connections open. Over the limit, connections fail until the next day (UTC);
nothing is charged.

## What it can and cannot see

It sees: the addresses of the computer and the phones, when they connect, and
how much they send. It stores, per computer: the id, the sha256 of each paired
phone's token, the sha256 of a pairing ticket for at most two minutes, and the
next connection number.

It cannot see: messages, files, keys, the pairing code. Those are encrypted
between the phone and the computer. It stores no traffic and writes no logs. If
someone took the relay over, they could cut connections, not read or change them.

## Protocol

`GET /v1/connect`, a WebSocket. Every id, secret, token, ticket and hash is 32
bytes as base64url without padding (43 characters). A hash is the sha256 of the
32 bytes, not of the text; `hashOf` in `core.mjs` does it. The computer's id is
the hash of its secret.

The first message, within 5 seconds and at most 1 KB:

```
computer: {"role":"computer","id":…,"secret":…}
phone:    {"role":"phone","id":…,"token":…}     paired
          {"role":"phone","id":…,"ticket":…}    pairing
relay:    {"ok":true,"online":boolean}
          {"ok":false,"reason":"refused"|"offline"|"busy"|"slow down"}
```

- `refused`: wrong, unknown, removed, or a computer this relay does not serve; the relay does not say which. On Node,
  also a relay that has just started and has not heard the list from the computer.
- `offline`: the ticket is right, the computer is not there. The ticket stays valid.
- `busy`: 8 phones are connected.
- `slow down`: wrong, and the 11th wrong try or later within a minute for this
  computer from this address. A right secret, token or ticket is never held back.

Then:

| From | To | Message |
| --- | --- | --- |
| computer | relay | `{"allow":[hash…]}` replaces the list of phones, at most 100, and cuts those not on it |
| computer | relay | `{"ticket":{"hash":…,"expires":ms}}` lets one phone in once, for at most 2 minutes; `{"ticket":null}` takes it back |
| computer | relay | `{"close":n}` |
| relay | computer | `{"open":n,"via":"token","token":hash}`, `{"open":n,"via":"ticket"}`, `{"closed":n}` |
| relay | phone | `{"online":boolean}` when the computer comes or goes |
| computer | phone | binary: 4 bytes `n` (big endian), then the payload |
| phone | computer | binary: the payload alone |

A payload is at most 1 MB. What a phone sends while the computer is away is
dropped. `{"online":true}` always means a new connection of the computer, so the
phone starts a new handshake.

Both sides must also:

- **send the text `ping` every 15 seconds.** The answer is `pong`. After 40
  seconds of silence a connection counts as dead. (On Node, WebSocket pings do
  this too; on Cloudflare only the text counts.)
- **send every `{"mark":number}` back unchanged.** Cloudflare does not tell the
  relay how much a receiver has yet to take, so it asks once per MB. With 8 MB
  not taken, the phone is cut. The number is random; a made-up one does nothing.

All receivers together may have 32 MB waiting; over that the slowest phone is cut.
On Node one address may hold 16 connections; this computer itself is not limited.

Close codes: 1009 message too large, 4001 refused, 4002 no sign-in in time, 4003
replaced by a newer connection, 4004 removed, 4005 the phone is too slow, 4006
the phone sends faster than the computer takes, 4007 silent, 4008 bad message,
4009 the computer left while pairing, 4010 closed by the computer.
