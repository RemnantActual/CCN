'use strict';

/*
 * chatterbox-face.js — an ASCII face for a discord.js bot.
 * ============================================================
 * Generated from https://github.com/WesDaBoss47/Fuckery (src/*.js) by
 * scripts/bundle.js. Edit there and rebuild rather than editing this file.
 *
 * WHAT IT DOES
 *   Posts a 7-line ASCII face as a code block and "talks" by editing its own
 *   message frame by frame: the mouth flaps, a caption under the face reveals
 *   the line a few words at a time, and it settles on the emotion's resting
 *   face. It has 15 named expressions; four of them (laughing, sleepy, crying,
 *   dizzy) have idle loops.
 *
 * DEPENDENCIES
 *   None. Node 14+. It never imports discord.js — a `channel` is anything with
 *   .send(content) resolving to something with .edit(content); a `message` is
 *   anything with .edit(content). TextChannel, DMChannel, ThreadChannel, and a
 *   Message from interaction.fetchReply() all qualify.
 *
 * INTEGRATION
 *   const { createFace } = require('./chatterbox-face');
 *   const face = createFace();            // 1s per frame, ≤12 edits per line
 *
 *   await face.say(channel, 'get out of my office', { emotion: 'angry' });
 *   await face.laugh(channel);
 *   await face.hold(channel, 'sleepy');   // plays its idle loop for a few edits
 *   await face.show(channel, 'smug');     // one static frame
 *   await message.reply(face.render('shocked'));
 *
 *   Slash command (reply first, then animate the reply):
 *     const frames = face.speakFrames(text, { emotion });
 *     await interaction.reply(face.wrap(frames[0]));
 *     const sent = await interaction.fetchReply();
 *     await face.animate(sent, frames.slice(1));
 *
 *   Prefix commands need the GuildMessages and MessageContent gateway intents
 *   (and Message Content Intent enabled in the developer portal).
 *
 * OPTIONS  createFace({ frameDelay, maxEdits, holdTicks }) — all overridable per call
 *   frameDelay  1000  ms between edits. Discord allows ~5 edits / 5s per channel;
 *                     anything faster just queues in discord.js and drags.
 *   maxEdits    12    say() packs more words per frame to stay under this.
 *   holdTicks   6     loop frames hold() plays for looping expressions.
 *
 * EXPRESSIONS
 *   idle happy laughing sad angry surprised shocked confused wink love sleepy
 *   crying dizzy starstruck smug        (face.expressions has the list)
 *
 * FAILURE MODE
 *   animate() stops quietly if an edit fails or the message was deleted
 *   (error code 10008) — it logs and returns instead of throwing out of your
 *   handler. Animations for different messages run independently; two in the
 *   same channel share that channel's edit rate limit.
 *
 * TRY IT
 *   node chatterbox-face.js --demo              prints every expression + a spoken line
 *   node chatterbox-face.js --demo "hi there" sad
 */

// ===== face =================================================================
// Fixed interior width for the face box, in characters. Every part string
// gets centered into this width so frames never jitter when a Discord
// message is edited from one frame to the next.
const WIDTH = 16;

function center(str, width) {
  const pad = Math.max(width - str.length, 0);
  const left = Math.floor(pad / 2);
  const right = pad - left;
  return ' '.repeat(left) + str + ' '.repeat(right);
}

// Note on positioning: center() only looks at a string's length, so padding
// one side nudges the part sideways. Two leading spaces shift it right one
// column; one trailing space shifts it left one column. The dizzy wobble
// and the sleepy z's use that.

const BROWS = {
  none: '',
  raised: '  ^    ^  ',   // surprise / shock
  angry: '  \\    /  ',   // brows angled down toward the nose
  sad: '  /    \\  ',     // brows angled up toward the nose (worried)
  sly: '  ^       ',      // one brow cocked — skepticism, smirking
  z1: '         z',       // snoring, building up over the right eye...
  z2: '        zZ',
  z3: '       zZZ',
};

const EYES = {
  open: 'o      o',
  blink: '-      -',
  wide: 'O      O',       // shock / surprise
  wink: 'o      -',
  happy: '^      ^',      // scrunched-shut grin eyes
  heart: '\u2665      \u2665',
  sleepy: '_      _',
  puzzled: 'o      O',    // one eye wider than the other — genuinely confused
  tears: 'T      T',      // streaming
  dizzy: '@      @',
  dizzyL: '@      @ ',    // same, nudged one column left
  dizzyR: '  @      @',   // ...and one column right
  star: '*      *',       // starstruck
  lidded: '¬      ¬',  // half-closed, looking down its nose — smug
  squeezed: '>      <',   // screwed shut — laughing
};

