# Wolfras Connector

Lets Claude (claude.ai, including the Free plan) work with files and commands on your computer.

    Claude  ->  this connector (your cloud server)  <-  Wolfras AI (your computer)

Your computer connects out to the server, so it needs no public address and no open port.
The server stores no files; it only passes requests on. It does see them as they pass, so host it on a server you control.

## 1. On your cloud server

You need Docker and a domain (or subdomain) whose DNS points at the server, with ports 80 and 443 open.

    git clone <your wolfras-ai repo> && cd wolfras-ai/connector
    cp .env.example .env
    openssl rand -hex 32          # put this in AGENT_TOKEN
    nano .env                     # DOMAIN, PASSWORD, AGENT_TOKEN
    docker compose up -d --build

Check: open `https://YOUR-DOMAIN/health` — it shows `wolfras-connector`.

Without Docker (or on a host like Render or Railway that gives you HTTPS): run `node relay.mjs`
(Node 20 or newer) with `PUBLIC_URL`, `PASSWORD`, `AGENT_TOKEN` and `PORT` set. Run one copy only:
it keeps waiting requests in memory.

## 2. In Wolfras AI on your computer

Settings > Claude: enter `https://YOUR-DOMAIN` and the same AGENT_TOKEN, add the folders, choose
what is allowed, switch it on, and Save. It should say **Connected**. Keep the app open.

## 3. In Claude

Settings > Connectors > add a custom connector with the URL `https://YOUR-DOMAIN/mcp`.
Claude opens a page from your server: type your PASSWORD. The Free plan allows one custom connector.

Then ask, for example: "Use Wolfras to list my folders, then fix the bug in my project."

## Messaging Claude from the app

The **Claude** tab has a message box. Claude cannot be started from there: first send this once in claude.ai:

> Use the Wolfras tools and listen to me there: call wait_for_message, do what my message asks in my shared folders, answer with reply_to_user, then wait again.

Then type in the app. Claude answers in the tab. It stops listening after about 6 quiet minutes, or when claude.ai
reaches its limit for one reply or your plan's usage limit; send "keep listening" in claude.ai to resume.
When claude.ai asks, allow the Wolfras tools always, or it will stop to ask you there each time.
Messages are kept in memory only and are gone when the app closes.

## Safety

- Folders limit the file tools only. **A command can reach anything your user can**, so leave commands on "Ask me" or "Off".
- "Allow" means no question on your computer: then whoever controls your Claude account, or text that tricks Claude, can change files.
- To cut access: switch it off in the app, or change PASSWORD or AGENT_TOKEN on the server and restart it (everyone is signed out).
- Files Claude reads are sent to Claude, like anything you paste into a chat.

## Phone remote control

1. Update the server: `git pull && cd connector && sudo docker compose up -d --build`
2. On the computer: Wolfras AI > Settings > Remote. Switch on "Phone remote control", enter the server address and computer token, Save.
3. On the phone: open `https://your-domain/app`, sign in with the connector password, then "Add to Home screen".

The computer must be on, awake, with Wolfras AI open. The phone can send and queue messages, watch and stop tasks, allow or deny questions, switch the model and read files of the chat's folder. It cannot change settings or the permission mode. Chat text passes through your server and is kept only in its memory while remote control is on.

Behind your own web server instead of the included Caddy: set `TRUST_PROXY=1` only if that server adds `X-Forwarded-For`.
