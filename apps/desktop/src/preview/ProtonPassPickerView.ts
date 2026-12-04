import type { PickerData, PickerSelection } from "./ProtonPassPicker.ts";

// The picker runs only in its own sandboxed, networkless Electron document.
export const protonPassPickerHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Proton Pass · Crew</title>
<style>
:root { color-scheme: light dark; --surface:#fff; --inset:#f4f4f5; --line:#e4e4e7; --text:#18181b;
  --muted:#62626c; --hover:#eef0fc; --focus:#4557ca; --accent:#473b9e; --badge:#efedff; --warning:#92521b; --warning-bg:#fff2df; }
@media (prefers-color-scheme: dark) { :root { --surface:#171719; --inset:#1e1e21; --line:#323238;
  --text:#f4f4f5; --muted:#a1a1aa; --hover:#292941; --focus:#9d9ef2; --accent:#c5bdff; --badge:#2d2643; --warning:#ecc28b; --warning-bg:#392a1d; } }
* { box-sizing:border-box; }
body { margin:0; color:var(--text); background:var(--surface); font:13px/1.45 system-ui,sans-serif; -webkit-font-smoothing:antialiased; }
main { height:100vh; display:flex; flex-direction:column; min-height:0; }
header { display:flex; align-items:center; gap:12px; padding:16px 18px 14px; -webkit-app-region:drag; }
.wordmark { width:36px; height:36px; border-radius:9px; display:grid; place-items:center; background:var(--badge); color:var(--accent); flex:none; }
svg { flex:none; }
.identity { min-width:0; flex:1; }
h1 { margin:0; font-size:15px; font-weight:650; letter-spacing:-.02em; }
.origin-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; }
#unsecured { color:var(--warning); background:var(--warning-bg); font-size:10px; font-weight:600; padding:2px 6px; border-radius:4px; white-space:nowrap; }
#origin { color:var(--muted); font-size:12px; overflow-wrap:anywhere; }
button,input { font:inherit; color:inherit; }
button { cursor:pointer; }
button:focus-visible { outline:2px solid var(--focus); outline-offset:-2px; }
#close { border:0; background:none; display:grid; place-items:center; border-radius:6px; width:30px; height:30px; -webkit-app-region:no-drag; }
#close:hover,.plain:hover { background:var(--inset); }
.search { margin:0 18px; display:flex; gap:9px; align-items:center; padding:9px 10px; min-height:40px;
  color:var(--muted); background:var(--inset); border:1px solid var(--line); border-radius:8px; }
.search:focus-within { border-color:var(--focus); }
#search { min-width:0; flex:1; border:0; padding:0; background:none; outline:none; color:var(--text); }
#search::placeholder { color:var(--muted); }
#clear-search { border:0; border-radius:4px; background:none; padding:2px 6px; white-space:nowrap; }
#clear-search:hover { background:var(--hover); }
kbd { font:11px system-ui,sans-serif; border:1px solid var(--line); border-radius:4px; padding:1px 5px; background:var(--surface); white-space:nowrap; }
#status { padding:12px 19px 6px; font-size:11px; font-weight:600; color:var(--muted); }
#message { margin:4px 18px 8px; color:var(--muted); font-size:12px; overflow-wrap:anywhere; }
#empty { padding:20px; text-align:center; color:var(--muted); font-size:12px; }
#options { padding:0 10px 8px; overflow:auto; flex:1; min-height:0; }
.row { border:0; border-radius:7px; background:none; display:flex; align-items:center; width:100%;
  gap:10px; padding:6px 8px; text-align:left; height:43px; }
.row[aria-selected="true"] { background:var(--hover); }
.row-icon { width:28px; height:28px; display:grid; place-items:center; border:1px solid var(--line);
  border-radius:6px; background:var(--surface); color:var(--muted); flex:none; }
.row-label { display:flex; flex-direction:column; min-width:0; flex:1; }
.row-title,.row-vault { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.row-title { font-weight:550; }
.row-vault { color:var(--muted); font-size:11px; }
.row-action { color:var(--muted); font-size:11px; font-weight:550; visibility:hidden; white-space:nowrap; }
.row[aria-selected="true"] .row-action { visibility:visible; }
footer { display:flex; min-height:44px; align-items:center; justify-content:space-between; flex-wrap:wrap;
  gap:4px 8px; padding:5px 13px; border-top:1px solid var(--line); color:var(--muted); font-size:11px; }
.footer-status,.footer-actions { display:flex; align-items:center; gap:7px; }
.plain { border:0; padding:6px; border-radius:5px; background:none; }
#review { margin:2px 18px; flex:1; min-height:0; overflow:auto; }
.review-card { padding:16px; border:1px solid var(--line); border-radius:8px; background:var(--inset); }
.review-card h2 { margin:0; font-size:15px; overflow-wrap:anywhere; }
.review-card p { margin:8px 0 0; color:var(--muted); }
#review-vault { margin-top:3px; font-size:12px; overflow-wrap:anywhere; }
.review-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:14px; }
.review-actions button { min-height:32px; border:1px solid var(--line); border-radius:6px; padding:4px 10px; background:var(--surface); }
.review-actions button:hover { background:var(--hover); }
.review-actions #fill-once { border-color:var(--focus); background:var(--badge); color:var(--accent); font-weight:600; }
[hidden] { display:none !important; }
</style></head><body><main aria-labelledby="heading">
<header>
<span class="wordmark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.5 7.5a5 5 0 1 1 7 0 5 5 0 0 1-5.3 1l-2.7 2.7H8v2.5H5.5V20H2v-3.5L9.7 9"/><path d="M15.5 6.5h.01"/></svg></span>
<div class="identity"><h1 id="heading">Proton Pass</h1><div class="origin-line"><span id="origin" dir="ltr"></span><span id="unsecured" hidden>Unencrypted</span></div></div>
<button type="button" id="close" aria-label="Close picker"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
</header>
<div class="search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
<input id="search" role="combobox" aria-label="Search Proton Pass logins" aria-controls="options" aria-expanded="false" aria-autocomplete="list" type="text" placeholder="Search logins or vaults…" spellcheck="false" autocomplete="off"><button type="button" id="clear-search" aria-label="Clear search" hidden>Clear</button><kbd id="escape-hint">Esc to close</kbd></div>
<div id="status" role="status">Loading logins…</div>
<p id="message" hidden></p>
<div id="empty" hidden></div>
<div id="options" role="listbox" aria-label="Logins"></div>
<section id="review" aria-labelledby="review-title" hidden>
  <div class="review-card"><h2 id="review-title" dir="auto"></h2>
  <p id="review-vault" dir="auto"></p>
  <p id="review-description">Fill this time without saving a link, or remember this login for the exact address above.</p>
  <div class="review-actions">
    <button type="button" id="fill-once" aria-describedby="review-description">Fill once</button>
    <button type="button" id="remember">Remember &amp; fill</button>
    <button type="button" id="back">Back to search</button>
  </div></div>
</section>
<footer><span id="hint" class="footer-status" hidden><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Select</span>
<span class="footer-actions"><span id="private" hidden>Sharing paused</span><button type="button" id="resume" class="plain" hidden>Clear fields &amp; resume</button>
<button type="button" id="manage" class="plain" hidden>Manage links</button></span></footer>
</main></body></html>`;

// Serialized into the isolated picker. Keep this function self-contained.
export function runProtonPassPickerView(origin: string, privateEntry: boolean, unsecured: boolean) {
  type Result = PickerSelection | undefined;
  const search = document.querySelector<HTMLInputElement>("#search")!;
  const options = document.querySelector<HTMLDivElement>("#options")!;
  const status = document.querySelector<HTMLDivElement>("#status")!;
  const empty = document.querySelector<HTMLDivElement>("#empty")!;
  const message = document.querySelector<HTMLParagraphElement>("#message")!;
  const manage = document.querySelector<HTMLButtonElement>("#manage")!;
  const resume = document.querySelector<HTMLButtonElement>("#resume")!;
  const close = document.querySelector<HTMLButtonElement>("#close")!;
  const review = document.querySelector<HTMLElement>("#review")!;
  const searchFrame = document.querySelector<HTMLElement>(".search")!;
  const clearSearch = document.querySelector<HTMLButtonElement>("#clear-search")!;
  const escapeHint = document.querySelector<HTMLElement>("#escape-hint")!;
  const fillOnce = document.querySelector<HTMLButtonElement>("#fill-once")!;
  const remember = document.querySelector<HTMLButtonElement>("#remember")!;
  const back = document.querySelector<HTMLButtonElement>("#back")!;
  const hint = document.querySelector<HTMLElement>("#hint")!;
  document.querySelector("#origin")!.textContent = origin;
  document.querySelector<HTMLElement>("#private")!.hidden = !privateEntry;
  document.querySelector<HTMLElement>("#unsecured")!.hidden = !unsecured;
  resume.hidden = !privateEntry;
  search.focus();

  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  let active = 0;
  let deliberateSelection = false;
  let managing = false;
  let finished = false;
  let data: PickerData | undefined;
  let indexed: {
    title: string;
    vault: string;
    linked: boolean;
    index: number;
    normalizedTitle: string;
    query: string;
  }[] = [];
  let visible: typeof indexed = [];
  let reviewing: (typeof indexed)[number] | undefined;
  const { promise, resolve } = Promise.withResolvers<Result>();
  const finish = (result?: Result) => {
    if (finished) return;
    finished = true;
    search.disabled = true;
    clearSearch.disabled = true;
    options.inert = true;
    manage.disabled = true;
    resume.disabled = true;
    review.inert = true;
    resolve(result);
  };
  const syncReview = () => {
    const open = reviewing !== undefined;
    searchFrame.hidden = open;
    options.hidden = open;
    status.hidden = open;
    hint.hidden = open || visible.length === 0;
    search.setAttribute("aria-expanded", String(!open && visible.length > 0));
    manage.hidden = open || !indexed.some((row) => row.linked);
    review.hidden = !open;
    if (reviewing) {
      document.querySelector("#review-title")!.textContent = reviewing.title;
      document.querySelector("#review-vault")!.textContent = reviewing.vault;
    }
  };
  const cancelReview = () => {
    const index = reviewing?.index;
    reviewing = undefined;
    syncReview();
    render(index);
    search.focus();
  };
  const select = (i: number) => {
    const row = visible[i];
    if (!row) return;
    if (managing || row.linked) {
      finish({ action: managing ? "remove" : "fill", index: row.index });
    } else {
      deliberateSelection = true;
      reviewing = row;
      syncReview();
      fillOnce.focus();
    }
  };
  const highlight = (index: number, scroll: boolean, userNavigated = false) => {
    options.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const element = options.children[active];
    if (element) {
      if (userNavigated) deliberateSelection = true;
      element.setAttribute("aria-selected", "true");
      search.setAttribute("aria-activedescendant", element.id);
      if (scroll) element.scrollIntoView({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  };
  const syncSearchControls = () => {
    clearSearch.hidden = search.value.length === 0;
    escapeHint.textContent = clearSearch.hidden ? "Esc to close" : "Esc to clear";
  };
  const resetSearch = () => {
    search.value = "";
    deliberateSelection = false;
    render();
    search.focus();
  };
  const render = (keepIndex?: number) => {
    if (finished) return;
    syncSearchControls();
    if (!data) return;
    const tokens = normalize(search.value).trim().split(/\s+/).filter(Boolean);
    const matches = indexed.filter(
      (row) => (!managing || row.linked) && tokens.every((token) => row.query.includes(token)),
    );
    if (tokens.length) {
      const phrase = tokens.join(" ");
      const rank = ({ normalizedTitle }: (typeof indexed)[number]) =>
        normalizedTitle === phrase
          ? 0
          : normalizedTitle.startsWith(phrase)
            ? 1
            : tokens.every((token) => normalizedTitle.includes(token))
              ? 2
              : 3;
      // Linked logins stay first while browsing and break score ties, but a partial
      // link should not outrank a more precise explicit search.
      matches.sort((a, b) => rank(a) - rank(b));
    }
    // Bound the initial DOM without making any part of the vault unsearchable.
    visible = matches.slice(0, tokens.length || managing ? 80 : 40);
    const catalogUnavailable = data.catalog === "unavailable" && !managing;
    const catalogPartial = data.catalog === "partial" && !managing;
    status.textContent =
      data.searchingVaults && !managing
        ? "Searching vaults…"
        : managing
          ? `${matches.length} linked ${matches.length === 1 ? "login" : "logins"} · Remove only from Crew`
          : catalogUnavailable
            ? matches.length
              ? "Vaults unavailable · Only saved Crew links shown"
              : "Proton Pass vaults unavailable"
            : catalogPartial
              ? `${matches.length} ${matches.length === 1 ? "login" : "logins"} in loaded vaults and Crew links`
              : matches.length > visible.length
                ? `Showing ${visible.length} of ${matches.length} logins · Search all vaults`
                : `${matches.length} ${matches.length === 1 ? "login" : "logins"}`;
    empty.hidden =
      visible.length > 0 || (data.searchingVaults === true && !managing) || catalogUnavailable;
    empty.textContent = tokens.length
      ? catalogPartial
        ? "No matches in the available logins. Clear search to try again."
        : "No matches. Try a login or vault name."
      : managing
        ? "No Crew links for this site."
        : catalogPartial
          ? "No logins were found in the available vaults."
          : "No active Proton Pass logins.";
    message.textContent = data.message;
    message.hidden = !data.message;
    if (data.message) search.setAttribute("aria-describedby", "message");
    else search.removeAttribute("aria-describedby");
    syncReview();
    manage.textContent = managing ? "Back to logins" : "Manage links";
    const fragment = document.createDocumentFragment();
    for (const [i, row] of visible.entries()) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "row";
      option.id = `login-${i}`;
      option.tabIndex = -1;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      const icon = document.createElement("span");
      icon.className = "row-icon";
      icon.textContent = "↳";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "row-label";
      const title = document.createElement("span");
      title.className = "row-title";
      title.dir = "auto";
      title.textContent = row.title;
      const vault = document.createElement("span");
      vault.className = "row-vault";
      vault.dir = "auto";
      vault.textContent = [row.linked ? "Linked in Crew" : "", row.vault]
        .filter(Boolean)
        .join(" · ");
      const action = document.createElement("span");
      action.className = "row-action";
      action.textContent = managing ? "Remove link" : row.linked ? "Fill ↵" : "Choose ↵";
      label.append(title, vault);
      option.append(icon, label, action);
      option.addEventListener("pointermove", () => highlight(i, false, true));
      option.addEventListener("pointerdown", (event) => event.preventDefault());
      option.addEventListener("click", () => select(i));
      fragment.append(option);
    }
    options.replaceChildren(fragment);
    options.scrollTop = 0;
    const next = keepIndex === undefined ? 0 : visible.findIndex((row) => row.index === keepIndex);
    if (next < 0) deliberateSelection = false;
    highlight(Math.max(0, next), next > 0);
  };
  search.addEventListener("input", () => {
    deliberateSelection = false;
    render();
  });
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      if (event.repeat) return;
      event.preventDefault();
      if (reviewing) cancelReview();
      else if (search.value) resetSearch();
      else finish();
      return;
    }
    // A held Enter must not select a login and implicitly confirm it in the new view.
    if (reviewing && event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (document.activeElement !== search || finished) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      highlight(
        Math.max(0, Math.min(visible.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))),
        true,
        true,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      select(active);
    }
  });
  clearSearch.addEventListener("click", resetSearch);
  manage.addEventListener("click", () => {
    managing = !managing;
    resetSearch();
  });
  fillOnce.addEventListener("click", () => {
    if (reviewing) finish({ action: "fill-once", index: reviewing.index });
  });
  remember.addEventListener("click", () => {
    if (reviewing) finish({ action: "remember", index: reviewing.index });
  });
  back.addEventListener("click", cancelReview);
  resume.addEventListener("click", () => finish({ action: "resume" }));
  close.addEventListener("click", () => finish());

  return {
    promise,
    load(next: PickerData) {
      // A linked preview row is only the default until the catalog can rank the query.
      const keepIndex = deliberateSelection ? visible[active]?.index : undefined;
      data = next;
      indexed = next.items
        .map((row, index) => ({
          ...row,
          index,
          normalizedTitle: normalize(row.title).trim().replace(/\s+/g, " "),
          query: normalize(`${row.title} ${row.vault}`),
        }))
        .sort(
          (a, b) =>
            Number(b.linked) - Number(a.linked) ||
            a.title.localeCompare(b.title) ||
            a.vault.localeCompare(b.vault) ||
            a.index - b.index,
        );
      render(keepIndex);
    },
  };
}
