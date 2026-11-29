// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const test = require("node:test");
const assert = require("node:assert/strict");
const uploads = require("../src/lib/uploads");

const CH = "UC" + "a".repeat(22);
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const entry = (id, title, published) => `
  <entry>
    <id>yt:video:${id}</id>
    <yt:videoId>${id}</yt:videoId>
    <yt:channelId>${CH}</yt:channelId>
    <title>${title}</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/>
    <published>${published}</published>
  </entry>`;
const feed = (...entries) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <title>Psi &amp; Friends</title>
  ${entries.join("")}
</feed>`;

test("parseFeed reads channel title and entries, decoding entities", () => {
  const parsed = uploads.parseFeed(feed(entry("vid1", "Tom &amp; Jerry &#39;99", iso(1000)), entry("vid0", "Old", iso(5000))));
  assert.equal(parsed.title, "Psi & Friends");
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(
    { id: parsed.entries[0].videoId, title: parsed.entries[0].title, link: parsed.entries[0].link },
    { id: "vid1", title: "Tom & Jerry '99", link: "https://www.youtube.com/watch?v=vid1" }
  );
});

test("adding a channel seeds its backlog so none of it is announced", () => {
  const { entries } = uploads.parseFeed(feed(entry("s1", "A", iso(1000)), entry("s2", "B", iso(2000))));
  assert.equal(uploads.saveChannel(CH, "Psi", "admin", entries), true);
  assert.equal(uploads.saveChannel(CH, "Psi", "admin", entries), false, "already listed");
  assert.deepEqual(uploads.claimNew(CH, entries), []);
});

test("new uploads are claimed once, oldest first, and stale ones skipped", () => {
  const { entries } = uploads.parseFeed(
    feed(entry("n2", "Newest", iso(60e3)), entry("n1", "Newer", iso(120e3)), entry("old", "Ancient", iso(uploads.MAX_AGE_MS + 60e3)), entry("s1", "A", iso(1000)))
  );
  assert.deepEqual(uploads.claimNew(CH, entries).map((e) => e.videoId), ["n1", "n2"]);
  assert.deepEqual(uploads.claimNew(CH, entries), [], "second poll posts nothing");
});

test("resolveChannelId accepts raw ids and /channel/ URLs without network", async () => {
  assert.equal(await uploads.resolveChannelId(CH), CH);
  assert.equal(await uploads.resolveChannelId(`https://www.youtube.com/channel/${CH}/videos`), CH);
  assert.equal(await uploads.resolveChannelId("not a channel"), null);
});

test("announcement text includes the label, title and link", () => {
  const text = uploads.announcement("Psi", { title: "Hello", link: "https://www.youtube.com/watch?v=x" });
  assert.match(text, /Psi/);
  assert.match(text, /Hello/);
  assert.match(text, /watch\?v=x/);
});
