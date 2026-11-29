const { ActionRowBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const crypto = require("crypto");
const db = require("../../../db/db");
const { setState, getState, clearState } = require("../pendingState");

const USER_SELECT_ID = "ab:meetup:user";
const MODAL_ID = "ab:meetup:modal";

const ADJECTIVES = ["SILENT", "CRIMSON", "QUIET", "IRON", "AMBER", "SHADOW", "COBALT", "GRANITE", "VELVET", "ONYX"];
const NOUNS = ["HERON", "COMPASS", "LANTERN", "FALCON", "CIPHER", "HARBOR", "ORCHID", "MERIDIAN", "SPARROW", "ANCHOR"];

function generateCodePhrase() {
  const adj = ADJECTIVES[crypto.randomInt(ADJECTIVES.length)];
  const noun = NOUNS[crypto.randomInt(NOUNS.length)];
  const num = crypto.randomInt(10, 99);
  return `${adj}-${noun}-${num}`;
}

function generateUniqueCodePhrase() {
  const exists = db.prepare("SELECT 1 FROM meetups WHERE code_phrase = ?");
  let phrase;
  do {
    phrase = generateCodePhrase();
  } while (exists.get(phrase));
  return phrase;
}

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent to arrange the meetup for..."))];
}

function handleUserSelect(interaction) {
  const agent = interaction.users.first();
  setState(interaction.message.id, { agent });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Meetup for ${agent.tag}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("contact_description")
            .setLabel("Short description of the contact")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("code_phrase")
            .setLabel("Code phrase (blank = auto-generate)")
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { agent } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }

  const contactDescription = interaction.fields.getTextInputValue("contact_description");
  const suppliedPhrase = interaction.fields.getTextInputValue("code_phrase").trim();

  let codePhrase;
  if (suppliedPhrase) {
    const collision = db.prepare("SELECT 1 FROM meetups WHERE code_phrase = ?").get(suppliedPhrase);
    if (collision) {
      return interaction.update({
        content: `The code phrase "${suppliedPhrase}" has already been used for a prior meetup. Code phrases must never be reused — start over with \`/a\` and choose another or leave it blank to auto-generate one.`,
        components: []
      });
    }
    codePhrase = suppliedPhrase;
  } else {
    codePhrase = generateUniqueCodePhrase();
  }

  db.prepare(`
    INSERT INTO meetups (agent_discord_id, arranged_by_id, code_phrase, contact_description)
    VALUES (?, ?, ?, ?)
  `).run(agent.id, interaction.user.id, codePhrase, contactDescription);

  await interaction.update({ content: "Logging meetup...", components: [] });

  const agentDmSent = await agent
    .send(
      `You have a scheduled contact meetup.\n\n**Contact:** ${contactDescription}\n**Code phrase:** ${codePhrase}\n\nConfirm this exact phrase with your contact before proceeding.`
    )
    .then(() => true)
    .catch(() => false);

  await interaction.user
    .send(
      `Meetup logged for ${agent.tag}.\n**Contact:** ${contactDescription}\n**Code phrase:** ${codePhrase}\n\nMake sure the contact independently has this phrase — they aren't a server member so it must be relayed to them outside Discord.${
        agentDmSent ? "" : "\n\n⚠ The agent's DM could not be delivered — their DMs may be closed. Deliver the phrase to them another way."
      }`
    )
    .catch(() => {});

  await interaction.editReply({
    content: agentDmSent
      ? "Meetup scheduled. Details were sent by DM only — check your own DMs for a copy of the code phrase to relay to the contact."
      : "Meetup logged, but the agent's DM failed to deliver (DMs may be closed). Check your DMs for the code phrase and deliver it to the agent another way."
  });
}

module.exports = { USER_SELECT_ID, MODAL_ID, components, handleUserSelect, handleModalSubmit };
