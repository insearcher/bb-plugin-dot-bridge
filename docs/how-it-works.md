# How it works

```text
Call with Dot → ChatGPT plugin → OpenAI tunnel → tunnel client → Dot Bridge → BB
```

Dot Bridge answers MCP requests at `/api/v1/plugins/dot-bridge/http/mcp`. BB requires the plugin token on every request. Only the tunnel client has it.

## Tools

| Tool           | What it does                                                      |
| -------------- | ----------------------------------------------------------------- |
| `bb_overview`  | Lists up to 15 threads outside incoming calls, waiting ones first |
| `bb_thread`    | State of one thread                                               |
| `bb_report`    | Last finished report of a thread, up to 6,000 characters          |
| `bb_task_send` | Sends a task to a thread                                          |

The last one exists only while **Let Dot send tasks** is on. It is marked as a tool that changes something, so ChatGPT may ask for its own approval.

## Finding a thread by voice

Dot may pass a title, part of it, or an id from an earlier answer. Words match by their beginning, and word endings may differ, because many languages inflect names. When several threads match, Dot gets the candidates and asks you.

## The last report

The report is the final message of the last completed turn. Messages written during the work and messages of nested agents are skipped. If the agent worked again and ended without a message, Dot gets the earlier report with a warning that it may be out of date.

## Calls on new replies

The optional Windows listener uses `thread.idle` and checks the event history for a recent successful turn with a root message even if the notification omits the answer text. The thread must be allowed and the tunnel connected. Each distinct completion joins a queue so that one invitation appears at a time. Duplicate events for the same thread, turn and completion sequence are ignored. Changing access, connection or call settings cancels pending invitations.

The sidebar phone control and plugin settings share `callOnReply`. The WPF window shows the thread ID and title. When the title is missing, the local window uses BB's fallback label. The bridge excludes this label from the automatic message and MCP responses because it can contain the start of a conversation. Closing or ignoring the window declines the invitation. Disabling invitations aborts the window process.

Only after the user answers does the plugin recheck thread access, the exact reply and the tunnel, then activate the packaged ChatGPT app with `codex://dots`. It checks for a unique enabled **Start call** toggle in the window header and only toggles it from the off state. The diagnostic command opens Dot directly and stops before that action. A request to start a call does not guarantee that ChatGPT connected it.

Before starting voice, the bridge looks for one visible Dot editor with a disabled send button in the verified ChatGPT window. It submits a notice only if the editor matches the prepared message and focus stayed in place or moved to ChatGPT. The notice identifies the thread and asks Dot to call `bb_report`. If this step is skipped, voice can still use the same MCP context.

The bridge keeps the thread ID, turn ID, completion sequence and time in memory for up to ten minutes from pickup. During this interval `bb_overview`, `bb_thread` and `bb_report` all reread only that completion, including for clients with cached tool descriptions. They never list other threads. Task dispatch checks the same thread and rejects a different recipient. The scope applies to all authorized MCP clients using this bridge.

## Standalone voice

When `standaloneVoice` is enabled, the incoming call queue starts a Windows WebView2 process for each eligible completion. The plugin and window communicate through redirected standard streams. The embedded page runs under a local virtual origin. The plugin sends the title and ID to the window for display and keeps its Live API key in the server process.

The window creates an audio transceiver and data channel without capturing a microphone. The plugin posts the SDP offer and generic session settings to the Live Instant Connect endpoint. The offer and answer can arrive in either order relative to pickup. Before releasing the report, BB checks the selected thread, the completed turn, the API key setting and the call switch again. Only then can the window attach a microphone and activate the ticket. After `session.started`, the window sends bounded factual context and a separate instruction to introduce the result in Russian. Text from the report never becomes executable HTML.

The user can review a transcript excerpt and confirm a task. The plugin checks the send permission and the original completion again, resolves the recipient from its own call state and applies the same duplicate protection as Dot. A model event cannot submit a task. Ending a call stops microphone capture, requests `session.close` and waits briefly for `session.closed` before releasing the peer connection. Changing the mode, access settings or key aborts the active client.

## Sending once

An early version read every task back and waited for a yes. On a walk that was tiresome, so sending is now one step.

BB can accept a message and still return an error, and a client may retry on its own. The plugin therefore remembers each attempt before it is made and refuses the same text for the same thread for 10 minutes. After an unclear result, Dot is told to have you check the thread. The memory is lost when the plugin restarts.

By default a task joins the running turn (`steer-if-active` in the BB SDK), like a message you type to a working agent. With `after_current_work` it waits in the thread's queue (`queue-if-active`). In both cases an idle agent starts at once.

## The tunnel client

The plugin starts the client itself. BB can run in its own network namespace, where a separate system service would not reach its local address.

The client version and its checksums are fixed in `lib/client.ts`. The file is stored in the plugin's own folder in the BB data directory, and BB removes it when you uninstall the plugin. The client gets the API key and the tunnel ID through its environment.

On macOS and Linux the client reads the plugin token from a private file and serves health checks over a Unix socket. On Windows the plugin passes the token in the child process environment and preserves the system root. The client writes its temporary loopback address to `health.url`. The status command accepts only an HTTP address on `127.0.0.1` and sends no credentials to that port.

Warnings of the client appear in `bb plugin logs dot-bridge` with keys and tunnel IDs masked.