// The row between the eyes and the mouth. Blank for almost everything;
// tears fall through it.
const CHEEKS = {
  none: '',
  dropHi: "'      '",     // a tear just under each eye
  dropLo: '.      .',     // ...and one row's worth further down
};

const MOUTHS = {
  smile: '\\______/',
  small: '  ( o )  ',
  mid: '  ( O )  ',
  wide: '  (oOOo) ',
  frown: '/\u203e\u203e\u203e\u203e\\',   // corners down — sad / mad
  clench: ' [####] ',      // gritted teeth — angry
  wavy: '  ~~~~  ',        // uncertain / confused
  wavyL: '  ~~~~   ',      // nudged one column left
  wavyR: '    ~~~~  ',     // ...and one column right
  flat: '   --   ',
  snore: '   o    ',       // a little open o, mid-exhale
  smirk: '     \\___/',    // a smile pushed off to one side
  // Two-row mouths spill onto the chin line beneath the mouth row.
  bigsmile: ['\\        /', " '------' "],  // one deep continuous curve
  jawdrop: [' .----. ', ' |____| '],       // tall, gaping — shock
  laugh: ['\\      /', ' \\____/ '],        // wide-open V, mid-"HA"
  laughshut: [' ______ ', ' \\____/ '],     // the beat between "HA"s
};

function renderFace(eyesKey, mouthKey, browKey, cheekKey) {
  const brow = BROWS[browKey] ?? BROWS.none;
  const eyes = EYES[eyesKey] || EYES.open;
  const cheek = CHEEKS[cheekKey] ?? CHEEKS.none;
  const mouth = MOUTHS[mouthKey] || MOUTHS.smile;
  const [mouthTop, mouthChin] = Array.isArray(mouth) ? mouth : [mouth, ''];

  const top = '.' + '-'.repeat(WIDTH) + '.';
  const bottom = "'" + '-'.repeat(WIDTH) + "'";
  const browLine = '|' + center(brow, WIDTH) + '|';
  const eyesLine = '|' + center(eyes, WIDTH) + '|';
  const cheekLine = '|' + center(cheek, WIDTH) + '|';
  const mouthLine = '|' + center(mouthTop, WIDTH) + '|';
  const chinLine = '|' + center(mouthChin, WIDTH) + '|';

  return [top, browLine, eyesLine, cheekLine, mouthLine, chinLine, bottom].join('\n');
}

// Named expressions, for a "!face <name>" style command. `eyes`, `mouth`,
// and `brow` also double as the resting state buildSpeakFrames() holds an
// emotion in while it talks (see speak.js).
//
// An expression can carry an idle `loop`: frames to cycle while the face is
// held in it, instead of sitting frozen (or blinking, which would open eyes
// that are supposed to be screwed shut). Each loop frame is a full
// eyes/mouth/brow/cheek set.
const EXPRESSIONS = {
  idle: { eyes: 'open', mouth: 'smile', brow: 'none' },
  happy: { eyes: 'open', mouth: 'bigsmile', brow: 'none' },
  laughing: {
    eyes: 'squeezed', mouth: 'laugh', brow: 'none',
    loop: [
      { eyes: 'squeezed', mouth: 'laugh', brow: 'none' },
      { eyes: 'squeezed', mouth: 'laughshut', brow: 'none' },
    ],
  },
  sad: { eyes: 'open', mouth: 'frown', brow: 'sad' },
  angry: { eyes: 'open', mouth: 'clench', brow: 'angry' },
  surprised: { eyes: 'wide', mouth: 'mid', brow: 'raised' },
  shocked: { eyes: 'wide', mouth: 'jawdrop', brow: 'raised' },
  confused: { eyes: 'puzzled', mouth: 'wavy', brow: 'sly' },
  wink: { eyes: 'wink', mouth: 'small', brow: 'none' },
  love: { eyes: 'heart', mouth: 'small', brow: 'none' },
  sleepy: {
    eyes: 'sleepy', mouth: 'flat', brow: 'none',
    // z's pile up over one eye, with a little open-mouthed exhale on the
    // big ones, then it resets.
    loop: [
      { eyes: 'sleepy', mouth: 'flat', brow: 'none' },
      { eyes: 'sleepy', mouth: 'flat', brow: 'z1' },
      { eyes: 'sleepy', mouth: 'snore', brow: 'z2' },
      { eyes: 'sleepy', mouth: 'snore', brow: 'z3' },
    ],
  },
  crying: {
    eyes: 'tears', mouth: 'frown', brow: 'sad',
    // A tear drops down each cheek while the lip quivers between a frown
    // and a wobble.
    loop: [
      { eyes: 'tears', mouth: 'frown', brow: 'sad', cheek: 'none' },
      { eyes: 'tears', mouth: 'wavy', brow: 'sad', cheek: 'dropHi' },
      { eyes: 'tears', mouth: 'frown', brow: 'sad', cheek: 'dropLo' },
      { eyes: 'tears', mouth: 'wavy', brow: 'sad', cheek: 'none' },
    ],
  },
  dizzy: {
    eyes: 'dizzy', mouth: 'wavy', brow: 'none',
    // Eyes and mouth sway in opposite directions.
    loop: [
      { eyes: 'dizzy', mouth: 'wavy', brow: 'none' },
      { eyes: 'dizzyL', mouth: 'wavyR', brow: 'none' },
      { eyes: 'dizzy', mouth: 'wavy', brow: 'none' },
      { eyes: 'dizzyR', mouth: 'wavyL', brow: 'none' },
    ],
  },
  starstruck: { eyes: 'star', mouth: 'small', brow: 'raised' },
  smug: { eyes: 'lidded', mouth: 'smirk', brow: 'sly' },
};

