/**
 * The whole page: a home screen (your games, start a new one) and the board for one game.
 * The server has the final say on every move; this only previews and sends them.
 */
import { CENTER, COUNTS, evaluate, PREMIUMS, RACK, SIZE, VALUES, type Place, type Result } from "../shared/rules.ts";
import type { Action, Move, View } from "../shared/game.ts";
import { BOTS, type Level } from "../shared/bot.ts";

const app = document.getElementById("app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LABELS: Record<string, string> = { tw: "3W", dw: "2W", tl: "3L", dl: "2L", "": "" };
const NAMES: Record<string, string> = { tw: "triple word", dw: "double word", tl: "triple letter", dl: "double letter" };

const tileHtml = (l: string, blank = false) =>
  `<span class="tile${blank || l === "?" ? " blank" : ""}"><b>${l === "?" ? "" : l}</b>${blank || l === "?" ? "" : `<i>${VALUES[l]}</i>`}</span>`;

/* ---------- Games saved on this device ---------- */

type Saved = { id: string; secret: string; me: string; them: string; theirLink?: string };
const SAVED = "tt-games";
function saved(): Saved[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? "[]");
  } catch {
    return [];
  }
}
function remember(game: Saved) {
  const old = saved().find((g) => g.id === game.id);
  try {
    localStorage.setItem(SAVED, JSON.stringify([{ ...old, ...game }, ...saved().filter((g) => g.id !== game.id)].slice(0, 30)));
  } catch {
    // Private browsing: the link itself still works.
  }
}

const NAME = "tt-name";
const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not remembered; nothing else breaks.
  }
};

/* ---------- Talking to the server ---------- */

async function api(id: string, secret: string, action?: Action): Promise<View> {
  const res = await fetch(`/api/games/${id}`, {
    method: action ? "POST" : "GET",
    headers: { "x-seat": secret, ...(action ? { "content-type": "application/json" } : {}) },
    body: action ? JSON.stringify(action) : undefined,
  });
  const body = await res.json().catch(() => ({ error: "Couldn't reach the game. Check your connection." }));
  if (!res.ok) throw new Error(body.error ?? "Something went wrong.");
  return body;
}

/** The word list, for previews. Loaded once, after the board is up. */
let dictionary: Set<string> | null = null;
let dictionaryLoading = false;
function loadDictionary(then: () => void) {
  if (dictionary || dictionaryLoading) return;
  dictionaryLoading = true;
  fetch("/words.txt")
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
    .then((text) => {
      dictionary = new Set(text.split("\n"));
      then();
    })
    .catch(() => (dictionaryLoading = false));
}

/* ---------- Home ---------- */

