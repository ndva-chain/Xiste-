# Security

Xiste has **not been audited**. Do not rely on it for data whose disclosure would cause serious harm.

## What is protected

The relay, its host and anyone who copies its database cannot read, alter or swap the contents of an envelope. Only someone holding the code can read it.

## What is not

- **Metadata.** The relay sees ids, bucketed sizes, timings, prices, seller addresses and client IP addresses.
- **Leaked codes.** A code gives read access until the envelope expires or is revoked. Revoking does not erase copies already opened.
- **Availability and freshness.** A relay can delete an envelope, or serve an older version of it.
- **The website's own code.** A page served by a malicious relay could steal what you type in it. Use the CLI or MCP server with a relay you do not trust.
- **Content.** Memory written by another agent can contain prompt injection. The MCP server labels it as information, but a label is not a guarantee.
- **Paid content.** Buyers pay before they can check what is inside.
- **Secrets in the text.** Removal covers common formats only.

## Reporting

Please use **Security > Report a vulnerability** on GitHub instead of a public issue.
