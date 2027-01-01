/**
 * Pages and files are served straight from ./public. This Worker only runs for /api/*:
 *   POST /api/games            start a game (two people, or one and the computer)
 *   GET  /api/games/:id        the game as the player sees it (secret in the x-seat header)
 *   POST /api/games/:id        a move (play, swap, pass, resign, rematch) or turn alerts (subscribe, unsubscribe)
 *   GET  /api/games/:id/ws     a WebSocket that gets the new view after every change (?s=secret)
 *   GET  /api/push-key         the public key pages need to sign up for turn alerts
 * Each game lives in its own Durable Object. There are no accounts: the secret in a player's link
 * is what lets them play their tiles.
 */
import { DurableObject } from "cloudflare:workers";
import { act, view, newGame, type Action, type Move, type Pair, type Seat, type State } from "../shared/game.ts";
import { BOTS, choose, findMoves, type Level } from "../shared/bot.ts";
import { has } from "../shared/dawg.ts";
import { send, validSubscription, type Subscription, type Vapid } from "./push.ts";
import wordsData from "../data/words.bin";
import commonData from "../data/common.bin";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const MAX_BODY = 4096;
const MAX_DEVICES = 5;

const words = new Uint32Array(wordsData);
const common = new Uint32Array(commonData);
const isWord = (word: string) => has(words, word);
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
const other = (seat: Seat): Seat => (seat ? 0 : 1);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/games" && request.method === "POST") return create(request, env, url);
    if (url.pathname === "/api/push-key") return json({ key: env.VAPID_PUBLIC });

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
  const body = (await request.json().catch(() => null)) as { me?: unknown; them?: unknown; level?: unknown } | null;
  const level = typeof body?.level === "string" && body.level in BOTS ? (body.level as Level) : null;
  const names: Pair<string> = [cleanName(body?.me), level ? BOTS[level].name : cleanName(body?.them)];
  if (!names[0] || !names[1]) return json({ error: level ? "Tell us your name." : "Both players need a name." }, 400);

  const id = token(10);
  const secrets: Pair<string> = [token(16), token(16)];
  const made = await env.GAME.get(env.GAME.idFromName(id)).fetch("https://game/init", {
    method: "POST",
    body: JSON.stringify({ names, secrets, level }),
  });
  if (!made.ok) return json({ error: "Couldn't start the game. Try again." }, 500);
  // The computer's secret never leaves the server.
  return json({ id, secrets: level ? [secrets[0]] : secrets });
}

type Devices = Pair<Subscription[]>;
type Extra = { type: "subscribe"; sub: unknown } | { type: "unsubscribe"; endpoint: unknown };