function home() {
  document.title = "Tiles & Tea";
  const games = saved();
  app.innerHTML = `
  <main class="home">
    <header class="masthead">
      <h1><span class="spell" aria-label="Tiles">${[..."TILES"].map((l) => tileHtml(l)).join("")}</span><em>&amp; Tea</em></h1>
      <p>A slow, friendly word game for two. Take your turn whenever you have a minute. The board waits for you.</p>
    </header>
    ${games.length ? `<section class="card"><h2>Your games</h2><ul class="games">${games
      .map((g) => `<li><a href="/g/${g.id}/${g.secret}"><span>${esc(g.me)} <small>and</small> ${esc(g.them)}</span><span class="badge" data-game="${g.id}">…</span></a></li>`)
      .join("")}</ul></section>` : ""}
    <section class="card">
      <h2>Start a new game</h2>
      <div class="modes" role="group" aria-label="Who to play">
        <button type="button" class="mode on" data-mode="person" aria-pressed="true">A person</button>
        <button type="button" class="mode" data-mode="bot" aria-pressed="false">The computer</button>
      </div>
      <form id="create" class="create">
        <label>Your name<input name="me" maxlength="20" autocomplete="given-name" required value="${esc(stored(NAME) ?? "")}"></label>
        <label data-for="person">Who are you playing?<input name="them" maxlength="20" required></label>
        <fieldset class="levels" data-for="bot" hidden>
          <legend>Pick your opponent</legend>
          ${(Object.keys(BOTS) as Level[]).map((l) => `<label class="level"><input type="radio" name="level" value="${l}"${l === "medium" ? " checked" : ""}><span><strong>${BOTS[l].name}</strong><small>${BOTS[l].blurb}</small></span></label>`).join("")}
        </fieldset>
        <button class="primary">Start the game</button>
        <p class="error" id="createError" hidden></p>
      </form>
      <div id="made" hidden></div>
    </section>
    <section class="card how">
      <h2>How to play</h2>
      <ol>
        <li>Each of you has seven letter tiles. Take turns making words on the board, crossword style.</li>
        <li>The first word must cover the <span class="swatch star">✦</span> in the middle. After that, every word joins onto tiles already down.</li>
        <li>Letters score the number on the tile. Coloured squares boost the tile or word you play on them:
          <span class="legend">${(["dl", "tl", "dw", "tw"] as const).map((p) => `<span><span class="swatch ${p}">${LABELS[p]}</span>${NAMES[p]}</span>`).join("")}</span></li>
        <li>Use all seven tiles in one turn for 50 bonus points. Blank tiles can be any letter but score nothing.</li>
        <li>Stuck? Swap some tiles for new ones, or pass. The game ends when someone plays their last tile with the bag empty, or after six turns in a row without points.</li>
      </ol>
      <p class="small">Words are checked against a list of about 184,000 English words, with British and American spellings.</p>
    </section>
  </main>`;

  for (const g of games) {
    api(g.id, g.secret)
      .then((v) => {
        const badge = app.querySelector<HTMLElement>(`[data-game="${g.id}"]`);
        if (!badge) return;
        const mine = v.turn === v.seat && !v.over;
        badge.textContent = v.over ? "Finished" : mine ? "Your turn" : `${v.names[v.turn]}'s turn`;
        badge.classList.toggle("go", mine);
      })
      .catch(() => {
        const badge = app.querySelector<HTMLElement>(`[data-game="${g.id}"]`);
        if (badge) badge.textContent = "Not found";
      });
  }

  const form = document.getElementById("create") as HTMLFormElement;
  const error = document.getElementById("createError")!;
  let mode: "person" | "bot" = "person";
  app.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      mode = b.dataset.mode as typeof mode;
      app.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((x) => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      form.querySelectorAll<HTMLElement>("[data-for]").forEach((el) => (el.hidden = el.dataset.for !== mode));
      form.querySelector<HTMLInputElement>("input[name=them]")!.disabled = mode === "bot";
    }),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const me = String(data.get("me")).trim(), them = String(data.get("them") ?? "").trim();
    const level = mode === "bot" ? (String(data.get("level")) as Level) : null;
    store(NAME, me);
    const button = form.querySelector<HTMLButtonElement>("button.primary")!;
    button.disabled = true;
    error.hidden = true;
    try {
      const res = await fetch("/api/games", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(level ? { me, level } : { me, them }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn't start the game.");
      if (level) {
        remember({ id: body.id, secret: body.secrets[0], me, them: BOTS[level].name });
        location.href = `/g/${body.id}/${body.secrets[0]}`;
        return;
      }
      const mine = `/g/${body.id}/${body.secrets[0]}`;
      const theirs = `${location.origin}/g/${body.id}/${body.secrets[1]}`;
      remember({ id: body.id, secret: body.secrets[0], me, them, theirLink: theirs });
      form.hidden = true;
      showInvite(document.getElementById("made")!, them, theirs, mine);
    } catch (err) {
      error.textContent = (err as Error).message;
      error.hidden = false;
      button.disabled = false;
    }
  });
}

/** The link for the other player, with Share and Copy. */
function showInvite(box: HTMLElement, them: string, link: string, mine?: string) {
  box.hidden = false;
  box.innerHTML = `
    <p class="lead">Now send <strong>${esc(them)}</strong> their link. It's theirs alone: whoever opens it plays their tiles.</p>
    <input class="link" readonly value="${esc(link)}" aria-label="${esc(them)}'s link">
    <div class="row">
      ${"share" in navigator ? `<button class="primary" data-share>Send to ${esc(them)}</button>` : ""}
      <button data-copy>${"share" in navigator ? "Copy" : "Copy link"}</button>
    </div>
    ${mine ? `<a class="button${"share" in navigator ? "" : " primary"}" href="${mine}">Open the board</a>
    <p class="small">Your own link is saved on this device. Bookmark the board, or add it to your home screen, to find it again.</p>` : ""}`;
  const input = box.querySelector<HTMLInputElement>(".link")!;
  box.querySelector("[data-share]")?.addEventListener("click", () => {
    navigator.share({ title: "Tiles & Tea", text: `Your move, ${them}! Come and play Tiles & Tea with me.`, url: link }).catch(() => {});
  });
  box.querySelector<HTMLButtonElement>("[data-copy]")!.addEventListener("click", (e) => {
    const button = e.currentTarget as HTMLButtonElement;
    navigator.clipboard.writeText(link).then(
      () => {
        button.textContent = "Copied";
        setTimeout(() => (button.textContent = "Copy"), 1600);
      },
      () => input.select(),
    );
  });
  input.addEventListener("focus", () => input.select());
}

