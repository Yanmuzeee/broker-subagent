---
name: broker-status
description: Check whether Broker can run in this conversation.
---

State the requested action in the conversation language before checking. Omit skill and tool names.
Call Broker `routes` once and report `enabled` and any `blockedBy`. Reply briefly. Ultra always disables Broker.
Only the submission hook handles standalone user commands. Never run it manually, edit state, dispatch work or claim an unverified change.
