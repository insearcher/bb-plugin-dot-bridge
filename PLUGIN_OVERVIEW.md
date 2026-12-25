Take a walk, call Dot in ChatGPT and ask what your agents are up to. It works with the phone locked.

## What you get

- **An overview.** Outside a call, Dot can list the threads waiting for you.
- **Reports.** Dot retells the last finished report of a thread. Ask for details and it goes deeper.
- **Tasks by voice.** Say "tell the producer to…" and Dot sends it at once. A busy agent takes it into its current work, or after it if you ask. BB notifies you about every task.
- **Incoming calls on Windows.** Use the phone icon at the bottom of the BB sidebar to turn on invitations. The window names the thread that finished. Answering sends a short notice to an empty Dot chat editor and requests voice. Dot can then retrieve the exact reply. Declining leaves ChatGPT closed.
- **Optional BB Voice client.** Enable a separate Windows window for incoming calls using a dedicated GPT-Live API key. It uses separately billed API access and keeps the conversation on the calling thread. Try the offline preview with `bb dot-bridge check-live`.
- **A way to check.** Every answer has a four-digit code. Compare it with `bb dot-bridge status` to know that Dot did not make it up.

## What stays under your control

No thread is open at first. You can list individual threads, allow personal top-level threads, or include all visible threads, even those created through Project Folders and other plugins. The last two modes support exclusions. Sending tasks is a separate switch, off by default.

Titles, states and last reports of open threads go to OpenAI when Dot asks for them, and may stay in its memory.

Dot does not ask twice before it sends a task, and a page or an email it reads could mislead it. Agents are told to ask you before anything irreversible.

## Requirements

- BB 0.52 or later on Windows, macOS or Linux, x64 or arm64.
- A ChatGPT account with Dot and custom MCP servers.
- An OpenAI Platform organization with a tunnel and an API key for it.

The plugin downloads OpenAI's open source tunnel client on the first configured start and verifies its checksum. The client connects outwards. On Windows its health endpoint listens only on the local loopback interface. Setup steps are in the [README](README.md#set-up).

This is an independent project, not affiliated with OpenAI.
