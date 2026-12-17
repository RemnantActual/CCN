const site = require("./site");

// Song of the Day tab on the message board page, managed from /a -> Site.
// Songs live in one issue per year ("Songs 2026") in the MessageBoard repo, one
// JSON line each: [date, YouTube id ("" if the video is gone), title, artist, id, caption]

const LINK = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s)]*&)?v=|shorts\/|live\/))([\w-]{11})/;
const linkOf = (song) => (song.video ? `https://www.youtube.com/watch?v=${song.video}` : "");

// YouTube's auto-made music channels are "Artist - Topic" with a clean title.
// Other uploads often repeat the artist in the title; drop it only when it
// matches the channel, so an uploader is never mistaken for the artist.
function tidy(title, channel) {
  const artist = channel.replace(/ - Topic$|VEVO$/, "");
  const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  let name = title.replace(/\s*[([](?:official\s.*?|visuali[sz]er)[)\]]\s*$/i, "").trim();
  const parts = name.split(/\s+[-–]\s+/);
  let by = artist;
  if (parts.length > 1) {
    if (key(parts[0]) === key(artist)) { by = parts[0]; name = name.slice(parts[0].length).replace(/^\s+[-–]\s+/, ""); }
    else if (key(parts.at(-1)) === key(artist)) name = name.slice(0, -parts.at(-1).length).replace(/\s+[-–]\s+$/, "");
  }
  return { title: name, artist: by };
}

async function lookUp(link) {
  const video = link.match(LINK)?.[1];
  if (!video) throw new Error("That isn't a YouTube or YouTube Music link to a song.");
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(linkOf({ video }))}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (res.status === 401 || res.status === 403) throw new Error("YouTube won't give out that video's details. Try another upload of the song.");
  if (res.status === 400 || res.status === 404) throw new Error("YouTube can't find that video. It may be private or removed.");
  if (!res.ok) throw new Error(`YouTube answered ${res.status}. Try again in a bit.`);
  const info = await res.json();
  return { video, ...tidy(info.title, info.author_name) };
}

const parse = (body) => [...(body ?? "").matchAll(/^\[.*\]$/gm)].map(([line]) => {
  const [date, video, title, artist, id, caption = ""] = JSON.parse(line);
  return { date, video, title, artist, id, caption };
});
const write = (songs) =>
  `The Song of the Day tab. Managed by CCN, from \`/a\` → Site.\n\n\`\`\`json\n${songs
    .map((s) => JSON.stringify([s.date, s.video, s.title, s.artist, s.id, s.caption])).join("\n")}\n\`\`\``;

// GitHub's list runs a second or more behind a save (longer for a new issue), so
// for a short while trust what we last saved over what it says.
const SETTLE_MS = 30 * 1000;
const saved = new Map(); // year -> { number, songs, at }

async function load() {
  const issues = (await site.openIssues()).filter((i) => site.SONGS.test(i.title));
  const years = new Map(issues.map((i) => [i.title.slice(-4), { number: i.number, songs: parse(i.body) }]));
  for (const [year, s] of saved) if (Date.now() - s.at < SETTLE_MS) years.set(year, s);
  return years;
}
// Newest first. Songs are stored that way too, so same-day ones keep their order.
const list = async () => [...(await load()).values()].flatMap((y) => y.songs).sort((a, b) => b.date.localeCompare(a.date));

// One change at a time, so two quick ones can't overwrite each other.
let queue = Promise.resolve();
function change(year, update) {
  const job = queue.then(async () => {
    const current = (await load()).get(year);
    const songs = update(current?.songs ?? []);
    const issue = await site.saveIssue(current?.number, { title: `Songs ${year}`, body: write(songs) });
    saved.set(year, { number: issue.number, songs, at: Date.now() });
  });
  queue = job.catch(() => {});
  return job;
}

// This PC's date, so a late-night song counts for the right day.
function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

async function add(link, caption, id) {
  const song = { date: today(), id, caption, ...(await lookUp(link)) };
  await change(song.date.slice(0, 4), (songs) => [song, ...songs]);
  return song;
}

// A new link brings its own title and artist, unless those were retyped too.
async function edit(old, { link, title, artist, caption }) {
  let next = { ...old, title, artist, caption };
  if (link !== linkOf(old)) {
    const found = await lookUp(link);
    next = { ...next, video: found.video, title: title === old.title ? found.title : title, artist: artist === old.artist ? found.artist : artist };
  }
  await change(old.date.slice(0, 4), (songs) => {
    if (!songs.some((s) => s.id === old.id)) throw new Error("That song isn't on the page any more.");
    return songs.map((s) => (s.id === old.id ? next : s));
  });
  return next;
}
const remove = (song) => change(song.date.slice(0, 4), (songs) => songs.filter((s) => s.id !== song.id));

const forget = () => saved.clear(); // for tests

module.exports = { forget, tidy, linkOf, list, add, edit, remove };
