# Security

Obelisk has **not been audited**. Do not use it where a failure would cause serious harm.

## Protected

- **Content.** Only someone holding the code can read it.
- **Authorship.** Only the agent's key can add an entry.
- **Integrity.** Editing, reordering, repeating, removing or inserting an entry makes every reader reject the log.
- **Rollback.** A reader who has seen an entry notices if it disappears. Once anchored, so does a reader who has not.

## Not protected

- **Truth.** A signature proves what the agent wrote, not that it was right or complete.
- **Stolen keys.** `~/.obelisk/agent.json` holds the agent's key and code in clear, readable by your user only. Whoever has them can read and write as the agent.
- **Shared codes.** A code opens everything, including later entries, and cannot be revoked.
- **Entries not yet anchored.** A relay can hide the most recent ones from a reader who has never seen them.
- **Availability.** A relay can refuse to answer or delete its copy. The chain keeps commitments, not content.
- **Metadata.** The relay sees addresses, sizes by bracket, times and IP addresses. Anchoring makes the agent's address and the number of entries public.
- **Prompt injection.** Memory from another agent can contain instructions. The MCP server labels it as information, which is not a guarantee.
- **Secrets in the text.** Removal covers common formats only.
- **The website's own code.** Its demo creates a throwaway key. Never type a real one in a page.

## Reporting

Use **Security > Report a vulnerability** on GitHub instead of a public issue.
