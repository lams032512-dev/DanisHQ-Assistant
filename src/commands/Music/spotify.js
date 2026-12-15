import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import {
  createSpotifyAuthorizationUrl,
  disconnectSpotify,
  getSpotifyPlaylists,
  getSpotifyTokens,
} from '../../services/spotifyService.js';

export default {
  category: 'Music',
  data: new SlashCommandBuilder()
    .setName('spotify')
    .setDescription('Connect Spotify and browse your playlists')
    .addSubcommand((sub) => sub.setName('connect').setDescription('Connect your Spotify account'))
    .addSubcommand((sub) => sub.setName('playlists').setDescription('Show your Spotify playlists'))
    .addSubcommand((sub) => sub.setName('disconnect').setDescription('Disconnect your Spotify account')),

  async execute(interaction, config, client) {
    const action = interaction.options.getSubcommand();
    await interaction.deferReply(action === 'playlists' ? {} : { flags: MessageFlags.Ephemeral });

    try {
      if (action === 'connect') {
        const url = createSpotifyAuthorizationUrl(interaction.user.id);
        return interaction.editReply({
          content: `Connect Spotify securely using this one-time link: <${url}>\nThe link expires after 10 minutes. Spotify will ask you to authorize playlist access.`,
        });
      }

      if (action === 'disconnect') {
        await disconnectSpotify(client.db, interaction.user.id);
        return interaction.editReply({ content: 'Your Spotify connection has been removed from the bot.' });
      }

      const connected = await getSpotifyTokens(client.db, interaction.user.id);
      if (!connected) {
        return interaction.editReply({ content: 'Spotify is not connected yet. Run **/spotify connect** first.' });
      }

      const playlists = await getSpotifyPlaylists(client.db, interaction.user.id);
      if (!playlists) {
        return interaction.editReply({ content: 'Spotify is not connected yet. Run **/spotify connect** first.' });
      }
      if (playlists.length === 0) {
        return interaction.editReply({ content: 'No Spotify playlists were found on your account.' });
      }

      const description = playlists.slice(0, 10).map((playlist, index) => {
        const title = playlist.url ? `[${playlist.name.replace(/[\[\]()]/g, '')}](${playlist.url})` : playlist.name;
        return `**${index + 1}.** ${title} — ${playlist.tracks} tracks`;
      }).join('\n');

      const embed = new EmbedBuilder()
        .setColor(0x1DB954)
        .setTitle('Your Spotify Playlists')
        .setDescription(description)
        .setFooter({ text: `Showing ${Math.min(playlists.length, 10)} of ${playlists.length} playlists` });
      return interaction.editReply({ embeds: [embed] });
    } catch (error) {
      return interaction.editReply({
        content: error.message || 'Spotify could not complete that request. Please try again later.',
      });
    }
  },
};
