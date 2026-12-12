"""Read a channel of the TypeR Discord server with the UploadR bot.

Runs on the VPS, where the bot's token stays (/root/UploadR/.env), and sends only GET requests:

    ssh vps '/root/UploadR/venv/bin/python - <channel id> <since, YYYY-MM-DD> [--json]' < scripts/discord-read.py

Prints the messages from that date on, oldest first: date (UTC), author, the message it answers,
its text, attachments and reactions. --json prints Discord's raw messages instead.
"""
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

API = "https://discord.com/api/v10"


def token():
    for line in open("/root/UploadR/.env", encoding="utf-8"):
        if line.startswith("DISCORD_TOKEN="):
            return line.split("=", 1)[1].strip().strip("\"'")
    raise SystemExit("DISCORD_TOKEN not found in /root/UploadR/.env")


def get(path, tok):
    while True:
        req = urllib.request.Request(API + path, headers={"Authorization": "Bot " + tok, "User-Agent": "DiscordBot (reader, 1.0)"})
        try:
            with urllib.request.urlopen(req) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 429:
                time.sleep(float(json.load(error).get("retry_after", 1)) + 0.2)
                continue
            raise SystemExit(f"HTTP {error.code} on {path}: {error.read()[:200]!r}")


def snowflake(date):
    ms = int(datetime.fromisoformat(date).replace(tzinfo=timezone.utc).timestamp() * 1000)
    return (ms - 1420070400000) << 22


def text(messages):
    by_id = {m["id"]: m for m in messages}
    for m in messages:
        author = m["author"].get("global_name") or m["author"]["username"]
        line = f"[{m['timestamp'][5:16].replace('T', ' ')}] {author} ({m['author']['username']}) #{m['id']}"
        ref = (m.get("message_reference") or {}).get("message_id")
        if ref:
            r = by_id.get(ref) or m.get("referenced_message")
            line += f" ↪ {r['author']['username']}: {(r.get('content') or '')[:60]!r}" if r else f" ↪ {ref}"
        print(line)
        if m.get("content"):
            print("  " + m["content"].replace("\n", "\n  "))
        for a in m.get("attachments", []):
            print(f"  [attachment] {a['filename']} {a['url']}")
        if m.get("reactions"):
            print("  [reactions] " + " ".join(f"{r['emoji']['name']}{r['count']}" for r in m["reactions"]))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 2:
        raise SystemExit(__doc__)
    channel, since = args
    tok = token()
    after, messages = snowflake(since), []
    while True:
        batch = sorted(get(f"/channels/{channel}/messages?limit=100&after={after}", tok), key=lambda m: int(m["id"]))
        messages += batch
        if len(batch) < 100:
            break
        after = batch[-1]["id"]
    if "--json" in sys.argv:
        json.dump(messages, sys.stdout)
    else:
        text(messages)
    print(f"{len(messages)} messages", file=sys.stderr)


if __name__ == "__main__":
    main()
