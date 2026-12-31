# Protocol

Version 1. Everything here is implemented in [`src/core.js`](../src/core.js) with WebCrypto only.

## Code

`xiste_` followed by 32 random bytes in base64url. It is the only secret needed to read.

Two values are derived from it with HKDF-SHA-256, salt `xiste/v1`:

| Value | info | Length | Who knows it |
| --- | --- | --- | --- |
| id | `id` | 128 bits | client and relay |
| key | `key` | 256 bits | client only |

The id says nothing about the key: both come out of HKDF with different `info`.

## Envelope

1. JSON, UTF-8, at most 1 MiB
2. raw DEFLATE
3. 4-byte big-endian length, then the compressed bytes, then zeros up to a power of two (1 KiB minimum)
4. AES-256-GCM with a fresh random 96-bit IV and `xiste/v1|<id>` as additional data

Stored bytes: `version (1) | iv (12) | ciphertext | tag (16)`, at most 512 KiB.

The padding hides the size inside its bucket. The additional data ties an envelope to its id, so a relay cannot swap one for another. It can still serve an **older** version of the same envelope after an update: compare `updatedAt` if that matters to you, though a dishonest relay can lie about it.

## HTTP API

| Request | Auth | Result |
| --- | --- | --- |
| `POST /v1/letters` `{ id, data, ttl?, maxReads?, price?, payTo? }` | owner token | `201 { id, expiresAt }` |
| `GET /v1/letters/:id` | none, or payment | `200 { data, size, updatedAt, expiresAt, readsLeft, price }` |
| `GET /v1/letters/:id/info` | none | the same without `data`, and uses no read |
| `PUT /v1/letters/:id` `{ data }` | owner token | `200 { updated, expiresAt }` |
| `DELETE /v1/letters/:id` | owner token | `200 { revoked }` |
| `GET /health` | none | `200 { ok, network }` |

- `ttl` is in seconds, from 60 to 31536000. Default: 30 days.
- The owner token is created by the client and sent as `Authorization: Bearer`. The relay stores its SHA-256.
- `maxReads` cannot be combined with `price`.
- Errors are `{ "error": "..." }`.

## Payment

[x402](https://github.com/x402-foundation/x402) version 2, `exact` scheme, USDC.

1. `GET` returns `402` with the terms in `PAYMENT-REQUIRED`
2. the client signs that transfer (EIP-3009) and repeats the request with `PAYMENT-SIGNATURE`
3. the relay checks that the terms match, then calls the facilitator's `/verify` and `/settle`
4. only a settled payment releases the envelope, with the receipt in `PAYMENT-RESPONSE`

Sending the same signed payment for the same envelope again returns it without a second charge, so a lost response costs nothing.