/* ---------- The board ---------- */

type Slot = { id: number; l: string };
type Pending = Place & { slot: number };

function game(id: string, secret: string) {
  let v: View | null = null;
  let slots: Slot[] = [];
  let nextSlot = 0;
  let pending: Pending[] = [];
  let selected: number | null = null;
  let cursor: { i: number; across: boolean } | null = null;
  let swapping: Set<number> | null = null;
  let confirming: "pass" | "resign" | null = null;
  let busy = false;
  let note: { text: string; bad?: boolean } | null = null;
  let noteTimer = 0;
  const HAND = `tt-hand-${id}`;

  app.innerHTML = `
  <main class="game">
    <header class="bar">
      <a class="back" href="/" aria-label="All games">‹</a>
      <div class="scores" id="scores"></div>
    </header>
    <div class="status" id="status" role="status"></div>
    <div class="boardwrap"><div class="board" id="board" role="grid" aria-label="Board"></div></div>
    <div class="side">
      <div class="preview" id="preview" aria-live="polite"></div>
      <div class="rack" id="rack" aria-label="Your tiles"></div>
      <div class="actions" id="actions"></div>
      <div class="alerts" id="alerts" hidden></div>
      <details class="more" id="more">
        <summary>Moves, tiles left and more</summary>
        <div id="moreBody"></div>
      </details>
    </div>
  </main>`;
  const $ = (sel: string) => app.querySelector<HTMLElement>(sel)!;
  const boardEl = $("#board"), rackEl = $("#rack");

  const mine = () => !!v && v.turn === v.seat && !v.over;
  const pendingAt = (i: number) => pending.find((p) => p.i === i);
  const inRack = () => slots.filter((s) => !pending.some((p) => p.slot === s.id));
  const them = () => (v ? v.names[v.seat ? 0 : 1] : "");
  const fresh = () => {
    const last = v?.moves.findLast((m) => m.kind === "play");
    return new Set(last?.kind === "play" ? last.cells : []);
  };

  function flash(text: string, bad = false) {
    note = { text, bad };
    clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => ((note = null), renderPreview()), bad ? 5000 : 3500);
    renderPreview();
  }

  /** Keeps your tile order when the rack changes, and drops tiles set out on squares now taken. */
  function reconcile(rack: string[]) {
    const left = [...rack];
    const kept = slots.filter((s) => {
      const k = left.indexOf(s.l);
      if (k < 0) return false;
      left.splice(k, 1);
      return true;
    });
    slots = [...kept, ...left.map((l) => ({ id: ++nextSlot, l }))];
    pending = pending.filter((p) => slots.some((s) => s.id === p.slot) && !v!.board[p.i]);
    if (selected !== null && !inRack().some((s) => s.id === selected)) selected = null;
  }

  function saveHand() {
    try {
      localStorage.setItem(HAND, JSON.stringify({
        round: v?.round,
        order: slots.map((s) => s.l),
        pending: pending.map((p) => ({ i: p.i, l: p.l, b: p.b, k: slots.findIndex((s) => s.id === p.slot) })),
      }));
    } catch {
      // Not remembered; nothing else breaks.
    }
  }

  function restoreHand(view: View) {
    try {
      const hand = JSON.parse(localStorage.getItem(HAND) ?? "null");
      if (!hand || hand.round !== view.round || [...hand.order].sort().join() !== [...view.rack].sort().join()) return;
      slots = hand.order.map((l: string) => ({ id: ++nextSlot, l }));
      pending = hand.pending
        .filter((p: { i: number; k: number }) => slots[p.k] && !view.board[p.i])
        .map((p: Place & { k: number }) => ({ i: p.i, l: p.l, b: p.b, slot: slots[p.k].id }));
    } catch {
      // Start with a fresh hand.
    }
  }

  function apply(next: View) {
    if (v && next.round === v.round && next.v < v.v) return;
    const before = v;
    if (!before) restoreHand(next);
    if (before && next.round !== before.round) (pending = []), (slots = []), (cursor = null), (swapping = null);
    v = next;
    reconcile(next.rack);
    remember({ id, secret, me: next.names[next.seat], them: them() });
    if (before && next.round !== before.round) flash("New game! Good luck.");
    else if (before && next.v > before.v) {
      const last = next.moves.at(-1);
      if (last && last.p !== next.seat) flash(describe(last, next));
    }
    if (before?.over === null && next.over) confirming = null;
    render();
    if (!before) renderAlerts();
    // The computer answers over the socket; check by hand in case the socket is down.
    clearTimeout(botTimer);
    if (next.bot && !next.over && next.turn === next.bot.seat) botTimer = window.setTimeout(() => api(id, secret).then(apply, () => {}), 6000);
  }
  let botTimer = 0;

  /* --- Turn alerts (Web Push) --- */

  const ALERTS = `tt-alerts-${id}`;
  let pushKey: Uint8Array<ArrayBuffer> | null = null;
  fetch("/api/push-key")
    .then((r) => r.json())
    .then((b: { key?: string }) => {
      if (!b.key) return;
      const raw = atob(b.key.replace(/-/g, "+").replace(/_/g, "/"));
      pushKey = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      renderAlerts();
    })
    .catch(() => {});

  async function renderAlerts() {
    const box = $("#alerts");
    if (!v || v.bot) return void (box.hidden = true);
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    box.hidden = false;
    if (!supported) {
      if (ios && !standalone) box.innerHTML = `<p><strong>Want a nudge when it's your turn?</strong> Tap <b>Share</b>, then <b>Add to Home Screen</b>. Open Tiles &amp; Tea from your home screen and turn alerts on there.</p>`;
      else box.hidden = true;
      return;
    }
    if (Notification.permission === "denied") {
      box.innerHTML = `<p>Turn alerts are blocked for this site. You can allow them in your browser or phone settings.</p>`;
      return;
    }
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    const on = !!subscription && Notification.permission === "granted" && stored(ALERTS) === subscription.endpoint;
    box.innerHTML = on
      ? `<p><span class="bell" aria-hidden="true"></span>We'll tell you when it's your turn.</p><button class="quiet" data-alerts="off">Turn off</button>`
      : `<p><span class="bell" aria-hidden="true"></span>Get a notification when ${esc(them())} has played.</p><button data-alerts="on"${pushKey ? "" : " disabled"}>Turn on</button>`;
  }

  async function post(body: object) {
    const res = await fetch(`/api/games/${id}`, { method: "POST", headers: { "x-seat": secret, "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error ?? "Couldn't reach the game.");
  }

  async function alerts(turnOn: boolean) {
    try {
      if (turnOn) {
        // Asked first, straight from the tap, which is what iPhones require.
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw new Error("Alerts weren't allowed, so we can't send them.");
        const registration = await navigator.serviceWorker.ready;
        const subscription = (await registration.pushManager.getSubscription()) ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey! }));
        await post({ type: "subscribe", sub: subscription.toJSON() });
        store(ALERTS, subscription.endpoint);
        flash("Alerts on. We'll tell you when it's your turn.");
      } else {
        const subscription = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
        if (subscription) await post({ type: "unsubscribe", endpoint: subscription.endpoint });
        store(ALERTS, null);
        flash("Alerts off for this game.");
      }
    } catch (err) {
      flash((err as Error).message || "Couldn't change alerts.", true);
    }
    renderAlerts();
  }

  /* --- Moves --- */

  async function send(action: Action) {
    if (busy) return;
    busy = true;
    renderActions();
    try {
      const next = await api(id, secret, action);
      if (action.type === "play") (pending = []), (cursor = null);
      swapping = null;
      confirming = null;
      apply(next);
      const last = next.moves.at(-1);
      if (action.type === "play" && last?.kind === "play") flash(`${last.words.join(", ")} for ${last.score}. Nice.`);
    } catch (err) {
      flash((err as Error).message, true);
    } finally {
      busy = false;
      render();
    }
  }

  const play = () => {
    if (!mine() || !pending.length) return;
    send({ type: "play", places: pending.map(({ i, l, b }) => (b ? { i, l, b } : { i, l })) });
  };

  async function placeAt(slotId: number, i: number, letter?: string) {
    const slot = slots.find((s) => s.id === slotId);
    if (!slot || v!.board[i]) return false;
    let l = slot.l, b: 1 | undefined;
    if (slot.l === "?") {
      const chosen = letter ?? (await pickLetter());
      if (!chosen) return false;
      (l = chosen), (b = 1);
    }
    pending = pending.filter((p) => p.slot !== slotId);
    pending.push(b ? { i, l, b, slot: slotId } : { i, l, slot: slotId });
    return true;
  }

  const recall = (i?: number) => {
    pending = i === undefined ? [] : pending.filter((p) => p.i !== i);
    render();
  };

  function nextFree(i: number, across: boolean): number | null {
    for (;;) {
      if (across ? i % SIZE === SIZE - 1 : i >= SIZE * (SIZE - 1)) return null;
      i += across ? 1 : SIZE;
      if (!v!.board[i] && !pendingAt(i)) return i;
    }
  }

  /** Puts a tile at the cursor and moves the cursor on, like typing. */
  async function typeAt(slotId: number, letter?: string) {
    if (!cursor) return;
    const { i, across } = cursor;
    if (await placeAt(slotId, i, letter)) {
      const next = nextFree(i, across);
      cursor = next === null ? null : { i: next, across };
    }
    render();
  }

  async function tapSquare(i: number) {
    if (!v || v.board[i] || swapping) return;
    const here = pendingAt(i);
    if (here) {
      // Tap a tile you've set out to take it back, or swap in the tile you had picked.
      if (selected !== null) {
        const pick = selected;
        selected = null;
        pending = pending.filter((p) => p !== here);
        await placeAt(pick, i);
      } else recall(i);
      cursor = null;
    } else if (selected !== null) {
      const pick = selected;
      selected = null;
      await placeAt(pick, i);
      cursor = null;
    } else {
      // No tile picked: this square becomes where the next tiles you tap will go.
      cursor = cursor?.i === i ? { i, across: !cursor.across } : { i, across: cursor?.across ?? true };
    }
    render();
  }

  function tapRack(slotId: number) {
    if (swapping) {
      if (!swapping.delete(slotId)) swapping.add(slotId);
    } else if (cursor) {
      return typeAt(slotId);
    } else {
      selected = selected === slotId ? null : slotId;
    }
    render();
  }

  /* --- Dragging tiles (pointer events work the same for fingers and mice) --- */

  let drag: { slot: number | null; from: number | null; sq: number | null; x: number; y: number; pointer: number; el: HTMLElement; ghost?: HTMLElement; over?: Element | null } | null = null;

  const target = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("[data-sq], #rack") ?? null;

  // Every tap and drag starts here. Only tiles can be dragged; a press on an empty square is a tap.
  app.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || drag) return;
    const el = (e.target as Element).closest<HTMLElement>("[data-slot], [data-pending], [data-sq]");
    if (!el) return;
    const from = el.dataset.pending ? Number(el.dataset.pending) : null;
    const slot = from !== null ? (pendingAt(from)?.slot ?? null) : el.dataset.slot ? Number(el.dataset.slot) : null;
    const sq = slot === null && el.dataset.sq ? Number(el.dataset.sq) : null;
    if (slot === null && sq === null) return;
    drag = { slot, from, sq, x: e.clientX, y: e.clientY, pointer: e.pointerId, el };
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointer || drag.slot === null || swapping) return;
    if (!drag.ghost) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
      const p = drag.from !== null ? pendingAt(drag.from) : null;
      const slot = slots.find((s) => s.id === drag!.slot)!;
      drag.ghost = document.createElement("div");
      drag.ghost.className = "ghost";
      drag.ghost.innerHTML = tileHtml(p ? p.l : slot.l, !!p?.b);
      document.body.append(drag.ghost);
      drag.el.classList.add("lifted");
      selected = null;
    }
    drag.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    const over = target(e.clientX, e.clientY);
    if (over !== drag.over) {
      drag.over?.classList.remove("over");
      over?.classList.add("over");
      drag.over = over;
    }
  });

  const endDrag = async (e: PointerEvent, cancelled: boolean) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    if (!d.ghost) {
      // A tap, not a drag. A finger that wandered off to scroll the page doesn't count.
      if (cancelled || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) return;
      if (d.sq !== null) tapSquare(d.sq);
      else if (d.from !== null) tapSquare(d.from);
      else if (d.slot !== null) tapRack(d.slot);
      return;
    }
    d.ghost.remove();
    d.over?.classList.remove("over");
    d.el.classList.remove("lifted");
    const over = cancelled ? null : target(e.clientX, e.clientY);
    const slotId = d.slot!;
    if (over?.id === "rack") {
      if (d.from !== null) pending = pending.filter((p) => p.i !== d.from);
      // Drop between tiles to reorder your rack.
      const before = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-slot]");
      const moving = slots.find((s) => s.id === slotId)!;
      slots = slots.filter((s) => s !== moving);
      const k = before ? slots.findIndex((s) => s.id === Number(before.dataset.slot)) : -1;
      slots.splice(k < 0 ? slots.length : k, 0, moving);
    } else if (over instanceof HTMLElement && over.dataset.sq) {
      const i = Number(over.dataset.sq);
      if (!v!.board[i] && i !== d.from) {
        const moving = d.from !== null ? pendingAt(d.from) : undefined;
        const bumped = pendingAt(i);
        if (bumped) {
          pending = pending.filter((p) => p !== bumped);
          // Two tiles on the board trade places; a tile from the rack sends the other one home.
          if (moving) pending.push({ ...bumped, i: moving.i });
        }
        await placeAt(slotId, i, moving?.b ? moving.l : undefined);
        cursor = null;
      }
    }
    render();
  };
  window.addEventListener("pointerup", (e) => endDrag(e, false));
  window.addEventListener("pointercancel", (e) => endDrag(e, true));

  // Keyboard presses on rack buttons (Tab, then Enter or Space). Pointer taps are handled above.
  app.addEventListener("click", (e) => {
    const slotEl = (e.target as Element).closest<HTMLElement>("[data-slot]");
    if (slotEl && e.detail === 0) tapRack(Number(slotEl.dataset.slot));
  });

  /* --- Keyboard: click a square, then type --- */

  window.addEventListener("keydown", (e) => {
    if (!v || e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest("input, textarea, .sheet")) return;
    const key = e.key.toUpperCase();
    if (/^[A-Z]$/.test(key) && cursor) {
      const slot = inRack().find((s) => s.l === key) ?? inRack().find((s) => s.l === "?");
      if (slot) typeAt(slot.id, key);
      e.preventDefault();
    } else if (e.key === "Backspace" && pending.length) {
      const last = pending.at(-1)!;
      pending.pop();
      cursor = { i: last.i, across: cursor?.across ?? true };
      render();
      e.preventDefault();
    } else if (e.key === "Enter" && pending.length) {
      play();
      e.preventDefault();
    } else if (e.key === "Escape") {
      (cursor = null), (selected = null), (swapping = null);
      recall();
    } else if (cursor && e.key.startsWith("Arrow")) {
      const across = e.key === "ArrowLeft" || e.key === "ArrowRight";
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -SIZE, ArrowDown: SIZE }[e.key]!;
      const i = cursor.i + step;
      if (i >= 0 && i < SIZE * SIZE && (across ? Math.floor(i / SIZE) === Math.floor(cursor.i / SIZE) : true)) cursor = { i, across };
      render();
      e.preventDefault();
    } else if (e.key === " " && cursor) {
      cursor = { ...cursor, across: !cursor.across };
      render();
      e.preventDefault();
    }
  });

  /* --- Drawing --- */

  function render() {
    if (!v) return;
    saveHand();
    const meFirst = [v.seat, v.seat ? 0 : 1] as const;
    $("#scores").innerHTML = meFirst
      .map((p) => `<div class="score${v!.turn === p && !v!.over ? " up" : ""}"><span>${p === v!.seat ? "You" : esc(v!.names[p])}</span><strong>${v!.scores[p]}</strong></div>`)
      .join("");
    const status = $("#status");
    if (v.over) {
      const { winner } = v.over;
      status.textContent = winner === null ? "It's a draw" : winner === v.seat ? "You won!" : `${v.names[winner]} won`;
    } else status.textContent = mine() ? "Your turn" : v.bot ? `${them()} is thinking…` : `Waiting for ${them()}`;
    status.className = `status${mine() ? " go" : ""}`;
    status.insertAdjacentHTML("beforeend", `<span class="bag">${plural(v.bag, "tile")} in the bag</span>`);
    document.title = `${mine() ? "Your turn · " : ""}Tiles & Tea`;

    const shine = fresh();
    let html = "";
    for (let i = 0; i < SIZE * SIZE; i++) {
      const tile = v.board[i], p = pendingAt(i), premium = PREMIUMS[i];
      const cls = ["sq", premium, i === CENTER ? "star" : "", tile && shine.has(i) ? "fresh" : "", cursor?.i === i ? (cursor.across ? "cursor across" : "cursor down") : ""];
      const inside = tile ? tileHtml(tile.l, !!tile.b) : p ? `<span data-pending="${i}">${tileHtml(p.l, !!p.b)}</span>` : i === CENTER ? "✦" : LABELS[premium];
      html += `<div class="${cls.filter(Boolean).join(" ")}" data-sq="${i}" role="gridcell">${inside}</div>`;
    }
    boardEl.innerHTML = html;

    const shown = v.over ? v.over.left[v.seat].map((l, k) => ({ id: -k - 1, l })) : inRack();
    rackEl.innerHTML =
      shown.map((s) => `<button class="rt${selected === s.id ? " picked" : ""}${swapping?.has(s.id) ? " swap" : ""}" data-slot="${s.id}" aria-label="${s.l === "?" ? "Blank" : s.l}"${v!.over ? " disabled" : ""}>${tileHtml(s.l)}</button>`).join("") +
      `<span class="rt empty"></span>`.repeat(Math.max(0, RACK - shown.length));
    rackEl.classList.toggle("swapping", !!swapping);
    renderPreview();
    renderActions();
    renderMore();
  }

  function renderPreview() {
    if (!v) return;
    const box = $("#preview");
    let result: Result | null = null;
    if (note) {
      box.className = `preview${note.bad ? " bad" : " good"}`;
      box.textContent = note.text;
      return;
    }
    box.className = "preview";
    if (v.over) {
      const { winner, reason } = v.over;
      const loser = winner === null ? null : winner ? 0 : 1;
      const why = reason === "resign" ? `${loser === v.seat ? "You" : v.names[loser!]} resigned.` : reason === "out" ? "Last tile played." : "Six turns in a row without points.";
      box.innerHTML = `<strong>${v.scores[v.seat]} to ${v.scores[v.seat ? 0 : 1]}.</strong> ${esc(why)} Games won: you ${v.tally[v.seat]}, ${esc(them())} ${v.tally[v.seat ? 0 : 1]}.`;
      return;
    }
    if (swapping) {
      box.textContent = "Tap the tiles you want to swap. Swapping uses your turn.";
      return;
    }
    if (!pending.length) {
      box.textContent = mine()
        ? v.board.every((t) => !t)
          ? "You start. Tap a tile, then a square. Your word must cover the ✦."
          : cursor ? "Now tap tiles to spell across or down from the marked square. Tap it again to switch direction." : "Tap a tile, then a square, or drag it onto the board."
        : `You can plan your next word while ${them()} plays.`;
      return;
    }
    result = evaluate(v.board, pending, dictionary ? (w) => dictionary!.has(w) : undefined);
    const words = result.ok ? result.words : (result.words ?? []);
    const list = words.map((w) => `${w.word} <small>${w.score}</small>`).join(" · ");
    if (result.ok) {
      box.className = "preview good";
      box.innerHTML = `${list}${result.bingo ? " · <small>all seven +50</small>" : ""} <strong>= ${result.score}</strong>`;
    } else {
      box.className = "preview bad";
      box.innerHTML = `${list ? `${list} · ` : ""}${esc(result.error)}`;
    }
  }

  function renderActions() {
    if (!v) return;
    const box = $("#actions");
    if (v.over) {
      box.innerHTML = `<button class="primary wide" data-act="rematch"${busy ? " disabled" : ""}>Play again</button>`;
    } else if (swapping) {
      box.innerHTML = `<button data-act="cancel">Cancel</button><button class="primary wide" data-act="doswap"${!swapping.size || busy ? " disabled" : ""}>Swap ${plural(swapping.size, "tile")}</button>`;
    } else {
      const check = pending.length ? evaluate(v.board, pending, dictionary ? (w) => dictionary!.has(w) : undefined) : null;
      const canPlay = mine() && !!check?.ok && !busy;
      box.innerHTML = `
        ${pending.length ? `<button data-act="recall">Recall</button>` : `<button data-act="shuffle">Shuffle</button>`}
        <button data-act="swap"${!mine() || v.bag < RACK ? " disabled" : ""}>Swap</button>
        <button data-act="pass"${!mine() ? " disabled" : ""} class="${confirming === "pass" ? "warn" : ""}">${confirming === "pass" ? "Sure?" : "Pass"}</button>
        <button class="primary wide" data-act="play"${canPlay ? "" : " disabled"}>${busy ? "Playing…" : check?.ok ? `Play ${check.score}` : "Play"}</button>`;
    }
  }

  function renderMore() {
    if (!v) return;
    const unseen: Record<string, number> = { ...COUNTS };
    for (const t of v.board) if (t) unseen[t.b ? "?" : t.l]--;
    for (const l of v.rack) unseen[l]--;
    const left = Object.entries(unseen).filter(([, n]) => n > 0);
    const total = left.reduce((s, [, n]) => s + n, 0);
    const moves = [...v.moves].reverse();
    const saved = savedGame();
    $("#moreBody").innerHTML = `
      <h3>Tiles you haven't seen <small>${total}: the bag and ${esc(them())}'s rack</small></h3>
      <div class="unseen">${left.map(([l, n]) => `<span><b>${l === "?" ? "Blank" : l}</b>${n}</span>`).join("")}</div>
      <h3>Moves</h3>
      ${moves.length ? `<ol class="log">${moves.map((m) => `<li><span>${esc(describe(m, v!))}</span><time>${ago(m.at)}</time></li>`).join("")}</ol>` : `<p class="small">No moves yet.</p>`}
      ${saved?.theirLink ? `<h3>${esc(them())}'s link</h3><div id="invite"></div>` : ""}
      ${v.over ? "" : `<button class="quiet ${confirming === "resign" ? "warn" : ""}" data-act="resign">${confirming === "resign" ? `Tap again to give ${esc(them())} the game` : "Resign this game"}</button>`}`;
    if (saved?.theirLink) showInvite($("#invite"), them(), saved.theirLink);
  }

  const savedGame = () => saved().find((g) => g.id === id);

  app.addEventListener("click", (e) => {
    const toggle = (e.target as Element).closest<HTMLButtonElement>("[data-alerts]");
    if (toggle) {
      toggle.disabled = true;
      alerts(toggle.dataset.alerts === "on");
      return;
    }
    const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (!act || !v) return;
    if (act !== "pass" && act !== "resign") confirming = null;
    if (act === "play") play();
    else if (act === "recall") recall();
    else if (act === "shuffle") {
      for (let i = slots.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [slots[i], slots[j]] = [slots[j], slots[i]];
      }
      render();
    } else if (act === "swap") {
      (pending = []), (cursor = null), (selected = null), (swapping = new Set());
      render();
    } else if (act === "cancel") {
      swapping = null;
      render();
    } else if (act === "doswap" && swapping) {
      send({ type: "swap", letters: slots.filter((s) => swapping!.has(s.id)).map((s) => s.l) });
    } else if (act === "pass" || act === "resign") {
      if (confirming === act) send({ type: act });
      else {
        confirming = act;
        render();
        setTimeout(() => {
          if (confirming === act) (confirming = null), render();
        }, 4000);
      }
    } else if (act === "rematch") send({ type: "rematch" });
  });

  /* --- Live updates --- */

  let socket: WebSocket | null = null;
  let retry = 0;
  let retryTimer = 0;
  function connect() {
    if (socket && socket.readyState <= WebSocket.OPEN) return;
    clearTimeout(retryTimer);
    socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/games/${id}/ws?s=${secret}`);
    socket.onopen = () => (retry = 0);
    socket.onmessage = (e) => {
      if (e.data !== "pong") apply(JSON.parse(e.data));
    };
    socket.onclose = () => {
      socket = null;
      if (document.visibilityState === "visible") retryTimer = window.setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++));
    };
  }
  setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send("ping"), 25000);
  // Phones close sockets in the background; catch up as soon as the page is back.
  document.addEventListener("visibilitychange", () => {
    // Leaving the page drops the live connection at once, so the game knows to send alerts instead.
    if (document.visibilityState !== "visible") return void socket?.close(1000, "hidden");
    connect();
    api(id, secret).then(apply, () => {});
  });

  api(id, secret).then(
    (view) => {
      apply(view);
      connect();
      loadDictionary(() => render());
    },
    (err) => {
      app.innerHTML = `<main class="home"><section class="card"><h2>Can't open this game</h2><p>${esc((err as Error).message)}</p><a class="button primary" href="/">Go to your games</a></section></main>`;
    },
  );
}

