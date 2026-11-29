require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { REST, Routes } = require("discord.js");

const commandsPath = path.join(__dirname, "commands");
const commandFiles = fs.readdirSync(commandsPath).filter((f) => f.endsWith(".js"));
const commands = commandFiles.map((file) => require(path.join(commandsPath, file)));

// Most commands are guild-scoped (near-instant to register, matches this
// bot's single-guild config.json). A command can opt into global
// registration instead by exporting `global: true` (see src/commands/quote.js)
// -- global registration propagates separately (up to ~1hr) and isn't tied to
// GUILD_ID, so it's kept as its own PUT rather than mixed into the guild body.
const globalCommands = commands.filter((c) => c.global).map((c) => c.data.toJSON());
const guildCommands = commands.filter((c) => !c.global).map((c) => c.data.toJSON());

const rest = new REST().setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    if (globalCommands.length > 0) {
      console.log(`Registering ${globalCommands.length} global command(s)...`);
      await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: globalCommands });
      console.log("Global command(s) registered successfully.");
    }
    console.log(`Registering ${guildCommands.length} guild command(s) to guild ${process.env.GUILD_ID}...`);
    await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body: guildCommands });
    console.log("Guild command(s) registered successfully.");
  } catch (err) {
    console.error("Failed to register commands:", err);
    process.exit(1);
  }
})();
