# Mobile memory management

Open **连接 → 管理我的记忆** to browse the same Mem0/Qdrant engine used by the
Agent. The view includes current facts, lifecycle history, source quotations or
source record IDs, and the stored memory ID. Empty results and disabled memory
are shown separately; reading the list makes no model or embedding request.

The authenticated `GET /v1/memory?state=active|all` lists up to 100 records.
`GET /v1/memory/:id` reads one record. Both retain the existing installation owner
and personal-service project scope. No separate phone memory database is created.
The SDK's writer lock still applies when another task is updating memory.

**修改** prepares a correction; **遗忘** prepares a forgetting request. After
confirmation, the app opens a new conversation with that request as an editable
draft. Nothing is sent until the owner presses Send. The actual human message
then goes through the existing Agent memory tools, provenance checks and SDK
receipts. The list only changes when the engine commits the operation; preparing
a request does not claim success. Return to the list and refresh to see its
actual lifecycle. Original records remain available under history when the SDK
logically forgets or supersedes a fact.

Memory writes still use the configured model and embedding provider and their
normal charges. No new provider is introduced by the management screen.
An unsupported preference may be ignored by the existing engine policy; check
the actual `added`, `superseded` or `forgotten` counts. Unknown interrupted writes
retain their original inspection/recovery rules.