function describe(m: Move, v: View) {
  const who = m.p === v.seat ? "You" : v.names[m.p];
  if (m.kind === "play") return `${who} played ${m.words.join(", ")} for ${m.score}`;
  if (m.kind === "swap") return `${who} swapped ${plural(m.n, "tile")}`;
  if (m.kind === "pass") return `${who} passed`;
  return `${who} resigned`;
}

function ago(at: number) {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The letter picker for a blank tile. */
function pickLetter(): Promise<string | null> {
  return new Promise((resolve) => {
    const bg = document.createElement("div");
    bg.className = "sheet-bg";
    bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="pickTitle">
      <h3 id="pickTitle">Blank tile</h3><p>Which letter should it be? It scores nothing, whichever you pick.</p>
      <div class="letters">${[...LETTERS].map((l) => `<button data-l="${l}">${l}</button>`).join("")}</div>
      <button class="quiet" data-cancel>Cancel</button></div>`;
    const done = (letter: string | null) => {
      bg.remove();
      window.removeEventListener("keydown", onKey, true);
      resolve(letter);
    };
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toUpperCase();
      if (/^[A-Z]$/.test(key)) done(key);
      else if (e.key === "Escape") done(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Phones send a click after the tap that opened this; it lands on the sheet and must not count.
    const opened = performance.now();
    bg.addEventListener("click", (e) => {
      if (performance.now() - opened < 450) return;
      const button = (e.target as Element).closest<HTMLElement>("button");
      if (e.target === bg || button?.hasAttribute("data-cancel")) done(null);
      else if (button?.dataset.l) done(button.dataset.l);
    });
    window.addEventListener("keydown", onKey, true);
    document.body.append(bg);
    bg.querySelector("button")!.focus();
  });
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

const route = location.pathname.match(/^\/g\/([a-z2-9]{10})\/([a-z2-9]{16})\/?$/);
if (route) game(route[1], route[2]);
else home();
