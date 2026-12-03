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
[hidden] { display:none !important; }
</style></head><body><main aria-labelledby="heading">
<header>
<span class="wordmark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.5 7.5a5 5 0 1 1 7 0 5 5 0 0 1-5.3 1l-2.7 2.7H8v2.5H5.5V20H2v-3.5L9.7 9"/><path d="M15.5 6.5h.01"/></svg></span>
<div class="identity"><h1 id="heading">Proton Pass</h1><div class="origin-line"><span id="origin" dir="ltr"></span><span id="unsecured" hidden>Unencrypted</span></div></div>
<button type="button" id="close" aria-label="Close picker"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
</header>
<div class="search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
<input id="search" role="combobox" aria-label="Search Proton Pass logins" aria-controls="options" aria-expanded="true" aria-autocomplete="list" type="text" placeholder="Search logins or vaults…" spellcheck="false" autocomplete="off"><kbd>Esc</kbd></div>
<div id="status" role="status">Loading logins…</div>
<p id="message" hidden></p>
<div id="empty" hidden></div>
<div id="options" role="listbox" aria-label="Logins"></div>
<footer><span id="hint" class="footer-status"><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Select</span>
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
  document.querySelector("#origin")!.textContent = origin;
  document.querySelector<HTMLElement>("#private")!.hidden = !privateEntry;
  document.querySelector<HTMLElement>("#unsecured")!.hidden = !unsecured;
  resume.hidden = !privateEntry;
  search.focus();

  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  let active = 0;
  let managing = false;
  let finished = false;
  let data: PickerData | undefined;
  let indexed: { title: string; vault: string; linked: boolean; index: number; query: string }[] =
    [];
  let visible: typeof indexed = [];
  const { promise, resolve } = Promise.withResolvers<Result>();
  const finish = (result?: Result) => {
    if (finished) return;
    finished = true;
    search.disabled = true;
    options.inert = true;
    manage.disabled = true;
    resume.disabled = true;
    resolve(result);
  };
  const select = (i: number) => {
    const row = visible[i];
    if (row) finish({ action: managing ? "remove" : "fill", index: row.index });
  };
  const highlight = (index: number, scroll: boolean) => {
    options.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const element = options.children[active];
    if (element) {
      element.setAttribute("aria-selected", "true");
      search.setAttribute("aria-activedescendant", element.id);
      if (scroll) element.scrollIntoView({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  };
  const render = (keepIndex?: number) => {
    if (!data || finished) return;
    const tokens = normalize(search.value).trim().split(/\s+/).filter(Boolean);
    const matches = indexed.filter(
      (row) => (!managing || row.linked) && tokens.every((token) => row.query.includes(token)),
    );
    // Bound the initial DOM without making any part of the vault unsearchable.
    visible = matches.slice(0, tokens.length || managing ? 80 : 40);
    status.textContent =
      data.searchingVaults && !managing
        ? "Searching vaults…"
        : managing
          ? `${matches.length} linked ${matches.length === 1 ? "login" : "logins"} · Remove only from Crew`
          : matches.length > visible.length
            ? `Showing ${visible.length} of ${matches.length} logins · Search all vaults`
            : `${matches.length} ${matches.length === 1 ? "login" : "logins"}`;
    empty.hidden = visible.length > 0 || data.searchingVaults === true;
    empty.textContent = tokens.length
      ? "No matches. Try a login or vault name."
      : "No logins to show.";
    message.textContent = data.message;
    message.hidden = !data.message;
    manage.hidden = !indexed.some((row) => row.linked);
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
      action.textContent = managing ? "Remove link" : row.linked ? "Fill ↵" : "Link here & fill ↵";
      label.append(title, vault);
      option.append(icon, label, action);
      option.addEventListener("pointermove", () => highlight(i, false));
      option.addEventListener("pointerdown", (event) => event.preventDefault());
      option.addEventListener("click", () => select(i));
      fragment.append(option);
    }
    options.replaceChildren(fragment);
    options.scrollTop = 0;
    const next = keepIndex === undefined ? 0 : visible.findIndex((row) => row.index === keepIndex);
    highlight(Math.max(0, next), next > 0);
  };
  search.addEventListener("input", () => render());
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") finish();
    if (document.activeElement !== search || finished) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      highlight(
        Math.max(0, Math.min(visible.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))),
        true,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      select(active);
    }
  });
  manage.addEventListener("click", () => {
    managing = !managing;
    search.value = "";
    render();
    search.focus();
  });
  resume.addEventListener("click", () => finish({ action: "resume" }));
  close.addEventListener("click", () => finish());

  return {
    promise,
    load(next: PickerData) {
      const keepIndex = visible[active]?.index;
      data = next;
      indexed = next.items
        .map((row, index) => ({ ...row, index, query: normalize(`${row.title} ${row.vault}`) }))
        .sort((a, b) => Number(b.linked) - Number(a.linked) || a.title.localeCompare(b.title));
      render(keepIndex);
    },
  };
}
