// Client-side search/filter/draw for the library pages. No dependencies.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Uniform random int in [0, n), like the bot's crypto.randomInt.
  function randInt(n) {
    const max = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do crypto.getRandomValues(buf); while (buf[0] >= max);
    return buf[0] % n;
  }
  const norm = (s) => String(s ?? "").toLowerCase();
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  function tarot(root) {
    const DECKS = window.TAROT;
    const LABEL = { hexcode: "HEXCODE", audit: "THE AUDIT" };
    let deck = "hexcode";
    const img = (d, i) => `${root}assets/tarot/${d}/${String(i).padStart(2, "0")}.jpg`;
    const sub = (c) => c.trad ? c.trad : c.arcana === "major" ? `Major · ${c.num}` : c.suit;

    // "All cards" / "Major arcana" / one option per suit of the active deck.
    function fillFilter() {
      const suits = [...new Set(DECKS[deck].map((c) => c.suit).filter(Boolean))];
      $("#arcana").innerHTML = `<option value="">All cards</option><option value="major">Major arcana</option>` +
        suits.map((s) => `<option value="suit:${esc(s)}">${esc(s[0] + s.slice(1).toLowerCase())}</option>`).join("");
    }
    const matchFilter = (c, f) => !f || (f === "major" ? c.arcana === "major" : c.suit === f.slice(5));

    function render() {
      const q = norm($("#q").value.trim());
      const arc = $("#arcana").value;
      const cards = DECKS[deck]
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => matchFilter(c, arc))
        .filter(({ c }) => !q || [c.name, c.trad, c.suit, c.up, c.rv, c.spell].some((v) => norm(v).includes(q)));
      $("#grid").innerHTML = cards.length
        ? cards.map(({ c, i }) => `
          <button class="tcard" type="button" data-i="${i}">
            <img src="${img(deck, i)}" alt="" loading="lazy" width="330" height="570">
            <span class="cap">${esc(c.name)}<span>${esc(sub(c))}</span></span>
          </button>`).join("")
        : `<p class="empty">No cards match.</p>`;
      $("#count").textContent = plural(cards.length, "card");
    }

    function open(d, i, reversed) {
      const c = DECKS[d][i];
      $("#dlg-body").innerHTML = `
        <img src="${img(d, i)}" alt="${esc(c.name)}" class="${reversed ? "rv" : ""}">
        <div>
          <p class="eyebrow">${esc(LABEL[d])}${c.num ? " · " + esc(c.num) : ""}</p>
          <h3>${esc(c.name)}</h3>
          ${c.trad ? `<p class="muted small">Traditional card: ${esc(c.trad)}</p>` : ""}
          ${c.spell ? `<p class="muted small"><code>${esc(c.spell)}</code></p>` : ""}
          <div class="meaning"><b>▲ Upright</b><br>${esc(c.up)}</div>
          <div class="meaning rv"><b>▼ Reversed</b><br>${esc(c.rv)}</div>
          <p class="small muted">${c.arcana === "major" ? "Major arcana" : "Minor arcana · " + esc(c.suit)}</p>
        </div>`;
      $("#dlg").showModal();
    }

    function drawThree() {
      const positions = $("#spread").value.split("|");
      const d = deck;
      const idx = DECKS[d].map((_, i) => i);
      for (let k = 0; k < 3; k++) {
        const j = k + randInt(idx.length - k);
        [idx[k], idx[j]] = [idx[j], idx[k]];
      }
      $("#spread-out").innerHTML = idx.slice(0, 3).map((i, k) => {
        const c = DECKS[d][i];
        const rv = randInt(2) === 1;
        return `<figure>
          <img src="${img(d, i)}" alt="${esc(c.name)}${rv ? " (reversed)" : ""}" class="${rv ? "rv" : ""}">
          <figcaption><span class="pos">${esc(positions[k])}</span>${rv ? "▼" : "▲"} <b>${esc(c.name)}</b><br><span class="muted">${esc(rv ? c.rv : c.up)}</span></figcaption>
        </figure>`;
      }).join("") + `<p class="small muted" style="grid-column:1/-1;margin:0">Deck: ${LABEL[d]}</p>`;
    }

    document.querySelectorAll(".seg button").forEach((b) =>
      b.addEventListener("click", () => {
        deck = b.dataset.deck;
        document.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        fillFilter();
        render();
      })
    );
    $("#q").addEventListener("input", render);
    $("#arcana").addEventListener("change", render);
    $("#grid").addEventListener("click", (e) => {
      const b = e.target.closest(".tcard");
      if (b) open(deck, Number(b.dataset.i), false);
    });
    $("#dlg").addEventListener("click", (e) => {
      if (e.target.matches("[data-close]") || e.target === $("#dlg")) $("#dlg").close();
    });
    $("#draw").addEventListener("click", drawThree);

    fillFilter();
    render();
  }

  function verses() {
    const V = window.VERSES;
    const book = (ref) => ref.replace(/\s+\d+:\d.*$/, "");
    const books = [...new Set(V.map((v) => book(v.ref)))];
    $("#book").insertAdjacentHTML("beforeend", books.map((b) => `<option>${esc(b)}</option>`).join(""));

    function feature() {
      const v = V[randInt(V.length)];
      $("#featured").innerHTML = `<span class="verse-ref">${esc(v.ref)}</span>${esc(v.text)}`;
    }
    function render() {
      const q = norm($("#q").value.trim());
      const b = $("#book").value;
      const list = V.filter((v) => (!b || book(v.ref) === b) && (!q || norm(v.ref + " " + v.text).includes(q)));
      $("#list").innerHTML = list.length
        ? list.map((v) => `<li><span class="verse-ref">${esc(v.ref)}</span>${esc(v.text)}</li>`).join("")
        : `<li class="empty">No verses match.</li>`;
      $("#count").textContent = plural(list.length, "verse");
    }
    $("#another").addEventListener("click", feature);
    $("#q").addEventListener("input", render);
    $("#book").addEventListener("change", render);
    feature();
    render();
  }

  function papers() {
    const P = window.PAPERS;
    const topics = [...new Set(P.map((p) => p.topic))].sort();
    $("#topic").insertAdjacentHTML("beforeend", topics.map((t) => `<option>${esc(t)}</option>`).join(""));
    const item = (p) => `<a href="${esc(p.url)}" rel="noopener">${esc(p.title)}</a><br><span class="paper-topic">${esc(p.topic)}</span>`;

    function feature() {
      $("#featured").innerHTML = item(P[randInt(P.length)]);
    }
    function render() {
      const q = norm($("#q").value.trim());
      const t = $("#topic").value;
      const list = P.filter((p) => (!t || p.topic === t) && (!q || norm(p.title + " " + p.topic).includes(q)));
      $("#list").innerHTML = list.length ? list.map((p) => `<li>${item(p)}</li>`).join("") : `<li class="empty">No papers match.</li>`;
      $("#count").textContent = plural(list.length, "paper");
    }
    $("#another").addEventListener("click", feature);
    $("#q").addEventListener("input", render);
    $("#topic").addEventListener("change", render);
    feature();
    render();
  }

  window.Library = { tarot, verses, papers };
})();