// Renders a named expression. For expressions with an idle loop, `tick`
// picks the loop frame (wrapping), so a caller holding the face in that
// expression just re-renders with tick + 1 on each edit.
function renderExpression(name, tick = 0) {
  const e = EXPRESSIONS[name] || EXPRESSIONS.idle;
  const frame = e.loop ? e.loop[tick % e.loop.length] : e;
  return renderFace(frame.eyes, frame.mouth, frame.brow, frame.cheek);
}

// Mouth shapes cycled through while "talking".
const TALK_CYCLE = ['small', 'mid', 'wide', 'mid'];

// ===== frame builders ========================================================
// Builds the frame sequence for "saying" a line of text: the mouth cycles
// through TALK_CYCLE while the caption below reveals one more word per
// frame, then settles on the emotion's own resting mouth with the full line.
//
// `emotion` holds the face in one of the EXPRESSIONS the whole time it's
// talking — an angry line keeps the furrowed brow and clenched jaw between
// mouth-flaps instead of resetting to a neutral face on every frame.
//
// maxWords caps how many words get animated so a very long message can't
// turn into hundreds of Discord message edits (and trip rate limits);
// wordsPerFrame reveals several words per edit for the same reason.
function buildSpeakFrames(text, { maxWords = 40, emotion = 'idle', wordsPerFrame = 1 } = {}) {
  const base = EXPRESSIONS[emotion] || EXPRESSIONS.idle;
  const step = Math.max(1, Math.floor(wordsPerFrame));

  let words = text.trim().split(/\s+/).filter(Boolean);
  const truncated = words.length > maxWords;
  if (truncated) words = words.slice(0, maxWords);

  if (words.length === 0) {
    return [`${renderFace(base.eyes, base.mouth, base.brow)}\n "..."`];
  }

  const frames = [];
  for (let i = 0; i < words.length; i += step) {
    const revealed = words.slice(0, Math.min(i + step, words.length)).join(' ');
    const n = frames.length;
    const mouth = TALK_CYCLE[n % TALK_CYCLE.length];
    const eyes = n > 0 && n % 5 === 0 ? 'blink' : base.eyes;
    frames.push(`${renderFace(eyes, mouth, base.brow)}\n "${revealed}"`);
  }

  const fullText = words.join(' ') + (truncated ? ' …' : '');
  frames.push(`${renderFace(base.eyes, base.mouth, base.brow)}\n "${fullText}"`);

  return frames;
}

// Builds a laughing fit: eyes screwed shut, mouth heaving open and shut
// each beat while the caption builds from "ha" up to a shouted "HA HA HA",
// then a spent, eyes-closed smile to come down on. Keep `beats` odd so the
// fit starts and ends on the open mouth — the shouted "HA" needs it open.
function buildLaughFrames({ beats = 5 } = {}) {
  const frames = [];
  for (let i = 0; i < beats; i++) {
    const mouth = i % 2 === 0 ? 'laugh' : 'laughshut';
    const brow = i === beats - 1 ? 'raised' : 'none';
    const word = i === beats - 1 ? 'HA' : 'ha';
    const caption = Array(i + 1).fill(word).join(' ');
    frames.push(`${renderFace('squeezed', mouth, brow)}\n "${caption}"`);
  }
  frames.push(`${renderFace('happy', 'bigsmile', 'none')}\n "hahaha..."`);
  return frames;
}

// ===== discord adapter =======================================================
// Discord adapter for the ASCII face. Wraps face.js / speak.js so a bot can
// post a face, hold an expression, or "say" a line as a message that edits
// itself frame by frame.
//
// It has no dependency on discord.js: a `channel` is anything with
// `.send(content)` that resolves to something with `.edit(content)`, and a
// `message` is anything with `.edit(content)`. That covers TextChannel,
// DMChannel, ThreadChannel, and a Message fetched from an interaction reply.
//
// Rate limits: Discord allows roughly five message edits per five seconds
// per channel, and discord.js queues anything faster. So the default frame
// delay is 1s, and `say` compresses long lines into at most `maxEdits`
// frames by revealing several words per edit.


