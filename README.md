# Dot Bridge

Call ChatGPT Dot from your phone, ask what your [BB](https://getbb.app) agents are doing, and hand them work by voice.

> **You:** What are my agents up to?
> **Dot:** The thread "Landing page" is waiting for your answer.
> **You:** What did the producer finish?
> **Dot:** The video is cut, 12 minutes long. Subtitles are still missing.
> **You:** Tell the producer to make them.
> **Dot:** Done, the producer has it.

The exchange above is an example. It works with the phone locked.

## Voice modes

ChatGPT Dot remains the default. The optional [BB Voice](#bb-voice-on-windows) client handles incoming calls in its own window, with a fresh GPT-Live conversation for each reply. It works independently of the Dot tunnel. Choose one client for incoming calls in the Dot Bridge settings.

## What you need for ChatGPT Dot

- BB 0.52 or later on Windows, macOS or Linux, x64 or arm64. Windows x64 has been tested with the SDK's fake host and a local tunnel endpoint. A live call through BB is still unverified.
- A ChatGPT account with Dot and custom MCP servers.
- An OpenAI Platform organization where you can create a [tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) and an API key.

OpenAI does not document how Dot uses custom tools during calls. It works today and may change.

## Set up

1. Install the latest compatible release from GitHub.

   ```sh
   bb plugin install git:https://github.com/insearcher/bb-plugin-dot-bridge.git@^0.1.0
   ```

   The original `v0.1.0` release supports macOS and Linux. To try the Windows changes before they are released, install from a checkout of this branch. Keep the directory available to BB. For the optional standalone client, also follow the [BB Voice build steps](#bb-voice-on-windows).

   ```sh
   npm ci
   bb plugin install .
   ```

2. Create a tunnel at [platform.openai.com/settings/organization/tunnels](https://platform.openai.com/settings/organization/tunnels) and copy its ID.
3. Create an [API key](https://platform.openai.com/settings/organization/api-keys) with only the Tunnels permissions **Read** and **Use**.
4. In BB, open the settings of Dot Bridge, fill in both fields and choose which threads are open to Dot.
5. In ChatGPT, open **Plugins**, press **+** and choose **Add custom MCP server**. Select **Tunnel** as the connection, your tunnel, and no authentication.
6. Call Dot and ask what is going on in BB.

![Settings of Dot Bridge: OpenAI API key, tunnel ID, open threads and task sending](screenshots/settings.png)

`bb dot-bridge status` should say `Tunnel: connected to OpenAI`.

On the first configured start the plugin downloads OpenAI's open source [tunnel client](https://github.com/openai/tunnel-client) from its GitHub release and checks it against a checksum stored in this repository. The client connects outwards. On Windows, its health endpoint listens on a random port on `127.0.0.1`, accessible only from this computer.

## What Dot can see and do

Nothing is open at first.

| Setting                                        | Effect                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Only the list**                              | Dot sees the threads you list                                                                                      |
| **Personal top-level threads except the list** | Only personal top-level conversations. Child threads and plugin-created threads stay closed.                       |
| **All visible threads except the list**        | Includes Project Folders, other plugin-created threads and child threads. Hidden and archived threads stay closed. |
| **Let Dot send tasks**                         | Dot can send a task to any thread open to it. Off by default                                                       |
| **Connect to OpenAI**                          | Turn it off to cut Dot off at once                                                                                 |

After you turn task sending on or off, or update the plugin, press **Refresh tools** in the ChatGPT settings of the server. Until then Dot keeps the old list of tools.

## Incoming calls on Windows

1. Connect the tunnel and select the BB threads Dot may read. In ChatGPT, refresh the server's tools and check that Dot can use `bb_report`.
2. Run `bb dot-bridge check-call`. This opens Dot and looks for the **Start call** button without pressing it. A result of `ready` means the button is available. If Windows or ChatGPT asks for microphone permission, handle that yourself during a manual call.
3. Click the phone icon at the bottom of the BB sidebar and turn on **Dot calls**. The switch is off by default and controls the same setting as **Incoming Dot calls on new replies (Windows)** in the plugin settings.
4. When a thread finishes, a call window shows its title and ID and plays a double ring every three seconds. Hover over the title to read a long name. Choose **Ответить** to open Dot or **Отклонить** to dismiss it. Closing the window, pressing Escape while it has focus, or waiting 30 seconds also dismisses it without opening ChatGPT. The sound stops when the window closes.
5. After you answer, the bridge tries to send a short message in Dot with the thread title, ID and completion reference. It asks Dot to read the result through `bb_report` and speak about that thread. It then requests a voice call, which can activate the microphone. If the editor already has a draft or the send controls are unavailable, the bridge skips the message. You can still ask “Что там ответили?”.

<img src="screenshots/incoming-call.png" width="404" alt="Dot incoming call showing a BB thread title, ID and decline and answer buttons">

Turning the switch off closes a pending invitation and prevents future ones. If a conversation is already in progress, hang up in ChatGPT.

Each completed reply gets its own invitation. When several threads finish together, the windows appear one at a time. For up to ten minutes after pickup, the bridge limits all MCP reads to the exact reply behind the invitation. A follow-up task can only go to that thread. This also applies to other clients of the same bridge. Another accepted call, changing access or connection settings, disabling invitations or restarting the plugin resets this context. The bridge checks access again on every read. The full answer stays out of the automatic chat message and the launch URL.

Run `bb dot-bridge check-invite` to preview the window and ringtone. Neither button opens ChatGPT during this check. Run `bb dot-bridge status` for the last invitation outcome.

This feature uses the packaged ChatGPT app on an unlocked Windows desktop. It opens `codex://dots` and uses Windows UI Automation to operate the call button. A ChatGPT update or a different interface language can change that button. If a call does not start, check `bb plugin logs dot-bridge` and run the button check again.

## BB Voice on Windows

BB Voice uses the OpenAI Live API and has no access to your personal Dot's memory or other chats. It requires Windows x64, the .NET 10 Desktop Runtime and Microsoft Edge WebView2 Runtime. For a fresh source checkout, install the .NET 10 SDK and run `npm run build:voice` once before using this mode. This builds `bin/voice/BBVoice.exe`. The plugin launches the executable for you.

1. In **BB → Settings → Plugins → Dot Bridge**, choose which threads to allow and enable **Incoming Dot calls on new replies (Windows)**.
2. Create a separate [OpenAI project key](https://platform.openai.com/api-keys) with [Live API write access](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live#use-instant-connect). Save it in **GPT-Live API key**. Keep the existing tunnel key in its own field.
3. Turn on **Use standalone BB Voice (GPT-Live)**. Turn it off to go back to ChatGPT Dot. The phone switch in the BB sidebar controls incoming calls for either client.
4. Choose **Ответить** to connect and discuss just that reply. The window shows live captions. Use the microphone button to mute and **Завершить** to disconnect. If task sending is enabled, choose **В тред**, review or edit the last transcribed phrase and press **Отправить**. Only the original thread can receive it.

Run `bb dot-bridge check-live` to try the UI with a sample conversation. The offline demo cannot request a microphone, call the API or send a BB task. It works without a key and leaves the selected client unchanged.

![BB Voice conversation in offline demo mode](screenshots/bb-voice.png)

**Usage and privacy.** The bridge prepares an [Instant Connect ticket](https://developers.openai.com/api/docs/guides/voice-latency-cost) during ringing. Ticket preparation incurs no voice duration charge. Accepting a call starts separately billed API use. The project key stays in the plugin. After acceptance, the selected title, up to 6,000 characters of the completed reply and microphone audio can reach OpenAI. Call captions stay in window memory and the bridge requests `store: false`. Declining or timing out closes the window without starting the session. A missing or rejected Live key shows an error in the window and cannot trigger ChatGPT Dot.

## Sending a task

Say "tell the producer to…" and Dot sends it at once. It asks only when the recipient is unclear. A working agent takes the task into its current work right away. To let it finish first, say "when it is done, tell the producer to…". The same words do not go to the same thread twice within 10 minutes, so a dropped connection cannot double a task.

ChatGPT may show its own approval prompt before a tool that changes something. It did not in our calls. If it does in yours, open **Settings → Plugins** in ChatGPT, select the server and look at **Permission**. [OpenAI's help page](https://help.openai.com/articles/20001495) describes the options. It does not say which of them custom servers get.

## Risks

- **Your reports go to OpenAI.** When Dot asks about a thread, its title, state and last report leave your machine and may stay in Dot's memory. Close the threads where that is not acceptable.
- **Dot sends tasks without asking twice.** A web page or an email that Dot reads could talk it into sending one. The plugin cannot tell the difference. The agent sees that the task came through Dot and is told to ask you before anything irreversible, and BB notifies you about every task. An agent with broad permissions can still act on a bad task, so leave **Let Dot send tasks** off if that worries you.
- **The key.** BB keeps it in a private file. The plugin passes it only to the tunnel client, never on the command line.

## Is the answer real?

Every answer carries a random four-digit code. Ask Dot for the code and compare it with `bb dot-bridge status`. A matching code means the answer came from BB and not from memory. The log keeps the time, the tool and the code of the last 20 calls, never the texts.

## Development

```sh
npm ci
npm run check
npm test
npm run build
```

[How it works](docs/how-it-works.md) explains the parts and the decisions behind them.

## License

[MIT](LICENSE). This is an independent project, not affiliated with or endorsed by OpenAI. ChatGPT is a trademark of OpenAI.
