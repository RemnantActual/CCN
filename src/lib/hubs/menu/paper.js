const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const papers = require("../../papers.json");

// papers.json is a static snapshot of every externally-linked paper in
// https://github.com/papers-we-love/papers-we-love's topic READMEs, not a live
// fetch — no GitHub round-trip (or rate limit) at click time. Regenerate it
// by re-scraping those READMEs if the list ever needs refreshing.

const ANY_BUTTON_ID = "mn:paper:any";
const MIND_BODY_BUTTON_ID = "mn:paper:mind-body";

const SOURCE = "Papers We Love";

// Mind & Body pool: the Papers We Love topics closest to mind/body/emotion,
// plus Turing's machine-intelligence paper, plus hand-picked papers Papers We
// Love doesn't carry (it's computer science only) — philosophy of mind,
// consciousness science, meditation research, and body/emotion. Every extra
// links to a free full text (PMC/open-access/author copies, not paywalls).
const MIND_BODY_TOPICS = new Set(["affective computing", "brain computer interface", "biocomputing", "computational creativity"]);
const EXTRA_SOURCE = "Mind & Body picks";
const MIND_BODY_EXTRAS = [
  ["What Is It Like to Be a Bat? (Nagel, 1974)", "philosophy of mind", "https://www.sas.upenn.edu/~cavitch/pdf-library/Nagel_Bat.pdf"],
  ["Facing Up to the Problem of Consciousness (Chalmers, 1995)", "philosophy of mind", "http://consc.net/papers/facing.pdf"],
  ["The Extended Mind (Clark & Chalmers, 1998)", "philosophy of mind", "https://consc.net/papers/extended.html"],
  ["Consciousness and its Place in Nature (Chalmers, 2003)", "philosophy of mind", "http://consc.net/papers/nature.pdf"],
  ["The Unimagined Preposterousness of Zombies (Dennett, 1995)", "philosophy of mind", "https://dl.tufts.edu/concern/pdfs/6m312182x"],
  ["An Information Integration Theory of Consciousness (Tononi, 2004)", "consciousness science", "https://bmcneurosci.biomedcentral.com/articles/10.1186/1471-2202-5-42"],
  ["An Interoceptive Predictive Coding Model of Conscious Presence (Seth, Suzuki & Critchley, 2012)", "consciousness science", "https://www.frontiersin.org/articles/10.3389/fpsyg.2011.00395/full"],
  ["Long-term Meditators Self-Induce High-Amplitude Gamma Synchrony During Mental Practice (Lutz et al., 2004)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC526201/"],
  ["Meditation Experience Is Associated with Increased Cortical Thickness (Lazar et al., 2005)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC1361002/"],
  ["Open Hearts Build Lives: Positive Emotions, Induced Through Loving-Kindness Meditation, Build Consequential Personal Resources (Fredrickson et al., 2008)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC3156028/"],
  ["Mindfulness Practice Leads to Increases in Regional Brain Gray Matter Density (Hölzel et al., 2011)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC3004979/"],
  ["Meditation Experience Is Associated with Differences in Default Mode Network Activity and Connectivity (Brewer et al., 2011)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC3250176/"],
  ["Effects of Mindfulness on Psychological Health: A Review of Empirical Studies (Keng, Smoski & Robins, 2011)", "meditation & contemplative science", "https://pmc.ncbi.nlm.nih.gov/articles/PMC3679190/"],
  ["The Polyvagal Theory: New Insights into Adaptive Reactions of the Autonomic Nervous System (Porges, 2009)", "body & emotion", "https://pmc.ncbi.nlm.nih.gov/articles/PMC3108032/"],
  ["The Theory of Constructed Emotion: An Active Inference Account of Interoception and Categorization (Barrett, 2017)", "body & emotion", "https://pmc.ncbi.nlm.nih.gov/articles/PMC5390700/"]
].map(([title, topic, url]) => ({ title, topic, url, source: EXTRA_SOURCE }));
const MIND_BODY_POOL = [
  ...papers.filter((p) => MIND_BODY_TOPICS.has(p.topic) || p.title === "Computing Machinery and Intelligence"),
  ...MIND_BODY_EXTRAS
];

function start(interaction) {
  return interaction.update({
    content: "Pick a paper pool:",
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ANY_BUTTON_ID).setLabel(`Any Topic (${papers.length})`).setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(MIND_BODY_BUTTON_ID).setLabel(`Mind & Body (${MIND_BODY_POOL.length})`).setStyle(ButtonStyle.Primary)
      )
    ]
  });
}

// Posted publicly, same as Random — the ephemeral launcher can't become
// public, so the paper goes out as a separate followUp.
async function handlePoolButton(interaction) {
  const pool = interaction.customId === MIND_BODY_BUTTON_ID ? MIND_BODY_POOL : papers;
  const paper = pool[Math.floor(Math.random() * pool.length)];

  await interaction.update({ content: "...", components: [] });

  const embed = new EmbedBuilder()
    .setTitle(paper.title.slice(0, 256))
    .setURL(paper.url)
    .setDescription(`📄 Topic: **${paper.topic}**`)
    .setFooter({ text: `From ${paper.source || SOURCE}` })
    .setColor(0x5865f2);

  await interaction.followUp({ embeds: [embed] });
  await interaction.editReply({ content: "Posted." });
}

module.exports = { ANY_BUTTON_ID, MIND_BODY_BUTTON_ID, start, handlePoolButton, MIND_BODY_POOL };
