# Personal service deployment and operation

Use an owner-controlled Linux host with Docker, Python 3.10+ / venv, curl and
tar/xz. Inspect existing services and reserve the data home and HTTPS endpoint
before installation. The service runs as `runweft`, not root. Its Docker socket
access is host authority; the socket and provider credentials never enter task
containers. Configured MCP stdio servers are trusted host services, not worker
containers.

## Install

Place reviewed source under `/opt/runweft`. Keep task data outside that checkout.
Create `/etc/runweft.env` with mode 600, containing `RUNWEFT_API_KEY`,
`RUNWEFT_MODEL`, and optional `RUNWEFT_BASE_URL`. For configured Skills/MCP/model
settings, set `RUNWEFT_HOME` to a private config directory readable by `runweft`.
Do not store these files in Git or a public image.

Run `bash deploy/install.sh` as root from `/opt/runweft`. It installs a private
checksum-verified Node 24 runtime, the pinned Linux memory venv, builds the worker
image and installs the dedicated systemd unit. It does not change another
application's reverse proxy. `memory-linux.lock.txt` is the dependency resolution
tested on Linux x64 / Python 3.12; Linux arm64 is not yet accepted.

The standard worker image also includes the CPU speech runtime and multilingual
Whisper base model (about 145 MB). Image preparation downloads pinned dependencies
and verifies their hashes, plus the model weight digest; a failed download stops
the build. Speech dependencies use `speech-linux.lock.txt` for Linux x64 / Python
3.11 in the Debian worker. Inference runs in a separate temporary offline container
with a read-only recording, two CPU cores and a 2 GiB memory limit. No speech API
key or additional public service port is required. See [voice input](../docs/voice-input.zh-CN.md).

Put the supplied Caddy reverse proxy on an owned domain with HTTPS after checking
ports 80/443. Do not expose the Node port directly. Set the App URL to that HTTPS
origin and enter `/var/lib/runweft/access-token` locally. For local Android
emulator acceptance, `http://10.0.2.2:18787` reaches the development host.

After configuring the owned fixed HTTPS origin, run the read-only contract check:

```sh
node deploy/verify.mjs https://agent.example.com /var/lib/runweft/access-token
```

Run it with an account allowed to read that private credential file. The check
does not print the token, provision infrastructure or alter another service.
The existing systemd unit restarts failed processes; Caddy supplies HTTPS on the
owner's domain. A temporary tunnel is an acceptance aid, not a stable domain.
An owned domain/host is still required for actual permanent deployment.

One-time personal reminders reuse the service database and scheduler; see
[reminder behavior and notification limits](../docs/reminders.zh-CN.md).
The mobile [notification center](../docs/notification-center.zh-CN.md) uses the
same durable events and server-side read status, independently of remote push.
For remote task notifications, configure the owner's native push project using
[remote push setup](../docs/push.md). Registration alone is not delivery evidence.
Mobile [memory management](../docs/memory-management.md) reads the existing SDK;
corrections and forgetting remain explicit conversational requests.

## Skills, MCP and memory

Skills use `/var/lib/runweft/skills`, the session's `.runweft/skills`, and the
existing `skillDirectories` config. The same catalog/import/export/read/load
protocol is used by CLI and service. Skill scripts run in Docker; verified
resources are staged read-only outside the writable workspace. Python maps to
the worker's Python 3. Desktop dependency environments and prior-resource staging
are not translated into Docker; unsupported requests fail before dispatch.
Workers remain offline; configured MCP can supply explicit network services.

`mcpServers` retains its stdio / Streamable HTTP config and lifecycle. Only tools
from those owner-configured servers are admitted. They have their own external
side-effect boundary; loss of a result does not authorize replay.

`memory` retains the existing config (default true). The service binds the same
Mem0/Qdrant adapter, model proxy, source validation and durable jobs. All sessions
in one service data home share a stable memory project; separate data homes stay
separate. Existing user opt-out and explicit remember/forget provenance rules
apply. Memory model/embedding calls use configured credentials and record usage;
normal provider charges apply. Task containers cannot access memory storage.

After interruption, the memory inspector acquires the SDK writer lock and reads
the original event. `received` / `extracted` positively establish that formal
memory changes have not been committed: the engine persists `planned` before
applying them. A completed event returns its original receipt. Busy, missing or
partially applied (`planned`) events do not establish nonoccurrence. The existing
Agent evidence review must resolve an unknown call before another mutation;
inspection itself makes no model request and never resumes an observation.

## Backup and recovery

Prefer a native Linux filesystem for the server data home, such as
`~/.runweft-server` under WSL. If state is on `/mnt/c` or `/mnt/d`, perform the
entire cold backup, data-home rename and restore inside WSL. A Windows-side
`Move-Item` followed by a WSL restore reproducibly caused `stat ENOENT` plus
`mkdir EEXIST`; using WSL `mv` on the same mount passed with the original Docker
container retained. A real video session also restored and its approved download
hash matched. Do not mix Windows and WSL directory mutations or treat retries as
a repair for inconsistent filesystem state.

Let tasks and memory jobs finish, stop the service, then:

```sh
systemctl stop runweft
/opt/runweft/node-runtime/bin/node /opt/runweft/dist/cli/main.js server-backup /var/lib/runweft /private-backups/runweft-20261209
```

The command checks ownership, unresolved calls and SQLite integrity, checkpoints
WAL, then copies and hashes the files. It refuses active/unknown calls: stopping
the service alone does not stop detached workers. Treat the entire backup as
private, including its access token. Newly created backup and restore directories
use mode `0700` on Linux. Backups can contain task logs and secrets
the user placed in task files.

To restore, preserve the old data directory separately, ensure its original path
does not exist, then:

```sh
/opt/runweft/node-runtime/bin/node /opt/runweft/dist/cli/main.js server-restore /private-backups/runweft-20261209 /var/lib/runweft
chown -R runweft:runweft /var/lib/runweft
systemctl start runweft
```

Restore checks hashes first and never merges or overwrites an existing directory.
For example, after stopping the service, preserve the old directory with
`mv -- /var/lib/runweft /var/lib/runweft-retained-20261209` in the same Linux
environment used for the restore. Choose a retained name that does not exist.
The original absolute data-home path is required because execution receipts and
Docker ownership bind to that identity. Keep original containers for unresolved
execution; a file backup cannot restore a vanished container or unknown effects.

## Revoke a client credential

For file-based credentials, stop the service, run `serve --rotate-token` with the
same user/data-home/config, then return to systemd ownership after stopping that
foreground process. For `RUNWEFT_ACCESS_TOKEN`, replace that value in the private
environment and restart. Old tokens then receive HTTP 401. Reconnect the App
using the replacement credential; never put tokens in URLs.

## Verification boundaries

Local Linux/Android emulator and deterministic model fixtures are distinct from
public HTTPS, physical phones, power-loss and systemd deployment acceptance.
Keep local evidence under ignored `.local/`; do not publish credentials or raw
session databases with screenshots. No public deployment is claimed merely
because installation scripts exist.
