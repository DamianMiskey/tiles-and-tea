/**
 * Pages and files are served straight from ./public. This Worker only runs for /api/*:
 *   POST /api/games            start a game, returns its id and one secret per player
 *   GET  /api/games/:id        the game as the player sees it (secret in the x-seat header)
 *   POST /api/games/:id        a move: play, swap, pass, resign or rematch
 *   GET  /api/games/:id/ws     a WebSocket that gets the new view after every change (?s=secret)
 * Each game lives in its own Durable Object. There are no accounts: the secret in a player's link
 * is what lets them play their tiles.
 */
import { DurableObject } from "cloudflare:workers";
import { act, newGame, view, type Action, type Pair, type Seat, type State } from "../shared/game.ts";
import words from "../data/words.txt";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const MAX_BODY = 4096;

let dictionary: Set<string> | undefined;
const isWord = (word: string) => (dictionary ??= new Set(words.split("\n"))).has(word);
const random = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const token = (length: number) => Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => ALPHABET[b % 32]).join("");
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const sameOrigin = (request: Request, url: URL) => {
  const origin = request.headers.get("origin");
  return !!origin && new URL(origin).host === url.host;
};
const cleanName = (name: unknown) =>
  typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 20) : "";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/games" && request.method === "POST") return create(request, env, url);

    const match = url.pathname.match(/^\/api\/games\/([a-z2-9]{10})(\/ws)?$/);
    if (!match) return json({ error: "Not found" }, 404);
    if (request.method === "POST" && !sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
    if (match[2]) {
      if (request.headers.get("upgrade") !== "websocket") return json({ error: "Expected a WebSocket" }, 426);
      if (!sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
    }
    return env.GAME.get(env.GAME.idFromName(match[1])).fetch(request);
  },
} satisfies ExportedHandler<Env>;

async function create(request: Request, env: Env, url: URL) {
  if (!sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
  const { success } = await env.CREATE_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" });
  if (!success) return json({ error: "Too many new games. Try again in a minute." }, 429);
  const body = (await request.json().catch(() => null)) as { me?: unknown; them?: unknown } | null;
  const names: Pair<string> = [cleanName(body?.me), cleanName(body?.them)];
  if (!names[0] || !names[1]) return json({ error: "Both players need a name." }, 400);

  const id = token(10);
  const secrets: Pair<string> = [token(16), token(16)];
  const made = await env.GAME.get(env.GAME.idFromName(id)).fetch("https://game/init", {
    method: "POST",
    body: JSON.stringify({ names, secrets }),
  });
  if (!made.ok) return json({ error: "Couldn't start the game. Try again." }, 500);
  return json({ id, secrets });
}

/**
 * One game. It keeps the whole state in storage and in memory, and uses WebSocket hibernation so
 * an open game costs nothing while both players are thinking.
 */
export class Game extends DurableObject<Env> {
  private state: State | null | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private async load() {
    if (this.state === undefined) this.state = (await this.ctx.storage.get<State>("state")) ?? null;
    return this.state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.host === "game" && url.pathname === "/init") {
      if (await this.load()) return json({ error: "Exists" }, 409);
      const { names, secrets } = (await request.json()) as Pick<State, "names" | "secrets">;
      this.state = newGame(names, secrets, random);
      await this.ctx.storage.put("state", this.state);
      return json({ ok: true });
    }

    const s = await this.load();
    if (!s) return json({ error: "There's no game here. Check the link." }, 404);
    const found = s.secrets.indexOf(url.searchParams.get("s") ?? request.headers.get("x-seat") ?? "");
    if (found < 0) return json({ error: "This link doesn't belong to a player in this game." }, 403);
    const seat = found as Seat;

    if (url.pathname.endsWith("/ws")) {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [String(seat)]);
      server.send(JSON.stringify(view(s, seat)));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (request.method === "GET") return json(view(s, seat));
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: "That move is too big." }, 413);
    let action: Action;
    try {
      action = JSON.parse(text);
    } catch {
      return json({ error: "That move didn't make sense." }, 400);
    }
    // Work on a copy, so a move that fails halfway leaves the game as it was.
    const next = structuredClone(s);
    const error = act(next, seat, action, isWord, random);
    if (error) return json({ error }, 400);
    await this.ctx.storage.put("state", next);
    this.state = next;
    this.broadcast(next);
    return json(view(next, seat));
  }

  private broadcast(s: State) {
    for (const ws of this.ctx.getWebSockets()) {
      const seat = Number(this.ctx.getTags(ws)[0]) as Seat;
      try {
        ws.send(JSON.stringify(view(s, seat)));
      } catch {
        // Closed while we were sending; its page reconnects on its own.
      }
    }
  }

  webSocketMessage() {
    // The page only sends pings, which are answered without waking the game.
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {
      // Already closed.
    }
  }
}