const DEFAULTS = {
  frameDelay: 1000, // ms between edits
  maxEdits: 12,     // cap on edits for one spoken line
  holdTicks: 6,     // how many loop frames `hold` plays before stopping
};

const wrap = (content) => '```\n' + content + '\n```';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createFace(options = {}) {
  const opts = { ...DEFAULTS, ...options };

  // Renders a named expression as a ready-to-send code block.
  function render(expression = 'idle', tick = 0) {
    return wrap(renderExpression(expression, tick));
  }

  // Edits an existing message through `frames`, starting with frames[0].
  // Stops quietly if the message goes away (deleted mid-animation) or an
  // edit fails; never throws out of a running animation.
  async function animate(message, frames, { frameDelay = opts.frameDelay } = {}) {
    for (let i = 0; i < frames.length; i++) {
      if (i > 0) await sleep(frameDelay);
      try {
        await message.edit(wrap(frames[i]));
      } catch (err) {
        if (err && err.code !== 10008) { // 10008 = Unknown Message
          console.error('[discord-face] edit failed:', err.message || err);
        }
        break;
      }
    }
    return message;
  }

  // Sends frames[0] to `channel`, then animates the rest.
  async function play(channel, frames, o) {
    const sent = await channel.send(wrap(frames[0]));
    if (frames.length > 1) await animate(sent, frames.slice(1), o);
    return sent;
  }

  // Frames for saying `text`, compressed to fit within maxEdits.
  function speakFrames(text, { emotion = 'idle', maxEdits = opts.maxEdits, maxWords } = {}) {
    const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
    const wordsPerFrame = Math.max(1, Math.ceil(wordCount / Math.max(1, maxEdits - 1)));
    return buildSpeakFrames(text, { emotion, wordsPerFrame, ...(maxWords ? { maxWords } : {}) });
  }

  // Frames for holding an expression: its idle loop for `ticks` edits, or a
  // single frame for expressions that don't move.
  function holdFrames(expression = 'idle', { ticks = opts.holdTicks } = {}) {
    const e = EXPRESSIONS[expression] || EXPRESSIONS.idle;
    const count = e.loop ? Math.max(1, ticks) : 1;
    const frames = [];
    for (let t = 0; t < count; t++) frames.push(renderExpression(expression, t));
    return frames;
  }

  // --- one-liners for command handlers ---

  // Posts a static face (looping expressions post their first frame).
  const show = (channel, expression = 'idle') => channel.send(render(expression));

  // Posts an expression and plays its idle loop for a few edits.
  const hold = (channel, expression, o) => play(channel, holdFrames(expression, o), o);

  // Posts the face saying `text`, in character for `emotion`.
  const say = (channel, text, o = {}) => play(channel, speakFrames(text, o), o);

  // Posts a laughing fit.
  const laugh = (channel, o = {}) => play(channel, buildLaughFrames(o), o);

  return {
    wrap, render, animate, play,
    speakFrames, holdFrames, laughFrames: buildLaughFrames,
    show, hold, say, laugh,
    expressions: Object.keys(EXPRESSIONS),
  };
}

module.exports = {
  createFace, wrap,
  renderFace, renderExpression, buildSpeakFrames, buildLaughFrames,
  EYES, MOUTHS, BROWS, CHEEKS, EXPRESSIONS, TALK_CYCLE, WIDTH,
};

// ---------------------------------------------------------------------------
// Terminal demo: node chatterbox-face.js --demo ["text" [emotion]]
if (require.main === module && process.argv[2] === '--demo') {
  const args = process.argv.slice(3);
  const emotion = EXPRESSIONS[args[args.length - 1]] && args.length > 1 ? args.pop() : 'idle';
  const text = args.join(' ') || 'hello, i am a face made of punctuation';

  console.log('EXPRESSIONS\n');
  const names = Object.keys(EXPRESSIONS);
  for (let i = 0; i < names.length; i += 4) {
    const group = names.slice(i, i + 4);
    const boxes = group.map((n) => renderExpression(n).split('\n'));
    console.log(group.map((n) => n.padEnd(18)).join('   '));
    for (let r = 0; r < 7; r++) console.log(boxes.map((b) => b[r]).join('   '));
    console.log();
  }

  const frames = buildSpeakFrames(text, { emotion, wordsPerFrame: 2 });
  console.log(`SAYING "${text}" [${emotion}] — ${frames.length} frames\n`);
  frames.forEach((f, i) => { console.log('--- ' + (i + 1) + ' ---'); console.log(f); console.log(); });
}
