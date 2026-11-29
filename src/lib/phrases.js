const path = require("path");

// Premade text for /random. Add more entries to this array as needed — each
// one is a full message CCN can drop verbatim.
const PHRASES = [
  `Uhh
I'll make you wiggle like this emote, with three notes,
of puns and a flow that's deep as a sea boat
And we know my frees are beating that weak shit you pre-wrote.
If we go, you'll be leavin' the arena needing a ski coat.
Cuz now you're out cold, enjoy the fire
you want the red nose skin but can't afford to buy her
Man, I spit then get some ass that's the boy's desire
So I'm boutta stick my shifty shaft in her moisty mire, yeah
and eat her booty like some fruit cake
she got my bedsheets looking like it's loot lake
While you 20 seconds on a porn site then boom,
now it's time you gotta get your floors wiped and groomed
Man, you know I'm playing Fortnite 'till noon
While I'm eating up these playas with no fork, knife, or spoon
and you'll be catchin' more Ls cause I'm only catchin' dubs up in battle royale
Ay
Ay
Wiggle

https://www.youtube.com/watch?v=DdoptE5Uil4`,
  `Did you just ask why they call me the drink? https://www.youtube.com/watch?v=DmW01hHGXgA&list=PLf-K5089O5zk`
];

// Premade meme images for /random, as filenames under assets/memes/. Add more
// image files to that folder and list them here.
const MEMES = [
  "homophones-bottom-text.png",
  "jojo-mcdodd.jpeg",
  "hey-shitass.png",
  "creepy-in-the-barn.jpeg",
  "soda-fountain.jpeg",
  "the-demicolon.png"
];

const MEMES_DIR = path.join(__dirname, "..", "..", "assets", "memes");

// Picks a random entry from the combined phrase+meme pool. Returns either
// { type: "text", content } or { type: "image", path, name }.
function randomEntry() {
  const pool = [
    ...PHRASES.map((content) => ({ type: "text", content })),
    ...MEMES.map((file) => ({ type: "image", path: path.join(MEMES_DIR, file), name: file }))
  ];
  return pool[Math.floor(Math.random() * pool.length)];
}

module.exports = { PHRASES, MEMES, MEMES_DIR, randomEntry };
