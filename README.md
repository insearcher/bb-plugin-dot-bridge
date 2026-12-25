# Dot Bridge

Call ChatGPT Dot from your phone, ask what your [BB](https://getbb.app) agents are doing, and hand them work by voice.

> **You:** What are my agents up to?
> **Dot:** Two are working. The thread "Landing page" is waiting for your answer.
> **You:** What did the producer finish?
> **Dot:** The video is cut, 12 minutes long. Subtitles are still missing.
> **You:** Tell the producer to make them.
> **Dot:** Done, the producer has it.

The exchange above is an example. It works with the phone locked.

## What you need

- BB 0.52 or later on Windows, macOS or Linux, x64 or arm64. Windows x64 has been tested with the SDK's fake host and a local tunnel endpoint. A live call through BB is still unverified.
- A ChatGPT account with Dot and custom MCP servers.
- An OpenAI Platform organization where you can create a [tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) and an API key.

OpenAI does not document how Dot uses custom tools during calls. It works today and may change.

## Set up

1. From this checkout, install the plugin in place. Keep this directory available to BB.

   ```sh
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

| Setting                 | Effect                                                                            |
| ----------------------- | --------------------------------------------------------------------------------- |
| **Only the list**       | Dot sees the threads you list                                                     |
| **All except the list** | Dot sees your own top-level threads. Child, hidden and plugin threads stay closed |
| **Let Dot send tasks**  | Dot can send a task to any thread open to it. Off by default                      |
| **Connect to OpenAI**   | Turn it off to cut Dot off at once                                                |

After you turn task sending on or off, or update the plugin, press **Refresh tools** in the ChatGPT settings of the server. Until then Dot keeps the old list of tools.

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