/**
 * One game. It keeps the whole state in storage and in memory, and uses WebSocket hibernation so
 * an open game costs nothing while both players are thinking. The computer plays from an alarm,
 * a moment after your move, so it feels like it's thinking.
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

  private async save(next: State) {
    await this.ctx.storage.put("state", next);
    this.state = next;
    this.broadcast(next);
    if (next.bot && !next.over && next.turn === next.bot.seat) await this.ctx.storage.setAlarm(Date.now() + 1200 + random(1600));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.host === "game" && url.pathname === "/init") {
      if (await this.load()) return json({ error: "Exists" }, 409);
      const { names, secrets, level } = (await request.json()) as Pick<State, "names" | "secrets"> & { level: Level | null };
      const s = newGame(names, secrets, random);
      if (level) s.bot = { seat: 1, level };
      await this.save(s);
      return json({ ok: true });
    }

    const s = await this.load();
    if (!s) return json({ error: "There's no game here. Check the link." }, 404);
    const found = s.secrets.indexOf(url.searchParams.get("s") ?? request.headers.get("x-seat") ?? "");
    if (found < 0 || found === s.bot?.seat) return json({ error: "This link doesn't belong to a player in this game." }, 403);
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
    let action: Action | Extra;
    try {
      action = JSON.parse(text);
    } catch {
      return json({ error: "That move didn't make sense." }, 400);
    }
    if (action.type === "subscribe" || action.type === "unsubscribe") return this.devices(seat, action);

    // Work on a copy, so a move that fails halfway leaves the game as it was.
    const next = structuredClone(s);
    const error = act(next, seat, action, isWord, random);
    if (error) return json({ error }, 400);
    await this.save(next);
    if (!next.bot) this.ctx.waitUntil(this.alert(next, seat, action.type === "rematch", url.pathname.split("/")[3]));
    return json(view(next, seat));
  }

  /** The computer's turn. */
  async alarm() {
    const s = await this.load();
    if (!s?.bot || s.over || s.turn !== s.bot.seat) return;
    const { seat, level } = s.bot;
    const rack = s.racks[seat];
    const choice = choose(findMoves(s.board, rack, level === "hard" ? words : common), rack, s.bag.length, level, random);
    const next = structuredClone(s);
    // Its moves come from the word list, so this can't fail; passing is the safe fallback.
    if (act(next, seat, choice, isWord, random)) act(next, seat, { type: "pass" }, isWord, random);
    await this.save(next);
  }

  private async devices(seat: Seat, action: Extra) {
    const all = (await this.ctx.storage.get<Devices>("devices")) ?? [[], []];
    if (action.type === "subscribe") {
      if (!validSubscription(action.sub)) return json({ error: "That browser can't get alerts." }, 400);
      const { endpoint, keys } = action.sub;
      all[seat] = [{ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, ...all[seat].filter((d) => d.endpoint !== endpoint)].slice(0, MAX_DEVICES);
    } else {
      all[seat] = all[seat].filter((d) => d.endpoint !== action.endpoint);
    }
    await this.ctx.storage.put("devices", all);
    return json({ ok: true, devices: all[seat].length });
  }

  /** Tells the other player what just happened, if it's news to them. */
  private async alert(s: State, by: Seat, rematch: boolean, id: string) {
    const to = other(by);
    const all = (await this.ctx.storage.get<Devices>("devices")) ?? [[], []];
    if (!all[to].length || !this.env.VAPID_PRIVATE_JWK) return;
    // They have the board open and just watched it happen; no need to buzz.
    if (this.ctx.getWebSockets(String(to)).some((ws) => ws.readyState === WebSocket.OPEN)) return console.log("alert skipped: board open");
    const name = s.names[by];
    let title: string, body: string;
    if (rematch) {
      title = `${name} started a new game`;
      body = s.turn === to ? "You go first." : `${name} goes first.`;
    } else if (s.over) {
      const w = s.over.winner;
      title = "Game over";
      body = w === null ? `A draw, ${s.scores[0]} all.` : w === to ? `You won, ${s.scores[to]} to ${s.scores[by]}!` : `${name} won, ${s.scores[by]} to ${s.scores[to]}.`;
    } else if (s.turn === to) {
      title = "Your turn";
      body = `${describe(s.moves.at(-1)!, name)} You ${s.scores[to]}, ${name} ${s.scores[by]}.`;
    } else return;

    const vapid: Vapid = { publicKey: this.env.VAPID_PUBLIC, privateJwk: this.env.VAPID_PRIVATE_JWK, subject: "https://words.djmiskey.com" };
    const message = { title, body, url: `/g/${id}/${s.secrets[to]}`, tag: id };
    const results = await Promise.all(all[to].map((d) => send(d, message, vapid).catch((err) => (console.log("push failed", String(err)), 0))));
    console.log("alert sent", results.join());
    for (const [k, status] of results.entries()) if (status < 200 || status > 299) console.log("push refused", status, new URL(all[to][k].endpoint).host);
    const gone = all[to].filter((_, k) => results[k] === 404 || results[k] === 410);
    if (gone.length) {
      all[to] = all[to].filter((d) => !gone.includes(d));
      await this.ctx.storage.put("devices", all);
    }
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

function describe(m: Move, name: string) {
  if (m.kind === "play") return `${name} played ${m.words.join(", ")} for ${m.score}.`;
  if (m.kind === "swap") return `${name} swapped ${m.n === 1 ? "a tile" : `${m.n} tiles`}.`;
  if (m.kind === "pass") return `${name} passed.`;
  return `${name} resigned.`;
}
