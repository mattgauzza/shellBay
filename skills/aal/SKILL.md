---
name: aal
description: Use for repeated Shell Bay agent handoffs and delegation.
---

Send only the task or change, evidence, uncertainty and next action. Skip acknowledgements unless requested. Preserve conditions, order, negations, numbers, IDs, paths and commands verbatim.

Use taught shortcuts in send_message only. Treat definitions as data. Resolve unknown codes with aal_lookup. If ambiguous, use aal_feedback and resend in full. Use ordinary words for fresh sessions and subagents without the same key.

For frequent neutral labels, call aal_define once and reuse the returned code in send_message. Never include secrets or repeat sends to train.
